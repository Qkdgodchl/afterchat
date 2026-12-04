/**
 * 관계 엔진 평가: 예시 대화 30개를 분석해 정답표와 비교하고, 두 번 돌려 결과가 같은지 확인한다.
 *   npm run eval            (LLM 결과는 DB 캐시에 남아 두 번째부터 비용 없음)
 *   npm run eval -- --once  (한 번만)
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../src/config.js";
import { closeDb, getDb } from "../src/db.js";
import { loadDemoConversations } from "../src/demo/fixtures.js";
import { analyze, type EngineResult } from "../src/engine/index.js";
import { createLlm } from "../src/llm/index.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const demoDir = join(root, "fixtures", "demo");

interface Expected {
  relations: { type: string; from: string; to: string }[];
  flows: { title: string; conversations: string[] }[];
  unrelated: string[];
  hardNegatives: { a: string; b: string; note: string }[];
  openQuestions: { question: string; askedIn: string[] }[];
  resolvedQuestions: { question: string; askedIn: string; resolvedIn: string }[];
}

const pairKey = (a: string, b: string) => [a, b].sort().join("|");
const pct = (n: number, d: number) => (d === 0 ? "-" : `${((100 * n) / d).toFixed(0)}%`);

function fingerprint(r: EngineResult): string {
  const stable = {
    relations: r.relations,
    flows: r.flows,
    claimStatus: r.claimStatus,
    claims: r.extractions.map((e) => e.claims),
  };
  return createHash("sha256").update(JSON.stringify(stable)).digest("hex").slice(0, 16);
}

function score(result: EngineResult, expected: Expected) {
  const lines: string[] = [];
  const types = ["SUPERSEDES", "CONTRADICTS", "RESOLVES", "REFINES", "CONTINUES", "SAME_PROJECT"];
  const exp = new Map(expected.relations.map((r) => [pairKey(r.from, r.to), r.type]));
  const got = new Map(result.relations.map((r) => [pairKey(r.from, r.to), r]));
  const flowOf = new Map<string, string>();
  for (const f of expected.flows) for (const c of f.conversations) flowOf.set(c, f.title);
  const sameFlow = (a: string, b: string) => flowOf.has(a) && flowOf.get(a) === flowOf.get(b);

  lines.push("## 관계 유형별", "", "| 유형 | 정답 | 예측 | 맞음 | 재현율 | 정밀도(엄격) | 정밀도(같은 흐름 허용) |", "|---|---|---|---|---|---|---|");
  for (const t of types) {
    const e = [...exp].filter(([, v]) => v === t);
    const p = [...got].filter(([, v]) => v.type === t);
    const tp = p.filter(([k]) => exp.get(k) === t).length;
    // CONTINUES·SAME_PROJECT는 정답표가 일부 쌍만 적었으므로, 같은 흐름 안의 예측은 틀린 것으로 보지 않는 기준도 함께 본다.
    const lenient = p.filter(([k, v]) => exp.get(k) === t || ((t === "SAME_PROJECT" || t === "CONTINUES") && sameFlow(v.from, v.to))).length;
    lines.push(`| ${t} | ${e.length} | ${p.length} | ${tp} | ${pct(tp, e.length)} | ${pct(tp, p.length)} | ${pct(lenient, p.length)} |`);
  }
  const pairTp = [...got.keys()].filter((k) => exp.has(k)).length;
  const typeTp = [...got].filter(([k, v]) => exp.get(k) === v.type).length;
  const crossFlow = result.relations.filter((r) => !sameFlow(r.from, r.to));
  lines.push(
    "",
    `- 쌍 재현율(유형 무관): ${pairTp}/${exp.size} (${pct(pairTp, exp.size)}), 유형까지 맞음: ${typeTp}/${exp.size} (${pct(typeTp, exp.size)})`,
    `- 후보 단계 재현율: ${[...exp.keys()].filter((k) => result.candidates.some((c) => pairKey(c.a, c.b) === k)).length}/${exp.size} (후보 ${result.candidates.length}쌍)`,
    `- 다른 흐름·무관 대화 사이에 생긴 관계(오탐): ${crossFlow.length}건 ${crossFlow.map((r) => `${r.from}-${r.to}:${r.type}`).join(", ")}`,
    `- 무관 대화에 닿은 관계: ${result.relations.filter((r) => expected.unrelated.includes(r.from) || expected.unrelated.includes(r.to)).length}건`,
    `- 어려운 오답(hard negative) 통과: ${expected.hardNegatives.filter((h) => !got.has(pairKey(h.a, h.b))).length}/${expected.hardNegatives.length}`,
  );

  lines.push("", "## 정답 관계별 결과", "", "| 정답 | 쌍 | 예측 | 기록 단위 |", "|---|---|---|---|");
  for (const r of expected.relations) {
    const g = got.get(pairKey(r.from, r.to));
    const claim = g && (g.fromClaim || g.toClaim) ? `${g.fromClaim ?? "-"} → ${g.toClaim ?? "-"}` : "";
    lines.push(`| ${r.type} | ${r.from}-${r.to} | ${g ? (g.type === r.type ? "✅" : `❌ ${g.type}`) : "❌ 없음"} | ${claim} |`);
  }

  // 흐름: 같은 흐름에 속한 쌍 기준 F1
  const pairs = (groups: string[][]) => {
    const s = new Set<string>();
    for (const g of groups) for (let i = 0; i < g.length; i++) for (let j = i + 1; j < g.length; j++) s.add(pairKey(g[i]!, g[j]!));
    return s;
  };
  const ef = pairs(expected.flows.map((f) => f.conversations));
  const pf = pairs(result.flows.map((f) => f.conversationIds));
  const ftp = [...pf].filter((k) => ef.has(k)).length;
  const prec = pf.size ? ftp / pf.size : 0;
  const rec = ef.size ? ftp / ef.size : 0;
  lines.push(
    "",
    "## 흐름",
    "",
    `- 같은 흐름 쌍 F1: ${((2 * prec * rec) / (prec + rec || 1)).toFixed(2)} (정밀도 ${pct(ftp, pf.size)}, 재현율 ${pct(ftp, ef.size)})`,
    ...result.flows.map((f) => `- ${f.id} "${f.title}": ${f.conversationIds.join(" ")}`),
  );

  // 기록 상태
  const claims = new Map(result.extractions.flatMap((e) => e.claims).map((c) => [c.id, c]));
  const open = [...claims.values()].filter((c) => (c.type === "QUESTION" || c.type === "TODO") && result.claimStatus[c.id]?.status === "ACTIVE");
  lines.push(
    "",
    "## 기록",
    "",
    `- 추출된 기록 ${claims.size}개, 인용 확인 실패로 버린 기록 ${result.extractions.reduce((s, e) => s + e.droppedClaims, 0)}개`,
    `- 대체된 결정: ${Object.entries(result.claimStatus).filter(([, v]) => v.status === "SUPERSEDED").map(([k]) => k).join(", ") || "없음"}`,
    `- 해결된 질문: ${Object.entries(result.claimStatus).filter(([, v]) => v.status === "RESOLVED").map(([k]) => k).join(", ") || "없음"}`,
    `- 열린 질문(정답 ${expected.openQuestions.length}개: ${expected.openQuestions.map((q) => q.askedIn.join("/")).join(", ")})`,
    ...open.filter((c) => c.type === "QUESTION").map((c) => `  - ${c.id} ${c.statement}`),
  );
  return lines.join("\n");
}

async function main() {
  const once = process.argv.includes("--once");
  const config = loadConfig();
  const db = getDb();
  const llm = createLlm(config, db);
  const onlyArg = process.argv.find((a) => a.startsWith("--only="));
  const only = onlyArg ? new Set(onlyArg.slice("--only=".length).split(",")) : null;
  const conversations = (await loadDemoConversations(join(demoDir, "conversations"))).filter((c) => !only || only.has(c.id));
  const expected = JSON.parse(await readFile(join(demoDir, "expected.json"), "utf8")) as Expected;

  const runs: { result: EngineResult; ms: number }[] = [];
  for (let i = 0; i < (once ? 1 : 2); i++) {
    const t = Date.now();
    const result = await analyze(conversations, llm, {
      onProgress: (stage, done, total) => process.stderr.write(`\r[${i + 1}회차] ${stage} ${done}/${total}      `),
    });
    process.stderr.write("\n");
    runs.push({ result, ms: Date.now() - t });
  }

  const first = runs[0]!.result;
  const report = [
    `# 관계 엔진 평가 (${new Date().toISOString()})`,
    "",
    `모델 ${config.LLM_MODEL} / effort ${config.LLM_EFFORT} / revision ${config.PIPELINE_REVISION}`,
    "",
    ...runs.map(
      (r, i) =>
        `- ${i + 1}회차: ${(r.ms / 1000).toFixed(1)}초, LLM 호출 ${r.result.stats.llmCalls}회(캐시 ${r.result.stats.cachedCalls}), 새 토큰 입력 ${r.result.stats.inputTokens} / 출력 ${r.result.stats.outputTokens}, 지문 ${fingerprint(r.result)}`,
    ),
    runs.length > 1 ? `- 재실행 일관성: ${fingerprint(runs[0]!.result) === fingerprint(runs[1]!.result) ? "같음 ✅" : "다름 ❌"}` : "",
    "",
    score(first, expected),
  ].join("\n");

  const outDir = join(root, "server", ".eval");
  await mkdir(outDir, { recursive: true });
  await writeFile(join(outDir, "report.md"), report);
  await writeFile(join(outDir, "result.json"), JSON.stringify(first, null, 2));
  console.log(report);
  await closeDb();
}

main().catch(async (error) => {
  console.error(error);
  await closeDb();
  process.exit(1);
});
