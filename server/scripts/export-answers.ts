/**
 * 서비스 예시 앱(web/app/)의 "물어보기" 탭에 넣을 에이전트 실제 답을 만든다.
 * check:endpoint 결과 JSON(docs/contest/endpoint-results/*.json)의 1회차 답을 고치지 않고 그대로 옮긴다.
 *   npx tsx scripts/export-answers.ts                         가장 최근 결과에서 기본 시나리오
 *   npx tsx scripts/export-answers.ts --from=<json> --ids=S1,S2
 * 결과가 로컬 엔드포인트에서 나왔으면 앱에 "로컬 실행"이라고 표시된다.
 */
import { readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { kstDate } from "../src/engine/text.js";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=").slice(1).join("=");

const DEFAULT_IDS = ["S1", "S2", "S3", "S4", "S5", "S6", "S7", "S9"];
const LABEL: Record<string, string> = { S6: "AI와 나눈 대화 3개를 붙여 넣고: 운동 일정 지금 어떻게 돼?" };

async function main() {
  const dir = join(root, "docs", "contest", "endpoint-results");
  const from = arg("from") ?? join(dir, (await readdir(dir)).filter((f) => f.endsWith(".json")).sort().at(-1) ?? "");
  const ids = arg("ids")?.split(",") ?? DEFAULT_IDS;
  // 여러 결과 파일을 줄 수 있다 (쉼표). 같은 시나리오는 뒤 파일이 이긴다.
  const files = from.split(",");
  const byId = new Map<string, any>();
  let at = "";
  // 결과 파일 가운데 하나라도 로컬 실행이면 "로컬 실행"으로 적는다
  let target = "release";
  for (const f of files) {
    const r = JSON.parse(await readFile(f, "utf8"));
    at = r.at > at ? r.at : at;
    if (r.target === "local") target = "local";
    for (const s of r.scenarios) byId.set(s.id, s);
  }
  const items = ids
    .map((id) => byId.get(id))
    .filter((s) => s && s.ok && s.runs?.[0]?.status === 200)
    .map((s) => ({
      id: s.id,
      question: LABEL[s.id] ?? s.question,
      fullInput: s.input,
      answer: s.runs[0].text as string,
      seconds: Math.round(s.runs[0].ms / 100) / 10,
    }));
  const missing = ids.filter((id) => !items.some((x) => x.id === id));
  if (missing.length) console.warn(`결과에 없거나 실패한 시나리오: ${missing.join(", ")}`);
  const [y, m, d] = kstDate(new Date(at)).split("-");
  const pkgVersion = JSON.parse(await readFile(join(root, "server", "package.json"), "utf8")).version as string;
  const promptVersion = /\((v[\d.]+),/.exec(await readFile(join(root, "docs", "agent-prompt.md"), "utf8"))?.[1] ?? "?";
  const data = {
    ranOn: `${Number(m)}/${Number(d)}`,
    // 로컬 실행은 이 저장소의 서버·지시문 판을 적는다 (빌더 운영 판과 같다고 쓰지 않는다)
    where: target === "local" ? `로컬 실행 (서버 ${pkgVersion}, 지시문 ${promptVersion})` : "운영 엔드포인트",
    source: files.map((f) => relative(root, resolve(f))),
    items,
  };
  void y;
  const out = join(root, "web", "app", "answers.js");
  await writeFile(out, `// 에이전트 실제 답 (scripts/export-answers.ts가 check:endpoint 결과에서 옮김, 고치지 않음)\nwindow.AFTERCHAT_ANSWERS = ${JSON.stringify(data)};\n`);
  console.log(`${out}: 답 ${items.length}개 (${data.ranOn} ${data.where})`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
