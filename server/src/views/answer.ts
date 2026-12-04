import { z } from "zod";
import type { EngineLlm } from "../engine/llm.js";
import { bigrams, coverage, type GraphIndex } from "./graph.js";

export const AnswerOutput = z.object({
  answer: z.string().describe("근거 번호 [1], [2]를 붙인 한국어 답변"),
  used: z.array(z.number().int()).describe("답에 쓴 근거 번호"),
  confident: z.boolean().describe("근거만으로 답할 수 있었으면 true"),
});

export const ANSWER_SYSTEM = `사용자가 과거 대화 기록에 대해 묻습니다. 함께 주는 근거 목록만으로 답하세요.
- 근거에 없는 내용은 지어내지 않습니다. 근거가 부족하면 아는 만큼만 말하고 confident를 false로 둡니다.
- 문장 끝에 근거 번호를 [1]처럼 붙입니다.
- 결정이 바뀐 경우(상태: 바뀜) 지금 유효한 결정을 먼저 말하고, 이전 결정은 이력으로 덧붙입니다.
- 3~6문장으로 짧게 답합니다.`;

const STATUS_KO = { ACTIVE: "유효", SUPERSEDED: "바뀜", RESOLVED: "해결됨" } as const;
const TYPE_KO = { DECISION: "결정", IDEA: "아이디어", TODO: "할 일", QUESTION: "질문", FACT: "사실" } as const;

export async function askWiki(ix: GraphIndex, llm: EngineLlm, question: string) {
  const q = bigrams(question);
  const picked = [...ix.claim.values()]
    .map((c) => ({ c, s: Math.max(coverage(q, bigrams(c.statement)), coverage(q, bigrams(c.subject)) * 0.9) }))
    .filter((x) => x.s >= 0.25)
    .sort((a, b) => b.s - a.s || a.c.id.localeCompare(b.c.id))
    .slice(0, 20)
    .map((x) => x.c)
    .sort((a, b) => ix.byTime(a.conversationId, b.conversationId) || a.id.localeCompare(b.id));

  if (picked.length === 0) {
    return { answer: "보관된 대화에서 이 질문과 관련된 기록을 찾지 못했습니다.", citations: [], confident: false };
  }

  const lines = picked.map((c, i) => {
    const conv = ix.conv.get(c.conversationId);
    const date = conv?.startedAt ? conv.startedAt.toISOString().slice(0, 10) : "날짜 없음";
    return `[${i + 1}] (${date}, "${conv?.title ?? c.conversationId}", ${TYPE_KO[c.type]}, ${STATUS_KO[ix.status(c.id)]}) ${c.statement}`;
  });
  const { data } = await llm.generate({
    task: "answer",
    system: ANSWER_SYSTEM,
    input: `질문: ${question}\n\n근거:\n${lines.join("\n")}`,
    schema: AnswerOutput,
    maxTokens: 3000,
  });

  const used = [...new Set(data.used)].filter((n) => n >= 1 && n <= picked.length).sort((a, b) => a - b);
  return {
    answer: data.answer.trim(),
    citations: used.map((n) => ({ index: n, ...ix.evidenceRef(picked[n - 1]!.evidence) })),
    confident: data.confident,
  };
}
