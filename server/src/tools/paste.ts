import type { z } from "zod";
import { parsePasted } from "../capture/parsers/pasted.js";
import { analyze, type AnalyzeOptions, type EngineLlm } from "../engine/index.js";
import { speakerOf } from "../engine/text.js";
import { PASTE_LIMITS, type AnalyzePastedChatsInput, type AnalyzePastedChatsOutput } from "../mcp/contracts.js";
import { GraphIndex, type GraphConversation } from "../views/graph.js";
import { answerPasted } from "../views/answer.js";
import { conflicts, decisions, openThreads, resolved } from "../views/summary.js";
import { buildPage } from "../wiki/page.js";

/** 붙여 넣은 대화를 저장하지 않고 분석한다. 같은 텍스트면 LLM 캐시 덕에 같은 결과가 나온다. */
export async function analyzePastedChats(
  llm: EngineLlm,
  input: z.infer<typeof AnalyzePastedChatsInput>,
  onProgress?: AnalyzeOptions["onProgress"],
): Promise<z.infer<typeof AnalyzePastedChatsOutput>> {
  const { conversations: parsed, notes, names } = parsePasted(input.text, {
    selfName: input.selfName,
    maxConversations: PASTE_LIMITS.maxConversations,
    maxChars: PASTE_LIMITS.maxChars,
  });

  // id는 붙여 넣은 순서대로 p1, p2… (같은 입력이면 같은 id → 같은 캐시 키)
  const conversations: GraphConversation[] = parsed.map((c, i) => ({
    id: `p${i + 1}`,
    title: c.title,
    startedAt: c.startedAt,
    source: "PASTE",
    messages: c.messages.map((m, seq) => ({ seq, role: m.role, authorAlias: m.authorAlias, content: m.content })),
  }));

  const cached = retained(llm);
  const result = await analyze(conversations, cached, { concurrency: 12, judgeConcurrency: 32, onProgress });
  const ix = new GraphIndex({ conversations, ...result });
  // 질문 속 실제 이름도 가명으로 바꿔서 찾는다 (분석과 캐시에는 가명만 쓴다).
  const question = input.question?.trim();
  const answer = question ? await answerPasted(ix, cached, toAliases(question, names)) : null;

  if (conversations.length === 1) notes.push("대화가 하나라 대화 사이의 관계는 찾지 않았습니다. '---' 줄로 여러 대화를 나눠 붙여 넣으면 관계를 찾습니다.");

  return restoreNames(names, {
    answer: answer && { ...answer, question: question! },
    stored: false as const,
    conversations: conversations.map((c) => ({
      ...ix.convRef(c.id),
      messageCount: c.messages.length,
      participants: [...new Set(c.messages.map(speakerOf))],
    })),
    flows: result.flows.map((f) => ({ title: f.title, summary: f.summary, conversationIds: f.conversationIds })),
    relations: result.relations.map((r) => ix.relationRef(r)),
    decisions: decisions(ix),
    conflicts: conflicts(ix),
    open: openThreads(ix),
    resolved: resolved(ix),
    notes,
    // 붙여 넣은 대화는 저장하지 않으므로 인용 번호 대신 본문만 준다 (근거는 decisions·open 등의 evidence에 있다)
    wikiDrafts: result.flows
      .map((f) => buildPage(ix, f.id))
      .filter((d) => d !== null)
      .map((d) => ({ title: d.title, content: d.content.replace(/ \[\d+\]/g, "") })),
  });
}

/**
 * 결과의 가명(참여자1…)을 실제 이름으로 되돌린다. 이름 표는 이 요청 안에서만 쓰고 저장하지 않는다.
 * 사용자가 붙여 넣은 자기 대화의 이름이라 사용자에게 돌려주는 데만 쓰인다.
 */
function restoreNames<T>(names: Map<string, string>, value: T): T {
  if (names.size === 0) return value;
  const fix = (s: string) => s.replace(/참여자\d+/g, (alias) => names.get(alias) ?? alias);
  const walk = (v: unknown): unknown =>
    typeof v === "string"
      ? fix(v)
      : Array.isArray(v)
        ? v.map(walk)
        : v && typeof v === "object" && !(v instanceof Date)
          ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]))
          : v;
  return walk(value) as T;
}

/** 질문에 나온 실제 이름을 가명으로 바꾼다. 세 글자 한글 이름은 성을 뗀 이름("서진")으로도 찾는다. */
function toAliases(question: string, names: Map<string, string>): string {
  const pairs: Array<[string, string]> = [];
  for (const [alias, real] of names) {
    if (real.length >= 2) pairs.push([real, alias]);
    if (/^[가-힣]{3}$/.test(real)) pairs.push([real.slice(1), alias]);
  }
  pairs.sort((a, b) => b[0].length - a[0].length || a[0].localeCompare(b[0]));
  let out = question;
  for (const [name, alias] of pairs) out = out.split(name).join(alias);
  return out;
}

/** 붙여 넣은 대화의 분석 결과는 보관 기한이 있는 캐시로 남긴다 (원문은 저장하지 않는다). */
function retained(llm: EngineLlm): EngineLlm {
  return { generate: (req) => llm.generate({ ...req, retention: "paste" }) };
}
