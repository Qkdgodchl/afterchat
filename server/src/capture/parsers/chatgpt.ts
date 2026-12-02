import { z } from "zod";
import { finalize, ImportFormatError, type ParsedConversation, type ParsedMessage } from "../normalize.js";

// ChatGPT 데이터 내보내기의 conversations.json. 필요한 필드만 느슨하게 검사한다.
const NodeSchema = z.object({
  id: z.string(),
  parent: z.string().nullable().optional(),
  message: z
    .object({
      author: z.object({ role: z.string() }),
      create_time: z.number().nullable().optional(),
      content: z
        .object({
          content_type: z.string().optional(),
          parts: z.array(z.unknown()).optional(),
          text: z.string().optional(),
        })
        .optional(),
      metadata: z.record(z.string(), z.unknown()).optional(),
    })
    .nullable()
    .optional(),
});

const ConversationSchema = z.object({
  id: z.string().optional(),
  conversation_id: z.string().optional(),
  title: z.string().nullable().optional(),
  create_time: z.number().nullable().optional(),
  update_time: z.number().nullable().optional(),
  current_node: z.string().nullable().optional(),
  mapping: z.record(z.string(), NodeSchema),
});

const ExportSchema = z.array(ConversationSchema);

function textOf(content: NonNullable<z.infer<typeof NodeSchema>["message"]>["content"]): string {
  if (!content) return "";
  if (content.parts) return content.parts.filter((p): p is string => typeof p === "string").join("\n");
  return content.text ?? "";
}

/** current_node에서 부모를 따라 올라가 사용자가 실제로 본 대화 갈래만 꺼낸다. */
function mainBranch(conv: z.infer<typeof ConversationSchema>) {
  const nodes = conv.mapping;
  let cursor = conv.current_node ?? undefined;
  if (!cursor) {
    // current_node가 없으면 자식이 없는 노드 중 마지막 것을 끝으로 본다.
    const parents = new Set(Object.values(nodes).map((n) => n.parent).filter(Boolean));
    cursor = Object.keys(nodes).filter((id) => !parents.has(id)).pop();
  }
  const chain: z.infer<typeof NodeSchema>[] = [];
  const seen = new Set<string>();
  while (cursor && nodes[cursor] && !seen.has(cursor)) {
    seen.add(cursor);
    chain.push(nodes[cursor]!);
    cursor = nodes[cursor]!.parent ?? undefined;
  }
  return chain.reverse();
}

export function parseChatGptExport(json: unknown): ParsedConversation[] {
  const parsed = ExportSchema.safeParse(json);
  if (!parsed.success) throw new ImportFormatError("ChatGPT 내보내기(conversations.json) 형식이 아닙니다.");

  const out: ParsedConversation[] = [];
  for (const conv of parsed.data) {
    const messages: ParsedMessage[] = [];
    for (const node of mainBranch(conv)) {
      const msg = node.message;
      if (!msg) continue;
      const role = msg.author.role;
      if (role !== "user" && role !== "assistant") continue;
      if (msg.metadata?.["is_visually_hidden_from_conversation"] === true) continue;
      const contentType = msg.content?.content_type;
      if (contentType && contentType !== "text" && contentType !== "multimodal_text") continue;
      messages.push({
        role: role === "user" ? "USER" : "ASSISTANT",
        content: textOf(msg.content),
        sentAt: msg.create_time ? new Date(msg.create_time * 1000) : undefined,
      });
    }
    const conversation = finalize({
      source: "IMPORT_CHATGPT",
      externalId: conv.conversation_id ?? conv.id,
      title: conv.title ?? undefined,
      startedAt: conv.create_time ? new Date(conv.create_time * 1000) : undefined,
      messages,
    });
    if (conversation) out.push(conversation);
  }
  return out;
}
