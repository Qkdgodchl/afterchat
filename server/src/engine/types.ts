/**
 * 관계 엔진의 입출력. DB와 무관한 순수 객체다.
 * 즉석 분석(붙여 넣기)과 보관함 분석이 같은 엔진을 쓰고, 저장은 바깥 층이 맡는다.
 */
import type { ClaimType, RelationType } from "../mcp/contracts.js";

export type { ClaimType, RelationType };

export interface EngineMessage {
  seq: number;
  role: "USER" | "ASSISTANT" | "MEMBER" | "SYSTEM";
  authorAlias?: string;
  content: string;
}

export interface EngineConversation {
  id: string;
  title?: string;
  startedAt?: Date;
  messages: EngineMessage[];
}

export interface Evidence {
  conversationId: string;
  messageSeq: number;
  quote: string;
}

export interface ConceptMention {
  label: string;
  /** 비교용 이름 (정규화 + 같은 뜻 묶기 결과) */
  key: string;
  type: string;
  parent: string | null;
  salience: number;
}

export interface Claim {
  /** `${conversationId}#${순번}` */
  id: string;
  conversationId: string;
  type: ClaimType;
  statement: string;
  subject: string;
  evidence: Evidence;
}

export interface Extraction {
  conversationId: string;
  summary: string;
  project: string | null;
  concepts: ConceptMention[];
  claims: Claim[];
  /** 인용문이 원문에 없어 버린 주장 수 */
  droppedClaims: number;
}

export interface Candidate {
  a: string;
  b: string;
  score: number;
  shared: string[];
}

/**
 * 두 대화 사이 관계와 별개로, A의 기록 하나가 B에서 어떻게 됐는지.
 *   CHANGED  A의 결정을 B가 바꿈 → SUPERSEDED
 *   ANSWERED A의 질문에 B가 답을 정함 → RESOLVED
 *   DONE     A의 할 일을 B에서 끝냈거나 필요 없어짐 → RESOLVED
 *   REPEATED A의 질문·할 일이 B에서도 열린 채 다시 나옴 → 이전 것은 SUPERSEDED (최신 것 하나만 열린 항목으로 남김)
 */
export interface ClaimUpdate {
  kind: "CHANGED" | "ANSWERED" | "DONE" | "REPEATED";
  fromClaim: string;
  toClaim: string | null;
  confidence: number;
}

export interface Relation {
  /** 이전 대화 */
  from: string;
  /** 이후 대화 */
  to: string;
  type: RelationType;
  fromClaim: string | null;
  toClaim: string | null;
  rationale: string;
  confidence: number;
  evidence: Evidence[];
  /** 기록 단위 변화. 관계 유형이 CONTINUES여도 그 안에서 질문이 풀리거나 할 일이 끝날 수 있다 */
  claimUpdates?: ClaimUpdate[];
}

export interface Flow {
  id: string;
  title: string;
  summary: string | null;
  conversationIds: string[];
}

export type ClaimStatus = "ACTIVE" | "SUPERSEDED" | "RESOLVED";

export interface EngineResult {
  extractions: Extraction[];
  candidates: Candidate[];
  relations: Relation[];
  flows: Flow[];
  claimStatus: Record<string, { status: ClaimStatus; by: string | null }>;
  stats: { llmCalls: number; cachedCalls: number; inputTokens: number; outputTokens: number };
}
