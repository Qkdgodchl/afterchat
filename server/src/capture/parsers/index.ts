import { ImportFormatError, type ParsedConversation } from "../normalize.js";
import { parseChatGptExport } from "./chatgpt.js";
import { parseClaudeExport } from "./claude.js";
import { parseKakaoExport, type KakaoParseOptions } from "./kakao.js";

export { parseChatGptExport, parseClaudeExport, parseKakaoExport };

export type ImportKind = "chatgpt" | "claude" | "kakao";

/** 파일 내용을 보고 형식을 고른다. JSON이면 ChatGPT/Claude, 아니면 카카오톡 txt. */
export function detectImportKind(text: string): ImportKind {
  const trimmed = text.trimStart();
  if (trimmed.startsWith("[")) {
    let json: unknown;
    try {
      json = JSON.parse(trimmed);
    } catch {
      throw new ImportFormatError("JSON을 읽을 수 없습니다.");
    }
    const first = Array.isArray(json) ? (json[0] as Record<string, unknown> | undefined) : undefined;
    if (first && "mapping" in first) return "chatgpt";
    if (first && "chat_messages" in first) return "claude";
    throw new ImportFormatError("지원하지 않는 JSON 내보내기 형식입니다.");
  }
  return "kakao";
}

export function parseImport(text: string, options: { kind?: ImportKind; kakao?: KakaoParseOptions } = {}): ParsedConversation[] {
  const kind = options.kind ?? detectImportKind(text);
  switch (kind) {
    case "chatgpt":
      return parseChatGptExport(JSON.parse(text));
    case "claude":
      return parseClaudeExport(JSON.parse(text));
    case "kakao":
      return parseKakaoExport(text, options.kakao);
  }
}
