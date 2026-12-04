import { describe, expect, it } from "vitest";
import { reconcile } from "../src/engine/reconcile.js";
import type { Relation } from "../src/engine/types.js";

const order = new Map(["a", "b", "c", "d"].map((id, i) => [id, i]));
const rel = (from: string, to: string, type: Relation["type"], fromClaim: string | null, toClaim: string | null, confidence = 0.9): Relation => ({
  from, to, type, fromClaim, toClaim, rationale: "r", confidence, evidence: [],
});

describe("시간순 맞추기", () => {
  it("이미 바뀐 결정을 다시 바꾸는 관계는 가장 먼저 한 것만 남긴다", () => {
    const { relations, claimStatus } = reconcile(
      [rel("a", "c", "SUPERSEDES", "a#1", "c#1"), rel("a", "b", "SUPERSEDES", "a#1", "b#1"), rel("b", "c", "SUPERSEDES", "b#1", "c#1")],
      ["a#1", "b#1", "c#1"],
      order,
    );
    expect(relations.map((r) => `${r.from}-${r.to}:${r.type}`)).toEqual(["a-b:SUPERSEDES", "a-c:SAME_PROJECT", "b-c:SUPERSEDES"]);
    expect(claimStatus).toEqual({
      "a#1": { status: "SUPERSEDED", by: "b#1" },
      "b#1": { status: "SUPERSEDED", by: "c#1" },
      "c#1": { status: "ACTIVE", by: null },
    });
  });

  it("그 사이에 이미 바뀐 결정과의 모순은 모순이 아니다", () => {
    const { relations } = reconcile(
      [rel("a", "c", "CONTRADICTS", "a#1", "c#1"), rel("a", "b", "SUPERSEDES", "a#1", "b#1")],
      ["a#1", "b#1", "c#1"],
      order,
    );
    expect(relations.find((r) => r.to === "c")!.type).toBe("SAME_PROJECT");
  });

  it("바뀌지 않은 결정과의 모순은 남기고, 확신이 낮은 기록 단위 관계는 같은 프로젝트로 낮춘다", () => {
    const { relations } = reconcile(
      [rel("a", "d", "CONTRADICTS", "a#1", "d#1"), rel("b", "c", "REFINES", "b#1", "c#1", 0.6)],
      ["a#1", "b#1", "c#1", "d#1"],
      order,
    );
    expect(relations.map((r) => r.type)).toEqual(["CONTRADICTS", "SAME_PROJECT"]);
    expect(relations[1]!.fromClaim).toBeNull();
  });
});
