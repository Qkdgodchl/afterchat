import { describe, expect, it } from "vitest";
import type { Claim, Relation } from "../src/engine/types.js";
import { GraphIndex, type Graph, type GraphConversation } from "../src/views/graph.js";
import { buildNotice, NOTICE_LIMITS } from "../src/views/notice.js";

const at = (m: number, d: number) => new Date(Date.UTC(2026, m - 1, d, 12)); // KST 21시
const conv = (id: string, m: number, d: number, title = `출사방 (2026-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")})`): GraphConversation => ({
  id,
  title,
  startedAt: at(m, d),
  source: "PASTE",
  messages: [{ seq: 0, role: "MEMBER", authorAlias: "참여자1", content: "원문" }],
});
const claim = (id: string, conversationId: string, type: Claim["type"], statement: string): Claim => ({
  id,
  conversationId,
  type,
  statement,
  subject: "주제",
  evidence: { conversationId, messageSeq: 0, quote: "원문" },
});

function graph(over: Partial<Graph> & { claims?: Claim[] } = {}): GraphIndex {
  const conversations = over.conversations ?? [conv("p1", 11, 6), conv("p2", 11, 18), conv("p3", 12, 1)];
  const claims = over.claims ?? [];
  return new GraphIndex({
    conversations,
    extractions: conversations.map((c) => ({
      conversationId: c.id,
      summary: "",
      project: null,
      concepts: [],
      claims: claims.filter((x) => x.conversationId === c.id),
      droppedClaims: 0,
    })),
    relations: over.relations ?? [],
    flows: over.flows ?? [{ id: "f1", title: "겨울 출사", summary: null, conversationIds: conversations.map((c) => c.id) }],
    claimStatus: over.claimStatus ?? {},
  });
}

describe("공지 초안", () => {
  it("바뀐 결정을 먼저, 날짜와 바로 앞 결정을 붙이고, 안 정한 것과 맡은 일을 나눈다", () => {
    const ix = graph({
      claims: [
        claim("p1#1", "p1", "DECISION", "교통은 KTX로 간다"),
        claim("p2#1", "p2", "DECISION", "교통은 버스 대절로 변경"),
        claim("p3#1", "p3", "DECISION", "저녁은 횟집"),
        claim("p3#2", "p3", "QUESTION", "일출 장소는 날씨 보고 정함"),
        claim("p3#3", "p3", "TODO", "삼각대 대여 신청은 서진이 함"),
      ],
      claimStatus: { "p1#1": { status: "SUPERSEDED", by: "p2#1" } },
    });
    expect(buildNotice(ix)).toBe(
      [
        "[공지] 겨울 출사 지금 기준 정리 (12/1 대화까지)",
        "",
        "정해진 것",
        "- 교통은 버스 대절로 변경 (11/18, 이전: 교통은 KTX로 간다)",
        "- 저녁은 횟집 (12/1)",
        "",
        "아직 안 정한 것",
        "- 일출 장소는 날씨 보고 정함",
        "",
        "맡은 일",
        "- 삼각대 대여 신청은 서진이 함",
        "",
        "※ 대화에서 정리한 내용입니다. 틀린 곳이 있으면 알려 주세요.",
      ].join("\n"),
    );
  });

  it("서로 어긋나는 결정은 따로 '확인이 필요한 것'으로 적는다", () => {
    const rel: Relation = { from: "p1", to: "p2", type: "CONTRADICTS", fromClaim: "p1#1", toClaim: "p2#1", rationale: "다름", confidence: 0.9, evidence: [] };
    const ix = graph({ claims: [claim("p1#1", "p1", "DECISION", "iOS 먼저 출시"), claim("p2#1", "p2", "DECISION", "안드로이드 먼저 출시")], relations: [rel] });
    expect(buildNotice(ix)).toContain('확인이 필요한 것\n- 서로 다름: "iOS 먼저 출시" / "안드로이드 먼저 출시"');
  });

  it("정리할 것이 없으면 null", () => {
    expect(buildNotice(graph({ claims: [claim("p1#1", "p1", "FACT", "날씨가 춥다")] }))).toBeNull();
  });

  it("흐름이 없고 제목이 '붙여 넣은 대화 N'이면 방 이름 없이, 날짜가 없으면 괄호 없이", () => {
    const c: GraphConversation = { id: "p1", title: "붙여 넣은 대화 1", source: "PASTE", messages: [] };
    const ix = graph({ conversations: [c], flows: [], claims: [claim("p1#1", "p1", "DECISION", "DB는 PostgreSQL")] });
    expect(buildNotice(ix)!.split("\n").slice(0, 4)).toEqual(["[공지] 지금 기준 정리", "", "정해진 것", "- DB는 PostgreSQL"]);
  });

  it("흐름이 둘 이상이면 첫 대화 제목에서 날짜를 뺀 방 이름을 쓴다", () => {
    const ix = graph({ flows: [], claims: [claim("p1#1", "p1", "DECISION", "강릉으로 확정")] });
    expect(buildNotice(ix)!.split("\n")[0]).toBe("[공지] 출사방 지금 기준 정리 (12/1 대화까지)");
  });

  it("결정이 많으면 상한까지만 적고 '그 밖에 N개'를 붙이며, 전체 길이 상한을 넘지 않는다", () => {
    const claims = Array.from({ length: 40 }, (_, i) => claim(`p3#${i + 1}`, "p3", "DECISION", `결정 문장 ${"가".repeat(30)} ${i + 1}`));
    const text = buildNotice(graph({ claims }))!;
    expect(text.length).toBeLessThanOrEqual(NOTICE_LIMITS.maxChars);
    expect(text).toMatch(/- 그 밖에 \d+개/);
    const shown = text.split("\n").filter((l) => l.startsWith("- 결정 문장")).length;
    expect(shown + Number(/그 밖에 (\d+)개/.exec(text)![1])).toBe(40);
  });

  it("기록 문장이 아주 길어도 줄 중간에서 자르지 않고 끝맺음 줄을 남긴다", () => {
    const long = (i: number) => `참여자${i + 10}이 말한 ${"아주 긴 결정 문장 ".repeat(20)}${i}`;
    const claims = Array.from({ length: 8 }, (_, i) => claim(`c${i}`, "p1", "DECISION", long(i)));
    const text = buildNotice(graph({ claims }))!;
    expect(text.length).toBeLessThanOrEqual(NOTICE_LIMITS.maxChars);
    expect(text.endsWith("※ 대화에서 정리한 내용입니다. 틀린 곳이 있으면 알려 주세요.")).toBe(true);
    for (const line of text.split("\n").filter((l) => l.startsWith("- 참여자"))) expect(line).toMatch(/ \d+( \(.*\))?$/);
  });

  it("같은 분석이면 같은 글 (서버 시간대와 무관)", () => {
    const make = () => buildNotice(graph({ claims: [claim("p1#1", "p1", "DECISION", "강릉으로 확정")] }));
    const before = process.env.TZ;
    process.env.TZ = "America/Los_Angeles";
    const a = make();
    process.env.TZ = before;
    expect(a).toBe(make());
    expect(a).toContain("(12/1 대화까지)");
  });
});
