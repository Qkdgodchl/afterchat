import { canonicalize, groupProjects } from "./canonicalize.js";
import { DEFAULT_CANDIDATE_OPTIONS, selectCandidates, type CandidateOptions } from "./candidates.js";
import { extractConversation } from "./extract.js";
import { buildFlows } from "./flows.js";
import { judgePair } from "./judge.js";
import { counting, type EngineLlm } from "./llm.js";
import { reconcile } from "./reconcile.js";
import { byTime, mapLimit } from "./text.js";
import type { EngineConversation, EngineResult, Extraction, Relation } from "./types.js";

export * from "./types.js";
export type { EngineLlm } from "./llm.js";

export interface AnalyzeOptions {
  concurrency?: number;
  /** 관계 판정 동시 호출 수 (기본: concurrency). 판정은 입력이 짧아 더 많이 동시에 보내도 된다 */
  judgeConcurrency?: number;
  candidates?: CandidateOptions;
  /** 이 확신도 미만의 관계는 버린다 */
  minConfidence?: number;
  onProgress?: (stage: "extract" | "canonicalize" | "judge" | "flows", done: number, total: number) => void;
}

/**
 * 대화 목록 → 개념·기록 추출 → 같은 뜻 묶기 → 후보 쌍 → 관계 판정 → 기록 상태 → 흐름.
 * LLM 결과는 캐시되고 나머지는 결정적이므로, 같은 입력이면 같은 결과가 나온다.
 */
export async function analyze(input: EngineConversation[], llmBase: EngineLlm, opts: AnalyzeOptions = {}): Promise<EngineResult> {
  const stats: EngineResult["stats"] = { llmCalls: 0, cachedCalls: 0, inputTokens: 0, outputTokens: 0 };
  const llm = counting(llmBase, stats);
  const concurrency = opts.concurrency ?? 6;
  const minConfidence = opts.minConfidence ?? 0.5;
  const progress = opts.onProgress ?? (() => {});

  const conversations = [...input].sort(byTime);
  const byId = new Map(conversations.map((c) => [c.id, c]));

  let done = 0;
  const extractions = await mapLimit(conversations, concurrency, async (c) => {
    const e = await extractConversation(llm, c);
    progress("extract", ++done, conversations.length);
    return e;
  });
  const extractionById = new Map<string, Extraction>(extractions.map((e) => [e.conversationId, e]));

  progress("canonicalize", 0, 1);
  const [canon, projects] = await Promise.all([canonicalize(llm, extractions), groupProjects(llm, extractions)]);
  progress("canonicalize", 1, 1);

  const order = new Map(conversations.map((c, i) => [c.id, i]));
  const candidates = selectCandidates(extractions, canon, opts.candidates ?? DEFAULT_CANDIDATE_OPTIONS, projects, order);

  done = 0;
  const judged = await mapLimit(candidates, opts.judgeConcurrency ?? concurrency, async (cand) => {
    const [first, second] = order.get(cand.a)! <= order.get(cand.b)! ? [cand.a, cand.b] : [cand.b, cand.a];
    const rel = await judgePair(llm, {
      a: byId.get(first)!,
      b: byId.get(second)!,
      ea: extractionById.get(first)!,
      eb: extractionById.get(second)!,
    });
    progress("judge", ++done, candidates.length);
    return rel;
  });
  const judgedRelations = judged.filter((r): r is Relation => r !== null && r.confidence >= minConfidence);
  const { relations, claimStatus } = reconcile(
    judgedRelations,
    extractions.flatMap((e) => e.claims.map((c) => c.id)),
    order,
  );

  progress("flows", 0, 1);
  const flows = await buildFlows(llm, conversations, relations, extractionById);
  progress("flows", 1, 1);

  return { extractions, candidates, relations, flows, claimStatus, stats };
}
