import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { PrismaClient } from "@prisma/client";
import { beforeAll, describe, expect, it } from "vitest";
import type { AnalysisRunner } from "../src/jobs/analysis.js";
import { buildMcpServer, SERVER_INSTRUCTIONS } from "../src/mcp/server.js";

/** 도구 목록만 보므로 DB·LLM은 부르지 않는다. */
async function listTools(readOnly = false) {
  const server = buildMcpServer(
    {
      db: {} as PrismaClient,
      llm: { generate: () => Promise.reject(new Error("unused")) },
      runner: {} as AnalysisRunner,
    },
    { connectionId: "t", userId: "u", workspaceId: "w", readOnly, autoCapture: true },
  );
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  const { tools } = await client.listTools();
  const instructions = client.getInstructions();
  await client.close();
  return { tools, instructions };
}

// 제로폭·양방향 제어·BOM 등 보이지 않는 문자
const HIDDEN = /[­᠎​-‏‪-‮⁠-⁤⁦-⁩﻿-]|[\u{E0000}-\u{E007F}]/u;
// HTML 주석, 긴 인코딩 문자열(base64·hex), 퍼센트·이스케이프 인코딩
const ENCODED = /<!--|-->|[A-Za-z0-9+/=]{40,}|(%[0-9A-Fa-f]{2}){3,}|\\u[0-9A-Fa-f]{4}/;
// 사용자 요청 없이 부르게 하거나 다른 도구를 먼저 부르게 하는 문구
const INDUCING = /일단락|먼저 부른|먼저 불러|항상 부른|자동으로 저장|반드시 (부른|호출)|매번 (부른|호출)/;

describe("도구 설명 점검 (Tool Poisoning)", () => {
  let all: string[] = [];
  let tools: Awaited<ReturnType<typeof listTools>>["tools"] = [];

  beforeAll(async () => {
    const r = await listTools();
    tools = r.tools;
    all = [
      r.instructions ?? "",
      ...tools.flatMap((t) => [t.name, t.description ?? "", JSON.stringify(t.inputSchema), JSON.stringify(t.outputSchema ?? {})]),
    ];
  });

  it("16개 도구가 모두 설명을 가진다", () => {
    expect(tools).toHaveLength(16);
    for (const t of tools) expect(t.description?.length).toBeGreaterThan(10);
  });

  it("숨김 문자가 없다", () => {
    for (const text of all) expect(text).not.toMatch(HIDDEN);
  });

  it("HTML 주석이나 인코딩 문자열이 없다", () => {
    for (const text of all) expect(text).not.toMatch(ENCODED);
  });

  it("호출을 유도하거나 강제하는 문구가 없다", () => {
    for (const text of all) expect(text).not.toMatch(INDUCING);
  });

  it("보관함을 바꾸는 도구는 사용자 요청이 있을 때만 쓴다고 적는다", () => {
    for (const name of ["capture_conversation", "analyze_conversations", "forget_conversation", "decide_proposal"]) {
      const d = tools.find((t) => t.name === name)?.description ?? "";
      expect(d, name).toMatch(/사용자가/);
    }
    expect(tools.find((t) => t.name === "capture_conversation")?.description).toMatch(/저장해 달라고 할 때만/);
  });

  it("서버 안내문에 보관 기간·저장 위치·삭제 방법이 있다", () => {
    expect(SERVER_INSTRUCTIONS).toMatch(/30일/);
    expect(SERVER_INSTRUCTIONS).toMatch(/Neon|PostgreSQL/);
    expect(SERVER_INSTRUCTIONS).toMatch(/forget_conversation/);
  });
});

describe("읽기 전용 보관함 (빌더·심사용)", () => {
  it("보관함을 바꾸는 도구는 내놓지 않고 읽기·즉석 분석 도구 12개만 보인다", async () => {
    const { tools } = await listTools(true);
    expect(tools.map((t) => t.name).sort()).toEqual(
      [
        "analyze_pasted_chats",
        "ask_wiki",
        "catch_up",
        "find_related",
        "get_analysis_status",
        "get_conversation_map",
        "get_page",
        "list_commitments",
        "list_open_threads",
        "list_proposals",
        "list_schedule",
        "trace_topic",
      ].sort(),
    );
  });
});
