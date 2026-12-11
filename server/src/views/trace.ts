import type { RelationType } from "../engine/types.js";
import { bigrams, wordCoverage, type ClaimRef, type GraphIndex } from "./graph.js";
import { timelineText } from "./text-art.js";

/**
 * 주제 하나의 결정이 대화에 걸쳐 바뀐 흐름. LLM 없이 찾는다.
 * 1) 주제와 글자가 많이 겹치는 결정·질문을 찾고  2) 가장 많이 걸린 흐름 하나로 좁히고
 * 3) 변경·모순·해결 관계로 이어진 기록까지 넓혀  4) 시간순으로 늘어놓는다.
 */
export function traceTopic(ix: GraphIndex, topic: string) {
  // 대화 제목과 흐름 제목도 본다 ("독서 앱 가격 정책"의 "독서 앱"은 흐름 제목 "책갈피 독서 앱 개발"에만 나온다).
  const flowTitle = new Map(ix.g.flows.map((f) => [f.id, f.title]));
  const textOf = (c: { conversationId: string; subject: string; statement: string }) =>
    new Set([
      ...bigrams(c.subject),
      ...bigrams(c.statement),
      ...bigrams(ix.conv.get(c.conversationId)?.title ?? ""),
      ...bigrams(flowTitle.get(ix.flowOf.get(c.conversationId) ?? "") ?? ""),
    ]);
  const known = new Set<string>();
  for (const c of ix.claim.values()) for (const b of textOf(c)) known.add(b);

  const scored = [...ix.claim.values()]
    .filter((c) => c.type === "DECISION" || c.type === "QUESTION")
    .map((c) => ({
      c,
      score: Math.max(
        wordCoverage(topic, new Set([...bigrams(c.subject), ...bigrams(c.statement)]), known),
        // 대화 제목만 주제와 맞는 경우는 조금 낮게
        wordCoverage(topic, textOf(c), known) * 0.9,
      ),
    }))
    .filter((x) => x.score >= 0.5);

  if (scored.length === 0) return { topic, current: null, timelineText: null, timeline: [] };

  const byFlow = new Map<string, number>();
  for (const { c, score } of scored) {
    const f = ix.flowOf.get(c.conversationId) ?? `solo:${c.conversationId}`;
    byFlow.set(f, (byFlow.get(f) ?? 0) + score);
  }
  const bestFlow = [...byFlow.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]![0];
  const flowOf = (convId: string) => ix.flowOf.get(convId) ?? `solo:${convId}`;

  const ids = new Set(scored.filter(({ c }) => flowOf(c.conversationId) === bestFlow).map(({ c }) => c.id));
  // 관계로 이어진 기록까지 넓힌다 (변경 이력이 주제어를 안 쓰는 경우)
  const claimLinks = ix.g.relations.filter((r) => r.fromClaim && r.toClaim);
  for (let changed = true; changed; ) {
    changed = false;
    for (const r of claimLinks) {
      if (ids.has(r.fromClaim!) !== ids.has(r.toClaim!)) {
        ids.add(r.fromClaim!);
        ids.add(r.toClaim!);
        changed = true;
      }
    }
  }

  const incoming = new Map<string, { type: RelationType; reason: string }>();
  for (const r of claimLinks) if (ids.has(r.toClaim!)) incoming.set(r.toClaim!, { type: r.type, reason: r.rationale });

  const timeline = [...ids]
    .map((id) => ix.claim.get(id)!)
    .sort((a, b) => ix.byTime(a.conversationId, b.conversationId) || a.id.localeCompare(b.id))
    .map((c) => ({
      at: ix.conv.get(c.conversationId)?.startedAt?.toISOString() ?? null,
      claim: ix.claimRef(c.id) as ClaimRef,
      change: incoming.get(c.id)?.type ?? null,
      reason: incoming.get(c.id)?.reason ?? null,
    }));

  // 현재 결정: 가장 늦은 대화의 유효한 결정. 같은 대화 안에서는 변경 관계로 들어온 결정 → 주제어가 더 맞는 결정 순.
  const scoreOf = new Map(scored.map(({ c, score }) => [c.id, score]));
  const current =
    timeline
      .map((t, i) => ({ t, i }))
      .filter(({ t }) => t.claim.type === "DECISION" && t.claim.status === "ACTIVE")
      .sort(
        (a, b) =>
          ix.byTime(ix.claim.get(b.t.claim.id)!.conversationId, ix.claim.get(a.t.claim.id)!.conversationId) ||
          Number(!!b.t.change) - Number(!!a.t.change) ||
          (scoreOf.get(b.t.claim.id) ?? 0) - (scoreOf.get(a.t.claim.id) ?? 0) ||
          b.i - a.i,
      )[0]?.t.claim ?? null;
  return { topic, current, timelineText: timelineText(topic, timeline, current), timeline };
}
