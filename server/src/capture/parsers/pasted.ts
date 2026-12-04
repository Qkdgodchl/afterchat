import { finalize, ImportFormatError, type ParsedConversation, type ParsedMessage, type Role } from "../normalize.js";
import { detectImportKind, parseImport } from "./index.js";
import { looksLikeKakaoExport, parseKakaoExport } from "./kakao.js";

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
}

export interface PastedParseResult {
  conversations: ParsedConversation[];
  notes: string[];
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
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    const json = trimmed.startsWith("{") ? `[${trimmed}]` : trimmed;
    conversations = parseImport(json, { kind: detectImportKind(json) });
  } else if (looksLikeKakaoExport(trimmed)) {
    conversations = parseKakaoExport(trimmed, { selfName: options.selfName });
  } else {
    conversations = parsePlain(trimmed);
  }
  if (conversations.length === 0) throw new ImportFormatError("읽을 수 있는 대화가 없습니다.");

  // 즉석 분석은 저장하지 않으므로 출처는 모두 PASTE로 둔다.
  conversations = conversations.map((c) => ({ ...c, source: "PASTE" }));

  const max = options.maxConversations;
  if (max !== undefined && conversations.length > max) {
    notes.push(`대화가 ${conversations.length}개라 앞의 ${max}개만 분석했습니다.`);
    conversations = conversations.slice(0, max);
  }
  conversations = conversations.map((c, i) => ({ ...c, title: c.title ?? `붙여 넣은 대화 ${i + 1}` }));
  return { conversations, notes };
}
