/**
 * 오늘(KST) 새로 계산한 LLM 비용과 캐시 상태를 본다. 심사 기간(12/15~12/18)에 하루 한 번 확인한다.
 *   npm run budget:today
 */
import { loadConfig } from "../src/config.js";
import { closeDb, getDb } from "../src/db.js";
import { priceOf, spentToday, startOfKstDay } from "../src/llm/budget.js";

const config = loadConfig();
const db = getDb();
const since = startOfKstDay();
const spent = await spentToday(db);
const rows = await db.llmCache.groupBy({
  by: ["task", "model"],
  where: { createdAt: { gte: since } },
  _count: true,
  _sum: { inputTokens: true, outputTokens: true },
});
const total = await db.llmCache.count();
const paste = await db.llmCache.count({ where: { task: { startsWith: "paste:" } } });

console.log(`오늘 새 계산 비용(추정): $${spent.toFixed(2)} / 하루 상한 $${config.LLM_DAILY_BUDGET_USD}`);
for (const r of rows.sort((a, b) => a.task.localeCompare(b.task))) {
  const [pi, po] = priceOf(r.model);
  const usd = ((r._sum.inputTokens ?? 0) * pi + (r._sum.outputTokens ?? 0) * po) / 1_000_000;
  console.log(`  ${r.task.padEnd(24)} ${String(r._count).padStart(5)}건  $${usd.toFixed(2)}  (${r.model})`);
}
console.log(`캐시 전체 ${total}건 (즉석 분석 ${paste}건, 30일 뒤 삭제)`);
await closeDb();
