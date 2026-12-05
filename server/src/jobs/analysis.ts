import type { PrismaClient } from "@prisma/client";
import { analyze } from "../engine/index.js";
import type { EngineLlm } from "../engine/llm.js";
import type { EngineResult } from "../engine/types.js";
import { loadEngineInput, loadGraph, saveAnalysis } from "../store/analysis.js";
import { GraphIndex } from "../views/graph.js";
import { proposeWikiUpdates } from "../wiki/store.js";

export interface AnalysisRunnerDeps {
  db: PrismaClient;
  llm: EngineLlm;
  pipelineVersion: string;
  /** 분석이 끝나 그래프가 바뀌었을 때 (읽기 캐시 비우기) */
  onAnalyzed?: (workspaceId: string) => void;
}

/**
 * 작업 공간 분석 작업. 엔진은 작업 공간 전체를 한 번에 분석하고(LLM 결과는 캐시라 새 대화 몫만 비용이 든다)
 * 파생 데이터를 통째로 바꾼다. 같은 작업 공간의 작업은 하나씩 차례로 돌고, 대기 중인 작업이 있으면 새로 만들지 않고 그것을 돌려준다.
 * 작업 상태는 DB(jobs)에 있어 서버가 다시 떠도 이어서 돈다.
 */
export class AnalysisRunner {
  private running = new Set<string>();

  constructor(private deps: AnalysisRunnerDeps) {}

  /** 분석을 예약하고 작업 id를 돌려준다. 기다리지 않는다. */
  async schedule(workspaceId: string): Promise<string> {
    const { db } = this.deps;
    const queued = await db.job.findFirst({ where: { workspaceId, kind: "LINK", status: "QUEUED" }, orderBy: { createdAt: "asc" } });
    const job =
      queued ??
      (await db.job.create({
        data: { workspaceId, kind: "LINK", dedupeKey: `link:${workspaceId}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}` },
      }));
    void this.drain(workspaceId);
    return job.id;
  }

  /** 서버 시작 때: 멈춘 작업(RUNNING)은 대기로 돌리고, 대기 작업이 있는 작업 공간을 다시 돌린다. */
  async resume(): Promise<void> {
    const { db } = this.deps;
    await db.job.updateMany({ where: { kind: "LINK", status: "RUNNING" }, data: { status: "QUEUED" } });
    const pending = await db.job.findMany({ where: { kind: "LINK", status: "QUEUED" }, select: { workspaceId: true }, distinct: ["workspaceId"] });
    for (const { workspaceId } of pending) void this.drain(workspaceId);
  }

  isRunning(workspaceId: string): boolean {
    return this.running.has(workspaceId);
  }

  private async drain(workspaceId: string): Promise<void> {
    if (this.running.has(workspaceId)) return; // 돌고 있는 루프가 끝나고 대기 작업을 집어 간다
    this.running.add(workspaceId);
    const { db } = this.deps;
    try {
      for (;;) {
        const job = await db.job.findFirst({ where: { workspaceId, kind: "LINK", status: "QUEUED" }, orderBy: { createdAt: "asc" } });
        if (!job) break;
        await db.job.update({ where: { id: job.id }, data: { status: "RUNNING", startedAt: new Date(), attempts: { increment: 1 } } });
        try {
          await this.runOnce(workspaceId);
          await db.job.update({ where: { id: job.id }, data: { status: "DONE", finishedAt: new Date(), error: null } });
        } catch (error) {
          console.error(`[analysis ${workspaceId}]`, error);
          await db.job.update({
            where: { id: job.id },
            data: { status: "FAILED", finishedAt: new Date(), error: error instanceof Error ? error.message.slice(0, 500) : String(error) },
          });
        }
      }
    } finally {
      this.running.delete(workspaceId);
    }
  }

  private async runOnce(workspaceId: string): Promise<void> {
    const { db, llm, pipelineVersion } = this.deps;
    const { conversations, idMap } = await loadEngineInput(db, workspaceId);
    if (conversations.length === 0) {
      await saveAnalysis(db, workspaceId, idMap, emptyResult(), pipelineVersion);
    } else {
      const result = await analyze(conversations, llm);
      await saveAnalysis(db, workspaceId, idMap, result, pipelineVersion);
    }
    // 바뀐 흐름은 위키 제안으로 올린다 (승인해야 문서에 반영)
    await proposeWikiUpdates(db, workspaceId, new GraphIndex(await loadGraph(db, workspaceId)));
    this.deps.onAnalyzed?.(workspaceId);
  }
}

function emptyResult(): EngineResult {
  return {
    extractions: [],
    candidates: [],
    relations: [],
    flows: [],
    claimStatus: {},
    stats: { llmCalls: 0, cachedCalls: 0, inputTokens: 0, outputTokens: 0 },
  };
}
