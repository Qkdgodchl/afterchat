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
}

/** 같은 입력이면 처음 계산한 결과를 그대로 돌려준다. 재실행 일관성의 핵심. */
export class CachedLlm {
  constructor(private readonly opts: CachedLlmOptions) {}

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

    await this.opts.beforeCall?.(req.task);
    const retries = this.opts.retries ?? 1;
    let lastError: unknown;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        const result = await this.opts.provider.generate(req);
        await this.opts.store.set(key, {
          task: (req.retention ? `${req.retention}:${req.task}` : req.task) as LlmTask,
          model: result.model,
          response: result.data,
          inputTokens: result.usage.inputTokens,
          outputTokens: result.usage.outputTokens,
        });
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
