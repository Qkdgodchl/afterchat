/**
 * 읽기 전용 데모 보관함을 만든다: 예시 대화 30개 저장 → 분석(캐시 사용) → 결과 저장 → 연결 토큰.
 *   npm run seed:demo                 토큰이 없으면 새로 만들어 한 번 출력
 *   npm run seed:demo -- --rotate     토큰을 새로 발급 (이전 토큰은 폐기)
 */
import { writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { storeConversations } from "../src/capture/store.js";
import { loadConfig } from "../src/config.js";
import { closeDb, getDb } from "../src/db.js";
import { loadDemoConversations } from "../src/demo/fixtures.js";
import { analyze } from "../src/engine/index.js";
import { createLlm, pipelineVersion } from "../src/llm/index.js";
import { GraphIndex } from "../src/views/graph.js";
import { decideProposal, proposeWikiUpdates } from "../src/wiki/store.js";
import { hashToken, newToken } from "../src/mcp/auth.js";
import { loadEngineInput, loadGraph, saveAnalysis } from "../src/store/analysis.js";

export const DEMO_WORKSPACE_ID = "00000000-0000-4000-8000-00000000de00";
const DEMO_EMAIL = "demo@afterchat.local";
const CONNECTION_NAME = "빌더 심사용";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

async function main() {
  const rotate = process.argv.includes("--rotate");
  const config = loadConfig();
  const db = getDb();

  const user = await db.user.upsert({
    where: { email: DEMO_EMAIL },
    create: { email: DEMO_EMAIL, name: "데모", passwordHash: "!" },
    update: {},
  });
  await db.workspace.upsert({
    where: { id: DEMO_WORKSPACE_ID },
    create: { id: DEMO_WORKSPACE_ID, name: "데모 보관함", kind: "PERSONAL", readOnly: true },
    update: { readOnly: true },
  });
  await db.membership.upsert({
    where: { workspaceId_userId: { workspaceId: DEMO_WORKSPACE_ID, userId: user.id } },
    create: { workspaceId: DEMO_WORKSPACE_ID, userId: user.id },
    update: {},
  });

  // AI 대화 30개 + 단톡방(동기 송년회) 8번. 단톡방은 평가용 정답표(fixtures/demo)와 섞이지 않게 따로 둔다.
  const fixtures = [
    ...(await loadDemoConversations(join(root, "fixtures", "demo", "conversations"))),
    ...(await loadDemoConversations(join(root, "fixtures", "demo-kakao", "conversations"))),
  ];
  const stored = await storeConversations(
    db,
    fixtures.map((c) => ({
      source: "DEMO" as const,
      externalId: c.id,
      title: c.title,
      startedAt: c.startedAt,
      messages: c.messages.map((m) => ({ role: m.role, authorAlias: m.authorAlias, content: m.content })),
    })),
    { workspaceId: DEMO_WORKSPACE_ID },
  );
  console.log(`대화 저장: 새로 ${stored.created}, 이미 있음 ${stored.duplicates}`);

  const { conversations, idMap } = await loadEngineInput(db, DEMO_WORKSPACE_ID);
  const result = await analyze(conversations, createLlm(config, db));
  console.log(`분석: LLM 호출 ${result.stats.llmCalls}회 (캐시 ${result.stats.cachedCalls}), 관계 ${result.relations.length}, 흐름 ${result.flows.length}`);
  await saveAnalysis(db, DEMO_WORKSPACE_ID, idMap, result, pipelineVersion(config));
  console.log("분석 결과 저장 완료");

  // 위키: 흐름마다 제안을 만들고 데모 사용자가 모두 승인한 상태로 둔다 (심사위원은 get_page로 바로 본다)
  const ix = new GraphIndex(await loadGraph(db, DEMO_WORKSPACE_ID));
  const { created } = await proposeWikiUpdates(db, DEMO_WORKSPACE_ID, ix);
  const pending = await db.proposal.findMany({ where: { workspaceId: DEMO_WORKSPACE_ID, status: "PENDING" }, orderBy: { createdAt: "asc" } });
  for (const p of pending) await decideProposal(db, DEMO_WORKSPACE_ID, user.id, { proposalId: p.id, decision: "accept" });
  const pages = await db.wikiPage.findMany({ where: { workspaceId: DEMO_WORKSPACE_ID }, select: { title: true, currentVersion: true } });
  console.log(`위키: 새 제안 ${created}, 승인 ${pending.length}, 문서 ${pages.map((p) => `${p.title}(v${p.currentVersion})`).join(", ")}`);

  const existing = await db.connection.findFirst({ where: { workspaceId: DEMO_WORKSPACE_ID, name: CONNECTION_NAME, revokedAt: null } });
  if (existing && !rotate) {
    console.log("연결 토큰: 기존 토큰 유지 (새로 받으려면 --rotate)");
  } else {
    if (existing) await db.connection.update({ where: { id: existing.id }, data: { revokedAt: new Date() } });
    const token = newToken();
    await db.connection.create({
      data: { workspaceId: DEMO_WORKSPACE_ID, userId: user.id, kind: "MCP", name: CONNECTION_NAME, tokenHash: hashToken(token), autoCapture: false },
    });
    // 토큰은 화면에 찍지 않고 git에서 빠지는 파일에만 남긴다.
    const file = join(root, "server", ".demo-token");
    await writeFile(file, `${token}\n`, { mode: 0o600 });
    console.log(`새 연결 토큰을 server/.demo-token 에 저장했습니다 (빌더 MCP 연결의 인증 헤더에 넣을 값).`);
  }
  await closeDb();
}

main().catch(async (e) => {
  console.error(e);
  await closeDb();
  process.exit(1);
});
