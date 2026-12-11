/**
 * 답변 생성에 넘기는 기록 날짜가 한국 날짜인지 본다 (서버 0.2.1).
 * "날짜: 2026-10-02"처럼 날짜만 적은 AI 대화는 한국 자정(UTC 전날 15시)으로 읽히므로,
 * UTC 날짜를 자르면 10/1로 하루 앞당겨진다.
 */
import type { z } from "zod";
import { describe, expect, it } from "vitest";
import { HeuristicLlm } from "../scripts/lib/heuristic-llm.js";
import type { EngineLlm } from "../src/engine/index.js";
import type { LlmRequest } from "../src/llm/index.js";
import { analyzePastedChats } from "../src/tools/paste.js";

const AI_CHATS = [
  "제목: 운동 루틴 고민",
  "날짜: 2026-10-02",
  "나: 퇴근하고 헬스 주 3회 하려고. 월수금 어때?",
  "AI: 월수금이면 사이사이 회복할 시간이 있어서 괜찮습니다.",
  "나: 좋아 월수금으로 정할게",
  "---",
  "제목: 헬스 요일 바꾸기",
  "날짜: 2026-10-20",
  "나: 수요일마다 야근이 잡혀서 화목토로 바꿔야겠다",
  "AI: 화목토도 간격이 고르게 나와서 괜찮습니다.",
  "나: 그럼 헬스는 화목토로 바꾼다",
].join("\n");

describe("답변 생성 입력의 날짜", () => {
  it("날짜만 적은 대화도 한국 날짜로 넘긴다", async () => {
    const provider = new HeuristicLlm();
    const inputs: string[] = [];
    const llm: EngineLlm = {
      async generate<S extends z.ZodType>(req: LlmRequest<S>) {
        if (req.task === "answer") inputs.push(req.input);
        return provider.generate(req);
      },
    };
    const out = await analyzePastedChats(llm, { text: AI_CHATS, question: "헬스 무슨 요일에 하기로 했어?" });
    expect(out.answer).toBeTruthy();
    const input = inputs.join("\n");
    expect(input).toContain("(2026-10-02");
    expect(input).toContain("(2026-10-20");
    expect(input).not.toContain("(2026-10-01");
    expect(input).not.toContain("(2026-10-19");
  });
});
