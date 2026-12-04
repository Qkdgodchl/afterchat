import type { EngineConversation, EngineMessage } from "./types.js";

/** 개념 비교용 이름: 대소문자·공백·문장부호 차이를 없앤다. */
export function normalizeLabel(label: string): string {
  return label
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, "");
}

function squash(s: string): string {
  return s.normalize("NFKC").replace(/\s+/g, " ").trim();
}

export function speakerOf(m: EngineMessage): string {
  if (m.authorAlias) return m.authorAlias;
  return m.role === "USER" ? "나" : m.role === "ASSISTANT" ? "AI" : m.role === "SYSTEM" ? "시스템" : "참여자";
}

/** LLM에 넘기는 대화 원문. 메시지마다 순번을 붙여 인용 위치를 돌려받는다. */
export function renderConversation(conv: EngineConversation, label = conv.id): string {
  const head = [`<대화 id="${label}"${conv.title ? ` 제목="${conv.title}"` : ""}${conv.startedAt ? ` 날짜="${kstDate(conv.startedAt)}"` : ""}>`];
  for (const m of conv.messages) head.push(`[${m.seq}] ${speakerOf(m)}: ${m.content}`);
  head.push("</대화>");
  return head.join("\n");
}

export function kstDate(d: Date): string {
  return new Date(d.getTime() + 9 * 3600_000).toISOString().slice(0, 10);
}

/**
 * 인용문이 원문에 실제로 있는지 본다. 공백 차이는 무시한다.
 * 지정한 메시지에 없으면 다른 메시지에서 찾아 순번을 고친다. 어디에도 없으면 null.
 */
export function locateQuote(conv: EngineConversation, seq: number, quote: string): { seq: number; quote: string } | null {
  const q = squash(quote).replace(/^["'“”‘’]+|["'“”‘’]+$/g, "");
  if (q.length < 2) return null;
  const order = [...conv.messages].sort((a, b) => (a.seq === seq ? -1 : b.seq === seq ? 1 : a.seq - b.seq));
  for (const m of order) {
    if (squash(m.content).includes(q)) return { seq: m.seq, quote: q };
  }
  return null;
}

/** 순서를 지키며 동시에 n개까지 실행한다. */
export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!, i);
    }
  });
  await Promise.all(workers);
  return out;
}

export function byTime(a: EngineConversation, b: EngineConversation): number {
  const ta = a.startedAt?.getTime() ?? 0;
  const tb = b.startedAt?.getTime() ?? 0;
  return ta - tb || a.id.localeCompare(b.id);
}
