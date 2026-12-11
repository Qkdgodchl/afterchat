/**
 * 번들 모드: 외부 DB·외부 모델 없이 서버 이미지 안의 data/bundle.json만으로 도는지 본다.
 * - 미리 분석한 시나리오는 번들 결과 그대로 (규칙 분석 표시 없음)
 * - 번들에 없는 새 입력은 규칙 분석으로 답하고 그렇다고 표시한다
 * - 원문 파일 주소는 읽지 않는다
 */
import { existsSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { createBundledLlm } from "../src/offline/llm.js";
import { RULE_ANSWER_PREFIX } from "../src/llm/heuristic.js";
import { BUNDLE_CALLER, buildMcpServer, RULE_ANALYSIS_NOTE } from "../src/mcp/server.js";
import { DEFAULT_BUNDLE_PATH, loadBundle } from "../src/offline/bundle.js";
import { URL_NOT_ALLOWED_MESSAGE } from "../src/tools/paste.js";

const hasBundle = existsSync(DEFAULT_BUNDLE_PATH);

async function connect() {
  const bundle = loadBundle();
  const config = loadConfig({ NODE_ENV: "test" } as NodeJS.ProcessEnv);
  const server = buildMcpServer({ llm: createBundledLlm(config, bundle), bundle }, BUNDLE_CALLER, { fullOutput: true });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "bundle-mode", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const data = (r: Awaited<ReturnType<Client["callTool"]>>) => r.structuredContent as any;
const text = (r: Awaited<ReturnType<Client["callTool"]>>) => (r.content as Array<{ text: string }>)[0]!.text;

describe.skipIf(!hasBundle)("번들 모드 (외부 DB·외부 모델 없음)", () => {
  it("읽기 도구 12개만 내놓고, 서버 안내문에 외부로 나가는 요청이 없다고 적는다", async () => {
    const client = await connect();
    const tools = (await client.listTools()).tools.map((t) => t.name).sort();
    expect(tools).toEqual(
      ["analyze_pasted_chats", "ask_wiki", "catch_up", "find_related", "get_analysis_status", "get_conversation_map", "get_page", "list_commitments", "list_open_threads", "list_proposals", "list_schedule", "trace_topic"].sort(),
    );
    expect(client.getInstructions()).toContain("외부 모델 API를 부르지 않고 외부 데이터베이스를 쓰지 않는다");
  });

  it("데모 보관함: 현황·흐름·위키 문서·미리 분석한 답이 번들에서 나온다", async () => {
    const client = await connect();
    expect(data(await client.callTool({ name: "get_analysis_status", arguments: {} })).conversations.total).toBe(38);
    const trace = data(await client.callTool({ name: "trace_topic", arguments: { topic: "독서 앱 가격 정책" } }));
    expect(trace.current.statement).toContain("29,000");
    const page = data(await client.callTool({ name: "get_page", arguments: { title: "책갈피 독서 앱" } }));
    expect(page.content).toContain("29,000");
    const ans = data(await client.callTool({ name: "ask_wiki", arguments: { question: "동기 송년회 회비 얼마로 정했지?" } }));
    expect(ans.answer).toContain("5만");
    expect(ans.answer).not.toContain(RULE_ANSWER_PREFIX);
    const rel = data(await client.callTool({ name: "find_related", arguments: { text: "독서 앱을 안드로이드부터 출시하려는데 괜찮을까?" } }));
    expect(rel.conflicts.length).toBeGreaterThan(0);
  });

  it("번들에 없는 질문은 규칙 분석으로 근거를 모아 주고, 그렇다고 표시한다", async () => {
    const client = await connect();
    const ans = data(await client.callTool({ name: "ask_wiki", arguments: { question: "독서 앱 결제는 어떻게 하기로 했지?" } }));
    expect(ans.answer.startsWith(RULE_ANSWER_PREFIX)).toBe(true);
    expect(ans.citations.length).toBeGreaterThan(0);
  });

  it("예시 단톡방은 미리 분석한 결과, 새로 붙여 넣은 대화는 규칙 분석 표시와 함께 나온다", async () => {
    const client = await connect();
    const sample = data(await client.callTool({ name: "analyze_pasted_chats", arguments: { text: "sample:club-trip", question: "예시 동아리 단톡방에서 회비 얼마로 하기로 했어?" } }));
    expect(sample.answer.answer).toContain("10만");
    expect(sample.notes).not.toContain(RULE_ANALYSIS_NOTE);

    const fresh = [
      "제목: 이사 준비",
      "날짜: 2026-11-02",
      "나: 이사는 12월 5일로 하자",
      "AI: 좋습니다.",
      "---",
      "제목: 이사 날짜",
      "날짜: 2026-11-20",
      "나: 이사 날짜를 12월 12일로 변경했어",
    ].join("\n");
    const r = data(await client.callTool({ name: "analyze_pasted_chats", arguments: { text: fresh, question: "이사 언제로 하기로 했지?" } }));
    expect(r.notes[0]).toBe(RULE_ANALYSIS_NOTE);
    expect(r.stored).toBe(false);
    // 같은 입력이면 같은 결과 (규칙 분석도 재실행 일관성을 지킨다)
    const again = data(await client.callTool({ name: "analyze_pasted_chats", arguments: { text: fresh, question: "이사 언제로 하기로 했지?" } }));
    expect(JSON.stringify(again)).toBe(JSON.stringify(r));
  });

  it("원문 파일 주소는 읽지 않고 안내한다", async () => {
    const client = await connect();
    const r = await client.callTool({
      name: "analyze_pasted_chats",
      arguments: { text: "https://raw.githubusercontent.com/Qkdgodchl/afterchat/main/fixtures/paste/club-trip.txt" },
    });
    expect(r.isError).toBe(true);
    expect(text(r)).toBe(URL_NOT_ALLOWED_MESSAGE);
  });
});
