import { normalizeLabel } from "./text.js";
import type { Candidate, Extraction } from "./types.js";

export interface CandidateOptions {
  /** 대화마다 남기는 이웃 수 */
  topK: number;
  /** 이 점수 미만은 버린다 */
  minScore: number;
  /**
   * 할 일·질문이 남은 대화는 같은 프로젝트 안에서 시간상 바로 뒤의 대화 이만큼과 꼭 비교한다.
   * "다 했어", "그건 이렇게 하자" 같은 마무리는 대개 바로 다음 대화에 나오는데, 같은 모임 이야기가
   * 많은 단톡방에서는 바로 다음 대화가 상위 K개 밖으로 밀려날 수 있다.
   */
  followUps?: number;
}

export const DEFAULT_CANDIDATE_OPTIONS: CandidateOptions = { topK: 5, minScore: 0.3, followUps: 2 };

/**
 * 관계를 판정할 대화 쌍을 고른다. LLM 없이 결정적으로 계산한다.
 * 점수 = 공유 개념마다 min(비중) × 희소도(idf), 같은 프로젝트 이름이면 가중치를 더한다.
 */
export function selectCandidates(
  extractions: Extraction[],
  canon: Map<string, string>,
  opts: CandidateOptions = DEFAULT_CANDIDATE_OPTIONS,
  projects: Map<string, string> = new Map(),
  /** 대화 id → 시간 순서. 주면 할 일·질문의 후속 대화를 후보에 더한다 */
  order?: Map<string, number>,
): Candidate[] {
  const PROJECT_WEIGHT = 1.5;
  const bags = extractions.map((e) => {
    const bag = new Map<string, number>();
    for (const c of e.concepts) {
      const k = canon.get(c.key) ?? c.key;
      bag.set(k, Math.max(bag.get(k) ?? 0, c.salience));
    }
    let project: string | null = null;
    if (e.project) {
      const k = normalizeLabel(e.project);
      project = `project:${projects.get(k) ?? k}`;
    }
    const open = e.claims.some((c) => c.type === "TODO" || c.type === "QUESTION");
    return { id: e.conversationId, bag, project, open };
  });

  const n = bags.length;
  const df = new Map<string, number>();
  for (const b of bags) {
    const keys = new Set(b.bag.keys());
    if (b.project) keys.add(b.project);
    for (const k of keys) df.set(k, (df.get(k) ?? 0) + 1);
  }
  const idf = (k: string) => Math.log(1 + n / (df.get(k) ?? 1));

  const scores = new Map<string, Candidate>();
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const A = bags[i]!;
      const B = bags[j]!;
      let score = 0;
      const shared: string[] = [];
      for (const [k, sa] of A.bag) {
        const sb = B.bag.get(k);
        if (sb === undefined) continue;
        score += Math.min(sa, sb) * idf(k);
        shared.push(k);
      }
      if (A.project && A.project === B.project) {
        score += PROJECT_WEIGHT * idf(A.project);
        if (!shared.includes(A.project)) shared.push(A.project);
      }
      if (score <= 0) continue;
      const [a, b] = [A.id, B.id].sort();
      scores.set(`${a}|${b}`, { a: a!, b: b!, score: Math.round(score * 1000) / 1000, shared: shared.sort() });
    }
  }

  // 대화마다 상위 K개 이웃만 남기고 합친다.
  const keep = new Set<string>();
  const all = [...scores.values()];
  for (const b of bags) {
    all
      .filter((c) => (c.a === b.id || c.b === b.id) && c.score >= opts.minScore)
      .sort((x, y) => y.score - x.score || `${x.a}|${x.b}`.localeCompare(`${y.a}|${y.b}`))
      .slice(0, opts.topK)
      .forEach((c) => keep.add(`${c.a}|${c.b}`));
  }

  // 할 일·질문이 남은 대화: 같은 프로젝트에서 시간상 바로 뒤의 대화들과 비교한다.
  if (order && (opts.followUps ?? 0) > 0) {
    const at = (id: string) => order.get(id) ?? Number.MAX_SAFE_INTEGER;
    for (const A of bags) {
      if (!A.open || !A.project) continue;
      bags
        .filter((B) => B.project === A.project && at(B.id) > at(A.id))
        .sort((x, y) => at(x.id) - at(y.id) || x.id.localeCompare(y.id))
        .slice(0, opts.followUps)
        .forEach((B) => {
          const [a, b] = [A.id, B.id].sort();
          if (scores.has(`${a}|${b}`)) keep.add(`${a}|${b}`);
        });
    }
  }
  return [...keep]
    .map((k) => scores.get(k)!)
    .sort((x, y) => y.score - x.score || `${x.a}|${x.b}`.localeCompare(`${y.a}|${y.b}`));
}
