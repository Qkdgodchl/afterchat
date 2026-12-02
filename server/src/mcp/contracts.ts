/**
 * MCP 도구 입출력 계약.
 * 사람이 읽는 설명은 docs/tools.md. 둘은 항상 같이 고친다.
 */
import { z } from "zod";

// ───────────── 공통 타입 ─────────────

export const RelationTypeSchema = z.enum([
  "CONTINUES",
  "SUPERSEDES",
  "CONTRADICTS",
  "RESOLVES",
  "REFINES",
  "SAME_PROJECT",
]);
export type RelationType = z.infer<typeof RelationTypeSchema>;

export const ClaimTypeSchema = z.enum(["DECISION", "IDEA", "TODO", "QUESTION", "FACT"]);
export type ClaimType = z.infer<typeof ClaimTypeSchema>;

export const ClaimStatusSchema = z.enum(["ACTIVE", "SUPERSEDED", "RESOLVED"]);

export const ConversationRefSchema = z.object({
  id: z.string(),
  title: z.string().nullable(),
  startedAt: z.string().nullable().describe("ISO 8601"),
  source: z.string(),
});

/** 원문 근거. 메시지 안의 인용문. */
export const EvidenceSchema = z.object({
  conversationId: z.string(),
  messageSeq: z.number().int(),
  role: z.string(),
  quote: z.string(),
});

export const ClaimRefSchema = z.object({
  id: z.string(),
  type: ClaimTypeSchema,
  statement: z.string(),
  status: ClaimStatusSchema,
  conversation: ConversationRefSchema,
  evidence: z.array(EvidenceSchema),
});

export const RelationRefSchema = z.object({
  id: z.string(),
  type: RelationTypeSchema,
  from: ConversationRefSchema,
  to: ConversationRefSchema,
  fromClaim: z.string().nullable().describe("주장 단위 관계일 때 이전 주장"),
  toClaim: z.string().nullable(),
  rationale: z.string(),
  confidence: z.number(),
  evidence: z.array(EvidenceSchema),
});

const MessageInputSchema = z.object({
  role: z.enum(["user", "assistant"]),
  content: z.string().min(1),
  sentAt: z.string().optional().describe("ISO 8601. 모르면 생략"),
});

// ───────────── 수집 ─────────────

export const CaptureConversationInput = z.object({
  messages: z.array(MessageInputSchema).min(1).describe("보관할 대화. 역할과 내용을 원문 그대로"),
  title: z.string().optional(),
  externalId: z.string().optional().describe("원래 서비스의 세션 id. 모르면 생략"),
  analyze: z.boolean().default(true).describe("보관 후 바로 분석 작업을 예약할지"),
});
export const CaptureConversationOutput = z.object({
  conversationId: z.string(),
  duplicate: z.boolean().describe("같은 대화가 이미 보관돼 있으면 true"),
  stored: z.boolean().describe("연결의 자동 보관이 꺼져 있으면 false"),
  jobId: z.string().nullable(),
});

// ───────────── 분석 ─────────────

export const AnalyzeConversationsInput = z.object({
  conversationIds: z.array(z.string()).optional().describe("생략하면 아직 분석하지 않은 대화 전체"),
});
export const AnalyzeConversationsOutput = z.object({
  jobId: z.string(),
  queuedConversations: z.number().int(),
  alreadyAnalyzed: z.number().int(),
});

export const GetAnalysisStatusInput = z.object({
  jobId: z.string().optional().describe("생략하면 작업 공간 전체 진행 상황"),
});
export const GetAnalysisStatusOutput = z.object({
  status: z.enum(["QUEUED", "RUNNING", "DONE", "FAILED"]),
  conversations: z.object({
    total: z.number().int(),
    analyzed: z.number().int(),
    failed: z.number().int(),
  }),
  summary: z
    .object({
      flows: z.number().int(),
      relations: z.record(RelationTypeSchema, z.number().int()),
      claims: z.record(ClaimTypeSchema, z.number().int()),
      openQuestions: z.number().int(),
    })
    .nullable(),
});

// ───────────── 관계 ─────────────

export const GetConversationMapInput = z.object({
  flowId: z.string().optional().describe("생략하면 흐름 목록과 흐름 간 요약"),
  relationTypes: z.array(RelationTypeSchema).optional(),
});
export const FlowSummarySchema = z.object({
  id: z.string(),
  title: z.string(),
  summary: z.string().nullable(),
  conversationCount: z.number().int(),
  firstAt: z.string().nullable(),
  lastAt: z.string().nullable(),
});
export const GetConversationMapOutput = z.object({
  flows: z.array(FlowSummarySchema),
  conversations: z.array(ConversationRefSchema.extend({ flowId: z.string().nullable() })),
  relations: z.array(RelationRefSchema),
  unlinkedConversations: z.number().int().describe("어떤 관계에도 속하지 않은 대화 수"),
});

export const TraceTopicInput = z.object({
  topic: z.string().min(1).describe("예: 가격 정책"),
});
export const TraceTopicOutput = z.object({
  topic: z.string(),
  current: ClaimRefSchema.nullable().describe("지금 유효한 결정 또는 상태"),
  timeline: z.array(
    z.object({
      at: z.string().nullable(),
      claim: ClaimRefSchema,
      change: RelationTypeSchema.nullable().describe("이전 항목과의 관계"),
      reason: z.string().nullable(),
    }),
  ),
});

export const FindRelatedInput = z.object({
  text: z.string().min(1).describe("지금 대화 내용 또는 주제"),
  limit: z.number().int().min(1).max(20).default(5),
});
export const FindRelatedOutput = z.object({
  related: z.array(
    z.object({
      conversation: ConversationRefSchema,
      why: z.string(),
      claims: z.array(ClaimRefSchema),
    }),
  ),
  conflicts: z
    .array(
      z.object({
        claim: ClaimRefSchema,
        explanation: z.string().describe("지금 내용과 어떻게 어긋나는지"),
      }),
    )
    .describe("지금 내용이 과거 유효한 결정과 어긋날 때"),
});

// ───────────── 활용 ─────────────

export const AskWikiInput = z.object({
  question: z.string().min(1),
});
export const AskWikiOutput = z.object({
  answer: z.string().describe("근거 인용 표시 [1], [2]를 포함한 답변"),
  citations: z.array(EvidenceSchema.extend({ index: z.number().int() })),
  confident: z.boolean().describe("보관된 대화에 근거가 충분하지 않으면 false"),
});

export const ListOpenThreadsInput = z.object({
  types: z.array(z.enum(["TODO", "QUESTION"])).optional(),
  flowId: z.string().optional(),
});
export const ListOpenThreadsOutput = z.object({
  open: z.array(ClaimRefSchema),
  recentlyResolved: z.array(
    z.object({ claim: ClaimRefSchema, resolvedBy: ClaimRefSchema }),
  ),
});

// ───────────── 위키 ─────────────

export const ProposalKindSchema = z.enum([
  "CREATE_PAGE",
  "UPDATE_PAGE",
  "MERGE_PAGES",
  "RESOLVE_CONTRADICTION",
]);

export const ListProposalsInput = z.object({
  status: z.enum(["PENDING", "ACCEPTED", "REJECTED", "STALE"]).default("PENDING"),
  limit: z.number().int().min(1).max(50).default(10),
});
export const ProposalSchema = z.object({
  id: z.string(),
  kind: ProposalKindSchema,
  status: z.enum(["PENDING", "ACCEPTED", "REJECTED", "STALE"]),
  title: z.string(),
  rationale: z.string(),
  draft: z.object({ title: z.string(), summary: z.string(), content: z.string() }),
  targetPageId: z.string().nullable(),
  evidence: z.array(EvidenceSchema),
});
export const ListProposalsOutput = z.object({ proposals: z.array(ProposalSchema) });

export const DecideProposalInput = z.object({
  proposalId: z.string(),
  decision: z.enum(["accept", "reject"]),
  edits: z
    .object({ title: z.string().optional(), content: z.string().optional() })
    .optional()
    .describe("수정 후 수락할 때만"),
});
export const DecideProposalOutput = z.object({
  proposalId: z.string(),
  status: z.enum(["ACCEPTED", "REJECTED", "STALE"]),
  pageId: z.string().nullable(),
  pageVersion: z.number().int().nullable(),
});

export const GetPageInput = z.object({
  pageId: z.string().optional(),
  title: z.string().optional().describe("pageId 대신 제목으로 찾기"),
});
export const GetPageOutput = z.object({
  id: z.string(),
  title: z.string(),
  version: z.number().int(),
  summary: z.string(),
  content: z.string(),
  flowId: z.string().nullable(),
  citations: z.array(z.object({ anchor: z.string(), claim: ClaimRefSchema })),
});

// ───────────── 관리 ─────────────

export const ForgetConversationInput = z.object({
  conversationId: z.string(),
});
export const ForgetConversationOutput = z.object({
  deleted: z.boolean(),
  removedClaims: z.number().int(),
  removedRelations: z.number().int(),
  affectedPages: z.array(z.string()).describe("근거를 잃어 다시 확인이 필요한 문서 id"),
});

// ───────────── 도구 목록 ─────────────

export const TOOL_CONTRACTS = {
  capture_conversation: { input: CaptureConversationInput, output: CaptureConversationOutput },
  analyze_conversations: { input: AnalyzeConversationsInput, output: AnalyzeConversationsOutput },
  get_analysis_status: { input: GetAnalysisStatusInput, output: GetAnalysisStatusOutput },
  get_conversation_map: { input: GetConversationMapInput, output: GetConversationMapOutput },
  trace_topic: { input: TraceTopicInput, output: TraceTopicOutput },
  find_related: { input: FindRelatedInput, output: FindRelatedOutput },
  ask_wiki: { input: AskWikiInput, output: AskWikiOutput },
  list_open_threads: { input: ListOpenThreadsInput, output: ListOpenThreadsOutput },
  list_proposals: { input: ListProposalsInput, output: ListProposalsOutput },
  decide_proposal: { input: DecideProposalInput, output: DecideProposalOutput },
  get_page: { input: GetPageInput, output: GetPageOutput },
  forget_conversation: { input: ForgetConversationInput, output: ForgetConversationOutput },
} as const;

export type ToolName = keyof typeof TOOL_CONTRACTS;
