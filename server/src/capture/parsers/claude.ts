import { z } from "zod";
import { finalize, ImportFormatError, type ParsedConversation } from "../normalize.js";

// Claude 데이터 내보내기의 conversations.json.
const MessageSchema = z.object({
  sender: z.string(),
  text: z.string().optional(),
  content: z.array(z.object({ type: z.string(), text: z.string().optional() })).optional(),
  created_at: z.string().optional(),
});

const ConversationSchema = z.object({
  uuid: z.string(),
  name: z.string().nullable().optional(),
  created_at: z.string().optional(),
  chat_messages: z.array(MessageSchema),
});

const ExportSchema = z.array(ConversationSchema);

function textOf(m: z.infer<typeof MessageSchema>): string {
  const blocks = m.content?.filter((b) => b.type === "text" && b.text).map((b) => b.text!) ?? [];
  return blocks.length > 0 ? blocks.join("\n") : (m.text ?? "");
}

function toDate(value?: string): Date | undefined {
  if (!value) return undefined;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

export function parseClaudeExport(json: unknown): ParsedConversation[] {
  const parsed = ExportSchema.safeParse(json);
  if (!parsed.success) throw new ImportFormatError("Claude 내보내기(conversations.json) 형식이 아닙니다.");

  const out: ParsedConversation[] = [];
  for (const conv of parsed.data) {
    const conversation = finalize({
      source: "IMPORT_CLAUDE",
      externalId: conv.uuid,
      title: conv.name ?? undefined,
      startedAt: toDate(conv.created_at),
      messages: conv.chat_messages
        .filter((m) => m.sender === "human" || m.sender === "assistant")
        .map((m) => ({
          role: m.sender === "human" ? ("USER" as const) : ("ASSISTANT" as const),
          content: textOf(m),
          sentAt: toDate(m.created_at),
        })),
    });
    if (conversation) out.push(conversation);
  }
  return out;
}
