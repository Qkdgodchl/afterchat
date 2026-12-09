import { finalize, ImportFormatError, type ParsedConversation, type ParsedMessage, type Role } from "../normalize.js";
import { detectImportKind, parseImport } from "./index.js";
import { looksLikeKakaoExport, parseKakaoExportWithNames } from "./kakao.js";

/**
 * 채팅에 붙여 넣은 대화를 읽는다 (즉석 분석용, 저장하지 않음).
 *
 * 받는 형식 (위에서부터 먼저 맞는 것)
 *   1. ChatGPT·Claude 내보내기 JSON
 *   2. 카카오톡 대화 내보내기 텍스트 (PC·Android·iOS)
 *   3. 직접 적은 대화
 *        제목: 가격 정책 고민        ← 선택
 *        날짜: 2026-11-03            ← 선택
 *        나: 월 구독으로 갈까?
 *        AI: 월 구독이 무난합니다.
 *        ---                          ← 다음 대화
 *      화자 표시가 없는 줄은 앞 메시지에 이어 붙인다. 화자 표시가 하나도 없는 덩어리는 메모 한 건(나)으로 본다.
 */

export interface PastedParseOptions {
  selfName?: string;
  maxConversations?: number;
  /** 메시지 본문 글자 수 상한. 이보다 길면 최근 부분만 남긴다 (카카오톡은 날짜 기준, 나머지는 붙여 넣은 순서 기준). */
  maxChars?: number;
}

export interface PastedParseResult {
  conversations: ParsedConversation[];
  notes: string[];
  /** 카카오톡 가명 → 실제 이름 ("나"는 없음). 결과를 돌려줄 때만 쓰고 저장하지 않는다. */
  names: Map<string, string>;
}

const SEPARATOR = /^\s*(?:-{3,}|={3,})\s*$/;
const TITLE = /^\s*(?:(?:제목|title)\s*[:：]|#+)\s*(.+)$/i;
const DATE = /^\s*(?:날짜|date)\s*[:：]\s*(\d{4})[-./]\s*(\d{1,2})[-./]\s*(\d{1,2})\.?\s*$/i;
const USER = /^\s*(?:나|저|사용자|user|me|human|q)\s*[:：]\s?(.*)$/i;
const ASSISTANT = /^\s*(?:ai|어시스턴트|assistant|chatgpt|gpt|claude|gemini|챗봇|a)\s*[:：]\s?(.*)$/i;

function speaker(line: string): { role: Role; content: string } | null {
  const u = USER.exec(line);
  if (u) return { role: "USER", content: u[1] ?? "" };
  const a = ASSISTANT.exec(line);
  if (a) return { role: "ASSISTANT", content: a[1] ?? "" };
  return null;
}

function parseBlock(block: string): ParsedConversation | null {
  let title: string | undefined;
  let startedAt: Date | undefined;
  const messages: ParsedMessage[] = [];
  const loose: string[] = [];
  let last: ParsedMessage | undefined;

  for (const line of block.split("\n")) {
    if (messages.length === 0 && !title) {
      const t = TITLE.exec(line);
      if (t) {
        title = t[1]!.trim();
        continue;
      }
    }
    if (messages.length === 0 && !startedAt) {
      const d = DATE.exec(line);
      if (d) {
        // 날짜만 주어지면 한국 시각 자정으로 본다.
        startedAt = new Date(Date.UTC(Number(d[1]), Number(d[2]) - 1, Number(d[3]), -9));
        continue;
      }
    }
    const s = speaker(line);
    if (s) {
      last = { role: s.role, content: s.content };
      messages.push(last);
    } else if (last) {
      last.content += `\n${line}`;
    } else {
      loose.push(line);
    }
  }
  if (messages.length === 0 && loose.join("").trim()) messages.push({ role: "USER", content: loose.join("\n") });
  else if (loose.join("").trim() && messages[0]) messages[0].content = `${loose.join("\n")}\n${messages[0].content}`;

  return finalize({ source: "PASTE", title, startedAt, messages });
}

function parsePlain(text: string): ParsedConversation[] {
  const blocks: string[][] = [[]];
  for (const line of text.replace(/^﻿/, "").replace(/\r\n?/g, "\n").split("\n")) {
    if (SEPARATOR.test(line)) blocks.push([]);
    else blocks.at(-1)!.push(line);
  }
  return blocks.map((b) => parseBlock(b.join("\n"))).filter((c): c is ParsedConversation => c !== null);
}

export function parsePasted(text: string, options: PastedParseOptions = {}): PastedParseResult {
  const notes: string[] = [];
  const trimmed = text.trim();
  if (!trimmed) throw new ImportFormatError("붙여 넣은 내용이 비어 있습니다.");

  let conversations: ParsedConversation[];
  let kakaoInput = false;
  const names = new Map<string, string>();
  const max = options.maxConversations;
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    const json = trimmed.startsWith("{") ? `[${trimmed}]` : trimmed;
    conversations = parseImport(json, { kind: detectImportKind(json) });
  } else if (looksLikeKakaoExport(trimmed)) {
    kakaoInput = true;
    const kakao = parseKakaoExportWithNames(trimmed, { selfName: options.selfName });
    for (const [real, alias] of kakao.aliases) if (alias !== "나") names.set(alias, real);
    // 단톡방은 최근 이야기가 더 쓸모 있다: 길면 최근 부분만, 여러 번으로 나뉘면 가까운 날짜끼리 묶는다.
    conversations = fitRecent(kakao.conversations, { maxChars: options.maxChars, maxConversations: max }, notes);
  } else {
    conversations = parsePlain(trimmed);
  }
  if (conversations.length === 0) throw new ImportFormatError("읽을 수 있는 대화가 없습니다.");

  // 즉석 분석은 저장하지 않으므로 출처는 모두 PASTE로 둔다.
  conversations = conversations.map((c) => ({ ...c, source: "PASTE" }));

  if (max !== undefined && conversations.length > max) {
    notes.push(`대화가 ${conversations.length}개라 앞의 ${max}개만 분석했습니다.`);
    conversations = conversations.slice(0, max);
  }
  if (!kakaoInput && options.maxChars !== undefined) conversations = capChars(conversations, options.maxChars, notes);
  conversations = conversations.map((c, i) => ({ ...c, title: c.title ?? `붙여 넣은 대화 ${i + 1}` }));
  return { conversations, notes, names };
}

const size = (c: ParsedConversation) => c.messages.reduce((n, m) => n + m.content.length, 0);

/**
 * 카카오톡이 아닌 대화(직접 적은 대화, 내보내기 JSON)의 글자 수 상한. 요청 한 번 안에 분석을 끝내기 위해
 * 앞쪽(먼저 붙여 넣은) 대화부터 빼고, 하나만 남아도 넘치면 그 대화의 앞쪽 메시지를 뺀다. 같은 입력이면 같은 결과.
 */
function capChars(input: ParsedConversation[], maxChars: number, notes: string[]): ParsedConversation[] {
  const convs = [...input];
  let total = convs.reduce((n, c) => n + size(c), 0);
  if (total <= maxChars) return convs;
  let dropped = 0;
  while (convs.length > 1 && total > maxChars) {
    total -= size(convs.shift()!);
    dropped++;
  }
  if (dropped > 0) notes.push(`대화가 길어 앞쪽 대화 ${dropped}개는 빼고 뒤쪽 ${convs.length}개만 분석했습니다.`);
  const only = convs[0]!;
  if (convs.length === 1 && size(only) > maxChars) {
    const messages = [...only.messages];
    let n = size(only);
    let cut = 0;
    while (messages.length > 1 && n > maxChars) {
      n -= messages.shift()!.content.length;
      cut++;
    }
    // 메시지 하나만 남아도 넘치면 그 메시지의 뒤쪽(최근) 부분만 남긴다.
    if (messages.length === 1 && n > maxChars) {
      messages[0] = { ...messages[0]!, content: messages[0]!.content.slice(-maxChars) };
      cut++;
    }
    notes.push(`대화가 길어 앞쪽 ${cut}곳은 빼고 최근 부분만 분석했습니다.`);
    return [{ ...only, messages, startedAt: messages[0]!.sentAt ?? only.startedAt }];
  }
  return convs;
}
const kstDay = (d?: Date) => (d ? new Date(d.getTime() + 9 * 3600_000).toISOString().slice(0, 10) : "?");
const DATED_TITLE = /^(.*) \((\d{4}-\d{2}-\d{2})(?:~\d{4}-\d{2}-\d{2})?\)$/;

/** 시간순 대화 목록을 상한에 맞춘다. 같은 입력이면 같은 결과. */
function fitRecent(
  input: ParsedConversation[],
  limits: { maxChars?: number; maxConversations?: number },
  notes: string[],
): ParsedConversation[] {
  let convs = [...input];

  // 1. 글자 수: 오래된 대화부터 뺀다. 하나만 남아도 넘치면 그 대화의 오래된 메시지를 뺀다.
  if (limits.maxChars !== undefined) {
    const before = convs.length;
    let total = convs.reduce((n, c) => n + size(c), 0);
    while (convs.length > 1 && total > limits.maxChars) total -= size(convs.shift()!);
    const only = convs[0]!;
    if (convs.length === 1 && size(only) > limits.maxChars) {
      const messages = [...only.messages];
      let n = size(only);
      while (messages.length > 1 && n > limits.maxChars) n -= messages.shift()!.content.length;
      const startedAt = messages[0]!.sentAt ?? only.startedAt;
      convs = [{ ...only, messages, startedAt, title: only.title?.replace(DATED_TITLE, `$1 (${kstDay(startedAt)})`) }];
      notes.push(`대화가 길어 ${kstDay(startedAt)} 이후의 최근 부분만 분석했습니다.`);
    } else if (convs.length < before) {
      notes.push(`대화가 길어 ${kstDay(convs[0]!.startedAt)} 이후만 분석했습니다 (그 전 대화 ${before - convs.length}번은 뺐습니다).`);
    }
  }

  // 2. 대화 수: 이어 붙였을 때 가장 짧은 이웃끼리 묶는다.
  const max = limits.maxConversations;
  if (max !== undefined && convs.length > max) {
    const before = convs.length;
    while (convs.length > max) {
      let at = 0;
      for (let i = 1; i < convs.length - 1; i++) {
        if (size(convs[i]!) + size(convs[i + 1]!) < size(convs[at]!) + size(convs[at + 1]!)) at = i;
      }
      const a = convs[at]!;
      const b = convs[at + 1]!;
      const room = DATED_TITLE.exec(a.title ?? "")?.[1] ?? a.title ?? "카카오톡 대화";
      convs.splice(at, 2, {
        ...a,
        title: `${room} (${kstDay(a.startedAt)}~${kstDay(b.endedAt ?? b.startedAt)})`,
        messages: [...a.messages, ...b.messages],
        endedAt: b.endedAt,
      });
    }
    notes.push(`대화가 ${before}번으로 나뉘어 있어 가까운 날짜끼리 ${max}개로 묶어 분석했습니다.`);
  }
  return convs;
}
