import { createHash } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { z } from "zod";
import { LlmError, type LlmProvider, type LlmRequest, type LlmResult, type LlmTask } from "./types.js";

export interface CacheEntry {
  task: LlmTask;
  model: string;
  response: unknown;
  inputTokens: number;
  outputTokens: number;
}

export interface LlmCacheStore {
  get(key: string): Promise<CacheEntry | null>;
  set(key: string, entry: CacheEntry): Promise<void>;
}

export class PrismaLlmCacheStore implements LlmCacheStore {
  constructor(private readonly db: PrismaClient) {}

  async get(key: string): Promise<CacheEntry | null> {
    const row = await this.db.llmCache.findUnique({ where: { key } });
    if (!row) return null;
    return {
      task: row.task as LlmTask,
      model: row.model,
      response: row.response,
      inputTokens: row.inputTokens,
      outputTokens: row.outputTokens,
    };
  }

  async set(key: string, entry: CacheEntry): Promise<void> {
    // 같은 키를 동시에 계산한 경우 먼저 저장된 결과를 유지한다.
    await this.db.llmCache.upsert({
      where: { key },
      create: { key, ...entry, response: entry.response as object },
      update: {},
    });
  }
}

export class MemoryLlmCacheStore implements LlmCacheStore {
  readonly entries = new Map<string, CacheEntry>();
  async get(key: string) {
    return this.entries.get(key) ?? null;
  }
  async set(key: string, entry: CacheEntry) {
    if (!this.entries.has(key)) this.entries.set(key, entry);
  }
}

/** 작업·파이프라인 버전·지시문·입력·출력 스키마가 모두 같을 때만 같은 키가 된다. */
export function cacheKey(pipelineVersion: string, req: LlmRequest<z.ZodType>): string {
  const schema = JSON.stringify(z.toJSONSchema(req.schema));
  return createHash("sha256")
    .update(JSON.stringify([req.task, pipelineVersion, req.system, req.input, schema]))
    .digest("hex");
}

export interface CachedLlmOptions {
  provider: LlmProvider;
  store: LlmCacheStore;
  /** 작업 이름을 받아 파이프라인 버전 문자열을 돌려준다. */
  versionOf: (task: LlmTask) => string;
  /** 일시적 오류 재시도 횟수 (SDK 자체 재시도와 별도로, 해석 실패 등에 적용) */
  retries?: number;
  /** 캐시에 없어 실제로 API를 부르기 직전에 호출된다. 예산 초과면 여기서 던진다. */
  beforeCall?: (task: LlmTask) => Promise<void>;
  /**
   * 서버 전체에서 동시에 공급자를 부르는 최대 수. 즉석 분석 한 건이 판정을 수십 개 동시에 보내므로,
   * 심사위원 여럿이 동시에 붙여 넣어도 API 호출 한도(429)에 몰리지 않게 막는다. 기본 24.
   */
  maxConcurrent?: number;
}

/** 동시에 도는 작업 수를 제한한다. 순서대로 자리를 넘겨준다. */
export class Semaphore {
  private active = 0;
  private readonly waiting: Array<() => void> = [];
  constructor(private readonly max: number) {}

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.max) await new Promise<void>((resolve) => this.waiting.push(resolve));
    else this.active++;
    try {
      return await fn();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.active--;
    }
  }
}

/** 같은 입력이면 처음 계산한 결과를 그대로 돌려준다. 재실행 일관성의 핵심. */
export class CachedLlm {
  /** 계산 중인 같은 키의 요청. 동시에 들어온 같은 입력은 한 번만 계산하고 같은 결과를 나눠 받는다. */
  private readonly inflight = new Map<string, Promise<LlmResult<unknown>>>();
  private readonly limit: Semaphore;

  constructor(private readonly opts: CachedLlmOptions) {
    this.limit = new Semaphore(Math.max(1, opts.maxConcurrent ?? 24));
  }

  async generate<S extends z.ZodType>(req: LlmRequest<S>): Promise<LlmResult<z.infer<S>>> {
    const key = cacheKey(this.opts.versionOf(req.task), req);
    const hit = await this.opts.store.get(key);
    if (hit) {
      return {
        data: req.schema.parse(hit.response) as z.infer<S>,
        model: hit.model,
        usage: { inputTokens: hit.inputTokens, outputTokens: hit.outputTokens },
        cached: true,
      };
    }

    // 같은 입력을 누가 이미 계산 중이면 그 결과를 기다린다 (두 심사위원이 동시에 같은 시나리오를 돌려도 같은 답).
    const running = this.inflight.get(key);
    if (running) {
      const shared = await running;
      return { ...shared, data: req.schema.parse(shared.data) as z.infer<S>, cached: true };
    }
    const work = this.compute(key, req);
    this.inflight.set(key, work as Promise<LlmResult<unknown>>);
    try {
      return await work;
    } finally {
      this.inflight.delete(key);
    }
  }

  private async compute<S extends z.ZodType>(key: string, req: LlmRequest<S>): Promise<LlmResult<z.infer<S>>> {
    await this.opts.beforeCall?.(req.task);
    const retries = this.opts.retries ?? 1;
    let lastError: unknown;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        const result = await this.limit.run(() => this.opts.provider.generate(req));
        await this.opts.store.set(key, {
          task: (req.retention ? `${req.retention}:${req.task}` : req.task) as LlmTask,
          model: result.model,
          response: result.data,
          inputTokens: result.usage.inputTokens,
          outputTokens: result.usage.outputTokens,
        });
        // 저장된 값을 돌려준다. 다른 프로세스가 같은 키를 먼저 저장했으면 그쪽이 남고(먼저 쓴 쪽만 남는다),
        // 첫 실행도 다음 실행(캐시 적중)과 똑같은 모양의 결과를 받는다.
        const stored = await this.opts.store.get(key);
        if (stored) return { ...result, data: req.schema.parse(stored.response) as z.infer<S>, model: stored.model };
        return result;
      } catch (error) {
        lastError = error;
        if (!(error instanceof LlmError) || !error.retryable) throw error;
      }
    }
    throw lastError;
  }
}

/** 파이프라인 버전: 작업 이름 + 개정 번호 + 공급자 + 모델 + 노력 수준. */
export function makeVersionOf(opts: { revision: string; provider: string; model: string; effort: string }) {
  return (task: LlmTask) => `${task}@r${opts.revision}/${opts.provider}/${opts.model}/${opts.effort}`;
}

/** 붙여 넣은 대화에서 나온 캐시의 보관 기한 (일) */
export const PASTE_RETENTION_DAYS = 30;

/** 보관 기한이 지난 즉석 분석 캐시를 지운다. 지운 개수를 돌려준다. */
export async function purgeExpiredPasteCache(db: PrismaClient, now = new Date()): Promise<number> {
  const before = new Date(now.getTime() - PASTE_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  const r = await db.llmCache.deleteMany({ where: { task: { startsWith: "paste:" }, createdAt: { lt: before } } });
  return r.count;
}
