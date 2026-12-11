import { z } from "zod";
import type { EngineLlm } from "../engine/llm.js";
import { speakerOf, kstDate } from "../engine/text.js";
import { bigrams, coverage, wordCoverage, type GraphIndex } from "./graph.js";

export const AnswerOutput = z.object({
  answer: z.string().describe("근거 번호 [1], [2]를 붙인 한국어 답변"),
  used: z.array(z.number().int()).describe("답에 쓴 근거 번호"),
  confident: z.boolean().describe("근거만으로 답할 수 있었으면 true"),
});

const STATUS_KO = { ACTIVE: "유효", SUPERSEDED: "바뀜", RESOLVED: "해결됨" } as const;
const TYPE_KO = { DECISION: "결정", IDEA: "아이디어", TODO: "할 일", QUESTION: "질문", FACT: "사실" } as const;

/**
 * 보관함의 기록으로 질문에 답한다. 질문의 낱말이 기록·주제·흐름 제목에 얼마나 나오는지로 기록을 고르고,
 * 기록에 안 잡힌 세부(금액 등)를 위해 질문과 겹치는 원문 메시지도 근거로 준다.
 */
export async function askWiki(ix: GraphIndex, llm: EngineLlm, question: string) {
  const { question: _q, citations, ...rest } = await answer(ix, llm, question, { maxClaims: 24, minScore: 0.34, system: ARCHIVE_ANSWER_SYSTEM });
  return { ...rest, citations: citations.map(({ conversation: _c, ...c }) => c) };
}

/** 붙여 넣은 대화용 지시문: 정리된 기록에 원문 메시지를 섞어 주고, 바뀐 것·안 끝난 것을 덧붙이게 한다. */
export const PASTED_ANSWER_SYSTEM = `사용자가 붙여 넣은 대화(단톡방 등)에 대해 묻습니다. 함께 주는 근거 목록만으로 답하세요.
- 근거에는 정리된 기록과 원문 메시지(종류: 원문)가 섞여 있습니다. 금액·날짜·이름 같은 세부는 원문 메시지로 확인합니다.
- 첫 문장에서 질문에 바로 답합니다. 지금 유효한 내용을 먼저 말합니다.
- 그 결정이 중간에 바뀌었으면 언제 무엇에서 무엇으로 바뀌었는지 한 문장으로 덧붙입니다.
- 질문과 직접 관련된 질문·할 일이 아직 열려 있으면(상태: 유효) 마지막 문장에 아직 정해지지 않았다고 덧붙입니다.
- 질문과 관련 없는 이력은 늘어놓지 않습니다. 2~4문장으로 답합니다.
- 근거에 없는 내용은 지어내지 않습니다. 기록에 없으면 없다고 한 문장으로 말하고, 가장 가까운 내용이 있으면 하나만 덧붙이고, confident를 false로 둡니다.
- 문장 끝에 근거 번호를 [1]처럼 붙입니다. 문장마다 가장 직접적인 근거 한두 개만 붙입니다.`;

/** 보관함용: 같은 규칙에 대화 제목을 함께 본다. */
export const ARCHIVE_ANSWER_SYSTEM = PASTED_ANSWER_SYSTEM.replace(
  "사용자가 붙여 넣은 대화(단톡방 등)에 대해 묻습니다.",
  "사용자가 보관해 둔 과거 대화(AI와 나눈 대화, 단톡방)에 대해 묻습니다. 근거마다 날짜와 대화 제목이 붙어 있습니다.",
);

const MAX_CLAIMS = 60;
const MAX_MESSAGES = 24;

/**
 * 붙여 넣은 대화에 대한 질문에 답한다 ("회비 얼마로 하기로 했지?").
 * 대화가 짧으므로 정리된 기록은 거의 다 주고, 기록에 안 잡힌 세부를 위해 질문과 겹치는 원문 메시지와 그 앞뒤도 준다.
 */
export function answerPasted(ix: GraphIndex, llm: EngineLlm, question: string) {
  return answer(ix, llm, question, { maxClaims: MAX_CLAIMS, minScore: 0, system: PASTED_ANSWER_SYSTEM });
}

async function answer(ix: GraphIndex, llm: EngineLlm, question: string, opts: { maxClaims: number; minScore: number; system: string }) {
  const q = bigrams(question);
  // 기록에 실제로 나오는 낱말만으로 잰다 ("얼마", "정했지" 같은 말에 점수가 깎이지 않게).
  const flowTitle = new Map(ix.g.flows.map((f) => [f.id, f.title]));
  const textOf = (c: { statement: string; subject: string; conversationId: string }) =>
    `${c.statement} ${c.subject} ${flowTitle.get(ix.flowOf.get(c.conversationId) ?? "") ?? ""}`;
  const vocab = new Set<string>();
  for (const c of ix.claim.values()) for (const b of bigrams(textOf(c))) vocab.add(b);
  const claims = [...ix.claim.values()]
    .map((c) => ({
      c,
      s: Math.max(wordCoverage(question, bigrams(textOf(c)), vocab), coverage(q, bigrams(c.statement)), coverage(q, bigrams(c.subject)) * 0.9),
    }))
    .filter((x) => x.s >= opts.minScore)
    .sort((a, b) => b.s - a.s || a.c.id.localeCompare(b.c.id))
    .slice(0, opts.maxClaims)
    .map((x) => x.c);

  // 원문 메시지: 질문의 낱말이 나오는 메시지 상위 10개와 그 앞뒤 한 개씩
  const all = [...ix.conv.values()].flatMap((conv) => conv.messages.map((m, i) => ({ conv, m, i })));
  const known = new Set<string>();
  for (const x of all) for (const b of bigrams(x.m.content)) known.add(b);
  const hits = all
    .map((x) => ({ x, s: wordCoverage(question, bigrams(x.m.content), known) }))
    .filter((h) => h.s > 0)
    .sort((a, b) => b.s - a.s || ix.byTime(a.x.conv.id, b.x.conv.id) || a.x.i - b.x.i)
    .slice(0, 10);
  const keep = new Set<string>();
  for (const { x } of hits) for (const d of [-1, 0, 1]) if (x.conv.messages[x.i + d]) keep.add(`${x.conv.id}:${x.i + d}`);
  // 정리된 기록의 근거로 이미 들어가는 메시지는 다시 넣지 않는다.
  const claimed = new Set(claims.map((c) => `${c.conversationId}:${c.evidence.messageSeq}`));
  const messages = all.filter((x) => keep.has(`${x.conv.id}:${x.i}`) && !claimed.has(`${x.conv.id}:${x.m.seq}`)).slice(0, MAX_MESSAGES);

  type Item = { conversationId: string; seq: number; line: string; role: string; quote: string };
  const dateOf = (id: string) => {
    const at = ix.conv.get(id)?.startedAt;
    return at ? kstDate(at) : "날짜 없음";
  };
  // 붙여 넣은 대화는 제목이 방 이름+날짜라 생략하고, 보관함은 대화 제목을 붙인다.
  const titled = (id: string) => (opts.system === ARCHIVE_ANSWER_SYSTEM ? `, "${ix.conv.get(id)?.title ?? id}"` : "");
  const items: Item[] = [
    ...claims.map((c) => {
      const ev = ix.evidenceRef(c.evidence);
      return {
        conversationId: c.conversationId,
        seq: c.evidence.messageSeq,
        line: `(${dateOf(c.conversationId)}${titled(c.conversationId)}, ${TYPE_KO[c.type]}, ${STATUS_KO[ix.status(c.id)]}) ${c.statement}`,
        role: ev.role,
        quote: ev.quote,
      };
    }),
    ...messages.map(({ conv, m }) => ({
      conversationId: conv.id,
      seq: m.seq,
      line: `(${dateOf(conv.id)}${titled(conv.id)}, 원문) ${speakerOf(m)}: ${m.content.slice(0, 300)}`,
      role: speakerOf(m),
      quote: m.content.slice(0, 200),
    })),
  ].sort((a, b) => ix.byTime(a.conversationId, b.conversationId) || a.seq - b.seq || a.line.localeCompare(b.line));

  if (items.length === 0) return { question, answer: "대화에서 이 질문과 관련된 내용을 찾지 못했습니다.", confident: false, citations: [] };

  const { data } = await llm.generate({
    task: "answer",
    system: opts.system,
    input: `질문: ${question}\n\n근거:\n${items.map((it, i) => `[${i + 1}] ${it.line}`).join("\n")}`,
    schema: AnswerOutput,
    maxTokens: 3000,
  });

  // 답에 실제로 나온 번호만, 나온 순서대로 1부터 다시 매긴다.
  const renumber = new Map<number, number>();
  const answer = data.answer.trim().replace(/\[(\d+)\]/g, (_, d: string) => {
    const n = Number(d);
    if (n < 1 || n > items.length) return "";
    if (!renumber.has(n)) renumber.set(n, renumber.size + 1);
    return `[${renumber.get(n)}]`;
  });
  return {
    question,
    answer,
    confident: data.confident,
    citations: [...renumber].map(([n, index]) => {
      const it = items[n - 1]!;
      return { index, conversationId: it.conversationId, messageSeq: it.seq, role: it.role, quote: it.quote, conversation: ix.conv.get(it.conversationId)?.title ?? it.conversationId };
    }),
  };
}
