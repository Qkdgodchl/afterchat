import { bigrams, jaccard, type ClaimRef, type GraphIndex } from "./graph.js";

/** 지금 유효한 결정과, 그 결정이 대체한 이전 결정들 (오래된 순) */
export function decisions(ix: GraphIndex, limit = 30): { current: ClaimRef; history: ClaimRef[] }[] {
  // 새 결정 → 그 결정이 바로 대체한 이전 결정들 (하나가 여러 개를 대체할 수 있다)
  const replaced = new Map<string, string[]>();
  for (const [id, s] of Object.entries(ix.g.claimStatus)) {
    if (s.status === "SUPERSEDED" && s.by && ix.claim.get(id)?.type === "DECISION") replaced.set(s.by, [...(replaced.get(s.by) ?? []), id]);
  }

  const active = [...ix.claim.values()].filter((c) => c.type === "DECISION" && ix.status(c.id) === "ACTIVE");
  const out = active.map((c) => {
    const seen = new Set<string>();
    const queue = [...(replaced.get(c.id) ?? [])];
    while (queue.length && seen.size < 10) {
      const id = queue.shift()!;
      if (seen.has(id)) continue;
      seen.add(id);
      queue.push(...(replaced.get(id) ?? []));
    }
    const history = [...seen]
      .sort((a, b) => ix.byTime(ix.claim.get(a)!.conversationId, ix.claim.get(b)!.conversationId) || a.localeCompare(b))
      .map((id) => ix.claimRef(id))
      .filter((r): r is ClaimRef => !!r);
    return { current: ix.claimRef(c.id)!, history };
  });
  // 바뀐 이력이 있는 결정을 먼저, 그다음 최근 것부터
  return out
    .sort((a, b) => b.history.length - a.history.length || ix.byTime(b.current.conversation.id, a.current.conversation.id) || a.current.id.localeCompare(b.current.id))
    .slice(0, limit);
}

export function conflicts(ix: GraphIndex): { a: ClaimRef; b: ClaimRef; explanation: string }[] {
  return ix.g.relations
    .filter((r) => r.type === "CONTRADICTS" && r.fromClaim && r.toClaim)
    .map((r) => ({ a: ix.claimRef(r.fromClaim!)!, b: ix.claimRef(r.toClaim!)!, explanation: r.rationale }))
    .filter((x) => x.a && x.b);
}

/**
 * 열린 질문·할 일. 같은 흐름에서 거의 같은 질문이 여러 번 나오면 가장 최근 것 하나만 남긴다.
 */
export function openThreads(ix: GraphIndex, types: ("QUESTION" | "TODO")[] = ["QUESTION", "TODO"], flowId?: string): ClaimRef[] {
  const open = [...ix.claim.values()]
    .filter((c) => (types as string[]).includes(c.type) && ix.status(c.id) === "ACTIVE")
    .filter((c) => !flowId || ix.flowOf.get(c.conversationId) === flowId)
    .sort((a, b) => ix.byTime(b.conversationId, a.conversationId) || a.id.localeCompare(b.id)); // 최근 것부터

  const kept: { id: string; flow: string | undefined; grams: Set<string> }[] = [];
  for (const c of open) {
    const flow = ix.flowOf.get(c.conversationId);
    const grams = bigrams(c.statement);
    const dup = kept.some((k) => k.flow !== undefined && k.flow === flow && jaccard(k.grams, grams) >= 0.25);
    if (!dup) kept.push({ id: c.id, flow, grams });
  }
  return kept.map((k) => ix.claimRef(k.id)!);
}

export function resolved(ix: GraphIndex): { claim: ClaimRef; resolvedBy: ClaimRef }[] {
  return Object.entries(ix.g.claimStatus)
    .filter(([, s]) => s.status === "RESOLVED" && s.by)
    .map(([id, s]) => ({ claim: ix.claimRef(id)!, resolvedBy: ix.claimRef(s.by!)! }))
    .filter((x) => x.claim && x.resolvedBy)
    .sort((a, b) => ix.byTime(b.resolvedBy.conversation.id, a.resolvedBy.conversation.id));
}
