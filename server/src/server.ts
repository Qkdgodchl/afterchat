import { createApp } from "./app.js";
import { loadConfig } from "./config.js";
import { closeDb, getDb } from "./db.js";
import { createLlm } from "./llm/index.js";

const config = loadConfig();
const db = getDb();
const app = createApp({ db, llm: createLlm(config, db) });

const server = app.listen(config.PORT, () => {
  console.log(`afterchat server listening on :${config.PORT}`);
});

async function shutdown() {
  server.close();
  await closeDb();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
