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
  mapText: z
    .string()
    .describe("관계도를 글자로 그린 것 (흐름별 대화 수·관계 수·지금 결정·안 풀린 것, flowId가 있으면 그 흐름의 대화와 앞 대화와의 관계). 답에 코드 블록으로 그대로 옮긴다"),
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
  timelineText: z
    .string()
    .nullable()
    .describe("결정이 바뀐 순서를 글자로 그린 것 (날짜, 기록, 바뀐 자리의 '↓ 결정 바뀜', 지금 결정의 '← 지금'). 답에 코드 블록으로 그대로 옮긴다"),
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

// ───────────── 즉석 분석 (저장하지 않음) ─────────────

/** 한 번에 받는 붙여 넣기 크기. 요청 한 번 안에 분석을 끝내기 위한 상한. */
export const PASTE_LIMITS = {
  /** 받는 원문 길이. 이보다 길면 거절한다 */
  maxInputChars: 200_000,
  /** 분석하는 본문 길이. 카카오톡 대화가 이보다 길면 최근 부분만 분석한다 */
  maxChars: 40_000,
  maxConversations: 12,
} as const;

export const AnalyzePastedChatsInput = z.object({
  // 필수·길이 제한을 스키마에 두면 빌더가 서버에 오기 전에 검증 오류를 그대로 보여 준다.
  // 비었거나 너무 길면 서버가 안내 문구를 돌려준다.
  text: z
    .string()
    .optional()
    .describe(
      "분석할 대화 원문. 카카오톡 대화 내보내기(txt·csv), ChatGPT·Claude 내보내기 JSON, " +
        "또는 '나:'/'AI:'로 시작하는 줄로 적은 대화. 대화가 여럿이면 '---' 줄로 나눈다. " +
        "예시 단톡방은 sample:club-trip(사진동아리 겨울 출사) 또는 sample:team-chat(캡스톤 팀플). " +
        "첨부한 대화가 길면 질문과 관련된 날짜 구간만 골라 1만 자 안팎으로 넣는다",
    ),
  selfName: z.string().optional().describe("카카오톡 대화에서 본인 이름. 주면 '나'로 표시"),
  question: z
    .string()
    .optional()
    .describe("붙여 넣은 대화에 대해 사용자가 물은 것 (예: '회비 얼마로 하기로 했지?'). 주면 answer에 근거와 함께 답한다. 전체 정리만 원하면 생략"),
  since: z
    .string()
    .optional()
    .describe("'11/20 이후 뭐 바뀌었어?', '나 일주일 못 봤는데'처럼 놓친 사이를 물을 때 그 날짜 (예: 11/20). 주면 catchUp에 그 날짜 이후 달라진 것만 모은다"),
  days: z.number().int().optional().describe("since 대신 '최근 N일' (예: 일주일 → 7). 주면 catchUp을 만든다"),
  byPerson: z
    .boolean()
    .optional()
    .describe("'누가 뭐 하기로 했어?', '아직 안 한 사람 있어?'처럼 사람별 맡은 일을 물을 때 true. commitments에 사람별 약속 장부를 넣는다"),
});
export const ScheduleItemSchema = z.object({
  date: z.string().describe("한국 날짜 YYYY-MM-DD"),
  until: z.string().nullable().describe("기간이면 끝 날짜"),
  when: z.string().describe("사람이 읽는 표시. 예: 12/19(토) 저녁 7시"),
  claim: ClaimRefSchema,
  flow: z.string().nullable().describe("흐름 제목"),
  overdue: z.boolean().describe("기준 날짜보다 앞선 할 일인데 끝났다는 기록이 없다"),
});
export const ScheduleSchema = z.object({
  asOf: z.string().nullable().describe("기준 날짜: 대화의 마지막 날짜 (오늘 날짜가 아니다)"),
  upcoming: z.array(ScheduleItemSchema).describe("기준 날짜 이후의 약속·마감, 날짜순"),
  past: z.array(ScheduleItemSchema).describe("기준 날짜보다 앞선 것, 날짜순"),
});

export const ListScheduleInput = z.object({
  flowId: z.string().optional().describe("흐름 하나만 볼 때 (get_conversation_map의 흐름 id)"),
});
export const ListScheduleOutput = ScheduleSchema;

export const CatchUpSchema = z.object({
  since: z.string().nullable().describe("이 날짜(포함) 이후의 대화만 본다. YYYY-MM-DD"),
  asOf: z.string().nullable().describe("기준 날짜: 대화의 마지막 날짜 (오늘 날짜가 아니다)"),
  conversationCount: z.number().int().describe("기간 안의 대화 수"),
  changed: z
    .array(z.object({ before: ClaimRefSchema.nullable(), now: ClaimRefSchema, flow: z.string().nullable() }))
    .describe("기간 안에 바뀐 결정: 전(그 날짜 전에 알던 결정) → 지금"),
  decided: z.array(ClaimRefSchema).describe("기간 안에 새로 정한 것"),
  resolved: z.array(z.object({ claim: ClaimRefSchema, resolvedBy: ClaimRefSchema })).describe("기간 안에 풀린 질문·끝난 할 일"),
  opened: z.array(ClaimRefSchema).describe("기간 안에 새로 생긴, 아직 열린 질문과 할 일"),
  conflicts: z.array(z.object({ a: ClaimRefSchema, b: ClaimRefSchema, explanation: z.string() })),
  upcoming: z.array(ScheduleItemSchema).describe("다가오는 일정 (최대 5개)"),
  catchUpText: z.string().describe("답에 그대로 옮기는 글자 정리 (코드 블록). 같은 분석이면 글자 하나까지 같다"),
});

export const CatchUpInput = z.object({
  since: z
    .string()
    .optional()
    .describe("이 날짜부터 달라진 것 (예: 2026-11-20, 11/20, 11월 20일). 연도가 없으면 대화의 마지막 날짜 기준으로 정한다"),
  days: z.number().int().optional().describe("since 대신 '최근 N일'. 둘 다 없으면 마지막 대화 날짜까지 최근 7일"),
  topic: z.string().optional().describe("주제 하나만 볼 때 그 낱말 (예: 송년회, 독서 앱). 맞는 흐름이 없으면 전체를 본다"),
  flowId: z.string().optional().describe("흐름 하나만 볼 때 (get_conversation_map의 흐름 id)"),
});
export const CatchUpOutput = CatchUpSchema;

export const CommitmentItemSchema = z.object({
  task: z.string().describe("맡은 사람 이름을 뗀 할 일"),
  state: z.enum(["OPEN", "OVERDUE", "DONE"]).describe("OPEN 남음, OVERDUE 기한 지남(끝났다는 기록 없음), DONE 끝남"),
  saidAt: z.string().nullable().describe("처음 나온 대화 날짜 (월/일)"),
  due: z.string().nullable().describe("문장에 나온 기한"),
  doneBy: ClaimRefSchema.nullable().describe("끝났다는 기록"),
  doneAt: z.string().nullable(),
  flow: z.string().nullable(),
  claim: ClaimRefSchema,
});
export const LedgerSchema = z.object({
  asOf: z.string().nullable().describe("기준 날짜: 대화의 마지막 날짜"),
  people: z.array(
    z.object({
      person: z.string(),
      open: z.number().int().describe("남은 일 (기한 지남 포함)"),
      overdue: z.number().int(),
      done: z.number().int(),
      items: z.array(CommitmentItemSchema),
    }),
  ),
  ledgerText: z.string().describe("답에 그대로 옮기는 사람별 약속 장부 (코드 블록). 같은 분석이면 글자 하나까지 같다"),
});
export const ListCommitmentsInput = z.object({
  person: z.string().optional().describe("한 사람만 볼 때 (예: 지호, 나)"),
  topic: z.string().optional().describe("주제 하나만 볼 때 그 낱말 (예: 송년회, 독서 앱). 맞는 흐름이 없으면 전체를 본다"),
  flowId: z.string().optional().describe("흐름 하나만 볼 때 (get_conversation_map의 흐름 id)"),
});
export const ListCommitmentsOutput = LedgerSchema;

export const AnalyzePastedChatsOutput = z.object({
  answer: z
    .object({
      question: z.string(),
      answer: z.string().describe("근거 번호 [1], [2]를 붙인 답. 바뀐 결정과 아직 안 정해진 것도 함께 말한다"),
      confident: z.boolean().describe("붙여 넣은 대화에 근거가 충분하지 않으면 false"),
      citations: z.array(EvidenceSchema.extend({ index: z.number().int(), conversation: z.string() })),
    })
    .nullable()
    .describe("question을 줬을 때만"),
  stored: z.literal(false).describe("붙여 넣은 원문은 보관함에 저장하지 않는다. 분석 결과는 30일 동안 캐시에 남는다"),
  conversations: z.array(
    ConversationRefSchema.extend({
      messageCount: z.number().int(),
      participants: z.array(z.string()).describe("대화에 나온 이름"),
    }),
  ),
  flows: z.array(
    z.object({
      title: z.string(),
      summary: z.string().nullable(),
      conversationIds: z.array(z.string()),
    }),
  ),
  relations: z.array(RelationRefSchema),
  decisions: z.array(
    z.object({
      current: ClaimRefSchema,
      history: z.array(ClaimRefSchema).describe("이 결정으로 대체된 이전 결정, 오래된 순"),
    }),
  ),
  conflicts: z.array(
    z.object({ a: ClaimRefSchema, b: ClaimRefSchema, explanation: z.string() }),
  ),
  open: z.array(ClaimRefSchema).describe("아직 열린 질문과 할 일"),
  resolved: z.array(z.object({ claim: ClaimRefSchema, resolvedBy: ClaimRefSchema })),
  notes: z.array(z.string()).describe("잘린 대화, 읽지 못한 줄 같은 안내"),
  catchUp: z
    .object({
      since: z.string().nullable(),
      asOf: z.string().nullable(),
      conversationCount: z.number().int(),
      counts: z.object({ changed: z.number().int(), decided: z.number().int(), resolved: z.number().int(), opened: z.number().int() }),
      catchUpText: z.string().describe("답에 그대로 옮기는 글자 정리 (코드 블록)"),
    })
    .nullable()
    .describe("since나 days를 줬을 때만: 그 날짜 이후 바뀐 결정(전 → 지금), 새로 정한 것, 풀린 것, 새 질문·할 일"),
  commitments: z
    .object({
      asOf: z.string().nullable(),
      people: z.array(z.object({ person: z.string(), open: z.number().int(), overdue: z.number().int(), done: z.number().int() })),
      ledgerText: z.string().describe("답에 그대로 옮기는 사람별 약속 장부 (코드 블록)"),
    })
    .nullable()
    .describe("byPerson이 true일 때만: 사람별 맡은 일과 끝났는지"),
  schedule: ScheduleSchema.describe("대화에 나온 약속·마감·출발일을 날짜순으로 (결정·할 일 문장에서 읽은 날짜)"),
  notice: z
    .string()
    .nullable()
    .describe("단톡방에 그대로 올릴 공지 초안 (정해진 것, 확인이 필요한 것, 아직 안 정한 것, 맡은 일). 분석 결과로만 만들어 같은 입력이면 같은 글. 정리할 것이 없으면 null"),
  wikiDrafts: z
    .array(z.object({ title: z.string(), content: z.string().describe("마크다운") }))
    .describe("흐름마다 위키 문서 초안. 보관함에 쌓아 쓰면 이 초안이 승인 대기 제안으로 올라온다"),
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

/**
 * 도구가 보관함에 하는 일.
 *   read      : 읽기만 한다. 읽기 전용(데모) 보관함에서도 쓸 수 있다.
 *   write     : 보관함을 바꾼다. 읽기 전용 보관함에서는 거절한다.
 *   stateless : 보관함을 쓰지 않는다. 입력만으로 답한다.
 * 빌더(심사용) 에이전트에는 read와 stateless 도구만 붙인다.
 */
export type ToolAccess = "read" | "write" | "stateless";

export const TOOL_CONTRACTS = {
  capture_conversation: { access: "write", input: CaptureConversationInput, output: CaptureConversationOutput },
  analyze_conversations: { access: "write", input: AnalyzeConversationsInput, output: AnalyzeConversationsOutput },
  get_analysis_status: { access: "read", input: GetAnalysisStatusInput, output: GetAnalysisStatusOutput },
  analyze_pasted_chats: { access: "stateless", input: AnalyzePastedChatsInput, output: AnalyzePastedChatsOutput },
  get_conversation_map: { access: "read", input: GetConversationMapInput, output: GetConversationMapOutput },
  trace_topic: { access: "read", input: TraceTopicInput, output: TraceTopicOutput },
  find_related: { access: "read", input: FindRelatedInput, output: FindRelatedOutput },
  ask_wiki: { access: "read", input: AskWikiInput, output: AskWikiOutput },
  list_open_threads: { access: "read", input: ListOpenThreadsInput, output: ListOpenThreadsOutput },
  list_schedule: { access: "read", input: ListScheduleInput, output: ListScheduleOutput },
  catch_up: { access: "read", input: CatchUpInput, output: CatchUpOutput },
  list_commitments: { access: "read", input: ListCommitmentsInput, output: ListCommitmentsOutput },
  list_proposals: { access: "read", input: ListProposalsInput, output: ListProposalsOutput },
  decide_proposal: { access: "write", input: DecideProposalInput, output: DecideProposalOutput },
  get_page: { access: "read", input: GetPageInput, output: GetPageOutput },
  forget_conversation: { access: "write", input: ForgetConversationInput, output: ForgetConversationOutput },
} as const satisfies Record<string, { access: ToolAccess; input: z.ZodType; output: z.ZodType }>;

export type ToolName = keyof typeof TOOL_CONTRACTS;

/** 읽기 전용 보관함에서 쓰기 도구를 부르면 돌려주는 안내. 에이전트가 그대로 이용자에게 전한다. */
export const READ_ONLY_MESSAGE =
  "이 보관함은 시연용이라 읽기만 할 수 있습니다. 내 대화를 분석하려면 대화 원문을 붙여 넣어 주세요. " +
  "원문을 저장하지 않고 그 자리에서 관계를 찾아 드립니다.";

export function toolsFor(mode: "builder" | "full"): ToolName[] {
  return (Object.keys(TOOL_CONTRACTS) as ToolName[]).filter(
    (name) => mode === "full" || TOOL_CONTRACTS[name].access !== "write",
  );
}
