import { describe, expect, it } from "vitest";
import { redactNumbers } from "../src/tools/redact.js";

describe("전화번호·계좌번호 가리기", () => {
  it("전화번호를 가린다", () => {
    for (const p of ["010-1234-5678", "01012345678", "010 1234 5678", "+82 10-1234-5678", "02-123-4567", "031-123-4567"]) {
      expect(redactNumbers(`연락처 ${p} 로 줘`)).toBe("연락처 [전화번호] 로 줘");
    }
  });

  it("계좌·카드번호를 가린다", () => {
    for (const a of ["110-123-456789", "1002-345-678901", "3333-01-2345678", "123456789012", "1234-5678-9012-3456", "1234 5678 9012 3456"]) {
      expect(redactNumbers(`카뱅 ${a} 로 보내`)).toBe("카뱅 [계좌번호] 로 보내");
    }
  });

  it("날짜·시각·금액·짧은 숫자는 그대로 둔다", () => {
    const text = "2026-12-01 오후 9:01 회비 100,000원, 11명, 112만원, 13일 7시, 2026. 11. 3.";
    expect(redactNumbers(text)).toBe(text);
  });

  it("카톡 내보내기 머리줄은 건드리지 않는다", () => {
    expect(redactNumbers("저장한 날짜 : 2026-12-02 22:40:00")).toBe("저장한 날짜 : 2026-12-02 22:40:00");
    const line = "--------------- 2026년 11월 3일 화요일 ---------------";
    expect(redactNumbers(line)).toBe(line);
    const pc = "2026. 11. 3. 오후 9:01, 윤서진 : 계좌 3333-01-2345678";
    expect(redactNumbers(pc)).toBe("2026. 11. 3. 오후 9:01, 윤서진 : 계좌 [계좌번호]");
  });
});
