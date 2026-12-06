import { finalize, ImportFormatError, type ParsedConversation, type ParsedMessage } from "../normalize.js";

/**
 * 카카오톡 "대화 내보내기" txt 파서.
 *
 * 지원 형식
 *   PC      : `--------------- 2024년 1월 1일 월요일 ---------------` + `[홍길동] [오후 3:15] 내용`
 *   Android : `2024년 1월 1일 오후 3:15, 홍길동 : 내용`
 *   iOS     : `2024. 1. 1. 오후 3:15, 홍길동 : 내용`
 * 한 줄로 시작하지 않는 줄은 앞 메시지의 이어지는 줄로 본다.
 *
 * 개인정보
 *   참여자 실명은 저장하지 않는다. 처음 등장한 순서대로 `참여자1`, `참여자2`…로 바꾸고,
 *   본문과 제목에 나온 실명도 같은 가명으로 바꾼다. selfName을 주면 그 사람은 `나`(USER)가 된다.
 */

export interface KakaoParseOptions {
  /** 내보낸 본인의 카카오톡 이름. 주면 USER 역할로 표시한다. */
  selfName?: string;
  /** 이 시간 이상 대화가 끊기면 다른 대화로 나눈다. 기본 6시간. */
  sessionGapHours?: number;
}

interface RawLine {
  at: Date;
  author: string;
  content: string;
}

const PC_DATE = /^-+\s*(\d{4})년 (\d{1,2})월 (\d{1,2})일 \S+\s*-+$/;
const PC_MSG = /^\[(.+?)\] \[(오전|오후) (\d{1,2}):(\d{2})\] (.*)$/;
const MOBILE_MSG = /^(\d{4})년 (\d{1,2})월 (\d{1,2})일 (오전|오후) (\d{1,2}):(\d{2}), (.+?) : (.*)$/;
const IOS_MSG = /^(\d{4})\. (\d{1,2})\. (\d{1,2})\. (오전|오후) (\d{1,2}):(\d{2}), (.+?) : (.*)$/;
/** 본문이 없는 시스템 줄 (입장·퇴장·날짜 표시 등). 이전 메시지에 이어 붙이지 않는다. */
const MOBILE_SYSTEM = /^(\d{4}(년 |\. )\d{1,2}(월 |\. )\d{1,2}(일|\.))/;
const HEADER_TITLE = /^(.+?)(?: 님과)? 카카오톡 대화$/;

/** 카카오톡 내보내기는 기기 현지 시각(한국 표준시)으로 적혀 있다. */
function kst(y: string, mo: string, d: string, ampm: string, h: string, mi: string): Date {
  let hour = Number(h) % 12;
  if (ampm === "오후") hour += 12;
  return new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d), hour - 9, Number(mi)));
}

function readLines(text: string): { title?: string; lines: RawLine[] } {
  const rows = text.replace(/^﻿/, "").replace(/\r\n?/g, "\n").split("\n");
  let title: string | undefined;
  let pcDate: [string, string, string] | undefined;
  const lines: RawLine[] = [];
  let last: RawLine | undefined;

  for (const [i, row] of rows.entries()) {
    if (i === 0) {
      const m = HEADER_TITLE.exec(row.trim());
      if (m) {
        title = m[1];
        continue;
      }
    }
    if (/^저장한 날짜\s*:/.test(row)) continue;

    const date = PC_DATE.exec(row.trim());
    if (date) {
      pcDate = [date[1]!, date[2]!, date[3]!];
      last = undefined;
      continue;
    }

    let m = PC_MSG.exec(row);
    if (m && pcDate) {
      last = { at: kst(...pcDate, m[2]!, m[3]!, m[4]!), author: m[1]!, content: m[5]! };
      lines.push(last);
      continue;
    }
    m = MOBILE_MSG.exec(row) ?? IOS_MSG.exec(row);
    if (m) {
      last = { at: kst(m[1]!, m[2]!, m[3]!, m[4]!, m[5]!, m[6]!), author: m[7]!, content: m[8]! };
      lines.push(last);
      continue;
    }
    if (MOBILE_SYSTEM.test(row)) {
      last = undefined;
      continue;
    }
    if (last && row.length > 0) last.content += `\n${row}`;
  }
  return { title, lines };
}

/** 카카오톡 내보내기 메시지 줄이 하나라도 있으면 카카오톡 형식으로 본다. */
export function looksLikeKakaoExport(text: string): boolean {
  return text.split(/\r?\n/).some((row) => PC_MSG.test(row) || MOBILE_MSG.test(row) || IOS_MSG.test(row));
}

function escapeRegExp(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function parseKakaoExport(text: string, options: KakaoParseOptions = {}): ParsedConversation[] {
  return parseKakaoExportWithNames(text, options).conversations;
}

/**
 * 가명 표까지 함께 돌려준다. 표는 저장하거나 외부로 보내지 않고,
 * 즉석 분석 결과를 사용자에게 돌려줄 때 이름을 되돌리는 데만 쓴다.
 */
export function parseKakaoExportWithNames(
  text: string,
  options: KakaoParseOptions = {},
): { conversations: ParsedConversation[]; aliases: Map<string, string> } {
  const { title, lines } = readLines(text);
  if (lines.length === 0) throw new ImportFormatError("카카오톡 대화 내보내기(txt) 형식이 아니거나 메시지가 없습니다.");

  // 가명 표: 처음 등장한 순서대로 번호를 붙인다.
  const aliases = new Map<string, string>();
  if (options.selfName) aliases.set(options.selfName, "나");
  for (const line of lines) {
    if (!aliases.has(line.author)) aliases.set(line.author, `참여자${[...aliases.values()].filter((a) => a !== "나").length + 1}`);
  }
  // 긴 이름부터 바꿔야 "김철수"가 "철수"보다 먼저 바뀐다. 한 글자 이름은 오탐이 많아 본문에서는 바꾸지 않는다.
  const names = [...aliases.keys()].filter((n) => n.length >= 2).sort((a, b) => b.length - a.length);
  const pattern = names.length ? new RegExp(names.map(escapeRegExp).join("|"), "g") : undefined;
  const scrub = (s: string) => (pattern ? s.replace(pattern, (n) => aliases.get(n) ?? n) : s);

  const gapMs = (options.sessionGapHours ?? 6) * 3600_000;
  const sessions: RawLine[][] = [];
  for (const line of lines) {
    const current = sessions.at(-1);
    const prev = current?.at(-1);
    if (!current || !prev || line.at.getTime() - prev.at.getTime() >= gapMs) sessions.push([line]);
    else current.push(line);
  }

  const room = title ? scrub(title) : "카카오톡 대화";
  const out: ParsedConversation[] = [];
  for (const session of sessions) {
    const first = session[0]!;
    const day = new Date(first.at.getTime() + 9 * 3600_000).toISOString().slice(0, 10);
    const messages: ParsedMessage[] = session.map((l) => {
      const alias = aliases.get(l.author)!;
      return {
        role: alias === "나" ? "USER" : "MEMBER",
        authorAlias: alias,
        content: scrub(l.content),
        sentAt: l.at,
      };
    });
    const conversation = finalize({
      source: "IMPORT_KAKAO",
      title: `${room} (${day})`,
      messages,
    });
    if (conversation) out.push(conversation);
  }
  return { conversations: out, aliases };
}
