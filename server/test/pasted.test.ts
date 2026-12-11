import { describe, expect, it } from "vitest";
import { parsePasted } from "../src/capture/parsers/pasted.js";
import { ImportFormatError } from "../src/capture/normalize.js";

const plain = `제목: 가격 정책 고민
날짜: 2026-11-03
나: 월 구독으로 갈까?
AI: 월 구독이 무난합니다.
다만 무료 체험을 붙이면 좋습니다.
---
나: 연 구독으로 바꾸자
AI： 좋습니다.`;

describe("붙여 넣은 대화", () => {
  it("'---'로 대화를 나누고 화자·제목·날짜를 읽는다", () => {
    const { conversations, notes } = parsePasted(plain);
    expect(notes).toEqual([]);
    expect(conversations).toHaveLength(2);
    const [a, b] = conversations;
    expect(a!.title).toBe("가격 정책 고민");
    expect(a!.startedAt?.toISOString()).toBe("2026-11-02T15:00:00.000Z");
    expect(a!.messages.map((m) => [m.role, m.content])).toEqual([
      ["USER", "월 구독으로 갈까?"],
      ["ASSISTANT", "월 구독이 무난합니다.\n다만 무료 체험을 붙이면 좋습니다."],
    ]);
    expect(b!.title).toBe("붙여 넣은 대화 2");
    expect(b!.messages[1]!.content).toBe("좋습니다.");
    expect(conversations.every((c) => c.source === "PASTE")).toBe(true);
  });

  it("화자 표시가 없으면 메모 한 건으로 본다", () => {
    const { conversations } = parsePasted("회의 메모\n가격은 연 29,000원으로 확정");
    expect(conversations).toHaveLength(1);
    expect(conversations[0]!.messages).toEqual([
      expect.objectContaining({ role: "USER", content: "회의 메모\n가격은 연 29,000원으로 확정" }),
    ]);
  });

  it("카카오톡 내보내기는 카카오톡 파서로 보내고 실명을 가린다", () => {
    const kakao = `2026년 11월 3일 오후 8:01, 김철수 : 이번 주 발표 누가 해?
2026년 11월 3일 오후 8:02, 이영희 : 내가 할게`;
    const { conversations } = parsePasted(kakao, { selfName: "이영희" });
    expect(conversations).toHaveLength(1);
    expect(conversations[0]!.source).toBe("PASTE");
    expect(JSON.stringify(conversations)).not.toContain("김철수");
    expect(conversations[0]!.messages[1]!.authorAlias).toBe("나");
  });

  it("Claude 내보내기 JSON 객체 하나도 받는다", () => {
    const json = JSON.stringify({
      uuid: "u1",
      name: "여행",
      chat_messages: [{ sender: "human", text: "교토 일정 짜줘" }],
    });
    expect(parsePasted(json).conversations[0]!.title).toBe("여행");
  });

  it("상한을 넘으면 자르고 안내를 남긴다", () => {
    const many = Array.from({ length: 5 }, (_, i) => `나: 질문 ${i}`).join("\n---\n");
    const { conversations, notes } = parsePasted(many, { maxConversations: 3 });
    expect(conversations).toHaveLength(3);
    expect(notes[0]).toContain("앞의 3개");
  });

  it("빈 입력은 거절한다", () => {
    expect(() => parsePasted("  \n ")).toThrow(ImportFormatError);
  });

  it("카카오톡 가명 표를 돌려준다 (나는 제외)", () => {
    const kakao = `2026년 11월 3일 오후 8:01, 김철수 : 이번 주 발표 누가 해?
2026년 11월 3일 오후 8:02, 이영희 : 내가 할게`;
    const { names } = parsePasted(kakao, { selfName: "이영희" });
    expect([...names]).toEqual([["참여자1", "김철수"]]);
  });

  it("긴 카카오톡 대화는 최근 부분만 남기고 안내한다", () => {
    const days = Array.from({ length: 10 }, (_, i) => `2026년 11월 ${i + 1}일 오후 8:01, 김철수 : ${"가".repeat(100)}${i}`).join("\n");
    const { conversations, notes } = parsePasted(days, { maxChars: 350 });
    expect(conversations).toHaveLength(3);
    expect(conversations[0]!.title).toContain("2026-11-08");
    expect(notes[0]).toMatch(/2026-11-08 이후만 분석.*7번/);
  });

  it("대화가 너무 여러 번으로 나뉘면 이웃끼리 묶는다", () => {
    const days = Array.from({ length: 6 }, (_, i) => `2026년 11월 ${i + 1}일 오후 8:01, 김철수 : 메시지 ${"가".repeat(i)}`).join("\n");
    const { conversations, notes } = parsePasted(days, { maxConversations: 3 });
    expect(conversations).toHaveLength(3);
    expect(conversations.reduce((n, c) => n + c.messages.length, 0)).toBe(6);
    expect(conversations[0]!.title).toMatch(/\(2026-11-01~2026-11-0\d\)$/);
    expect(notes[0]).toMatch(/6번으로 나뉘어.*3개로 묶어/);
    // 같은 입력이면 같은 결과
    expect(parsePasted(days, { maxConversations: 3 }).conversations).toEqual(conversations);
  });

  it("한 번에 이어진 긴 대화는 오래된 메시지를 뺀다", () => {
    const one = Array.from({ length: 10 }, (_, i) => `2026년 11월 1일 오후 8:${String(i).padStart(2, "0")}, 김철수 : ${"가".repeat(100)}`).join("\n");
    const { conversations, notes } = parsePasted(one, { maxChars: 350 });
    expect(conversations).toHaveLength(1);
    expect(conversations[0]!.messages).toHaveLength(3);
    expect(notes[0]).toMatch(/최근 부분만/);
  });
});

describe("붙여 넣은 대화 글자 수 상한 (카카오톡이 아닌 대화)", () => {
  const block = (i: number, n: number) => `제목: 대화 ${i}\n나: ${"가".repeat(n)}\nAI: 네`;

  it("넘치면 앞쪽 대화부터 빼고 안내를 남긴다", () => {
    const text = [block(1, 30), block(2, 30), block(3, 30)].join("\n---\n");
    const { conversations, notes } = parsePasted(text, { maxChars: 70 });
    expect(conversations.map((c) => c.title)).toEqual(["대화 2", "대화 3"]);
    expect(notes).toEqual(["대화가 길어 앞쪽 대화 1개는 빼고 뒤쪽 2개만 분석했습니다."]);
  });

  it("대화 하나가 넘치면 앞쪽 메시지를 뺀다", () => {
    const text = `나: ${"가".repeat(50)}\nAI: ${"나".repeat(10)}\n나: ${"다".repeat(10)}`;
    const { conversations, notes } = parsePasted(text, { maxChars: 30 });
    expect(conversations[0]!.messages.map((m) => m.content.length)).toEqual([10, 10]);
    expect(notes).toEqual(["대화가 길어 앞쪽 1곳은 빼고 최근 부분만 분석했습니다."]);
  });

  it("상한 안이면 그대로 둔다", () => {
    const { conversations, notes } = parsePasted(block(1, 10), { maxChars: 100 });
    expect(conversations).toHaveLength(1);
    expect(notes).toEqual([]);
  });
});

describe("메시지 하나가 상한보다 긴 경우", () => {
  it("그 메시지의 뒤쪽(최근) 부분만 남긴다", () => {
    const { conversations, notes } = parsePasted(`나: ${"가".repeat(20)}${"나".repeat(20)}`, { maxChars: 20 });
    expect(conversations[0]!.messages[0]!.content).toBe("나".repeat(20));
    expect(notes).toEqual(["대화가 길어 앞쪽 1곳은 빼고 최근 부분만 분석했습니다."]);
  });
});

describe("즉석 분석 입력 안내", () => {
  const noLlm = {} as never; // 안내로 끝나면 LLM을 부르지 않는다

  it("원문이 비면 검증 오류 대신 날짜 구간을 골라 달라는 안내를 낸다", async () => {
    const { analyzePastedChats, PasteInputError, EMPTY_PASTE_MESSAGE } = await import("../src/tools/paste.js");
    for (const text of [undefined, "", "   \n "]) {
      await expect(analyzePastedChats(noLlm, { text })).rejects.toThrow(PasteInputError);
    }
    await expect(analyzePastedChats(noLlm, {})).rejects.toThrow(EMPTY_PASTE_MESSAGE);
  });

  it("너무 긴 원문은 최근 구간만 붙여 달라고 안내한다", async () => {
    const { analyzePastedChats, TOO_LONG_PASTE_MESSAGE } = await import("../src/tools/paste.js");
    const { PASTE_LIMITS } = await import("../src/mcp/contracts.js");
    await expect(analyzePastedChats(noLlm, { text: "가".repeat(PASTE_LIMITS.maxInputChars + 1) })).rejects.toThrow(TOO_LONG_PASTE_MESSAGE);
  });
});
