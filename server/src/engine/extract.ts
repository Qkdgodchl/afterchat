import { z } from "zod";
import { ClaimTypeSchema } from "../mcp/contracts.js";
import type { EngineLlm } from "./llm.js";
import { locateQuote, normalizeLabel, renderConversation } from "./text.js";
import type { Claim, EngineConversation, Extraction } from "./types.js";

export const ExtractOutput = z.object({
  summary: z.string().describe("대화 내용 한두 문장 요약"),
  project: z
    .string()
    .nullable()
    .describe("이 대화가 속한 프로젝트·목표·일의 이름. 일회성 잡담이면 null"),
  concepts: z.array(
    z.object({
      label: z.string(),
      type: z.string().describe("영어 소문자 한 단어. 예: project, feature, pricing, platform, place, tool, skill, event, person"),
      parent: z.string().nullable().describe("더 넓은 상위 개념 이름. 없으면 null"),
      salience: z.number().describe("이 대화에서의 비중 0~1"),
    }),
  ),
  claims: z.array(
    z.object({
      type: ClaimTypeSchema,
      statement: z.string(),
      subject: z.string().describe("무엇에 관한 것인지. concepts의 label 중 하나"),
      messageSeq: z.number().int().describe("근거 메시지 순번 [n]"),
      quote: z.string().describe("근거 메시지에서 글자 그대로 복사한 구절"),
    }),
  ),
});

export const EXTRACT_SYSTEM = `당신은 사람이 AI·동료와 나눈 대화를 읽고, 나중에 다른 대화와 이어 붙일 수 있도록 핵심을 뽑는 기록 담당자입니다.

출력 항목
- summary: 이 대화에서 무엇을 했는지 한두 문장.
- project: 이 대화가 속한 프로젝트·목표·일의 이름 (예: "가계부 앱 개발", "결혼 준비", "영어 회화 공부", "부산 출장"). 대화에 나온 고유한 이름(앱 이름 등)보다, 그 일을 가장 일반적으로 부르는 이름을 씁니다. 어떤 일에도 속하지 않는 일회성 질문·잡담이면 null.
- concepts: 대화의 핵심 대상 3~8개. 프로젝트, 기능, 결정 대상(가격, 출시 플랫폼, 숙소 등), 기술, 장소처럼 구체적인 명사구. "고민", "질문", "계획"처럼 막연한 말은 넣지 않습니다. 같은 대상은 하나로. parent는 더 넓은 상위 개념 (예: "연 구독" → "가격 정책").
- claims: 나중에 다시 찾아볼 가치가 있는 기록 0~8개. 유형:
  - DECISION: 사용자(또는 단톡방 참여자들)가 정했다고 말한 것. AI의 제안만 있고 사용자가 받아들이지 않았으면 결정이 아닙니다.
  - QUESTION: 이 대화가 끝날 때까지 결론이 나지 않았거나 "보류", "나중에", "아직 모르겠다"로 남긴 질문. 대화 안에서 답이 정해진 질문은 넣지 않습니다.
  - TODO: 하기로 한 일 (담당·기한이 있으면 포함).
  - IDEA: 아직 구체화되지 않은 아이디어.
  - FACT: 이후 판단에 영향을 주는 사실·제약.

statement 규칙
- 한 문장, 원문의 단어와 숫자(금액, 날짜, 횟수)를 그대로 살립니다. 추측하지 않습니다.
- 사람 이름 대신 대화에 적힌 표기(나, 참여자1 등)를 씁니다.

근거 규칙
- messageSeq는 근거가 되는 메시지의 [n] 번호입니다.
- quote는 그 메시지 본문에서 글자 그대로 복사한 5~60자 구절입니다. 바꾸거나 줄이거나 합치지 않습니다. 원문에 없는 인용은 버려집니다.`;

export async function extractConversation(llm: EngineLlm, conv: EngineConversation): Promise<Extraction> {
  const { data } = await llm.generate({
    task: "extract",
    system: EXTRACT_SYSTEM,
    input: renderConversation(conv),
    schema: ExtractOutput,
    maxTokens: 8000,
  });

  const concepts = new Map<string, Extraction["concepts"][number]>();
  for (const c of data.concepts) {
    const key = normalizeLabel(c.label);
    if (!key) continue;
    const salience = Math.min(1, Math.max(0, c.salience));
    const prev = concepts.get(key);
    if (!prev || prev.salience < salience) {
      concepts.set(key, { label: c.label.trim(), key, type: c.type.trim().toLowerCase(), parent: c.parent?.trim() || null, salience });
    }
  }

  const claims: Claim[] = [];
  let dropped = 0;
  for (const c of data.claims) {
    const found = locateQuote(conv, c.messageSeq, c.quote);
    if (!found) {
      dropped++;
      continue;
    }
    claims.push({
      id: `${conv.id}#${claims.length + 1}`,
      conversationId: conv.id,
      type: c.type,
      statement: c.statement.trim(),
      subject: c.subject.trim(),
      evidence: { conversationId: conv.id, messageSeq: found.seq, quote: found.quote },
    });
  }

  return {
    conversationId: conv.id,
    summary: data.summary.trim(),
    project: data.project?.trim() || null,
    concepts: [...concepts.values()].sort((a, b) => b.salience - a.salience || a.key.localeCompare(b.key)),
    claims,
    droppedClaims: dropped,
  };
}
