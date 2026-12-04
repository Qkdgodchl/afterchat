import { describe, expect, it } from "vitest";
import { bigrams, wordCoverage } from "../src/views/graph.js";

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
