import { normalizeLabel } from "./text.js";
import type { Candidate, Extraction } from "./types.js";

export interface CandidateOptions {
  /** 대화마다 남기는 이웃 수 */
  topK: number;
  /** 이 점수 미만은 버린다 */
  minScore: number;
}

export const DEFAULT_CANDIDATE_OPTIONS: CandidateOptions = { topK: 5, minScore: 0.3 };

/**
 * 관계를 판정할 대화 쌍을 고른다. LLM 없이 결정적으로 계산한다.
 * 점수 = 공유 개념마다 min(비중) × 희소도(idf), 같은 프로젝트 이름이면 가중치를 더한다.
 */
export function selectCandidates(
  extractions: Extraction[],
  canon: Map<string, string>,
  opts: CandidateOptions = DEFAULT_CANDIDATE_OPTIONS,
  projects: Map<string, string> = new Map(),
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
    return { id: e.conversationId, bag, project };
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
  return [...keep]
    .map((k) => scores.get(k)!)
    .sort((x, y) => y.score - x.score || `${x.a}|${x.b}`.localeCompare(`${y.a}|${y.b}`));
}
