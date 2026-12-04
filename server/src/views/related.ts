import { z } from "zod";
import type { EngineLlm } from "../engine/llm.js";
import { bigrams, coverage, type ClaimRef, type GraphIndex } from "./graph.js";

/** 대화 하나를 대표하는 글자쌍: 제목·프로젝트·개념·결정 */
function profile(ix: GraphIndex, convId: string): Set<string> {
  const e = ix.extraction.get(convId);
  const parts = [ix.conv.get(convId)?.title ?? "", e?.project ?? "", ...(e?.concepts.map((c) => c.label) ?? []), ...(e?.claims.map((c) => c.statement) ?? [])];
  return bigrams(parts.join(" "));
}

export const FindConflictsOutput = z.object({
  conflicts: z.array(
    z.object({
      claim: z.string().describe("어긋나는 결정의 번호 (예: D3)"),
      explanation: z.string().describe("지금 내용과 어떻게 어긋나는지 한두 문장"),
    }),
  ),
});

export const FIND_CONFLICTS_SYSTEM = `사용자가 지금 하려는 이야기와, 과거 대화에서 정해 두고 아직 유효한 결정 목록을 받습니다.
지금 이야기가 과거 결정과 정면으로 어긋나는 경우만 골라 주세요.
- 같은 대상에 대해 다른 선택을 하려는 경우만 어긋남입니다 (예: 과거 "iOS 먼저 출시" ↔ 지금 "안드로이드부터 출시").
- 과거 결정을 더 구체화하거나 이어 가는 것은 어긋남이 아닙니다.
- 어긋나는 것이 없으면 빈 목록을 돌려줍니다.`;

export async function findRelated(ix: GraphIndex, llm: EngineLlm, text: string, limit: number) {
  const q = bigrams(text);
  const ranked = [...ix.conv.keys()]
    .map((id) => ({ id, score: coverage(q, profile(ix, id)) }))
    .filter((x) => x.score >= 0.2)
    .sort((a, b) => b.score - a.score || ix.byTime(b.id, a.id))
    .slice(0, limit);

  const related = ranked.map(({ id }) => {
    const e = ix.extraction.get(id);
    const shared = (e?.concepts ?? []).filter((c) => coverage(bigrams(c.label), q) >= 0.6).map((c) => c.label);
    const claims = (e?.claims ?? [])
      .filter((c) => c.type === "DECISION" || c.type === "QUESTION")
      .map((c) => ({ c, s: coverage(q, bigrams(c.statement)) }))
      .sort((a, b) => b.s - a.s || a.c.id.localeCompare(b.c.id))
      .slice(0, 3)
      .map(({ c }) => ix.claimRef(c.id)!);
    const flow = ix.g.flows.find((f) => f.id === ix.flowOf.get(id));
    const why = [flow ? `"${flow.title}" 흐름의 대화` : null, shared.length ? `겹치는 주제: ${shared.join(", ")}` : null].filter(Boolean).join(". ") || "내용이 비슷함";
    return { conversation: ix.convRef(id), why, claims };
  });

  // 관련 대화가 속한 흐름 전체에서 아직 유효한 결정을 모아 LLM에 어긋남을 묻는다.
  const flows = new Set(ranked.map((r) => ix.flowOf.get(r.id)).filter(Boolean));
  const pool = [...ix.claim.values()]
    .filter((c) => c.type === "DECISION" && ix.status(c.id) === "ACTIVE")
    .filter((c) => flows.has(ix.flowOf.get(c.conversationId)) || ranked.some((r) => r.id === c.conversationId))
    .sort((a, b) => ix.byTime(a.conversationId, b.conversationId) || a.id.localeCompare(b.id))
    .slice(0, 25);

  let conflicts: { claim: ClaimRef; explanation: string }[] = [];
  if (pool.length > 0) {
    const labels = new Map(pool.map((c, i) => [`D${i + 1}`, c.id]));
    const { data } = await llm.generate({
      task: "find_conflicts",
      system: FIND_CONFLICTS_SYSTEM,
      input: `지금 이야기:\n${text}\n\n과거 결정:\n${pool.map((c, i) => `D${i + 1}. ${c.statement}`).join("\n")}`,
      schema: FindConflictsOutput,
      maxTokens: 3000,
    });
    conflicts = data.conflicts
      .map((x) => ({ id: labels.get(x.claim.trim()), explanation: x.explanation }))
      .filter((x): x is { id: string; explanation: string } => !!x.id)
      .map((x) => ({ claim: ix.claimRef(x.id)!, explanation: x.explanation }));
  }
  return { related, conflicts };
}
