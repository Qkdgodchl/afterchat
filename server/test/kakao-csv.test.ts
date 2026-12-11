import { describe, expect, it } from "vitest";
import { looksLikeKakaoExport, parseKakaoExportWithNames } from "../src/capture/parsers/kakao.js";
import { parsePasted } from "../src/capture/parsers/pasted.js";

// PC·Mac 카카오톡 "대화 내보내기"의 CSV 형식 (가상 인물)
const CSV = [
  "﻿Date,User,Message",
  '2026-12-01 21:03:10,"윤서진","숙소는 경포 게스트하우스로 변경, 저녁은 횟집으로"',
  '2026-12-01 21:04:02,"박하은","회비는 다시 계산해야 하나요?"',
  '2026-12-01 21:05:40,"윤서진","횟집 가격 보고 다시 알려 드릴게요\n오늘 안에요"',
  '2026-12-02 09:12:00,"강민재","출발은 13일 오전 7시 학교 정문 앞 ""확정""이죠?"',
].join("\r\n");

describe("카카오톡 CSV 내보내기", () => {
  it("CSV를 카카오톡 형식으로 알아본다 (머리줄이 있어도 없어도)", () => {
    expect(looksLikeKakaoExport(CSV)).toBe(true);
    expect(looksLikeKakaoExport(CSV.split("\r\n").slice(1).join("\n"))).toBe(true);
    expect(looksLikeKakaoExport("나: 안녕\nAI: 안녕하세요")).toBe(false);
  });

  it("따옴표 안 쉼표·줄바꿈·겹따옴표를 지키고, 한국 시각으로 읽고, 실명을 가명으로 바꾼다", () => {
    const { conversations, aliases } = parseKakaoExportWithNames(CSV);
    const messages = conversations.flatMap((c) => c.messages);
    expect(messages).toHaveLength(4);
    expect(messages[0]!.content).toBe("숙소는 경포 게스트하우스로 변경, 저녁은 횟집으로");
    expect(messages[2]!.content).toBe("횟집 가격 보고 다시 알려 드릴게요\n오늘 안에요");
    expect(messages[3]!.content).toBe('출발은 13일 오전 7시 학교 정문 앞 "확정"이죠?');
    // 2026-12-01 21:03 한국 시각 = 12:03 UTC
    expect(messages[0]!.sentAt?.toISOString()).toBe("2026-12-01T12:03:00.000Z");
    expect(aliases.get("윤서진")).toBe("참여자1");
    expect(messages.every((m) => !m.authorAlias?.includes("윤서진"))).toBe(true);
    // 밤사이 6시간 넘게 끊기면 다른 대화로 나뉜다
    expect(conversations).toHaveLength(2);
  });

  it("오전/오후가 적힌 CSV 날짜도 읽는다", () => {
    const csv = 'Date,User,Message\n"2026. 12. 1. 오후 9:03","윤서진","회비 10만원"';
    const { conversations } = parseKakaoExportWithNames(csv);
    expect(conversations[0]!.messages[0]!.sentAt?.toISOString()).toBe("2026-12-01T12:03:00.000Z");
  });

  it("붙여넣기 분석 경로에서도 CSV를 읽고 이름을 되돌릴 표를 만든다", () => {
    const r = parsePasted(CSV);
    expect(r.conversations.flatMap((c) => c.messages)).toHaveLength(4);
    expect(r.names.get("참여자1")).toBe("윤서진");
  });
});
