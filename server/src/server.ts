import { createApp } from "./app.js";
import { loadConfig } from "./config.js";
import { closeDb, getDb } from "./db.js";
import { AnalysisRunner } from "./jobs/analysis.js";
import { createLlm, pipelineVersion } from "./llm/index.js";
import { invalidateGraph } from "./mcp/server.js";

const config = loadConfig();
const db = getDb();
const llm = createLlm(config, db);
const runner = new AnalysisRunner({ db, llm, pipelineVersion: pipelineVersion(config), onAnalyzed: invalidateGraph });
const app = createApp({ db, mcp: { llm, runner, fallbackToken: config.DEMO_TOKEN } });

const server = app.listen(config.PORT, () => {
  console.log(`afterchat server listening on :${config.PORT}`);
  void runner.resume().catch((e) => console.error("[analysis resume]", e));
});

async function shutdown() {
  server.close();
  await closeDb();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
