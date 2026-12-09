import type { z } from "zod";
import { resolvePastedText, type Fetcher } from "../capture/fetch-url.js";
import { parsePasted } from "../capture/parsers/pasted.js";
import { analyze, type AnalyzeOptions, type EngineLlm } from "../engine/index.js";
import { speakerOf } from "../engine/text.js";
import { PASTE_LIMITS, type AnalyzePastedChatsInput, type AnalyzePastedChatsOutput } from "../mcp/contracts.js";
import { GraphIndex, type GraphConversation } from "../views/graph.js";
import { answerPasted } from "../views/answer.js";
import { buildNotice } from "../views/notice.js";
import { conflicts, decisions, openThreads, resolved } from "../views/summary.js";
import { buildPage } from "../wiki/page.js";
import { restoreNames, toAliases } from "./names.js";

/** 붙여 넣은 대화를 저장하지 않고 분석한다. 같은 텍스트면 LLM 캐시 덕에 같은 결과가 나온다. */
export async function analyzePastedChats(
  llm: EngineLlm,
  input: z.infer<typeof AnalyzePastedChatsInput>,
  onProgress?: AnalyzeOptions["onProgress"],
  fetcher?: Fetcher,
): Promise<z.infer<typeof AnalyzePastedChatsOutput>> {
  // 원문 대신 예시 단톡방 이름이나 공개 원문 파일 주소 하나만 왔으면 그 원문으로 바꾼다 (에이전트가 긴 원문을 옮겨 적지 않아도 되게).
  const source = await resolvePastedText(input.text, fetcher);
  const { conversations: parsed, notes, names } = parsePasted(source.text, {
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

  if (source.note) notes.unshift(source.note);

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
    // 단톡방에 그대로 올릴 공지 초안 (LLM 없이 분석 결과로 만든다)
    notice: buildNotice(ix),
    // 붙여 넣은 대화는 저장하지 않으므로 인용 번호 대신 본문만 준다 (근거는 decisions·open 등의 evidence에 있다)
    wikiDrafts: result.flows
      .map((f) => buildPage(ix, f.id))
      .filter((d) => d !== null)
      .map((d) => ({ title: d.title, content: d.content.replace(/ \[\d+\]/g, "") })),
  });
}

/** 붙여 넣은 대화의 분석 결과는 보관 기한이 있는 캐시로 남긴다 (원문은 저장하지 않는다). */
function retained(llm: EngineLlm): EngineLlm {
  return { generate: (req) => llm.generate({ ...req, retention: "paste" }) };
}
