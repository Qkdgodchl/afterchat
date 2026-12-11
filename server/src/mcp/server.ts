import type { PrismaClient } from "@prisma/client";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { Router, type Request, type Response } from "express";
import type { z } from "zod";
import { ImportFormatError } from "../capture/normalize.js";
import type { EngineLlm } from "../engine/llm.js";
import { BudgetExceededError } from "../llm/budget.js";
import type { AnalysisRunner } from "../jobs/analysis.js";
import { LlmError } from "../llm/types.js";
import { loadGraph } from "../store/analysis.js";
import { analyzeConversations, captureConversation, forgetConversation } from "../tools/archive.js";
import { analyzePastedChats, PasteInputError } from "../tools/paste.js";
import { compactResult } from "./compact.js";
import { askWiki } from "../views/answer.js";
import { GraphIndex } from "../views/graph.js";
import { analysisSummary, conversationMap } from "../views/map.js";
import { findRelated } from "../views/related.js";
import { openThreads, resolved } from "../views/summary.js";
import { schedule } from "../views/schedule.js";
import { catchUp } from "../views/catchup.js";
import { commitments } from "../views/commitments.js";
import { traceTopic } from "../views/trace.js";
import { decideProposal, getPage, listProposals, WikiError } from "../wiki/store.js";
import type { Bundle } from "../offline/bundle.js";
import { bundleGetPage, bundleListProposals } from "../offline/wiki.js";
import { authenticate, tokenFrom, type Caller } from "./auth.js";
import * as C from "./contracts.js";

export interface McpDeps {
  /** DB 모드에서만 (개인 연결·개발). 번들 모드에는 없다. */
  db?: PrismaClient;
  llm: EngineLlm;
  runner?: AnalysisRunner;
  /**
   * 번들 모드: 서버 이미지 안의 미리 분석한 데모 보관함만 읽는다. 외부 DB·외부 모델을 쓰지 않고,
   * 모든 요청을 읽기 전용 데모 보관함으로 받는다 (빌더 호스팅·심사용).
   */
  bundle?: Bundle;
  /** 토큰 없는 요청을 읽기 전용 데모 보관함으로 받기 위한 토큰 */
  fallbackToken?: string;
}

/** 도구 설명. 에이전트가 이 글을 보고 도구를 고르므로 언제 쓰는지를 분명히 적는다. */
const DESCRIPTIONS = {
  analyze_pasted_chats:
    "사용자가 대화 원문(카카오톡 대화 내보내기, ChatGPT·Claude 대화, 또는 '나:'/'AI:'로 적은 대화)을 붙여 넣거나 파일로 첨부하거나 공개 원문 파일 주소(GitHub raw 등)를 주고, 정리를 요청하거나 그 대화에 대해 물을 때 쓴다 (예: '회비 얼마로 하기로 했지?'). " +
    "사용자의 질문은 question에 넣는다. 그러면 answer에 원문 근거와 함께 답하고, 그 결정이 나중에 바뀌었는지와 아직 안 정해진 것도 알려 준다. " +
    "대화들 사이의 관계(이어감, 결정 변경, 모순, 해결, 구체화, 같은 프로젝트), 지금 유효한 결정과 바뀐 이력, 아직 안 풀린 질문, 모순, 단톡방에 그대로 올릴 공지 초안(notice)을 돌려준다. 원문은 저장하지 않으며, 분석 결과(요약과 짧은 인용)는 같은 입력에 같은 답을 주기 위해 30일 동안 캐시에 남았다가 지워진다. " +
    "사용자가 붙여 넣은 텍스트를 text에 그대로 넣는다. 여러 대화는 '---' 줄로 나뉜다. 사용자가 원문 대신 주소를 줬으면 text에 그 주소 하나만 넣는다. 예시 단톡방은 text에 sample:club-trip(사진동아리 겨울 출사) 또는 sample:team-chat(캡스톤 팀플)을 넣는다.",
  get_analysis_status: "보관함 전체 현황(대화 수, 흐름 수, 관계 유형별 수, 기록 유형별 수, 열린 질문 수)을 볼 때 쓴다.",
  get_conversation_map:
    "보관함의 대화들이 어떤 흐름(프로젝트)으로 묶이고 서로 어떤 관계인지 관계도를 볼 때 쓴다. flowId를 주면 그 흐름 안만 본다.",
  trace_topic: "하나의 주제·결정(예: 가격 정책, 출시 플랫폼, 숙소)이 여러 대화에 걸쳐 어떻게 바뀌어 왔는지 시간순으로 볼 때 쓴다. 지금 유효한 결정(current)도 돌려준다.",
  find_related:
    "사용자가 지금 하려는 이야기나 새 계획과 이어지는 과거 대화를 찾을 때 쓴다. 새 계획·결정이 과거 결정과 충돌하는지 확인할 때도 쓴다. 충돌하는 과거 결정은 conflicts로 돌려준다.",
  ask_wiki: "보관된 대화 기록을 근거로 질문에 답할 때 쓴다 (예: '인앱결제 어떻게 하기로 했지?'). 답변의 [1], [2]는 원문 인용과 대응한다.",
  list_open_threads: "아직 결론이 나지 않은 질문과 할 일, 그리고 최근 다른 대화에서 해결된 항목을 볼 때 쓴다.",
  list_schedule:
    "대화에 나온 약속·마감·출발일 같은 날짜를 날짜순으로 볼 때 쓴다 ('다가오는 일정', '언제까지 뭐 해야 해?', '이번 달 약속'). " +
    "대화의 마지막 날짜(asOf)를 기준으로 다가오는 것(upcoming)과 지난 것(past)으로 나누고, 기한이 지났는데 끝났다는 기록이 없는 할 일은 overdue로 표시한다. 오늘 날짜를 기준으로 나누지 않는다.",
  catch_up:
    "어떤 날짜 이후에 달라진 것만 볼 때 쓴다 ('11/20 이후 뭐 바뀌었어?', '나 일주일 못 봤는데 뭐 달라졌어?', '지난주 이후 새로 정한 거'). " +
    "그 사이 바뀐 결정을 전(그 날짜 전에 알던 결정) → 지금으로, 새로 정한 것, 풀린 질문·끝난 할 일, 새로 생긴 질문·할 일, 서로 어긋나는 결정, 다가오는 일정을 근거와 함께 돌려준다. " +
    "catchUpText는 답에 그대로 옮기는 글자 정리다. 날짜를 말하지 않았으면 since 없이 부른다 (마지막 대화 날짜까지 최근 7일). 기준은 오늘이 아니라 대화의 마지막 날짜다.",
  list_commitments:
    "사람별로 누가 무엇을 맡았고 끝냈는지 볼 때 쓴다 ('누가 뭐 하기로 했어?', '아직 안 한 사람 있어?', '지호가 맡은 거', '내 할 일'). " +
    "사람마다 남은 일, 기한 지난 일, 끝난 일(끝났다는 기록과 날짜)을 돌려준다. ledgerText는 답에 그대로 옮기는 약속 장부다. AI와 나눈 대화의 할 일은 '나'로 묶는다.",
  capture_conversation:
    "사용자가 지금 나눈 대화를 보관함에 저장해 달라고 할 때만 쓴다. 역할(user/assistant)과 내용을 원문 그대로 넣는다. 저장된 대화는 사용자가 forget_conversation으로 지울 때까지 보관된다. " +
    "저장 뒤 관계 분석이 뒤에서 예약되며, 결과는 get_analysis_status로 확인한다.",
  analyze_conversations: "사용자가 보관된 대화의 분석을 요청할 때, 아직 분석하지 않은 대화를 분석하도록 예약한다. 분석은 뒤에서 돌고 jobId로 진행을 볼 수 있다.",
  list_proposals:
    "위키에 반영되기를 기다리는 제안(새 문서, 문서 갱신)을 볼 때 쓴다. 분석으로 흐름이 생기거나 바뀌면 제안이 올라오고, 사용자가 승인해야 문서가 된다. 초안 본문과 근거를 함께 돌려준다.",
  decide_proposal:
    "사용자가 위키 제안을 승인하거나 거절하겠다고 말할 때만 쓴다. 승인하면 문서가 만들어지거나 새 버전이 된다. 고쳐서 승인하려면 edits에 제목·본문을 넣는다.",
  get_page:
    "승인된 위키 문서를 볼 때 쓴다. 문서는 흐름(프로젝트) 하나를 정리한 것으로, 지금 유효한 결정과 바뀐 이력, 안 풀린 것, 해결된 것이 원문 인용 [n]과 함께 들어 있다. " +
    "title에 흐름 이름(get_conversation_map의 흐름 제목)이나 주제어를 넣는다. 사용자가 '정리된 문서', '위키', '요약본'을 원할 때 쓴다.",
  forget_conversation:
    "사용자가 특정 대화를 보관함에서 지워 달라고 할 때만 쓴다. 그 대화에서 나온 기록·관계·근거도 함께 지워지며 되돌릴 수 없다.",
} as const;

/** 번들 모드의 즉석 분석 도구 설명 (주소를 받지 않고, 결과를 남기지 않는다) */
const PASTE_DESCRIPTION_BUNDLE =
  "사용자가 대화 원문(카카오톡 대화 내보내기 txt·csv, ChatGPT·Claude 대화, 또는 '나:'/'AI:'로 적은 대화)을 붙여 넣거나 파일로 첨부하고, 정리를 요청하거나 그 대화에 대해 물을 때 쓴다 (예: '회비 얼마로 하기로 했지?'). " +
  "사용자의 질문은 question에 넣는다. 그러면 answer에 원문 근거와 함께 답하고, 그 결정이 나중에 바뀌었는지와 아직 안 정해진 것도 알려 준다. " +
  "대화들 사이의 관계(이어감, 결정 변경, 모순, 해결, 구체화, 같은 프로젝트), 지금 유효한 결정과 바뀐 이력, 아직 안 풀린 질문, 모순, 단톡방에 그대로 올릴 공지 초안(notice)을 돌려준다. " +
  "놓친 사이 달라진 것을 물으면 since(날짜)나 days를, 누가 뭘 맡았는지 물으면 byPerson: true를 함께 넣는다. " +
  "원문과 분석 결과는 저장하지 않는다. 사용자가 붙여 넣은 텍스트를 text에 그대로 넣는다. 여러 대화는 '---' 줄로 나뉜다. 예시 단톡방은 text에 sample:club-trip(사진동아리 겨울 출사) 또는 sample:team-chat(캡스톤 팀플)을 넣는다.";

/** 번들 모드에서 미리 분석하지 않은 대화를 규칙으로 분석했을 때 notes 맨 앞에 붙는다 (에이전트 지시문이 이 낱말을 본다). */
export const RULE_ANALYSIS_NOTE =
  "규칙 분석: 미리 분석해 둔 예시가 아니라서 서버 안의 규칙으로 결정·할 일로 보이는 줄을 골랐습니다. 원문과 함께 확인해 주세요.";

/** 번들 모드 서버 안내문 */
export const SERVER_INSTRUCTIONS_BUNDLE = [
  "Afterchat은 AI 대화와 카카오톡 대화에서 결정, 바뀐 결정, 안 풀린 질문, 대화 사이의 관계를 찾아 근거와 함께 보여 준다.",
  "데이터 처리:",
  "- 이 서버는 외부 모델 API를 부르지 않고 외부 데이터베이스를 쓰지 않는다. 밖으로 나가는 요청이 없다.",
  "- 데모 보관함(가상 인물의 예시 대화)과 예시 단톡방(sample:club-trip, sample:team-chat)은 미리 분석한 결과가 서버 이미지 안에 들어 있고 읽기만 한다.",
  "- 붙여 넣은 대화(analyze_pasted_chats): 서버 안의 규칙 분석기로 분석하고, 원문과 결과를 저장하지 않는다 (요청이 끝나면 메모리에서 사라진다). 카카오톡 참여자 실명은 분석하는 동안 참여자1, 참여자2처럼 가명으로 바꾸고 결과를 돌려줄 때만 되돌린다. 전화번호·계좌번호처럼 보이는 숫자는 분석 전에 가린다.",
  "- 미리 분석해 둔 입력이 아니면 결과 첫머리나 answer에 '규칙 분석' 표시가 붙는다. 이때 답 문장은 에이전트가 원문과 근거를 보고 쓴다.",
].join("\n");

/** 서버 안내문: 하는 일과 데이터 처리 방식. 도구 사용을 지시하지 않고 사실만 적는다. */
export const SERVER_INSTRUCTIONS = [
  "Afterchat은 AI 대화와 카카오톡 대화에서 결정, 바뀐 결정, 안 풀린 질문, 대화 사이의 관계를 찾아 근거와 함께 보여 주고, 사용자가 승인한 것만 위키 문서로 남긴다.",
  "데이터 처리:",
  "- 붙여 넣은 대화(analyze_pasted_chats): 원문은 저장하지 않는다. 카카오톡 참여자 실명은 참여자1, 참여자2처럼 가명으로 바꾼 뒤 분석하고, 결과를 돌려줄 때만 원래 이름으로 되돌린다 (이름 표는 저장하지 않는다). 전화번호·계좌번호처럼 보이는 숫자는 분석 전에 가린다. 분석 결과(가명 상태의 요약과 짧은 인용)는 같은 입력에 같은 답을 주기 위해 서버 DB 캐시에 30일 동안 남았다가 자동으로 지워진다.",
  "- 보관한 대화(capture_conversation): 사용자가 저장을 요청한 대화만 보관하며, 사용자가 forget_conversation으로 지울 때까지 남는다. 지우면 그 대화에서 나온 기록, 관계, 위키 근거도 함께 지워진다.",
  "- 저장 위치: PostgreSQL (Neon, 싱가포르 리전). 분석에는 Anthropic Claude API를 쓰며, 분석할 내용이 그 API로 전송된다.",
  "- 원문 주소(analyze_pasted_chats): 사용자가 원문 대신 주소를 주면 https의 raw.githubusercontent.com·gist.githubusercontent.com 공개 파일만 서버가 읽어 온다 (다른 주소·리디렉션·쿼리 거절, 1MB·10초 제한). 읽어 온 원문도 저장하지 않는다. 예시 단톡방(sample:club-trip, sample:team-chat)은 서버에 들어 있는 가상 대화다.",
  "- 데모 보관함은 가상 인물의 예시 대화이며 읽기 전용이다.",
].join("\n");

/** 분석이 끝나 그래프가 바뀌면 부른다. */
export function invalidateGraph(workspaceId: string): void {
  graphCache.delete(workspaceId);
}

/** 전체 응답: 구조화 결과까지 (스크립트·개인 연결에서 `x-afterchat-output: full`로 요청) */
function okFull(data: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(data) }], structuredContent: data as Record<string, unknown> };
}

/** 기본 응답: 에이전트가 잘리지 않게 받도록 중요한 항목부터 압축한 텍스트 */
function okCompact(tool: string, data: unknown) {
  return { content: [{ type: "text" as const, text: compactResult(tool, data) }] };
}

function fail(message: string) {
  return { content: [{ type: "text" as const, text: message }], isError: true };
}

/** 데모 보관함처럼 바뀌지 않는 보관함은 그래프를 메모리에 둔다. */
const graphCache = new Map<string, { ix: GraphIndex; at: number }>();
const bundleGraphs = new WeakMap<Bundle, GraphIndex>();
async function graphOf(deps: McpDeps, caller: Caller): Promise<GraphIndex> {
  if (deps.bundle) {
    let ix = bundleGraphs.get(deps.bundle);
    if (!ix) bundleGraphs.set(deps.bundle, (ix = new GraphIndex(deps.bundle.graph)));
    return ix;
  }
  const db = dbOf(deps);
  const hit = graphCache.get(caller.workspaceId);
  const ttl = caller.readOnly ? Infinity : 30_000;
  if (hit && Date.now() - hit.at < ttl) return hit.ix;
  const ix = new GraphIndex(await loadGraph(db, caller.workspaceId));
  graphCache.set(caller.workspaceId, { ix, at: Date.now() });
  return ix;
}

function dbOf(deps: McpDeps): PrismaClient {
  if (!deps.db) throw new Error("이 서버는 번들 모드라 데이터베이스가 없습니다.");
  return deps.db;
}
function runnerOf(deps: McpDeps): AnalysisRunner {
  if (!deps.runner) throw new Error("이 서버는 번들 모드라 분석 작업을 받지 않습니다.");
  return deps.runner;
}

/** 번들 모드에서 모든 요청을 받는 읽기 전용 데모 보관함 */
export const BUNDLE_CALLER: Caller = { connectionId: "bundle", userId: "bundle", workspaceId: "demo", readOnly: true, autoCapture: false };

export const SERVER_VERSION = "0.3.3";

/** 실패 문구. 심사위원·사용자에게 그대로 보이므로 무엇이 안 됐고 무엇은 계속 되는지를 적는다. */
export const FAIL_MESSAGES = {
  budget: "오늘 새로 분석할 수 있는 양을 다 썼습니다. 이미 분석한 대화와 데모 보관함 질문은 그대로 답하고, 새 대화 분석은 내일 다시 할 수 있습니다.",
  config: "지금은 새 대화를 분석할 수 없습니다 (서비스 설정 문제). 데모 보관함의 흐름·열린 질문·위키 문서는 그대로 볼 수 있습니다.",
  transient: "분석이 오래 걸리거나 연결이 잠시 불안정했습니다. 같은 요청을 한 번 더 보내 주세요. 이미 끝난 부분은 다시 계산하지 않아 더 빨리 끝납니다.",
  tooLong: "대화가 너무 길어 분석하지 못했습니다. 최근 부분만 잘라 다시 보내 주세요.",
  refusal: "이 내용은 분석할 수 없습니다.",
  unknown: "분석 중 오류가 났습니다. 잠시 뒤 다시 시도해 주세요.",
} as const;

export interface BuildOptions {
  /** true면 구조화 결과(outputSchema)까지 돌려준다. 기본은 압축 텍스트 */
  fullOutput?: boolean;
}

export function buildMcpServer(deps: McpDeps, caller: Caller, opts: BuildOptions = {}): McpServer {
  const server = new McpServer(
    { name: "afterchat", version: SERVER_VERSION },
    { instructions: deps.bundle ? SERVER_INSTRUCTIONS_BUNDLE : SERVER_INSTRUCTIONS },
  );

  function tool<I extends z.ZodObject, O extends z.ZodObject>(
    name: keyof typeof DESCRIPTIONS & C.ToolName,
    input: I,
    output: O,
    run: (args: z.infer<I>) => Promise<z.infer<O>>,
  ) {
    const write = C.TOOL_CONTRACTS[name].access === "write";
    // 읽기 전용 보관함(빌더·심사용 데모)에는 보관함을 바꾸는 도구를 아예 내놓지 않는다.
    if (write && caller.readOnly) return;
    server.registerTool(
      name,
      {
        description: deps.bundle && name === "analyze_pasted_chats" ? PASTE_DESCRIPTION_BUNDLE : DESCRIPTIONS[name],
        inputSchema: input,
        ...(opts.fullOutput ? { outputSchema: output } : {}),
        annotations: write ? { readOnlyHint: false, destructiveHint: name === "forget_conversation" } : { readOnlyHint: true },
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (async (args: any) => {
        if (write && caller.readOnly) return fail(C.READ_ONLY_MESSAGE);
        try {
          const data = await run(args);
          return opts.fullOutput ? okFull(data) : okCompact(name, data);
        } catch (error) {
          if (error instanceof BudgetExceededError) return fail(FAIL_MESSAGES.budget);
          if (error instanceof WikiError || error instanceof PasteInputError) return fail(error.message);
          if (error instanceof ImportFormatError) return fail(`대화를 읽지 못했습니다: ${error.message}`);
          if (error instanceof LlmError && error.reason === "refusal") return fail(FAIL_MESSAGES.refusal);
          console.error(`[${name}]`, error);
          if (error instanceof LlmError && error.reason === "config") return fail(FAIL_MESSAGES.config);
          if (error instanceof LlmError && error.reason === "too_long") return fail(FAIL_MESSAGES.tooLong);
          if (error instanceof LlmError && (error.retryable || error.reason === "timeout")) return fail(FAIL_MESSAGES.transient);
          return fail(FAIL_MESSAGES.unknown);
        }
      }) as never,
    );
  }

  tool("analyze_pasted_chats", C.AnalyzePastedChatsInput, C.AnalyzePastedChatsOutput, async (args) => {
    if (!deps.bundle) return analyzePastedChats(deps.llm, args);
    // 번들 모드: 미리 분석해 둔 입력이 아니면(번들에 없는 결과가 하나라도 있으면) 규칙 분석이라고 알린다.
    let fresh = 0;
    const tracked: EngineLlm = {
      async generate(req) {
        const r = await deps.llm.generate(req);
        if (!r.cached) fresh++;
        return r;
      },
    };
    const result = await analyzePastedChats(tracked, args, undefined, undefined, { allowUrl: false });
    if (fresh > 0) result.notes.unshift(RULE_ANALYSIS_NOTE);
    return result;
  });

  tool("get_analysis_status", C.GetAnalysisStatusInput, C.GetAnalysisStatusOutput, async (args) => {
    if (deps.bundle) return deps.bundle.status;
    const db = dbOf(deps);
    const job = args.jobId
      ? await db.job.findFirst({ where: { id: args.jobId, workspaceId: caller.workspaceId }, select: { status: true } })
      : await db.job.findFirst({
          where: { workspaceId: caller.workspaceId, kind: "LINK", status: { in: ["QUEUED", "RUNNING"] } },
          orderBy: { createdAt: "desc" },
          select: { status: true },
        });
    const ix = await graphOf(deps, caller);
    const counts = await db.conversation.groupBy({ by: ["status"], where: { workspaceId: caller.workspaceId }, _count: true });
    const n = (s: string) => counts.find((c) => c.status === s)?._count ?? 0;
    const total = counts.reduce((a, c) => a + c._count, 0);
    const analyzed = n("LINKED");
    return {
      status: job?.status ?? (analyzed + n("FAILED") === total ? ("DONE" as const) : ("QUEUED" as const)),
      conversations: { total, analyzed, failed: n("FAILED") },
      summary: analyzed > 0 ? analysisSummary(ix) : null,
    };
  });

  tool("get_conversation_map", C.GetConversationMapInput, C.GetConversationMapOutput, async (args) =>
    conversationMap(await graphOf(deps, caller), args.flowId, args.relationTypes),
  );

  tool("trace_topic", C.TraceTopicInput, C.TraceTopicOutput, async (args) => traceTopic(await graphOf(deps, caller), args.topic));

  tool("find_related", C.FindRelatedInput, C.FindRelatedOutput, async (args) =>
    findRelated(await graphOf(deps, caller), deps.llm, args.text, args.limit),
  );

  tool("ask_wiki", C.AskWikiInput, C.AskWikiOutput, async (args) => askWiki(await graphOf(deps, caller), deps.llm, args.question));

  tool("list_open_threads", C.ListOpenThreadsInput, C.ListOpenThreadsOutput, async (args) => {
    const ix = await graphOf(deps, caller);
    return { open: openThreads(ix, args.types, args.flowId), recentlyResolved: resolved(ix).slice(0, 10) };
  });

  tool("list_schedule", C.ListScheduleInput, C.ListScheduleOutput, async (args) => schedule(await graphOf(deps, caller), args.flowId));

  tool("catch_up", C.CatchUpInput, C.CatchUpOutput, async (args) => catchUp(await graphOf(deps, caller), args));

  tool("list_commitments", C.ListCommitmentsInput, C.ListCommitmentsOutput, async (args) => commitments(await graphOf(deps, caller), args));

  tool("list_proposals", C.ListProposalsInput, C.ListProposalsOutput, async (args) =>
    deps.bundle
      ? bundleListProposals(deps.bundle, await graphOf(deps, caller), args)
      : listProposals(dbOf(deps), await graphOf(deps, caller), caller.workspaceId, args),
  );
  tool("decide_proposal", C.DecideProposalInput, C.DecideProposalOutput, (args) =>
    decideProposal(dbOf(deps), caller.workspaceId, caller.userId, args),
  );
  tool("get_page", C.GetPageInput, C.GetPageOutput, async (args) =>
    deps.bundle
      ? bundleGetPage(deps.bundle, await graphOf(deps, caller), args)
      : getPage(dbOf(deps), await graphOf(deps, caller), caller.workspaceId, args),
  );

  tool("capture_conversation", C.CaptureConversationInput, C.CaptureConversationOutput, (args) =>
    captureConversation(dbOf(deps), runnerOf(deps), caller, args),
  );
  tool("analyze_conversations", C.AnalyzeConversationsInput, C.AnalyzeConversationsOutput, (args) =>
    analyzeConversations(dbOf(deps), runnerOf(deps), caller, args),
  );
  tool("forget_conversation", C.ForgetConversationInput, C.ForgetConversationOutput, (args) =>
    forgetConversation(dbOf(deps), runnerOf(deps), caller, args),
  );

  return server;
}

/** POST /mcp : 상태 없는 Streamable HTTP. 요청마다 서버를 새로 만든다. */
export function mcpRouter(deps: McpDeps): Router {
  const router = Router();

  router.post("/", async (req: Request, res: Response) => {
    const own = tokenFrom(req.headers);
    const token = own ?? deps.fallbackToken ?? null;
    let caller: Caller | null;
    try {
      // 번들 모드는 모든 요청을 읽기 전용 데모 보관함으로 받는다 (접근 제어는 빌더 API 키가 한다).
      caller = deps.bundle ? BUNDLE_CALLER : token ? await authenticate(dbOf(deps), token) : null;
    } catch (error) {
      // 저장소(DB)에 닿지 못하면 HTML 500 대신 MCP 클라이언트가 읽을 수 있는 오류로 돌려준다.
      console.error("[mcp auth]", error);
      res.status(503).json({ jsonrpc: "2.0", error: { code: -32002, message: "저장소에 연결하지 못했습니다. 잠시 뒤 다시 시도해 주세요." }, id: null });
      return;
    }
    // 대신 쓰는 토큰은 읽기 전용 보관함일 때만 (설정 실수로 쓰기 가능한 보관함이 열리지 않게)
    if (caller && !own && !caller.readOnly && !deps.bundle) caller = null;
    if (!caller) {
      res.status(401).json({ jsonrpc: "2.0", error: { code: -32001, message: "연결 토큰이 없거나 올바르지 않습니다." }, id: null });
      return;
    }
    const server = buildMcpServer(deps, caller, { fullOutput: req.headers["x-afterchat-output"] === "full" });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });

  const notAllowed = (_req: Request, res: Response) => {
    res.status(405).json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed." }, id: null });
  };
  router.get("/", notAllowed);
  router.delete("/", notAllowed);
  return router;
}
