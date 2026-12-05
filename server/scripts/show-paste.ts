/**
 * 붙여 넣기 분석 결과를 사람이 읽기 좋게 찍는다 (캐시가 있으면 비용 0).
 *   npm run show:paste -- ../fixtures/paste/club-trip.txt
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { readFile } from "node:fs/promises";
import { loadConfig } from "../src/config.js";
import { closeDb, getDb } from "../src/db.js";
import { createLlm } from "../src/llm/index.js";
import { analyzePastedChats } from "../src/tools/paste.js";
const db = getDb();
const o: any = await analyzePastedChats(createLlm(loadConfig(), db), { text: await readFile(process.argv[2]!, "utf8") });
const t = (c: any) => c.title.replace(/.*\((.*)\)/, "$1");
console.log("흐름:", o.flows.map((f: any) => f.title).join(", "));
console.log("관계:\n" + o.relations.filter((r: any) => r.type !== "SAME_PROJECT").map((r: any) => `  ${t(r.from)}→${t(r.to)} ${r.type}: ${r.toClaim ?? r.rationale ?? ""}`.slice(0, 150)).join("\n"));
console.log(`SAME_PROJECT ${o.relations.filter((r: any) => r.type === "SAME_PROJECT").length}개`);
console.log("바뀐 결정:\n" + o.decisions.filter((d: any) => d.history.length).map((d: any) => "  " + [...d.history.map((h: any) => h.statement), d.current.statement].join(" → ")).join("\n"));
console.log("열린 질문:\n" + o.open.map((c: any) => `  [${c.type}] ${c.statement}`).join("\n"));
console.log("해결:\n" + o.resolved.map((r: any) => `  ${r.claim.statement} ⇒ ${r.resolvedBy.statement}`).join("\n"));
console.log("모순:", o.conflicts.length);
await closeDb();
