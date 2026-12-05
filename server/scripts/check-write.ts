/**
 * 개인 연결의 쓰기 도구를 끝까지 확인한다. 임시 작업 공간을 만들고 지운다.
 *   저장(capture) → 뒤에서 분석 → 상태 확인 → 흐름 확인 → 지우기(forget) → 다시 분석
 *   데모 보관함 토큰으로 쓰기 도구를 부르면 거절되는지
 * LLM 비용: 짧은 대화 2개 첫 분석분 (이후 재실행은 캐시).
 */
import { readFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { closeDb, getDb } from "../src/db.js";
import { AnalysisRunner } from "../src/jobs/analysis.js";
import { createLlm, pipelineVersion } from "../src/llm/index.js";
import { hashToken, newToken } from "../src/mcp/auth.js";
import { invalidateGraph } from "../src/mcp/server.js";

const here = dirname(fileURLToPath(import.meta.url));
/* eslint-disable @typescript-eslint/no-explicit-any */

const convA = [
  { role: "user", content: "주말 텃밭에 뭘 심을지 고민이야. 상추랑 방울토마토 중에 뭐가 쉬워?", sentAt: "2026-11-01T01:00:00Z" },
  { role: "assistant", content: "초보라면 상추가 쉽습니다. 방울토마토는 지지대와 곁순 정리가 필요해요." },
  { role: "user", content: "좋아, 올해는 상추만 심기로 하자. 물 주기는 이틀에 한 번이 맞는지 모르겠네." },
];
const convB = [
  { role: "user", content: "텃밭 상추 얘기 이어서. 이웃이 방울토마토 모종을 줬어.", sentAt: "2026-11-15T01:00:00Z" },
  { role: "assistant", content: "모종이 있다면 방울토마토도 같이 키워 볼 만합니다. 지지대만 준비하세요." },
  { role: "user", content: "그럼 상추만 하려던 거 바꿔서 상추랑 방울토마토 둘 다 심기로 할게. 물은 흙이 마르면 주는 걸로 정리했어." },
];

async function main() {
  const config = loadConfig();
  const db = getDb();
  const llm = createLlm(config, db);
  const runner = new AnalysisRunner({ db, llm, pipelineVersion: pipelineVersion(config), onAnalyzed: invalidateGraph });
  const server = createApp({ db, mcp: { llm, runner } }).listen(0);
  const url = new URL(`http://localhost:${(server.address() as AddressInfo).port}/mcp`);

  const user = await db.user.create({ data: { email: `check-${Date.now()}@afterchat.local`, name: "확인용", passwordHash: "!" } });
  const ws = await db.workspace.create({ data: { name: "쓰기 확인용", kind: "PERSONAL" } });
  await db.membership.create({ data: { workspaceId: ws.id, userId: user.id } });
  const token = newToken();
  await db.connection.create({ data: { workspaceId: ws.id, userId: user.id, kind: "MCP", name: "확인", tokenHash: hashToken(token) } });

  const connect = async (t: string) => {
    const c = new Client({ name: "check-write", version: "0.1.0" });
    await c.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers: { Authorization: `Bearer ${t}`, "x-afterchat-output": "full" } } }));
    return c;
  };
  const call = async (c: Client, name: string, args: Record<string, unknown> = {}) => {
    const r = await c.callTool({ name, arguments: args });
    return { err: r.isError ? (r.content as any)[0].text : null, body: r.structuredContent as any };
  };
  const waitDone = async (c: Client) => {
    const t = Date.now();
    for (;;) {
      const s = await call(c, "get_analysis_status");
      if (s.body.status === "DONE" || s.body.status === "FAILED") return { ...s.body, secs: ((Date.now() - t) / 1000).toFixed(1) };
      await new Promise((r) => setTimeout(r, 2000));
    }
  };
  const check = (label: string, pass: boolean, detail = "") => console.log(`${pass ? "✅" : "❌"} ${label}${detail ? ` — ${detail}` : ""}`);

  try {
    const c = await connect(token);
    const a = await call(c, "capture_conversation", { title: "텃밭 계획", messages: convA });
    const b = await call(c, "capture_conversation", { title: "텃밭 모종", messages: convB });
    check("대화 2개 저장", !!a.body?.stored && !!b.body?.stored, `jobId ${a.body?.jobId ? "있음" : "없음"}`);
    const dup = await call(c, "capture_conversation", { messages: convA });
    check("같은 대화 다시 저장 → 중복", dup.body?.duplicate === true && dup.body.conversationId === a.body.conversationId);

    let st = await waitDone(c);
    check("뒤에서 분석 완료", st.status === "DONE" && st.conversations.analyzed === 2, `${st.secs}초, 관계 ${JSON.stringify(st.summary?.relations)}`);
    const map = await call(c, "get_conversation_map");
    check("관계도", map.body.relations.length >= 1, map.body.relations.map((r: any) => `${r.from.title}→${r.to.title} ${r.type}`).join(", "));
    const tr = await call(c, "trace_topic", { topic: "텃밭에 심을 작물" });
    check("결정 변경 추적", !!tr.body.current, `현재: ${tr.body.current?.statement ?? "없음"}`);

    const props = await call(c, "list_proposals");
    const prop = props.body?.proposals?.[0];
    check("위키 새 문서 제안", props.body?.proposals?.length === 1 && prop.kind === "CREATE_PAGE", `"${prop?.title}" — ${prop?.rationale}`);
    const acc = await call(c, "decide_proposal", { proposalId: prop.id, decision: "accept" });
    check("제안 승인 → 문서 v1", acc.body?.status === "ACCEPTED" && acc.body.pageVersion === 1);
    const page = await call(c, "get_page", { title: "텃밭" });
    check("문서 보기 (제목 일부로)", !!page.body?.content?.includes("## 지금 유효한 결정"), `인용 ${page.body?.citations?.length}개`);
    const again = await call(c, "decide_proposal", { proposalId: prop.id, decision: "reject" });
    check("이미 처리한 제안은 그대로", again.body?.status === "ACCEPTED");

    const f = await call(c, "forget_conversation", { conversationId: b.body.conversationId });
    check("대화 지우기", f.body?.deleted === true, `기록 ${f.body?.removedClaims}개, 관계 ${f.body?.removedRelations}개 함께 삭제, 영향받는 문서 ${f.body?.affectedPages?.length}개`);
    st = await waitDone(c);
    const map2 = await call(c, "get_conversation_map");
    const after = await call(c, "list_proposals", { status: "PENDING" });
    check("흐름이 사라져 갱신 제안은 없음 (대화 1개는 흐름이 아님)", after.body?.proposals?.length === 0, `대기 제안 ${after.body?.proposals?.length}개`);
    check("지운 뒤 다시 분석", st.conversations.total === 1 && map2.body.relations.length === 0, `대화 ${st.conversations.total}개, 관계 ${map2.body.relations.length}개`);
    await c.close();

    const demoToken = (await readFile(join(here, "..", ".demo-token"), "utf8")).trim();
    const d = await connect(demoToken);
    const r = await call(d, "capture_conversation", { messages: convA });
    check("데모 보관함 쓰기 거절", !!r.err && r.err.includes("읽기만"), r.err ?? "");
    const r2 = await call(d, "forget_conversation", { conversationId: "x" });
    check("데모 보관함 삭제 거절", !!r2.err);
    const r3 = await call(d, "decide_proposal", { proposalId: "x", decision: "accept" });
    check("데모 보관함 승인 거절", !!r3.err);
    const dp = await call(d, "get_page", { title: "가격" });
    check("데모 위키 보기", !!dp.body?.title, `"${dp.body?.title ?? dp.err}" v${dp.body?.version}`);
    await d.close();
  } finally {
    await db.workspace.delete({ where: { id: ws.id } });
    await db.user.delete({ where: { id: user.id } });
    server.close();
    await closeDb();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
