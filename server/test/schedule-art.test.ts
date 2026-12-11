/**
 * 일정 모아 보기(list_schedule)와 글자 그림(관계도·결정 타임라인).
 * LLM 없이 분석 결과만으로 만들므로 같은 보관함이면 글자 하나까지 같아야 한다.
 */
import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DEFAULT_BUNDLE_PATH, loadBundle } from "../src/offline/bundle.js";
import { GraphIndex, type Graph } from "../src/views/graph.js";
import { conversationMap } from "../src/views/map.js";
import { schedule } from "../src/views/schedule.js";
import { traceTopic } from "../src/views/trace.js";

const hasBundle = existsSync(DEFAULT_BUNDLE_PATH);

function tinyGraph(statements: { type: "DECISION" | "TODO" | "QUESTION" | "FACT"; text: string; at: string }[]): GraphIndex {
  const conversations = statements.map((s, i) => ({
    id: `c${i}`,
    title: `대화 ${i}`,
    startedAt: new Date(s.at),
    source: "KAKAO" as const,
    messages: [{ seq: 0, role: "user" as const, authorAlias: "참여자1", content: s.text }],
  }));
  const extractions = statements.map((s, i) => ({
    conversationId: `c${i}`,
    concepts: [],
    claims: [{ id: `k${i}`, conversationId: `c${i}`, type: s.type, subject: "일정", statement: s.text, evidence: { conversationId: `c${i}`, messageSeq: 0, quote: s.text } }],
  }));
  const g = {
    conversations,
    extractions,
    relations: [],
    flows: [{ id: "f1", title: "모임", summary: null, conversationIds: conversations.map((c) => c.id) }],
    claimStatus: {},
  } as unknown as Graph;
  return new GraphIndex(g);
}

describe("일정 읽기", () => {
  it("달이 있는 날짜, 기간, 시각을 읽고 날짜순으로 둔다", () => {
    const ix = tinyGraph([
      { type: "DECISION", text: "모임은 12월 19일 저녁 7시로 정했다.", at: "2026-11-07T12:00:00Z" },
      { type: "DECISION", text: "출사는 12월 13일~14일 1박 2일로 한다.", at: "2026-11-03T12:00:00Z" },
      { type: "TODO", text: "회비는 12/15까지 보낸다.", at: "2026-11-30T12:00:00Z" },
    ]);
    const s = schedule(ix);
    expect(s.asOf).toBe("2026-11-30");
    expect(s.upcoming.map((x) => [x.date, x.until, x.when])).toEqual([
      ["2026-12-13", "2026-12-14", "12/13(일)~12/14(월)"],
      ["2026-12-15", null, "12/15(화)"],
      ["2026-12-19", null, "12/19(토) 저녁 7시"],
    ]);
  });

  it("달 없는 날짜는 같은 흐름의 같은 날에서 달을 빌리고, 날짜가 아닌 숫자는 읽지 않는다", () => {
    const ix = tinyGraph([
      { type: "DECISION", text: "날짜는 12월 13일로 한다.", at: "2026-11-03T12:00:00Z" },
      { type: "DECISION", text: "출발은 13일 오전 7시 정문 앞이다.", at: "2026-11-20T12:00:00Z" },
      { type: "DECISION", text: "7일 무료 체험은 그대로 둔다.", at: "2026-11-21T12:00:00Z" },
      { type: "FACT", text: "하린은 12일, 19일 둘 다 가능하다.", at: "2026-11-22T12:00:00Z" },
      { type: "DECISION", text: "1박 2일로 간다.", at: "2026-11-23T12:00:00Z" },
    ]);
    const s = schedule(ix);
    expect([...s.upcoming, ...s.past].map((x) => x.claim.statement)).toEqual(["날짜는 12월 13일로 한다.", "출발은 13일 오전 7시 정문 앞이다."]);
    expect(s.upcoming[1]!.when).toBe("12/13(일) 오전 7시");
  });

  it("기준 날짜보다 앞선 할 일은 기한이 지났다고 표시하고, 원문에 요일을 썼으면 요일을 붙이지 않는다", () => {
    const ix = tinyGraph([
      { type: "TODO", text: "초안을 11월 1일까지 쓴다.", at: "2026-10-18T12:00:00Z" },
      { type: "FACT", text: "중간발표는 11월 24일 월요일이다.", at: "2026-11-10T12:00:00Z" },
      { type: "DECISION", text: "다음 모임은 12월 5일.", at: "2026-11-28T12:00:00Z" },
    ]);
    const s = schedule(ix);
    expect(s.past.map((x) => [x.when, x.overdue])).toEqual([
      ["11/1(일)", true],
      ["11/24", false],
    ]);
    expect(s.upcoming.map((x) => x.when)).toEqual(["12/5(토)"]);
  });
});

describe.skipIf(!hasBundle)("데모 보관함", () => {
  const ix = new GraphIndex(loadBundle().graph);

  it("다가오는 일정과 기한이 지난 할 일", () => {
    const s = schedule(ix);
    expect(s.upcoming.map((x) => x.when)).toEqual(["12/5(토)", "12/15(화)", "12/19(토)", "12/19(토) 저녁 7시"]);
    expect(s.past.filter((x) => x.overdue).map((x) => x.claim.statement)).toEqual(["1편 초안을 11월 1일까지 작성한다."]);
    expect(schedule(ix)).toEqual(s);
  });

  it("관계도 글자 그림: 흐름별 대화 수와 지금 결정", () => {
    const text = conversationMap(ix).mapText;
    expect(text.split("\n")[0]).toBe("관심 지도 · 대화 38개 · 흐름 5개");
    expect(text).toContain("├─ 책갈피 독서 앱 개발 · 대화 10");
    expect(text).toContain("지금: 월 구독은 없애고 연 구독 29,000원 하나만 두기로 했다.");
    expect(text).not.toContain("같은 프로젝트");
    expect(conversationMap(ix).mapText).toBe(text);
  });

  it("흐름 하나의 관계도는 대화를 시간순으로 늘어놓고 앞 대화와의 관계를 붙인다", () => {
    const flow = ix.g.flows.find((f) => f.title.includes("책갈피"))!;
    const text = conversationMap(ix, flow.id).mapText;
    expect(text.split("\n")[0]).toBe("책갈피 독서 앱 개발 · 대화 10");
    expect(text).toMatch(/10\/3 무료 체험 넣을까 {2}← 결정 바뀜 \(9\/12\)/);
  });

  it("결정 타임라인 글자 그림: 바뀐 자리와 지금 결정", () => {
    const t = traceTopic(ix, "독서 앱 가격 정책");
    expect(t.timelineText).toContain("   ↓ 결정 바뀜");
    expect(t.timelineText).toMatch(/11\/20 월 구독은 없애고 연 구독 29,000원 하나만 두기로 했다\. {2}← 지금/);
  });
});
