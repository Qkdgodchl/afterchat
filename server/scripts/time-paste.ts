/**
 * 즉석 분석의 단계별 시간을 잰다. 캐시를 쓰므로 처음 한 번만 실제 시간이 나온다.
 *   npm run time:paste -- ../fixtures/paste/club-trip.txt
 */
import { readFile } from "node:fs/promises";
import { loadConfig } from "../src/config.js";
import { closeDb, getDb } from "../src/db.js";
import { createLlm } from "../src/llm/index.js";
import { analyzePastedChats } from "../src/tools/paste.js";

async function main() {
  const file = process.argv[2];
  if (!file) throw new Error("파일 경로를 주세요");
  const db = getDb();
  const llm = createLlm(loadConfig(), db);
  const t0 = Date.now();
  let last = t0;
  const marks: string[] = [];
  const out = await analyzePastedChats(llm, { text: await readFile(file, "utf8") }, (stage, done, total) => {
    if (done === total || done === 0) {
      const now = Date.now();
      marks.push(`${stage} ${done}/${total} +${((now - last) / 1000).toFixed(1)}초`);
      last = now;
    }
  });
  console.log(marks.join("\n"));
  console.log(`합계 ${((Date.now() - t0) / 1000).toFixed(1)}초, 대화 ${out.conversations.length}개, 관계 ${out.relations.length}개`);
  await closeDb();
}
main().catch(async (e) => {
  console.error(e);
  await closeDb();
  process.exit(1);
});
