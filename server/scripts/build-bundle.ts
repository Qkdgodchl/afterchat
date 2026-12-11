/**
 * 번들 만들기 (개발 환경 전용): 운영 서버가 외부 DB·외부 모델 없이 돌도록, 데모 보관함과 예시 대화의 분석 결과를
 * server/data/bundle.json 하나로 묶는다. 빌더 이미지에는 이 파일만 들어간다.
 *
 *   npm run bundle:build
 *
 * - 데모 보관함(가상 인물의 대화 38개): 개발 DB에서 대화·기록·관계·흐름·위키 문서·제안을 읽는다.
 * - 미리 분석한 결과: 기획서 시나리오와 인사말 예시 질문을 실제로 돌려, 그때 쓰인 LLM 결과만 담는다
 *   (개발 DB의 캐시에 있으면 그대로, 없으면 이때 Claude API로 계산한다). 가상 대화만 넣고, 사용자가 붙여 넣은 대화의 캐시는 넣지 않는다.
 */
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../src/config.js";
import { getDb, closeDb } from "../src/db.js";
import { AnthropicProvider } from "../src/llm/anthropic.js";
import { CachedLlm, makeVersionOf, PrismaLlmCacheStore, type CacheEntry, type LlmCacheStore } from "../src/llm/cache.js";
import { loadGraph } from "../src/store/analysis.js";
import { analyzePastedChats } from "../src/tools/paste.js";
import { askWiki } from "../src/views/answer.js";
import { GraphIndex } from "../src/views/graph.js";
import { analysisSummary } from "../src/views/map.js";
import { findRelated } from "../src/views/related.js";
import type { Bundle, BundlePage, BundleProposal } from "../src/offline/bundle.js";
/** scripts/seed-demo.ts와 같은 값 (그 파일을 import하면 시드가 실행되므로 옮겨 적는다) */
const DEMO_WORKSPACE_ID = "00000000-0000-4000-8000-00000000de00";

const here = dirname(fileURLToPath(import.meta.url));
const fixtures = join(here, "..", "..", "fixtures", "paste");
const out = join(here, "..", "data", "bundle.json");

/** 캐시에서 읽거나 새로 쓴 항목을 모두 기록한다. */
class RecordingStore implements LlmCacheStore {
  readonly used = new Map<string, CacheEntry>();
  constructor(private readonly inner: LlmCacheStore) {}
  async get(key: string) {
    const e = await this.inner.get(key);
    if (e) this.used.set(key, e);
    return e;
  }
  async set(key: string, entry: CacheEntry) {
    await this.inner.set(key, entry);
  }
}

/** 데모 보관함에 묻는 문장 (ask_wiki). 기획서 시나리오, 인사말 예시, 자주 바꿔 묻는 말. */
const DEMO_QUESTIONS = [
  "동기 송년회 회비 얼마로 정했지?",
  "송년회 회비 얼마로 정했지?",
  "송년회 회비 얼마야?",
  "동기 송년회 장소 어디로 정했어?",
  "송년회 어디서 해?",
  "인앱결제 어떻게 하기로 했지?",
  "결제 어떻게 하기로 했지?",
  "독서 앱 가격 얼마로 정했지?",
  "독서 앱 출시 플랫폼 뭐로 정했지?",
  "교토 여행 숙소 어디로 정했어?",
  "스터디 발표 자료 어디에 모으기로 했어?",
  "블로그 초안 언제까지 쓰기로 했지?",
  "이직 준비 어디까지 했어?",
];

/** 새 계획 점검 (find_related) */
const RELATED_TEXTS = [
  "독서 앱을 안드로이드부터 출시하려는데 괜찮을까?",
  "독서 앱 안드로이드부터 출시할까?",
  "안드로이드부터 출시할까?",
  "책갈피 앱 월 구독을 다시 넣을까?",
];

/** 예시 대화와 그 대화에 묻는 문장 (analyze_pasted_chats). question 없음(정리·공지)도 함께 돈다. */
async function pasteCases(): Promise<{ text: string; questions: string[] }[]> {
  const club = await readFile(join(fixtures, "club-trip.txt"), "utf8");
  const team = await readFile(join(fixtures, "team-chat.txt"), "utf8");
  const workout = await readFile(join(fixtures, "ai-workout.txt"), "utf8");
  const clubQs = [
    "예시 동아리 단톡방에서 회비 얼마로 하기로 했어?",
    "예시 동아리 단톡방 회비 얼마야?",
    "회비 얼마로 하기로 했어?",
    "회비 얼마로 하기로 했지?",
    "누가 뭐 하기로 했는데 아직 안 됐어?",
    "숙소 어디로 바뀌었어?",
    "교통은 어떻게 하기로 했어?",
  ];
  const teamQs = ["DB 뭐로 하기로 했지?", "예시 팀플 단톡방에서 DB 뭐로 하기로 했어?", "프레임워크 뭐로 정했어?"];
  return [
    { text: "sample:club-trip", questions: clubQs },
    { text: club, questions: clubQs.filter((q) => !q.startsWith("예시")) },
    { text: "sample:team-chat", questions: teamQs },
    { text: team, questions: teamQs.filter((q) => !q.startsWith("예시")) },
    { text: workout, questions: ["운동 일정 지금 어떻게 돼?", "운동 요일 언제로 바꿨지?"] },
  ];
}

async function main() {
  const config = loadConfig();
  const db = getDb();
  const provider = new AnthropicProvider({
    model: config.LLM_MODEL,
    effort: config.LLM_EFFORT,
    apiKey: config.ANTHROPIC_API_KEY || undefined,
    baseURL: config.LLM_BASE_URL,
    timeoutMs: config.LLM_TIMEOUT_MS,
  });
  const versionParams = { revision: config.PIPELINE_REVISION, provider: provider.name, model: provider.model, effort: config.LLM_EFFORT };
  const rec = new RecordingStore(new PrismaLlmCacheStore(db));
  let calls = 0;
  const llm = new CachedLlm({
    provider: { name: provider.name, model: provider.model, generate: (req) => (calls++, provider.generate(req)) },
    store: rec,
    maxConcurrent: 24,
    versionOf: makeVersionOf(versionParams),
  });

  // 1) 데모 보관함
  const graph = await loadGraph(db, DEMO_WORKSPACE_ID);
  if (graph.conversations.length === 0) throw new Error("개발 DB에 데모 보관함이 없습니다 (npm run seed:demo).");
  const ix = new GraphIndex(graph);
  const status: Bundle["status"] = {
    status: "DONE",
    conversations: { total: graph.conversations.length, analyzed: graph.conversations.length, failed: 0 },
    summary: analysisSummary(ix),
  };

  const pageRows = await db.wikiPage.findMany({
    where: { workspaceId: DEMO_WORKSPACE_ID, status: "ACTIVE" },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  const pages: BundlePage[] = [];
  for (const p of pageRows) {
    const v = await db.wikiPageVersion.findUniqueOrThrow({
      where: { pageId_version: { pageId: p.id, version: p.currentVersion } },
      include: { citations: true },
    });
    pages.push({
      id: p.id,
      title: p.title,
      flowId: p.flowId,
      createdAt: p.createdAt.toISOString(),
      version: v.version,
      summary: v.summary,
      content: v.content,
      citations: v.citations.map((c) => ({ anchor: c.anchor, claimId: c.claimId })),
    });
  }
  const proposalRows = await db.proposal.findMany({ where: { workspaceId: DEMO_WORKSPACE_ID }, orderBy: [{ createdAt: "desc" }, { id: "asc" }] });
  const proposals: BundleProposal[] = proposalRows.map((p) => {
    const d = p.draft as { title: string; summary: string; content: string; citations: { claimId: string }[] };
    return {
      id: p.id,
      kind: p.kind,
      status: p.status,
      createdAt: p.createdAt.toISOString(),
      rationale: p.rationale,
      draft: { title: d.title, summary: d.summary, content: d.content },
      targetPageId: p.targetPageId,
      citationClaimIds: d.citations.map((c) => c.claimId),
    };
  });

  // 2) 미리 분석: 시나리오를 실제로 돌려 쓰인 결과만 기록한다
  for (const q of DEMO_QUESTIONS) {
    const r = await askWiki(ix, llm, q);
    console.log(`ask_wiki  ${q} → ${r.answer.slice(0, 60).replace(/\n/g, " ")}`);
  }
  for (const t of RELATED_TEXTS) {
    const r = await findRelated(ix, llm, t, 5);
    console.log(`related   ${t} → 충돌 ${r.conflicts.length}개`);
  }
  for (const c of await pasteCases()) {
    for (const question of [undefined, ...c.questions]) {
      const r = await analyzePastedChats(llm, { text: c.text, question });
      const label = c.text.startsWith("sample:") ? c.text : `원문 ${c.text.length}자`;
      console.log(`paste     ${label} ${question ?? "(정리)"} → ${r.answer?.answer.slice(0, 50).replace(/\n/g, " ") ?? `결정 ${r.decisions.length}개`}`);
    }
  }

  const bundle: Bundle = {
    version: 1,
    builtAt: new Date().toISOString(),
    versionParams,
    graph,
    status,
    pages,
    proposals,
    llmCache: Object.fromEntries([...rec.used].sort(([a], [b]) => a.localeCompare(b))),
  };
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, JSON.stringify(bundle));
  console.log(`\n${out}\n대화 ${graph.conversations.length}개, 문서 ${pages.length}개, 제안 ${proposals.length}개, 미리 분석한 결과 ${rec.used.size}개, 새 API 호출 ${calls}번`);
  await closeDb();
}

main().catch(async (e) => {
  console.error(e);
  await closeDb();
  process.exit(1);
});
