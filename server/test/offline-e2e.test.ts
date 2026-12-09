/**
 * 오프라인 전체 점검: API 키·DB 없이 심사위원이 타는 경로의 서버 쪽 절반을 처음부터 끝까지 돌린다.
 *   MCP 클라이언트 → analyze_pasted_chats → 예시 단톡방 불러오기 → 파서 → 엔진(가짜 LLM) → 조회 → 공지 초안 → 이름 되돌리기 → 압축 응답
 * 가짜 LLM(scripts/lib/heuristic-llm.ts)은 규칙으로 결과를 만든다. 품질이 아니라 경로와 모양을 본다.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { PrismaClient } from "@prisma/client";
import { describe, expect, it } from "vitest";
import { HeuristicLlm } from "../scripts/lib/heuristic-llm.js";
import type { AnalysisRunner } from "../src/jobs/analysis.js";
import { CachedLlm, MemoryLlmCacheStore, makeVersionOf } from "../src/llm/index.js";
import { COMPACT_BUDGET } from "../src/mcp/compact.js";
import { buildMcpServer } from "../src/mcp/server.js";

function setup() {
  const provider = new HeuristicLlm();
  const llm = new CachedLlm({ provider, store: new MemoryLlmCacheStore(), versionOf: makeVersionOf({ revision: "t", provider: "heuristic", model: "h", effort: "low" }) });
  const caller = { connectionId: "c", userId: "u", workspaceId: "demo", readOnly: true, autoCapture: false };
  const connect = async (fullOutput: boolean) => {
    const server = buildMcpServer({ db: {} as PrismaClient, llm, runner: {} as AnalysisRunner }, caller, { fullOutput });
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "offline-e2e", version: "0" });
    await Promise.all([server.connect(a), client.connect(b)]);
    return client;
  };
  return { provider, connect };
}

const textOf = (r: Awaited<ReturnType<Client["callTool"]>>) => (r.content as Array<{ text: string }>)[0]!.text;

describe("오프라인 전체 점검 (가짜 LLM)", () => {
  it("예시 동아리 단톡방: 정리·질문·공지가 압축 응답으로 끝까지 나오고, 다시 부르면 같은 응답을 공급자 호출 없이 준다", async () => {
    const { provider, connect } = setup();
    const client = await connect(false);

    const summary = await client.callTool({ name: "analyze_pasted_chats", arguments: { text: "sample:club-trip" } });
    expect(summary.isError).toBeFalsy();
    const s = textOf(summary);
    expect(s.length).toBeLessThanOrEqual(COMPACT_BUDGET + 200);
    const o = JSON.parse(s);
    expect(o.notes[0]).toContain("예시 단톡방");
    expect(o.notice).toMatch(/^\[공지\] .*지금 기준 정리/);
    expect(o.notice).toContain("아직 안 정한 것");
    expect(o.decisions.length).toBeGreaterThan(0);
    expect(o.wikiDrafts).toBeUndefined();
    expect(s).not.toMatch(/참여자\d/); // 실명(가상 인물)으로 되돌아왔다

    const calls = provider.calls;
    const again = await client.callTool({ name: "analyze_pasted_chats", arguments: { text: "sample:club-trip" } });
    expect(textOf(again)).toBe(s);
    expect(provider.calls).toBe(calls);

    const asked = await client.callTool({ name: "analyze_pasted_chats", arguments: { text: "sample:club-trip", question: "예시 동아리 단톡방에서 회비 얼마로 하기로 했어?" } });
    const a = JSON.parse(textOf(asked));
    expect(Object.keys(a)[0]).toBe("answer");
    expect(a.answer.answer).toContain("10만원");
    expect(a.answer.citations.length).toBeGreaterThan(0);
    await client.close();
  });

  it("구조화 출력(full)도 출력 형식 검사를 통과하고, 관계·흐름·바뀐 결정이 실제로 생긴다", async () => {
    const { connect } = setup();
    const client = await connect(true);
    const r = await client.callTool({ name: "analyze_pasted_chats", arguments: { text: "sample:club-trip" } });
    expect(r.isError).toBeFalsy();
    const o = r.structuredContent as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(o.relations.length).toBeGreaterThan(0);
    expect(o.flows.length).toBeGreaterThanOrEqual(1);
    expect(o.decisions.some((d: { history: unknown[] }) => d.history.length > 0)).toBe(true);
    expect(typeof o.notice).toBe("string");
    expect(o.notice).toContain("이전:");
    expect(JSON.stringify(o)).not.toMatch(/참여자\d/);
    await client.close();
  });

  it("직접 붙여 넣은 팀플 단톡방(시나리오 3): 원문을 그대로 받아 질문에 근거와 함께 답한다", async () => {
    const { connect } = setup();
    const client = await connect(false);
    const { SAMPLE_CHATS } = await import("../src/demo/samples.js");
    const r = await client.callTool({ name: "analyze_pasted_chats", arguments: { text: SAMPLE_CHATS["team-chat"]!.text, question: "DB 뭐로 하기로 했지?" } });
    expect(r.isError).toBeFalsy();
    const o = JSON.parse(textOf(r));
    expect(o.answer.answer).toContain("PostgreSQL");
    expect(o.notes.join(" ")).not.toContain("예시 단톡방");
    await client.close();
  });

  it("허용하지 않은 주소는 오류 문구로 답한다 (서버가 죽지 않는다)", async () => {
    const { connect } = setup();
    const client = await connect(false);
    const r = await client.callTool({ name: "analyze_pasted_chats", arguments: { text: "https://example.com/chat.txt" } });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain("이 주소에서는 대화를 불러올 수 없습니다");
    await client.close();
  });
});
