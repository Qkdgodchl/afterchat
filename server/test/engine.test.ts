import { describe, expect, it } from "vitest";
import type { z } from "zod";
import { selectCandidates } from "../src/engine/candidates.js";
import { groupFlows } from "../src/engine/flows.js";
import { analyze, type EngineConversation, type EngineLlm, type Extraction } from "../src/engine/index.js";
import { locateQuote, normalizeLabel } from "../src/engine/text.js";
import type { LlmRequest } from "../src/llm/types.js";

const conv = (id: string, day: number, ...lines: string[]): EngineConversation => ({
  id,
  title: id,
  startedAt: new Date(Date.UTC(2026, 9, day)),
  messages: lines.map((content, seq) => ({ seq, role: seq % 2 ? "ASSISTANT" : "USER", content })),
});

const ext = (id: string, project: string | null, concepts: [string, number][]): Extraction => ({
  conversationId: id,
  summary: id,
  project,
  concepts: concepts.map(([label, salience]) => ({ label, key: normalizeLabel(label), type: "topic", parent: null, salience })),
  claims: [],
  droppedClaims: 0,
});

describe("인용 확인", () => {
  const c = conv("c1", 1, "가격은 월 3,900원으로 하자", "좋습니다.\n체험 기간도   고려해 보세요");
  it("공백 차이는 무시하고, 다른 메시지에 있으면 순번을 고친다", () => {
    expect(locateQuote(c, 0, "월 3,900원")).toEqual({ seq: 0, quote: "월 3,900원" });
    expect(locateQuote(c, 0, "체험 기간도 고려해")).toEqual({ seq: 1, quote: "체험 기간도 고려해" });
  });
  it("원문에 없으면 null", () => {
    expect(locateQuote(c, 0, "월 4,900원")).toBeNull();
  });
});

describe("후보 선정", () => {
  it("공유 개념·같은 프로젝트로 점수를 매기고 결과가 결정적이다", () => {
    const exts = [
      ext("a", "앱 개발", [["가격 정책", 0.9], ["구독", 0.6]]),
      ext("b", "앱 개발", [["가격 정책", 0.8]]),
      ext("c", null, [["라멘", 0.9]]),
      ext("d", null, [["라멘", 0.2]]),
    ];
    const canon = new Map<string, string>();
    const first = selectCandidates(exts, canon, { topK: 3, minScore: 0.3 });
    // c-d는 한쪽에서 비중이 낮은(0.2) 개념 하나만 겹쳐 기준 점수에 못 미친다.
    expect(first.map((c) => `${c.a}-${c.b}`)).toEqual(["a-b"]);
    expect(first[0]!.shared).toContain(normalizeLabel("가격 정책"));
    expect(selectCandidates([...exts].reverse(), canon, { topK: 3, minScore: 0.3 })).toEqual(first);
  });
  it("같은 뜻으로 묶인 개념은 공유 개념으로 본다", () => {
    const exts = [ext("a", null, [["구독료", 0.9]]), ext("b", null, [["구독 가격", 0.9]])];
    expect(selectCandidates(exts, new Map(), { topK: 3, minScore: 0.1 })).toEqual([]);
    const canon = new Map([[normalizeLabel("구독료"), "x"], [normalizeLabel("구독 가격"), "x"]]);
    expect(selectCandidates(exts, canon, { topK: 3, minScore: 0.1 })).toHaveLength(1);
  });
  it("할 일이 남은 대화는 같은 프로젝트의 바로 뒤 대화와 점수가 낮아도 비교한다", () => {
    // 모임 이야기가 많은 단톡방: 모든 대화가 "송년회"를 공유하고, 점수로는 t1-t4가 상위 1개에 들지 못한다.
    const exts = [
      ext("t1", "송년회", [["송년회", 0.9], ["예약 인원", 0.3]]),
      ext("t2", "송년회", [["송년회", 0.9], ["회비", 0.9]]),
      ext("t3", "송년회", [["송년회", 0.9], ["회비", 0.9]]),
      ext("t4", "송년회", [["송년회", 0.9], ["케이크", 0.9]]),
    ];
    exts[0]!.claims.push({ id: "t1#1", type: "TODO", statement: "예약 인원을 바꾼다", subject: null, evidence: [] } as never);
    const order = new Map([["t1", 0], ["t2", 1], ["t3", 2], ["t4", 3]]);
    const opts = { topK: 1, minScore: 0.1, followUps: 2 };
    const pairs = (o?: Map<string, number>) => selectCandidates(exts, new Map(), opts, new Map(), o).map((c) => `${c.a}-${c.b}`).sort();
    // 점수만으로는 t1과 바로 뒤 대화(t2, t3)를 둘 다 비교하지 않는다.
    expect(pairs()).not.toEqual(expect.arrayContaining(["t1-t2", "t1-t3"]));
    // 시간 순서를 주면 t1의 바로 뒤 두 대화와의 쌍이 더해지고, 나머지 쌍은 그대로다.
    expect(pairs(order)).toEqual([...new Set([...pairs(), "t1-t2", "t1-t3"])].sort());
    // 입력 순서와 무관하게 같은 결과
    expect(selectCandidates([...exts].reverse(), new Map(), opts, new Map(), order)).toEqual(selectCandidates(exts, new Map(), opts, new Map(), order));
  });
});

describe("흐름 묶기", () => {
  it("관계로 이어진 대화를 시간순으로 묶고 혼자인 대화는 뺀다", () => {
    const cs = [conv("x", 3), conv("y", 1), conv("z", 2), conv("w", 4)];
    const rel = (from: string, to: string) => ({ from, to, type: "CONTINUES" as const, fromClaim: null, toClaim: null, rationale: "", confidence: 1, evidence: [] });
    expect(groupFlows(cs, [rel("y", "x"), rel("x", "z")])).toEqual([["y", "z", "x"]]);
  });
});

/** 작업별로 정해진 답을 돌려주는 가짜 LLM */
function fakeLlm(): EngineLlm & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    async generate<S extends z.ZodType>(req: LlmRequest<S>) {
      calls.push(req.task);
      let data: unknown;
      if (req.task === "extract") {
        const isA = req.input.includes('id="a"');
        data = {
          summary: isA ? "월 구독 결정" : "연 구독으로 변경",
          project: "앱 개발",
          concepts: [{ label: "가격 정책", type: "pricing", parent: null, salience: 0.9 }],
          claims: [
            isA
              ? { type: "DECISION", statement: "월 구독 3,900원", subject: "가격 정책", messageSeq: 0, quote: "월 구독 3,900원으로 하자" }
              : { type: "DECISION", statement: "연 구독 29,000원", subject: "가격 정책", messageSeq: 0, quote: "연 구독 29,000원으로 바꾸자" },
            { type: "FACT", statement: "지어낸 인용", subject: "가격 정책", messageSeq: 0, quote: "원문에 없는 말" },
          ],
        };
      } else if (req.task === "canonicalize") {
        data = { groups: [] };
      } else if (req.task === "judge_relation") {
        data = {
          type: "SUPERSEDES",
          fromClaim: "A1",
          toClaim: "B1",
          rationale: "월 구독을 연 구독으로 바꿈",
          confidence: 0.9,
          evidence: [{ side: "B", messageSeq: 0, quote: "연 구독 29,000원으로 바꾸자" }],
          claimUpdates: [{ kind: "CHANGED", fromClaim: "A1", toClaim: "B1", confidence: 0.9 }],
        };
      } else {
        data = { title: "앱 개발", summary: "가격 정책이 바뀌었다." };
      }
      return { data: req.schema.parse(data), model: "fake", usage: { inputTokens: 1, outputTokens: 1 }, cached: false };
    },
  };
}

describe("엔진 전체", () => {
  it("추출 → 판정 → 기록 상태 → 흐름", async () => {
    const llm = fakeLlm();
    const result = await analyze(
      [conv("b", 2, "연 구독 29,000원으로 바꾸자"), conv("a", 1, "월 구독 3,900원으로 하자")],
      llm,
    );
    expect(result.extractions.map((e) => [e.conversationId, e.claims.length, e.droppedClaims])).toEqual([
      ["a", 1, 1],
      ["b", 1, 1],
    ]);
    expect(result.relations).toHaveLength(1);
    expect(result.relations[0]).toMatchObject({ from: "a", to: "b", type: "SUPERSEDES", fromClaim: "a#1", toClaim: "b#1" });
    expect(result.claimStatus["a#1"]).toEqual({ status: "SUPERSEDED", by: "b#1" });
    expect(result.flows).toEqual([{ id: "f1", title: "앱 개발", summary: "가격 정책이 바뀌었다.", conversationIds: ["a", "b"] }]);
    expect(result.stats.llmCalls).toBe(llm.calls.length);
  });
});
