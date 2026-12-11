/**
 * 따라잡기(catch_up)와 사람별 약속 장부(list_commitments).
 * LLM 없이 분석 결과만으로 만들므로 같은 보관함이면 글자 하나까지 같아야 한다.
 */
import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DEFAULT_BUNDLE_PATH, loadBundle } from "../src/offline/bundle.js";
import { catchUp, parseSince } from "../src/views/catchup.js";
import { commitments } from "../src/views/commitments.js";
import { GraphIndex, type Graph } from "../src/views/graph.js";

const hasBundle = existsSync(DEFAULT_BUNDLE_PATH);

describe("따라잡기 날짜 읽기", () => {
  it("여러 날짜 표기를 읽고, 연도가 없으면 마지막 대화 날짜 기준으로 정한다", () => {
    expect(parseSince("2026-11-20", "2026-11-30")).toBe("2026-11-20");
    expect(parseSince("11/20", "2026-11-30")).toBe("2026-11-20");
    expect(parseSince("11월 20일부터", "2026-11-30")).toBe("2026-11-20");
    expect(parseSince("12/25", "2026-11-30")).toBe("2026-12-25");
    expect(parseSince("12/20", "2026-01-10")).toBe("2025-12-20");
    expect(parseSince("2/30", "2026-11-30")).toBeNull();
    expect(parseSince("지난주", "2026-11-30")).toBeNull();
  });
});

function group(): GraphIndex {
  const at = (d: string) => new Date(`${d}T03:00:00Z`);
  const conversations = [
    { id: "c1", title: "방", startedAt: at("2026-11-01"), source: "KAKAO", messages: [
      { seq: 0, role: "MEMBER", authorAlias: "지호", content: "장소는 연남으로" },
      { seq: 1, role: "MEMBER", authorAlias: "지호", content: "내가 예약할게" },
      { seq: 2, role: "MEMBER", authorAlias: "수민", content: "케이크는 내가 살게" },
    ] },
    { id: "c2", title: "방", startedAt: at("2026-11-20"), source: "KAKAO", messages: [
      { seq: 0, role: "MEMBER", authorAlias: "지호", content: "장소 합정으로 바꿨어, 예약도 했어" },
      { seq: 1, role: "MEMBER", authorAlias: "태윤", content: "회비는 11/25까지 낼게요" },
    ] },
  ];
  const claim = (id: string, conv: string, type: string, statement: string, seq: number) => ({
    id, conversationId: conv, type, subject: "모임", statement, evidence: { conversationId: conv, messageSeq: seq, quote: statement },
  });
  const g = {
    conversations,
    extractions: [
      { conversationId: "c1", concepts: [], claims: [
        claim("d1", "c1", "DECISION", "장소는 연남으로 정했다.", 0),
        claim("t1", "c1", "TODO", "지호가 연남 예약을 한다.", 1),
        claim("t2", "c1", "TODO", "케이크를 사 온다.", 2),
      ] },
      { conversationId: "c2", concepts: [], claims: [
        claim("d2", "c2", "DECISION", "장소를 합정으로 바꿨다.", 0),
        claim("f1", "c2", "FACT", "지호가 합정 예약을 마쳤다.", 0),
        claim("t3", "c2", "TODO", "태윤이 회비를 11/25까지 낸다.", 1),
      ] },
    ],
    relations: [],
    flows: [{ id: "f", title: "송년회", summary: null, conversationIds: ["c1", "c2"] }],
    claimStatus: { d1: { status: "SUPERSEDED", by: "d2" }, t1: { status: "RESOLVED", by: "f1" } },
  } as unknown as Graph;
  return new GraphIndex(g);
}

describe("따라잡기", () => {
  it("그 날짜 이후 바뀐 결정을 전 → 지금으로, 새 할 일을 따로 모은다", () => {
    const r = catchUp(group(), { since: "11/10" });
    expect(r.since).toBe("2026-11-10");
    expect(r.conversationCount).toBe(1);
    expect(r.changed.map((c) => [c.before?.statement, c.now.statement])).toEqual([["장소는 연남으로 정했다.", "장소를 합정으로 바꿨다."]]);
    expect(r.resolved.map((x) => x.claim.id)).toEqual(["t1"]);
    expect(r.opened.map((x) => x.id)).toEqual(["t3"]);
    expect(r.catchUpText).toContain("전: 장소는 연남으로 정했다.");
    expect(r.catchUpText).toContain("지금: 장소를 합정으로 바꿨다.");
  });

  it("날짜가 없으면 마지막 대화까지 최근 7일, 그 사이 대화가 없으면 없다고 말한다", () => {
    expect(catchUp(group()).since).toBe("2026-11-14");
    expect(catchUp(group(), { since: "11/25" }).catchUpText).toContain("11/25 이후 대화가 없습니다");
  });
});

describe("사람별 약속 장부", () => {
  it("문장 속 이름 → 단톡방 말한 사람 순으로 맡은 사람을 정하고, 끝남·기한 지남을 표시한다", () => {
    const l = commitments(group());
    const by = Object.fromEntries(l.people.map((p) => [p.person, p.items.map((i) => [i.task, i.state])]));
    expect(by).toEqual({
      지호: [["연남 예약을 한다", "DONE"]],
      수민: [["케이크를 사 온다", "OPEN"]],
      태윤: [["회비를 11/25까지 낸다", "OPEN"]],
    });
    expect(l.ledgerText).toContain("✓ 연남 예약을 한다 (11/1 → 11/20 끝남)");
    expect(commitments(group(), { person: "수민" }).people.map((p) => p.person)).toEqual(["수민"]);
  });
});

describe.skipIf(!hasBundle)("데모 보관함", () => {
  const ix = () => new GraphIndex(loadBundle().graph);

  it("11/20 이후: 독서 앱 가격이 무료 체험 → 연 구독으로 바뀐 것이 나온다", () => {
    const r = catchUp(ix(), { since: "11/20" });
    const price = r.changed.find((c) => c.now.statement.includes("29,000원"));
    expect(price?.before?.statement).toContain("7일 무료 체험");
    expect(catchUp(ix(), { since: "11/20" }).catchUpText).toBe(r.catchUpText);
  });

  it("약속 장부: 지호는 맡은 일을 다 끝냈고, 수민의 케이크 예약은 남아 있다", () => {
    const l = commitments(ix());
    const jiho = l.people.find((p) => p.person === "지호")!;
    expect(jiho.open).toBe(0);
    expect(jiho.done).toBeGreaterThanOrEqual(3);
    const sumin = l.people.find((p) => p.person === "수민")!;
    expect(sumin.items.some((i) => i.state === "OPEN" && i.task.includes("케이크"))).toBe(true);
    expect(l.ledgerText).toContain("기한 11/1(일) 지남");
    expect(commitments(ix()).ledgerText).toBe(l.ledgerText);
  });
});

describe.skipIf(!hasBundle)("주제로 흐름 고르기", () => {
  it("'송년회'는 송년회 흐름만, 맞는 흐름이 없으면 전체를 본다", async () => {
    const { flowByTopic } = await import("../src/views/graph.js");
    const ix = new GraphIndex(loadBundle().graph);
    const title = (t: string) => ix.g.flows.find((f) => f.id === flowByTopic(ix, t))?.title;
    expect(title("송년회")).toContain("송년회");
    expect(title("독서 앱")).toContain("독서 앱");
    expect(flowByTopic(ix, "주식 투자")).toBeUndefined();
    const ledger = commitments(ix, { topic: "송년회" });
    expect(ledger.people.map((p) => p.person).sort()).toEqual(["나", "수민", "지호", "태윤", "하린"]);
  });
});
