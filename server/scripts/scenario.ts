/**
 * 시연 시나리오를 MCP 클라이언트로 그대로 호출하고, 여러 번 반복해 응답이 같은지 본다.
 *   npm run scenario                          로컬 서버 (http://localhost:3000/mcp), 2회
 *   npm run scenario -- --url=https://… --repeat=3
 *   npm run scenario -- --anon               인증 헤더 없이 (DEMO_TOKEN 대신 쓰기 확인)
 *   npm run scenario -- --v2                 예시 단톡방 이름·원문 주소까지 (서버 0.2.0 이상)
 * 토큰은 server/.demo-token 또는 AFTERCHAT_TOKEN 환경 변수.
 */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { kstDate } from "../src/engine/text.js";

const here = dirname(fileURLToPath(import.meta.url));
const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=").slice(1).join("=");

async function main() {
  const url = arg("url") ?? "http://localhost:3000/mcp";
  const repeat = Number(arg("repeat") ?? 2);
  const token = process.env.AFTERCHAT_TOKEN ?? (await readFile(join(here, "..", ".demo-token"), "utf8")).trim();
  const paste = await readFile(join(here, "..", "..", "fixtures", "paste", "team-chat.txt"), "utf8");

  const trip = await readFile(join(here, "..", "..", "fixtures", "paste", "club-trip.txt"), "utf8");

  // 인자는 docs/agent-prompt.md(v2)의 인자 규칙대로 에이전트가 넘길 값과 똑같이 둔다 (그래야 이 스크립트가 캐시 예열도 된다).
  // 기획서 시나리오 번호(docs/contest/scenarios.json)를 앞에 적었다.
  const steps: [string, string, Record<string, unknown>][] = [
    ["S7-paste. 기억 찾기", "analyze_pasted_chats", { text: trip, question: "회비 얼마로 하기로 했어?" }],
    ["1. 단톡방 붙여 넣기", "analyze_pasted_chats", { text: paste }],
    ["S8. 붙여 넣은 팀플 단톡방에 묻기", "analyze_pasted_chats", { text: paste, question: "DB 뭐로 하기로 했지?" }],
    ["2. 전체 현황", "get_analysis_status", {}],
    ["2. 관계도", "get_conversation_map", {}],
    ["S5. 송년회 회비", "ask_wiki", { question: "동기 송년회 회비 얼마로 정했지?" }],
    ["송년회 장소 흐름 (기획서에서 뺌)", "trace_topic", { topic: "송년회 장소" }],
    ["S3. 가격 정책 흐름", "trace_topic", { topic: "독서 앱 가격 정책" }],
    ["4. 안 풀린 질문", "list_open_threads", {}],
    ["S4. 새 계획과 과거 결정", "find_related", { text: "독서 앱을 안드로이드부터 출시하려는데 괜찮을까?" }],
    ["6. 근거 답변", "ask_wiki", { question: "독서 앱 결제는 어떻게 하기로 했지?" }],
    ["7. 위키 문서", "get_page", { title: "책갈피 독서 앱" }],
  ];
  // --v2: 예시 단톡방 이름·원문 주소(서버 0.2.0~)까지 확인. 인자는 지시문 v2대로 (S7은 질문 문장 전체, S10은 질문 없음)
  if (process.argv.includes("--v2") || process.argv.includes("--url-source")) {
    steps.unshift(
      ["S7. 예시 단톡방에 회비 묻기", "analyze_pasted_chats", { text: "sample:club-trip", question: "예시 동아리 단톡방에서 회비 얼마로 하기로 했어?" }],
      ["S10. 예시 단톡방 전체 정리", "analyze_pasted_chats", { text: "sample:club-trip" }],
      ["S7-url. 주소로 회비 묻기", "analyze_pasted_chats", { text: "https://raw.githubusercontent.com/Qkdgodchl/afterchat/main/fixtures/paste/club-trip.txt", question: "이 단톡방에서 회비 얼마로 하기로 했어?" }],
    );
  }

  const hashes: string[][] = [];
  for (let round = 1; round <= repeat; round++) {
    const client = new Client({ name: "afterchat-scenario", version: "0.1.0" });
    // --anon: 인증 헤더 없이 (서버의 DEMO_TOKEN으로 데모 보관함에 붙는지 확인)
    const headers: Record<string, string> = process.argv.includes("--anon") ? {} : { Authorization: `Bearer ${token}` };
    // --compact: 빌더 에이전트가 받는 압축 응답 그대로 본다. 기본은 전체 응답(요약 출력용)
    const compact = process.argv.includes("--compact");
    if (!compact) headers["x-afterchat-output"] = "full";
    await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }));
    if (round === 1) console.log(`도구: ${(await client.listTools()).tools.map((t) => t.name).join(", ")}\n`);
    const row: string[] = [];
    for (const [label, name, args] of steps) {
      const t = Date.now();
      const res = await client.callTool({ name, arguments: args });
      const ms = Date.now() - t;
      const body = res.structuredContent ?? res.content;
      row.push(createHash("sha256").update(JSON.stringify(body)).digest("hex").slice(0, 10));
      if (round === 1) {
        const text = (res.content as Array<{ text?: string }>)[0]?.text ?? "";
        console.log(`## ${label} (${name}, ${(ms / 1000).toFixed(1)}초, 본문 ${text.length.toLocaleString()}자${res.isError ? ", 오류" : ""})`);
        console.log(compact ? `생략: ${JSON.stringify(JSON.parse(text).생략 ?? {})}\n${text.slice(0, 300)} …` : summarize(name, body as Record<string, any>), "\n");
      }
    }
    hashes.push(row);
    await client.close();
  }
  if (repeat > 1) {
    const same = steps.map((_, i) => hashes.every((h) => h[i] === hashes[0]![i]));
    console.log(`재실행 ${repeat}회: ${same.every(Boolean) ? "모든 응답 같음 ✅" : `다름 ❌ ${steps.filter((_, i) => !same[i]).map((s) => s[1]).join(", ")}`}`);
  }
}

/* eslint-disable @typescript-eslint/no-explicit-any */
function summarize(name: string, b: any): string {
  if (!b || Array.isArray(b)) return JSON.stringify(b).slice(0, 400);
  const claim = (c: any) => `${c.statement} (${c.conversation.title}, ${c.status})`;
  switch (name) {
    case "analyze_pasted_chats":
      return [
        ...(b.answer ? [`답: ${b.answer.answer} (confident=${b.answer.confident})`, ...b.answer.citations.map((c: any) => `  [${c.index}] ${c.role}: ${c.quote}`)] : []),
        `대화 ${b.conversations.length}개: ${b.conversations.map((c: any) => `${c.title}[${c.participants.join("/")}]`).join(", ")}`,
        `관계: ${b.relations.map((r: any) => `${r.from.title}→${r.to.title} ${r.type}`).join(" | ")}`,
        `바뀐 결정: ${b.decisions.filter((d: any) => d.history.length).map((d: any) => `${d.history.map((h: any) => h.statement).join(" → ")} → ${d.current.statement}`).join(" | ") || "없음"}`,
        `열린 질문: ${b.open.filter((c: any) => c.type === "QUESTION").map((c: any) => c.statement).join(" | ")}`,
        `해결: ${b.resolved.map((r: any) => `${r.claim.statement} ⇒ ${r.resolvedBy.statement}`).join(" | ") || "없음"}`,
        `모순: ${b.conflicts.length}건, 안내: ${b.notes.join(" ") || "없음"}`,
        `위키 초안: ${b.wikiDrafts.map((d: any) => `"${d.title}" ${d.content.split("\n").length}줄`).join(", ")}`,
      ].join("\n");
    case "get_analysis_status":
      return JSON.stringify(b);
    case "get_conversation_map":
      return `흐름: ${b.flows.map((f: any) => `${f.title}(${f.conversationCount})`).join(", ")} / 관계 ${b.relations.length}개 / 무관 대화 ${b.unlinkedConversations}개`;
    case "trace_topic":
      return [`현재: ${b.current ? claim(b.current) : "없음"}`, ...b.timeline.map((t: any) => `- ${t.at ? kstDate(new Date(t.at)) : ""} ${t.change ?? ""} ${t.claim.statement}`)].join("\n");
    case "list_open_threads":
      return [...b.open.map((c: any) => `- ${claim(c)}`), `최근 해결 ${b.recentlyResolved.length}건`].join("\n");
    case "find_related":
      return [...b.related.map((r: any) => `- ${r.conversation.title}: ${r.why}`), ...b.conflicts.map((c: any) => `⚠ ${claim(c.claim)}: ${c.explanation}`)].join("\n");
    case "get_page":
      return `${b.title} v${b.version}, 인용 ${b.citations.length}개\n${b.content.split("\n").slice(0, 8).join("\n")}\n…`;
    case "ask_wiki":
      return `${b.answer}\n근거 ${b.citations.length}개, confident=${b.confident}`;
  }
  return JSON.stringify(b).slice(0, 400);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
