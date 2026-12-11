import { describe, expect, it } from "vitest";
import { COMPACT_BUDGET, compactResult } from "../src/mcp/compact.js";

const conv = (n: number) => ({ id: `c${n}`, title: `대화 ${n}`, startedAt: `2026-11-${String(n).padStart(2, "0")}T03:00:00.000Z`, source: "PASTE" });
const claim = (n: number, statement: string) => ({
  id: `k${n}`,
  type: "DECISION",
  statement,
  status: "ACTIVE",
  conversation: conv(n),
  evidence: [{ conversationId: `c${n}`, messageSeq: 0, role: "참여자1", quote: statement }],
});
const rel = (n: number, type: string) => ({
  id: `r${n}`,
  type,
  from: conv(n),
  to: conv(n + 1),
  fromClaim: null,
  toClaim: null,
  rationale: "이유 ".repeat(60),
  confidence: 0.9,
  evidence: [],
});

const paste = {
  stored: false,
  conversations: Array.from({ length: 8 }, (_, i) => ({ ...conv(i + 1), messageCount: 5, participants: ["참여자1"] })),
  flows: [{ title: "출사", summary: "요약", conversationIds: ["c1"] }],
  relations: Array.from({ length: 30 }, (_, i) => rel(i + 1, i % 2 ? "SAME_PROJECT" : "SUPERSEDES")),
  decisions: [{ current: claim(3, "숙소는 게스트하우스"), history: [{ ...claim(2, "숙소는 펜션"), status: "SUPERSEDED" }] }],
  conflicts: [],
  open: [claim(4, "일출 장소 미정")],
  resolved: [],
  notes: [],
  wikiDrafts: [{ title: "출사", content: "# 출사\n본문" }],
};

describe("compactResult", () => {
  it("상한 안에 들고, 결정·열린 질문을 관계보다 먼저 남기며 위키 초안은 뺀다 (공지 초안이 대신함)", () => {
    const text = compactResult("analyze_pasted_chats", paste);
    expect(text.length).toBeLessThanOrEqual(COMPACT_BUDGET);
    const o = JSON.parse(text);
    expect(Object.keys(o).slice(0, 4)).toEqual(["notes", "flows", "relationCounts", "decisions"]);
    expect(o.decisions[0].current).toEqual({
      type: "DECISION",
      statement: "숙소는 게스트하우스",
      conversation: "대화 3 (11/3)",
      quote: '참여자1: "숙소는 게스트하우스"',
    });
    expect(o.decisions[0].history[0].status).toBe("SUPERSEDED");
    expect(o.open).toHaveLength(1);
    expect(o.wikiDrafts).toBeUndefined();
    expect(o.relationCounts).toEqual({ SUPERSEDES: 15, SAME_PROJECT: 15 });
    expect(o.생략.relations).toMatch(/^대화 사이 관계.* [1-9][0-9]*개 /);
    expect(o.stored).toBeUndefined();
  });

  it("관계도는 결정 변경 관계를 같은 프로젝트 관계보다 먼저 남긴다", () => {
    const text = compactResult("get_conversation_map", { flows: [], conversations: [], relations: paste.relations, unlinkedConversations: 0 });
    const o = JSON.parse(text);
    const types = o.relations.map((r: { type: string }) => r.type);
    expect(types.slice(0, 15).every((t: string) => t === "SUPERSEDES")).toBe(true);
    expect(o.생략.relations).toMatch(/^대화 사이 관계.* [1-9][0-9]*개 /);
  });

  it("같은 입력이면 같은 응답", () => {
    expect(compactResult("analyze_pasted_chats", paste)).toBe(compactResult("analyze_pasted_chats", structuredClone(paste)));
  });

  it("목록을 다 덜어도 넘치면 긴 본문을 자른다", () => {
    const text = compactResult("get_page", { id: "p", title: "t", version: 1, summary: "s", content: "가".repeat(10_000), flowId: null, citations: [] });
    expect(text.length).toBeLessThanOrEqual(COMPACT_BUDGET + 200);
    expect(JSON.parse(text).content).toMatch(/이하 .*자 생략/);
  });

  it("답이 길고 인용이 많아도 공지 초안이 잘리지 않고 JSON이 깨지지 않는다", () => {
    const notice = `[공지] 출사 지금 기준 정리\n\n정해진 것\n${"- 숙소는 게스트하우스로 변경 (12/1, 이전: 펜션으로 해요)\n".repeat(25)}`;
    const citations = Array.from({ length: 10 }, (_, i) => ({ n: i + 1, statement: `근거 문장 ${"긴 내용 ".repeat(20)}${i}`, quote: "원문 ".repeat(30) }));
    const answer = { question: "q", answer: "답 ".repeat(800), confident: true, citations };
    const text = compactResult("analyze_pasted_chats", { ...paste, answer, notice });
    expect(text.length).toBeLessThanOrEqual(COMPACT_BUDGET);
    const o = JSON.parse(text);
    expect(o.notice).toBe(notice);
    expect(o.answer.citations.length).toBeGreaterThanOrEqual(1);
  });

  it("공지 초안은 답 다음 맨 앞에 두고, 아무리 길어도 자르지 않는다", () => {
    const notice = `[공지] 출사 지금 기준 정리\n\n정해진 것\n${"- 숙소는 게스트하우스로 변경 (12/1)\n".repeat(40)}`;
    const text = compactResult("analyze_pasted_chats", { ...paste, answer: { question: "q", answer: "a", confident: true, citations: [] }, notice });
    const o = JSON.parse(text);
    expect(Object.keys(o).slice(0, 2)).toEqual(["answer", "notice"]);
    expect(o.notice).toBe(notice);
  });
});

describe("한국 날짜", () => {
  it("ISO 시각은 한국 날짜로 줄인다 (한국 오전 9시 전 대화가 하루 앞당겨지지 않는다)", () => {
    const map = { flows: [{ id: "f1", title: "책갈피", conversationCount: 2, firstAt: "2026-09-02T23:30:00.000Z", lastAt: "2026-11-28T03:00:00.000Z" }] };
    const out = compactResult("get_conversation_map", map);
    expect(out).toContain("2026-09-03");
    expect(out).not.toContain("2026-09-02");
    expect(out).toContain("2026-11-28");
  });
});
