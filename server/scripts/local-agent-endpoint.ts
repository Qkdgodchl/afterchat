/**
 * 로컬 e2e용: 빌더의 "채팅 입력 → 에이전트(Claude Opus) ← MCP 도구 → 채팅 출력" 플로우를 흉내 내는 엔드포인트.
 * 빌더 운영 엔드포인트와 같은 모양(POST /agent/v1/run, outputs[0].outputs[0].results.message.text)이라
 * scripts/endpoint-check.ts를 AGENTFLOW_URL=http://localhost:4100 으로 그대로 돌릴 수 있다.
 *   - 지시문: docs/agent-prompt.md의 "지시문" 블록 그대로
 *   - 도구: 로컬 MCP 서버(인증 헤더 없이 → 데모 보관함), 빌더가 받는 압축 응답 그대로, 도구 결과는 앞 5,000자만
 *   - 한도: 도구 호출 30회, 실행 300초 (빌더 하네스 카드 설정과 같게)
 * 화면 녹화용으로 GET / (채팅 화면)와 POST /agent/v1/stream (진행 이벤트 NDJSON)도 연다.
 *   ANTHROPIC_API_KEY=… MCP_URL=http://localhost:3100/mcp npx tsx scripts/local-agent-endpoint.ts
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import Anthropic from "@anthropic-ai/sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import express from "express";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const PORT = Number(process.env.AGENT_PORT ?? 4100);
const MCP_URL = process.env.MCP_URL ?? "http://localhost:3100/mcp";
const MODEL = process.env.AGENT_MODEL ?? "claude-opus-5-5";
const RUN_DIR = process.env.RUN_DIR ?? join(root, "..", "..", "e2e", "runs");
const TOOL_RESULT_CAP = 5000;
const MAX_TOOL_CALLS = 30;
const MAX_MS = 300_000;
const MAX_TURNS = 6;
const ALLOWED = new Set([
  "analyze_pasted_chats", "get_analysis_status", "get_conversation_map", "trace_topic", "find_related",
  "ask_wiki", "list_open_threads", "get_page", "list_proposals",
]);

// 지시문은 요청마다 다시 읽는다 (지시문만 고쳐 다시 시험할 때 서버를 다시 띄우지 않도록)
const loadSystem = async () => (await readFile(join(root, "docs", "agent-prompt.md"), "utf8")).split("## 지시문")[1]!.split("```text")[1]!.split("\n```")[0]!.trim();
const SYSTEM0 = await loadSystem();
const anthropic = new Anthropic({ timeout: 280_000, maxRetries: 1 });

type Ev = Record<string, unknown> & { type: string };

async function runAgent(input: string, emit: (e: Ev) => void) {
  const t0 = Date.now();
  const system = await loadSystem();
  const client = new Client({ name: "local-builder-agent", version: "0.1.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(MCP_URL)));
  const { tools } = await client.listTools();
  const toolDefs = tools.filter((t) => ALLOWED.has(t.name)).map((t) => ({
    name: t.name,
    description: t.description ?? "",
    input_schema: t.inputSchema as Anthropic.Tool.InputSchema,
  }));
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: input }];
  const trace: { name: string; args: Record<string, unknown>; ms: number; chars: number; isError: boolean }[] = [];
  let usage = { input: 0, output: 0 };
  let text = "";
  try {
    // 빌더 에이전트 카드의 최대 반복 횟수(6 안팎)와 맞춘다
    for (let turn = 0; turn < MAX_TURNS; turn++) {
      if (Date.now() - t0 > MAX_MS) { text = "실행 시간 한도(300초)를 넘었습니다."; break; }
      emit({ type: "thinking" });
      const res = await anthropic.messages.create({ model: MODEL, max_tokens: 16000, system, tools: toolDefs, messages });
      usage = { input: usage.input + res.usage.input_tokens, output: usage.output + res.usage.output_tokens };
      messages.push({ role: "assistant", content: res.content });
      const uses = res.content.filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
      if (uses.length === 0 || res.stop_reason !== "tool_use") {
        text = res.content.filter((b): b is Anthropic.TextBlock => b.type === "text").map((b) => b.text).join("\n").trim();
        break;
      }
      const results: Anthropic.ToolResultBlockParam[] = [];
      for (const u of uses) {
        if (trace.length >= MAX_TOOL_CALLS) { results.push({ type: "tool_result", tool_use_id: u.id, content: "도구 호출 한도(30회)를 넘었습니다.", is_error: true }); continue; }
        const args = (u.input ?? {}) as Record<string, unknown>;
        emit({ type: "tool_start", name: u.name, args: shortArgs(args) });
        const s = Date.now();
        let out = "";
        let isError = false;
        try {
          const r = await client.callTool({ name: u.name, arguments: args }, undefined, { timeout: 280_000 });
          out = (r.content as { type: string; text?: string }[]).filter((c) => c.type === "text").map((c) => c.text).join("\n");
          isError = Boolean(r.isError);
        } catch (e) {
          out = `도구 호출 실패: ${(e as Error).message}`;
          isError = true;
        }
        const ms = Date.now() - s;
        trace.push({ name: u.name, args: shortArgs(args), ms, chars: out.length, isError });
        emit({ type: "tool_end", name: u.name, ms, isError });
        results.push({ type: "tool_result", tool_use_id: u.id, content: out.slice(0, TOOL_RESULT_CAP), is_error: isError });
      }
      messages.push({ role: "user", content: results });
    }
  } finally {
    await client.close().catch(() => {});
  }
  if (!text) text = `반복 한도(${MAX_TURNS}번) 안에 답을 끝내지 못했습니다.`;
  const ms = Date.now() - t0;
  emit({ type: "answer", text, ms });
  return { text, ms, trace, usage };
}

function shortArgs(a: Record<string, unknown>) {
  const o: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(a)) o[k] = typeof v === "string" && v.length > 120 ? `${v.slice(0, 60)}… (${v.length}자)` : v;
  return o;
}

let seq = 0;
async function record(input: string, r: Awaited<ReturnType<typeof runAgent>>) {
  await mkdir(RUN_DIR, { recursive: true });
  const id = `${new Date().toISOString().replace(/[:.]/g, "-")}-${++seq}`;
  await writeFile(join(RUN_DIR, `${id}.json`), JSON.stringify({ model: MODEL, input: input.length > 300 ? `${input.slice(0, 120)}…(${input.length}자)…${input.slice(-80)}` : input, ...r }, null, 1));
}

const app = express();
app.use(express.json({ limit: "5mb" }));
app.post("/agent/v1/run", async (req, res) => {
  const input = String(req.body?.input_value ?? "");
  try {
    const r = await runAgent(input, () => {});
    await record(input, r);
    res.json({ session_id: `local-${seq}`, outputs: [{ outputs: [{ results: { message: { text: r.text } } }] }], local_trace: r.trace, local_ms: r.ms, local_usage: r.usage });
  } catch (e) {
    res.status(500).json({ error: (e as Error).message });
  }
});
app.post("/agent/v1/stream", async (req, res) => {
  const input = String(req.body?.input_value ?? "");
  res.setHeader("content-type", "application/x-ndjson");
  try {
    const r = await runAgent(input, (e) => res.write(`${JSON.stringify(e)}\n`));
    await record(input, r);
  } catch (e) {
    res.write(`${JSON.stringify({ type: "error", message: (e as Error).message })}\n`);
  }
  res.end();
});
const pageDir = process.env.PAGE_DIR;
if (pageDir) app.use("/", express.static(pageDir));
// 이 컴퓨터에서만 받는다 (같은 네트워크의 다른 기기가 API 키로 Claude를 부르지 못하게)
app.listen(PORT, "127.0.0.1", () => console.log(`local agent endpoint :${PORT} (model ${MODEL}, mcp ${MCP_URL}, 지시문 ${SYSTEM0.length}자)`));
