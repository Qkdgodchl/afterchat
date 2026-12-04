import { describe, expect, it } from "vitest";
import { bigrams, stripParticle, wordCoverage } from "../src/views/graph.js";

describe("낱말 단위 겹침", () => {
  const text = bigrams("수익 모델은 구독으로 하고 가격은 월 3,900원으로 정했다.");
  it("주제어 낱말 절반이 나오면 0.5", () => {
    expect(wordCoverage("가격 정책", text)).toBe(0.5);
  });
  it("낱말이 하나도 없으면 0", () => {
    expect(wordCoverage("환전 예산", text)).toBe(0);
  });
  it("한 글자 낱말은 세지 않는다", () => {
    expect(wordCoverage("월 구독", text)).toBe(1);
  });
});

describe("조사 떼기", () => {
  it("흔한 조사를 떼고, 너무 짧아지면 그대로 둔다", () => {
    expect(stripParticle("텃밭에")).toBe("텃밭");
    expect(stripParticle("가격을")).toBe("가격");
    expect(stripParticle("결정으로")).toBe("결정");
    expect(stripParticle("심을")).toBe("심을");
  });
});

describe("보관함에 없는 낱말 빼기", () => {
  it("known에 없는 낱말은 분모에서 빠진다", () => {
    const target = bigrams("올해는 상추만 심기로 했다");
    const known = new Set([...target, ...bigrams("텃밭 계획")]);
    expect(wordCoverage("상추 재배 정책", target, known)).toBe(1);
    expect(wordCoverage("고양이 이름", target, known)).toBe(0);
  });
});
