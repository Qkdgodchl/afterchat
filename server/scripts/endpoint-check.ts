/**
 * 심사위원이 부르는 길(빌더 운영 엔드포인트 → 에이전트 카드 → MCP 서버) 그대로 시나리오를 돌린다.
 * 기획서의 테스트 시나리오(docs/contest/scenarios.json)를 여러 번 보내서
 *   1) 꼭 있어야 하는 사실(must)이 답에 있는지
 *   2) 회차마다 답의 숫자·날짜가 같은지
 *   3) 걸린 시간
 * 을 재고, 실제 답을 docs/contest/endpoint-results/에 남긴다. 기획서의 기대 결과와 시연 영상은 이 파일에서 옮긴다.
 * 첫 회차가 곧 캐시 예열이다. 같은 문장을 다시 보내면 캐시에서 같은 결과가 나와야 한다.
 *
 *   AGENTFLOW_URL='https://<slug>-<hash>.<domain>' AGENTFLOW_API_KEY='…' npm run check:endpoint -- --repeat=3
 *   npm run check:endpoint -- --only=S3,S4        일부만
 *   npm run check:endpoint -- --skip-needs=mcp-v2 서버 0.1.x 배포에서는 예시 이름·주소 시나리오를 건너뛴다 (대신 S1-paste가 돈다)
 *
 * 호출 한도: API 키 하나당 1분 70건, 같은 IP 60초 600건 넘으면 24시간 차단. 이 스크립트는 한 건씩 차례로 보낸다.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

interface Scenario {
  id: string;
  title: string;
  input?: string;
  inputFromFile?: string;
  inputSuffix?: string;
  needs: "any" | "mcp-v2" | "agent-v2";
  must: string[];
  should?: string[][];
  expected: string;
}

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=").slice(1).join("=");

const squash = (s: string) => s.replace(/\s+/g, "");
/** 답에서 숫자가 들어간 낱말(금액·날짜·인원·시각)만 뽑는다. 회차 비교용 */
const facts = (s: string) => [...new Set(s.match(/\d[\d,./~:]*\s*(만원|만|원|일|월|명|시|번|권|개)?/g) ?? [])].map(squash).sort();

async function call(url: string, key: string, input: string): Promise<{ text: string; ms: number; status: number }> {
  const t = Date.now();
  let res: Response;
  let raw: string;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "x-api-key": key, "content-type": "application/json" },
      body: JSON.stringify({ input_value: input, input_type: "chat", output_type: "chat" }),
      signal: AbortSignal.timeout(330_000),
    });
    raw = await res.text();
  } catch (e) {
    // 네트워크 오류·시간 초과도 결과로 남긴다 (점검 전체가 멈추지 않게)
    return { text: `ERROR ${e instanceof Error ? e.message : String(e)}`, ms: Date.now() - t, status: 0 };
  }
  const ms = Date.now() - t;
  if (!res.ok) return { text: `HTTP ${res.status}: ${raw.slice(0, 500)}`, ms, status: res.status };
  try {
    const body = JSON.parse(raw);
    const text = body?.outputs?.[0]?.outputs?.[0]?.results?.message?.text;
    return { text: typeof text === "string" ? text : raw, ms, status: res.status };
  } catch {
    return { text: raw, ms, status: res.status };
  }
}

async function main() {
  const base = process.env.AGENTFLOW_URL;
  const key = process.env.AGENTFLOW_API_KEY;
  if (!base || !key) throw new Error("AGENTFLOW_URL(릴리즈 주소)과 AGENTFLOW_API_KEY를 환경 변수로 주세요. 키는 파일에 남기지 않습니다.");
  const trimmed = base.replace(/\/+$/, "");
  const url = trimmed.endsWith("/agent/v1/run") ? trimmed : `${trimmed}/agent/v1/run`;
  const repeat = Number(arg("repeat") ?? 3);
  const only = arg("only")?.split(",");
  const skip = new Set(arg("skip-needs")?.split(",") ?? []);

  const spec = JSON.parse(await readFile(join(root, "docs", "contest", "scenarios.json"), "utf8")) as { scenarios: Scenario[] };
  const list = spec.scenarios.filter((s) => (!only || only.includes(s.id)) && !skip.has(s.needs));

  const dir = join(root, "docs", "contest", "endpoint-results");
  await mkdir(dir, { recursive: true });
  const file = join(dir, `${new Date().toISOString().replace(/[:.]/g, "-")}.md`);
  const lines: string[] = [`# 엔드포인트 점검 결과`, ``, `- 시각: ${new Date().toISOString()}`, `- 회차: ${repeat}`, ``];
  // 시나리오가 끝날 때마다 파일에 쓴다 (중간에 멈춰도 그때까지의 결과가 남게)
  const flush = () => writeFile(file, lines.join("\n"));
  let allOk = true;
  for (const s of list) {
    const input = s.input ?? `${await readFile(join(root, s.inputFromFile!), "utf8")}${s.inputSuffix ?? ""}`;
    const runs: { text: string; ms: number; status: number }[] = [];
    for (let i = 0; i < repeat; i++) runs.push(await call(url, key, input));

    const mustOk = runs.map((r) => s.must.every((m) => squash(r.text).includes(squash(m))));
    const shouldHit = (s.should ?? []).map((alts) => runs.every((r) => alts.some((a) => squash(r.text).includes(squash(a)))));
    const factSets = runs.map((r) => JSON.stringify(facts(r.text)));
    const same = factSets.every((f) => f === factSets[0]);
    const ok = mustOk.every(Boolean) && runs.every((r) => r.status === 200);
    allOk &&= ok && same;

    const secs = runs.map((r) => (r.ms / 1000).toFixed(1)).join(" / ");
    console.log(`${ok && same ? "✅" : "❌"} ${s.id} ${s.title}  필수 ${mustOk.filter(Boolean).length}/${repeat}  숫자 일치 ${same ? "예" : "아니오"}  초 ${secs}`);

    lines.push(
      `## ${s.id}. ${s.title}`,
      ``,
      `- 입력: ${s.inputFromFile ? `\`${s.inputFromFile}\` 원문 + "${(s.inputSuffix ?? "").trim()}"` : "`" + input.replace(/\n/g, " ⏎ ") + "`"}`,
      `- 필수 사실 ${JSON.stringify(s.must)}: ${mustOk.map((b) => (b ? "있음" : "없음")).join(", ")}`,
      `- 있으면 좋은 사실: ${(s.should ?? []).map((alts, i) => `${alts[0]}${shouldHit[i] ? "○" : "×"}`).join(", ") || "-"}`,
      `- 회차별 숫자 일치: ${same ? "예" : "아니오"}${same ? "" : `\n  ${factSets.map((f, i) => `${i + 1}회: ${f}`).join("\n  ")}`}`,
      `- 걸린 시간(초): ${secs}`,
      `- 기대 결과: ${s.expected}`,
      ``,
      `### 1회차 답`,
      ``,
      runs[0]!.text,
      ``,
    );
    if (runs.some((r) => r.text !== runs[0]!.text)) {
      lines.push(`### 다른 회차 답 (1회차와 문장이 다른 경우만)`, ``);
      runs.forEach((r, i) => i > 0 && r.text !== runs[0]!.text && lines.push(`#### ${i + 1}회차`, ``, r.text, ``));
    }
    await flush();
  }
  await flush();
  console.log(`\n결과 파일: ${file}`);
  console.log(allOk ? "모든 시나리오 통과 ✅" : "확인이 필요한 시나리오가 있습니다 ❌");
  if (!allOk) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
