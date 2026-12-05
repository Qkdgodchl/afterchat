import { z } from "zod";
import { RelationTypeSchema } from "../mcp/contracts.js";
import type { EngineLlm } from "./llm.js";
import { locateQuote, renderConversation } from "./text.js";
import type { ClaimUpdate, EngineConversation, Evidence, Extraction, Relation } from "./types.js";

export const JudgeOutput = z.object({
  type: z.enum([...RelationTypeSchema.options, "NONE"]),
  fromClaim: z.string().nullable().describe("A의 기록 번호 (예: A2). 기록 단위 관계가 아니면 null"),
  toClaim: z.string().nullable().describe("B의 기록 번호 (예: B1)"),
  rationale: z.string().describe("판단 이유 한두 문장"),
  confidence: z.number().describe("0~1"),
  evidence: z.array(
    z.object({
      side: z.enum(["A", "B"]),
      messageSeq: z.number().int(),
      quote: z.string().describe("그 메시지에서 글자 그대로 복사한 구절"),
    }),
  ),
  claimUpdates: z
    .array(
      z.object({
        kind: z.enum(["CHANGED", "ANSWERED", "DONE", "REPEATED"]),
        fromClaim: z.string().describe("A의 기록 번호"),
        toClaim: z.string().nullable().describe("B의 기록 번호. 해당 기록이 없으면 null"),
        confidence: z.number().describe("0~1"),
      }),
    )
    .describe("A의 기록 중 B에서 상태가 바뀐 것. 없으면 빈 배열"),
});

export const JUDGE_SYSTEM = `같은 사람이 시간 간격을 두고 나눈 두 대화 A(먼저)와 B(나중)를 받습니다. 두 대화 사이의 관계를 하나 고르세요.

관계 유형 (위에 있을수록 우선. 해당하는 것 중 가장 위의 하나만 고릅니다)
- SUPERSEDES (결정 변경): A에서 정한 것을 B에서 바꿨다. B가 이전 결정을 알고 고쳤다 (예: "월 구독 말고 연 구독으로 바꾸자"). fromClaim에 A의 이전 결정, toClaim에 B의 새 결정.
- CONTRADICTS (모순): A와 B의 결정이 서로 맞지 않는데, B는 A의 결정을 언급하거나 바꾼다고 말하지 않는다. 사용자가 모르고 어긋난 상태. fromClaim, toClaim에 두 결정.
- RESOLVES (해결): A에서 결론 없이 남긴 질문·보류 사항에 B가 답을 정했다. fromClaim에 A의 질문, toClaim에 B의 결정.
- REFINES (구체화): A에서 막연했던 아이디어·계획을 B가 구체적인 방법·범위·일정으로 발전시켰다. fromClaim에 A의 아이디어, toClaim에 B의 구체안.
- CONTINUES (이어감): B가 A에서 하던 바로 그 작업을 이어서 한다 (같은 문서 다듬기, 같은 준비의 다음 단계). 같은 일의 후속 세션.
- SAME_PROJECT (같은 프로젝트): 위 관계는 아니지만 같은 구체적인 프로젝트·목표에 속한다.
- NONE: 관계 없음.

주의
- 같은 기술·주제(예: 데이터베이스 인덱스)를 다뤄도 목적이 다른 일(예: 이직용 블로그 vs 스터디 발표)이면 NONE입니다. 관계는 "같은 일"에 대해서만 맺습니다.
- 둘 다 일회성 질문이면 비슷한 소재여도 NONE입니다.
- 기록 번호(A1, B2…)는 아래 기록 목록에 있는 것만 씁니다. 기록 단위 관계(SUPERSEDES, CONTRADICTS, RESOLVES, REFINES)는 가능하면 기록 번호를 채웁니다.
- evidence는 판단의 근거가 되는 메시지 1~3개. quote는 해당 메시지에서 글자 그대로 복사한 5~60자 구절입니다.
- confidence는 근거가 분명하면 0.8 이상, 해석이 필요하면 0.5~0.8, 약하면 0.5 미만.

claimUpdates (관계 유형과 별개로 채웁니다)
관계 유형은 하나만 고르지만, 그 안에서 A의 기록 여러 개가 B에서 바뀔 수 있습니다. A의 기록을 하나씩 보고 B에서 상태가 바뀐 것을 모두 적습니다.
- CHANGED: A의 결정(DECISION)을 B에서 바꿨다. toClaim에 B의 새 결정.
- ANSWERED: A의 질문(QUESTION)에 B에서 답이 정해졌다. toClaim에 B의 결정.
- DONE: A의 할 일(TODO)을 B에서 마쳤거나, 상황이 바뀌어 할 필요가 없어졌다. toClaim에 그것을 보여 주는 B의 기록 (없으면 null).
- REPEATED: A의 질문·할 일이 B에서도 풀리지 않은 채 다시 나온다. toClaim에 B의 같은 질문·할 일.
위 관계 유형에서 fromClaim/toClaim으로 적은 변화도 여기 다시 적습니다. 바뀐 것이 없거나 관계가 NONE이면 빈 배열입니다.`;

function renderClaims(side: "A" | "B", e: Extraction): { text: string; ids: Map<string, string>; types: Map<string, string> } {
  const ids = new Map<string, string>();
  const types = new Map(e.claims.map((c) => [c.id, c.type as string]));
  const lines = e.claims.map((c, i) => {
    const label = `${side}${i + 1}`;
    ids.set(label, c.id);
    return `${label}. [${c.type}] ${c.statement}`;
  });
  return { text: lines.length ? lines.join("\n") : "(없음)", ids, types };
}

export interface JudgeInput {
  a: EngineConversation; // 먼저
  b: EngineConversation; // 나중
  ea: Extraction;
  eb: Extraction;
}

export async function judgePair(llm: EngineLlm, { a, b, ea, eb }: JudgeInput): Promise<Relation | null> {
  const ca = renderClaims("A", ea);
  const cb = renderClaims("B", eb);
  const input = [
    renderConversation(a, "A"),
    `A의 기록\n${ca.text}`,
    renderConversation(b, "B"),
    `B의 기록\n${cb.text}`,
  ].join("\n\n");

  const { data } = await llm.generate({
    task: "judge_relation",
    system: JUDGE_SYSTEM,
    input,
    schema: JudgeOutput,
    maxTokens: 4000,
  });
  if (data.type === "NONE") return null;

  const evidence: Evidence[] = [];
  for (const ev of data.evidence) {
    const conv = ev.side === "A" ? a : b;
    const found = locateQuote(conv, ev.messageSeq, ev.quote);
    if (found && !evidence.some((x) => x.conversationId === conv.id && x.messageSeq === found.seq)) {
      evidence.push({ conversationId: conv.id, messageSeq: found.seq, quote: found.quote });
    }
  }
  // 모든 관계는 원문으로 돌아갈 수 있어야 한다. 근거를 하나도 확인하지 못하면 버린다.
  if (evidence.length === 0) return null;

  return {
    claimUpdates: claimUpdatesOf(data.claimUpdates, ca, cb),
    from: a.id,
    to: b.id,
    type: data.type,
    fromClaim: (data.fromClaim && ca.ids.get(data.fromClaim.trim())) || null,
    toClaim: (data.toClaim && cb.ids.get(data.toClaim.trim())) || null,
    rationale: data.rationale.trim(),
    confidence: Math.min(1, Math.max(0, data.confidence)),
    evidence,
  };
}

/** A 기록의 유형과 맞는 변화만 남긴다 (예: 결정에 ANSWERED는 버림). 같은 A 기록은 처음 것 하나만. */
const KIND_FOR: Record<ClaimUpdate["kind"], string[]> = {
  CHANGED: ["DECISION", "IDEA"],
  ANSWERED: ["QUESTION"],
  DONE: ["TODO"],
  REPEATED: ["QUESTION", "TODO"],
};
function claimUpdatesOf(
  raw: z.infer<typeof JudgeOutput>["claimUpdates"],
  ca: ReturnType<typeof renderClaims>,
  cb: ReturnType<typeof renderClaims>,
): ClaimUpdate[] {
  const out: ClaimUpdate[] = [];
  for (const u of raw) {
    const from = ca.ids.get(u.fromClaim.trim());
    if (!from || out.some((x) => x.fromClaim === from)) continue;
    if (!KIND_FOR[u.kind].includes(ca.types.get(from)!)) continue;
    const to = (u.toClaim && cb.ids.get(u.toClaim.trim())) || null;
    if ((u.kind === "CHANGED" || u.kind === "REPEATED") && !to) continue;
    out.push({ kind: u.kind, fromClaim: from, toClaim: to, confidence: Math.min(1, Math.max(0, u.confidence)) });
  }
  return out;
}
