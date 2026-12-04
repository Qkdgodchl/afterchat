import { createHash } from "node:crypto";

export type Source = "MCP" | "IMPORT_CHATGPT" | "IMPORT_CLAUDE" | "IMPORT_GEMINI" | "IMPORT_KAKAO" | "DEMO" | "PASTE";
export type Role = "USER" | "ASSISTANT" | "MEMBER" | "SYSTEM";

export interface ParsedMessage {
  role: Role;
  /** 사람이 여럿인 대화의 가명. 실명은 넣지 않는다. */
  authorAlias?: string;
  content: string;
  sentAt?: Date;
}

/** 모든 입력 경로(MCP, 내보내기 파일, 데모)가 저장 전에 거치는 공통 형태. */
export interface ParsedConversation {
  source: Source;
  externalId?: string;
  title?: string;
  startedAt?: Date;
  endedAt?: Date;
  messages: ParsedMessage[];
}

export function normalizeText(text: string): string {
  return text
    .normalize("NFC")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .trim();
}

/** 메시지의 역할·작성자·내용만으로 만든 지문. 제목이나 시각이 달라도 내용이 같으면 같은 대화로 본다. */
export function contentHash(messages: ParsedMessage[]): string {
  const canonical = messages.map((m) => [m.role, m.authorAlias ?? "", normalizeText(m.content)]);
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

/** 빈 메시지를 버리고 내용을 정규화하고, 시작·끝 시각을 채운다. 메시지가 없으면 null. */
export function finalize(conv: ParsedConversation): ParsedConversation | null {
  const messages = conv.messages
    .map((m) => ({ ...m, content: normalizeText(m.content) }))
    .filter((m) => m.content.length > 0);
  if (messages.length === 0) return null;
  const times = messages.map((m) => m.sentAt?.getTime()).filter((t): t is number => t !== undefined && !Number.isNaN(t));
  return {
    ...conv,
    title: conv.title?.trim() || undefined,
    messages,
    startedAt: conv.startedAt ?? (times.length ? new Date(Math.min(...times)) : undefined),
    endedAt: conv.endedAt ?? (times.length ? new Date(Math.max(...times)) : undefined),
  };
}

export class ImportFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ImportFormatError";
  }
}
