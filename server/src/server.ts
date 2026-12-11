import { createApp } from "./app.js";
import { loadConfig } from "./config.js";

const config = loadConfig();

/** 번들 모드(기본): 외부 DB·외부 모델 없이 서버 이미지 안의 미리 분석한 결과만으로 돈다. */
async function startBundle() {
  const { loadBundle } = await import("./offline/bundle.js");
  const { createBundledLlm } = await import("./offline/llm.js");
  const bundle = loadBundle();
  const llm = createBundledLlm(config, bundle);
  const app = createApp({ mcp: { llm, bundle } });
  const server = app.listen(config.PORT, () => {
    console.log(
      `afterchat server (bundle mode) listening on :${config.PORT} — 대화 ${bundle.graph.conversations.length}개, 미리 분석한 결과 ${Object.keys(bundle.llmCache).length}개 (${bundle.builtAt})`,
    );
  });
  const shutdown = () => {
    server.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

/** db 모드: PostgreSQL + Anthropic API (개발·개인 연결용) */
async function startDb() {
  const { closeDb, getDb } = await import("./db.js");
  const { AnalysisRunner } = await import("./jobs/analysis.js");
  const { createLlm, pipelineVersion, purgeExpiredPasteCache } = await import("./llm/index.js");
  const { invalidateGraph } = await import("./mcp/server.js");
  const db = getDb();
  const llm = createLlm(config, db);
  const runner = new AnalysisRunner({ db, llm, pipelineVersion: pipelineVersion(config), onAnalyzed: invalidateGraph });
  const app = createApp({ db, mcp: { llm, runner, fallbackToken: config.DEMO_TOKEN } });

  /** 즉석 분석 캐시 보관 기한 정리: 시작할 때와 하루에 한 번 */
  const purgePasteCache = async () => {
    try {
      const n = await purgeExpiredPasteCache(db);
      if (n > 0) console.log(`[paste cache] expired ${n}`);
    } catch (e) {
      console.error("[paste cache]", e);
    }
  };
  const server = app.listen(config.PORT, () => {
    console.log(`afterchat server (db mode) listening on :${config.PORT}`);
    void runner.resume().catch((e) => console.error("[analysis resume]", e));
    void purgePasteCache();
  });
  setInterval(() => void purgePasteCache(), 24 * 60 * 60 * 1000).unref();
  const shutdown = async () => {
    server.close();
    await closeDb();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

void (config.DATA_MODE === "db" ? startDb() : startBundle()).catch((e) => {
  console.error(e);
  process.exit(1);
});
