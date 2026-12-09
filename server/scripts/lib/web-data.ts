/**
 * 결과 웹 화면 데이터 모으기 (export-web.ts와 테스트가 같이 쓴다).
 * collect(call)은 MCP 도구를 부르는 함수만 받으므로, 배포된 서버(실제)와 가짜 LLM(개발) 모두 같은 길로 모은다.
 */
import { join } from "node:path";
import { parsePasted } from "../../src/capture/parsers/pasted.js";
import { SAMPLE_CHATS } from "../../src/demo/samples.js";
import { PASTE_LIMITS } from "../../src/mcp/contracts.js";

export type Json = Record<string, unknown>;
export type Call = (name: string, args: Json) => Promise<Json>;

const SAMPLES = [
  { id: "club-trip", title: "예시 동아리 단톡방", subtitle: "사진동아리 겨울 출사 준비, 11/3~12/2 (가상 대화)" },
  { id: "team-chat", title: "예시 팀플 단톡방", subtitle: "캡스톤 4조, 11/10~11/26 (가상 대화)" },
] as const;

/** 서버와 같은 규칙으로 예시 원문을 읽어 대화별 메시지를 만든다. 가명은 원래 이름(가상 인물)으로 되돌린다. */
export function sampleMessages(id: string) {
  const { conversations, names } = parsePasted(SAMPLE_CHATS[id]!.text, {
    maxConversations: PASTE_LIMITS.maxConversations,
    maxChars: PASTE_LIMITS.maxChars,
  });
  return conversations.map((c, i) => ({
    id: `p${i + 1}`,
    title: c.title ?? null,
    startedAt: c.startedAt?.toISOString() ?? null,
    messages: c.messages.map((m, seq) => ({
      seq,
      speaker: m.authorAlias ? (names.get(m.authorAlias) ?? m.authorAlias) : m.role === "USER" ? "나" : "AI",
      content: m.content,
      sentAt: m.sentAt?.toISOString() ?? null,
    })),
  }));
}

/** 데모 보관함의 대화 수. 다르면 다른 보관함(개인 보관함 등)에 연결된 것이라 공개 페이지에 쓰지 않는다. */
export const DEMO_ARCHIVE_CONVERSATIONS = 38;

type Ev = { conversationId: string; messageSeq: number; quote: string };

/** 분석 결과의 모든 근거를 모은다 (결정의 지금·이전, 안 풀린 항목, 관계). */
export function evidencesOf(result: Json): Ev[] {
  /* eslint-disable @typescript-eslint/no-explicit-any */
  const r = result as any;
  return [
    ...(r.decisions ?? []).flatMap((d: any) => [d.current, ...(d.history ?? [])].flatMap((c: any) => c?.evidence ?? [])),
    ...(r.open ?? []).flatMap((c: any) => c.evidence ?? []),
    ...(r.relations ?? []).flatMap((x: any) => x.evidence ?? []),
  ];
  /* eslint-enable @typescript-eslint/no-explicit-any */
}

/** 근거가 화면에 싣는 원문 메시지를 가리키는지 확인한다. 배포된 서버의 예시 원문·파서가 이 저장소와 다르면 "원문 보기"가 헛돈다. */
export function checkEvidence(id: string, conversations: ReturnType<typeof sampleMessages>, result: Json): void {
  const byId = new Map(conversations.flatMap((c) => c.messages.map((m) => [`${c.id}:${m.seq}`, m.content.replace(/\s+/g, " ")])));
  for (const ev of evidencesOf(result)) {
    const text = byId.get(`${ev.conversationId}:${ev.messageSeq}`);
    if (text === undefined || !text.includes(ev.quote.replace(/\s+/g, " "))) {
      throw new Error(`${id}: 근거 ${ev.conversationId}:${ev.messageSeq} "${ev.quote}"가 원문 메시지와 맞지 않습니다. 서버와 이 저장소의 예시 원문이 같은지 확인하세요.`);
    }
  }
}

export async function collect(call: Call) {
  const sets: Json[] = [];
  for (const s of SAMPLES) {
    const result = await call("analyze_pasted_chats", { text: `sample:${s.id}` });
    const conversations = sampleMessages(s.id);
    checkEvidence(s.id, conversations, result);
    sets.push({
      id: s.id,
      kind: "sample",
      title: s.title,
      subtitle: s.subtitle,
      viewUrl: `https://github.com/Qkdgodchl/afterchat/blob/main/fixtures/paste/${s.id}.txt`,
      conversations,
      result,
    });
  }
  const status = (await call("get_analysis_status", {})) as { conversations?: { total?: number } };
  const total = status.conversations?.total;
  if (total !== DEMO_ARCHIVE_CONVERSATIONS) {
    throw new Error(`보관함 대화가 ${total}개입니다 (데모 보관함은 ${DEMO_ARCHIVE_CONVERSATIONS}개). 데모 연결이 아닌 것 같아 멈춥니다.`);
  }
  const map = (await call("get_conversation_map", {})) as { flows: { title: string }[] };
  const pages: Json[] = [];
  for (const f of map.flows) {
    // 흐름에 정리 문서가 아직 없으면 건너뛴다 (화면은 "정리 문서가 없습니다"로 보여 준다).
    try {
      pages.push(await call("get_page", { title: f.title }));
    } catch (e) {
      console.warn(`정리 문서 건너뜀: ${f.title} (${(e as Error).message.slice(0, 120)})`);
    }
  }
  sets.push({
    id: "demo",
    kind: "archive",
    title: "데모 보관함",
    subtitle: "가상 인물 한 명의 대화 38개 (대학 동기 단톡방, AI와 나눈 대화)",
    map,
    pages,
    open: await call("list_open_threads", {}),
    status,
  });
  return sets;
}

export async function devCall(fixturesRoot: string): Promise<Call> {
  const { HeuristicLlm } = await import("./heuristic-llm.js");
  const { CachedLlm, MemoryLlmCacheStore, makeVersionOf } = await import("../../src/llm/index.js");
  const { analyzePastedChats } = await import("../../src/tools/paste.js");
  const { analyze } = await import("../../src/engine/index.js");
  const { loadDemoConversations } = await import("../../src/demo/fixtures.js");
  const { GraphIndex } = await import("../../src/views/graph.js");
  const { conversationMap, analysisSummary } = await import("../../src/views/map.js");
  const { openThreads, resolved } = await import("../../src/views/summary.js");
  const { buildPage } = await import("../../src/wiki/page.js");

  const llm = new CachedLlm({ provider: new HeuristicLlm(), store: new MemoryLlmCacheStore(), versionOf: makeVersionOf({ revision: "dev", provider: "heuristic", model: "h", effort: "low" }) });
  const root = fixturesRoot;
  const convs = [
    ...(await loadDemoConversations(join(root, "demo", "conversations"))),
    ...(await loadDemoConversations(join(root, "demo-kakao", "conversations"))),
  ].map((c) => ({ ...c, source: "DEMO" }));
  const result = await analyze(convs, llm);
  const ix = new GraphIndex({ conversations: convs, ...result });

  return async (name, args) => {
    switch (name) {
      case "analyze_pasted_chats":
        return (await analyzePastedChats(llm, args as { text: string })) as unknown as Json;
      case "get_conversation_map":
        return conversationMap(ix) as unknown as Json;
      case "get_page": {
        const flow = ix.g.flows.find((f) => f.title === args.title)!;
        const page = buildPage(ix, flow.id)!;
        return { id: flow.id, title: page.title, version: 1, summary: page.summary, content: page.content, flowId: flow.id, citations: page.citations.map((c) => ({ anchor: c.anchor, claim: ix.claimRef(c.claimId) })) };
      }
      case "list_open_threads":
        return { open: openThreads(ix), recentlyResolved: resolved(ix).slice(0, 10) };
      case "get_analysis_status":
        return { status: "DONE", conversations: { total: convs.length, analyzed: convs.length, failed: 0 }, summary: analysisSummary(ix) };
      default:
        throw new Error(`dev: ${name}`);
    }
  };
}
