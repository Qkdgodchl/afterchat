import { describe, expect, it } from "vitest";
import { josaFor, restoreNames, restoreNamesInText, toAliases } from "../src/tools/names.js";

const names = new Map([
  ["참여자1", "지호"],
  ["참여자2", "태윤"],
  ["참여자3", "하늘"],
  ["참여자4", "Alex"],
  ["참여자12", "윤서진"],
]);

describe("가명 되돌리기와 조사", () => {
  it("받침에 맞게 조사를 고친다", () => {
    expect(restoreNamesInText("참여자2가 폴라로이드를 가져간다", names)).toBe("태윤이 폴라로이드를 가져간다");
    expect(restoreNamesInText("참여자1이 예약한다", names)).toBe("지호가 예약한다");
    expect(restoreNamesInText("참여자2는 찬성, 참여자1은 반대", names)).toBe("태윤은 찬성, 지호는 반대");
    expect(restoreNamesInText("참여자1을 뽑았다. 참여자2를 뽑았다.", names)).toBe("지호를 뽑았다. 태윤을 뽑았다.");
    expect(restoreNamesInText("참여자2와 참여자1과", names)).toBe("태윤과 지호와");
    expect(restoreNamesInText("참여자2랑 갔다", names)).toBe("태윤이랑 갔다");
  });

  it("으로/로는 ㄹ 받침 뒤에서 로", () => {
    expect(josaFor("하늘", "으로")).toBe("로");
    expect(josaFor("태윤", "로")).toBe("으로");
    expect(josaFor("지호", "으로")).toBe("로");
  });

  it("조사가 아닌 낱말이나 한글이 아닌 이름은 건드리지 않는다", () => {
    expect(restoreNamesInText("참여자1가져갈게", names)).toBe("참여자1가져갈게");
    expect(restoreNamesInText("참여자4가 왔다", names)).toBe("Alex가 왔다");
    expect(restoreNamesInText("참여자2, 참여자1", names)).toBe("태윤, 지호");
    expect(restoreNamesInText("[참여자2] 확인", names)).toBe("[태윤] 확인");
  });

  it("두 자리 가명을 한 자리 가명으로 잘못 읽지 않는다", () => {
    expect(restoreNamesInText("참여자12가 정했다", names)).toBe("윤서진이 정했다");
  });

  it("모르는 가명은 그대로 두고, 객체 안 문자열도 모두 바꾼다", () => {
    expect(restoreNames(names, { a: ["참여자9가", "참여자2가 해"], b: { c: "참여자1은" }, n: 3 })).toEqual({
      a: ["참여자9가", "태윤이 해"],
      b: { c: "지호는" },
      n: 3,
    });
  });

  it("질문 속 이름은 가명으로 바꾼다 (성을 뗀 이름 포함)", () => {
    expect(toAliases("서진이 뭐 하기로 했어?", names)).toBe("참여자12이 뭐 하기로 했어?");
    expect(toAliases("태윤 회비 냈어?", names)).toBe("참여자2 회비 냈어?");
  });
});
