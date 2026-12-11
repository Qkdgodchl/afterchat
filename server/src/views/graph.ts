import type { z } from "zod";
import type { ClaimRefSchema, ConversationRefSchema, EvidenceSchema, RelationRefSchema } from "../mcp/contracts.js";
import { normalizeLabel, speakerOf } from "../engine/text.js";
import type { Claim, EngineConversation, EngineResult, Evidence, Extraction, Flow, Relation } from "../engine/types.js";

export type ConversationRef = z.infer<typeof ConversationRefSchema>;
export type ClaimRef = z.infer<typeof ClaimRefSchema>;
export type RelationRef = z.infer<typeof RelationRefSchema>;
export type EvidenceRef = z.infer<typeof EvidenceSchema>;

export interface GraphConversation extends EngineConversation {
  source: string;
}

/** 도구가 읽는 분석 결과. 즉석 분석은 메모리에서, 보관함은 DB에서 만든다. */
export interface Graph {
  conversations: GraphConversation[];
  extractions: Extraction[];
  relations: Relation[];
  flows: Flow[];
  claimStatus: EngineResult["claimStatus"];
}

/** 자주 쓰는 조회표를 한 번에 만든다. */
export class GraphIndex {
  readonly conv = new Map<string, GraphConversation>();
  readonly claim = new Map<string, Claim>();
  readonly extraction = new Map<string, Extraction>();
  readonly flowOf = new Map<string, string>();
  readonly order = new Map<string, number>();

  constructor(readonly g: Graph) {
    const sorted = [...g.conversations].sort(
      (a, b) => (a.startedAt?.getTime() ?? 0) - (b.startedAt?.getTime() ?? 0) || a.id.localeCompare(b.id),
    );
    sorted.forEach((c, i) => {
      this.conv.set(c.id, c);
      this.order.set(c.id, i);
    });
    for (const e of g.extractions) {
      this.extraction.set(e.conversationId, e);
      for (const c of e.claims) this.claim.set(c.id, c);
    }
    for (const f of g.flows) for (const id of f.conversationIds) this.flowOf.set(id, f.id);
  }

  status(claimId: string) {
    return this.g.claimStatus[claimId]?.status ?? "ACTIVE";
  }

  convRef(id: string): ConversationRef {
    const c = this.conv.get(id);
    return {
      id,
      title: c?.title ?? null,
      startedAt: c?.startedAt ? c.startedAt.toISOString() : null,
      source: c?.source ?? "UNKNOWN",
    };
  }

  evidenceRef(ev: Evidence): EvidenceRef {
    const m = this.conv.get(ev.conversationId)?.messages.find((x) => x.seq === ev.messageSeq);
    return { conversationId: ev.conversationId, messageSeq: ev.messageSeq, role: m ? speakerOf(m) : "?", quote: ev.quote };
  }

  claimRef(id: string): ClaimRef | null {
    const c = this.claim.get(id);
    if (!c) return null;
    return {
      id: c.id,
      type: c.type,
      statement: c.statement,
      status: this.status(c.id),
      conversation: this.convRef(c.conversationId),
      evidence: [this.evidenceRef(c.evidence)],
    };
  }

  relationRef(r: Relation): RelationRef {
    return {
      id: `${r.from}>${r.to}`,
      type: r.type,
      from: this.convRef(r.from),
      to: this.convRef(r.to),
      fromClaim: r.fromClaim ? (this.claim.get(r.fromClaim)?.statement ?? null) : null,
      toClaim: r.toClaim ? (this.claim.get(r.toClaim)?.statement ?? null) : null,
      rationale: r.rationale,
      confidence: r.confidence,
      evidence: r.evidence.map((e) => this.evidenceRef(e)),
    };
  }

  /** 시간순 비교 */
  byTime = (a: string, b: string) => (this.order.get(a) ?? 0) - (this.order.get(b) ?? 0);
}

// ───────────── 글자 단위 유사도 (LLM 없이 찾기) ─────────────

export function bigrams(text: string): Set<string> {
  const s = normalizeLabel(text);
  const out = new Set<string>();
  if (s.length === 1) out.add(s);
  for (let i = 0; i < s.length - 1; i++) out.add(s.slice(i, i + 2));
  return out;
}

/**
 * 질문의 낱말 중 몇 %가 target에 나오는지 (0~1). 낱말 하나는 글자쌍 절반 이상이 있으면 나온 것으로 본다.
 * "가격 정책"처럼 기록에는 없는 일반어(정책)가 섞인 짧은 주제어를 글자쌍 전체로 재면 점수가 너무 낮아진다.
 */
export function wordCoverage(query: string, target: Set<string>, known?: Set<string>): number {
  let words = query
    .split(/[\s,.?!·/]+/)
    .map((w) => stripParticle(normalizeLabel(w)))
    .filter((w) => w.length >= 2);
  // 보관함 어디에도 안 나오는 낱말(예: "정책", "심을")은 빼고 잰다. 하나도 안 남으면 0.
  if (known) {
    words = words.filter((w) => coverage(bigrams(w), known) >= 0.5);
    if (words.length === 0) return 0;
  }
  if (words.length === 0) return coverage(bigrams(query), target);
  return words.filter((w) => coverage(bigrams(w), target) >= 0.5).length / words.length;
}

const PARTICLES = ["에서", "으로", "에게", "까지", "부터", "처럼", "이랑", "에", "을", "를", "이", "가", "은", "는", "의", "로", "와", "과", "도", "랑"];
/** 낱말 끝의 흔한 조사를 뗀다 ("텃밭에" → "텃밭"). 남는 말이 두 글자 이상일 때만. */
export function stripParticle(word: string): string {
  for (const p of PARTICLES) if (word.endsWith(p) && word.length - p.length >= 2) return word.slice(0, -p.length);
  return word;
}

/** query의 글자쌍 중 몇 %가 target에 있는지 (0~1) */
export function coverage(query: Set<string>, target: Set<string>): number {
  if (query.size === 0) return 0;
  let hit = 0;
  for (const q of query) if (target.has(q)) hit++;
  return hit / query.size;
}

export function jaccard(a: Set<string>, b: Set<string>): number {
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  const union = a.size + b.size - inter;
  return union === 0 ? 0 : inter / union;
}

/**
 * 주제어("송년회", "독서 앱")에 가장 맞는 흐름 id. 흐름 제목·요약과 낱말이 절반 이상 겹치는 흐름 중 가장 잘 맞는 것.
 * 맞는 흐름이 없으면 undefined (전체를 본다).
 */
export function flowByTopic(ix: GraphIndex, topic: string | undefined): string | undefined {
  const t = topic?.trim();
  if (!t) return undefined;
  const scored = ix.g.flows
    .map((f) => ({
      id: f.id,
      score: Math.max(wordCoverage(t, bigrams(f.title)), wordCoverage(t, new Set([...bigrams(f.title), ...bigrams(f.summary ?? "")])) * 0.9),
    }))
    .filter((x) => x.score >= 0.5)
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  return scored[0]?.id;
}
