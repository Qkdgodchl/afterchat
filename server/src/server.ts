import { createApp } from "./app.js";
import { loadConfig } from "./config.js";
import { closeDb, getDb } from "./db.js";

const config = loadConfig();
const app = createApp({ db: getDb() });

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
