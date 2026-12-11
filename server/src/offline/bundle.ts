/**
 * 번들 모드: 서버 이미지 안의 파일(data/bundle.json)만으로 도는 운영 방식.
 *
 * - 외부 모델 API를 부르지 않는다. 데모 보관함과 예시 대화는 제출 전에 미리 분석해 결과를 번들에 넣어 두고,
 *   번들에 없는 새 입력은 규칙 기반 분석기(llm/heuristic.ts)로 분석한다.
 * - 외부 데이터베이스를 쓰지 않는다. 데모 보관함(대화·기록·관계·흐름·위키 문서)은 번들에서 읽기만 한다.
 * - 사용자가 붙여 넣은 대화는 요청을 처리하는 동안 메모리에만 있고 어디에도 남기지 않는다.
 *
 * 번들은 개발 환경에서 `npm run bundle:build`로 만든다 (scripts/build-bundle.ts).
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { z } from "zod";
import type { Graph } from "../views/graph.js";
import type { CacheEntry, LlmCacheStore } from "../llm/cache.js";
import type * as C from "../mcp/contracts.js";

export interface BundlePage {
  id: string;
  title: string;
  flowId: string | null;
  createdAt: string;
  version: number;
  summary: string;
  content: string;
  citations: { anchor: string; claimId: string }[];
}

export interface BundleProposal {
  id: string;
  kind: z.infer<typeof C.ListProposalsOutput>["proposals"][number]["kind"];
  status: z.infer<typeof C.ListProposalsOutput>["proposals"][number]["status"];
  createdAt: string;
  rationale: string;
  draft: { title: string; summary: string; content: string };
  targetPageId: string | null;
  citationClaimIds: string[];
}

export interface Bundle {
  version: 1;
  /** 번들을 만든 때와 원본 (표시·점검용) */
  builtAt: string;
  /** 미리 분석할 때의 파이프라인 버전. 캐시 키가 이 값으로 만들어졌으므로 운영에서도 같은 값으로 찾는다. */
  versionParams: { revision: string; provider: string; model: string; effort: string };
  graph: Graph;
  status: z.infer<typeof C.GetAnalysisStatusOutput>;
  pages: BundlePage[];
  proposals: BundleProposal[];
  /** 미리 분석한 결과. 키는 llm/cache.ts의 cacheKey와 같다. */
  llmCache: Record<string, CacheEntry>;
}

/** JSON으로 옮기며 문자열이 된 날짜를 되돌린다. */
function reviveGraph(g: Graph): Graph {
  return {
    ...g,
    conversations: g.conversations.map((c) => ({ ...c, startedAt: c.startedAt ? new Date(c.startedAt as unknown as string) : undefined })),
  };
}

export const DEFAULT_BUNDLE_PATH = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "data", "bundle.json");

export function loadBundle(path = DEFAULT_BUNDLE_PATH): Bundle {
  const raw = JSON.parse(readFileSync(path, "utf8")) as Bundle;
  if (raw.version !== 1) throw new Error(`번들 형식이 다릅니다: ${String(raw.version)}`);
  return { ...raw, graph: reviveGraph(raw.graph) };
}

/**
 * 번들의 미리 분석한 결과만 읽는 캐시. 쓰기는 버린다:
 * 번들에 없는 입력(사용자가 붙여 넣은 새 대화)의 결과는 규칙 분석이라 다시 계산해도 같고, 남길 이유가 없다.
 */
export class BundleLlmCacheStore implements LlmCacheStore {
  constructor(private readonly entries: Record<string, CacheEntry>) {}
  async get(key: string): Promise<CacheEntry | null> {
    return Object.hasOwn(this.entries, key) ? this.entries[key]! : null;
  }
  async set(): Promise<void> {}
}
