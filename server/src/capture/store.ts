import type { PrismaClient } from "@prisma/client";
import { contentHash, type ParsedConversation } from "./normalize.js";

export interface StoreOptions {
  workspaceId: string;
  connectionId?: string;
  importBatchId?: string;
}

export interface StoreResult {
  conversationId: string;
  duplicate: boolean;
}

/** 대화를 보관함에 넣는다. 같은 내용(지문)이 이미 있으면 새로 만들지 않고 기존 id를 돌려준다. */
export async function storeConversation(
  db: PrismaClient,
  conv: ParsedConversation,
  opts: StoreOptions,
): Promise<StoreResult> {
  const hash = contentHash(conv.messages);
  const existing = await db.conversation.findUnique({
    where: { workspaceId_contentHash: { workspaceId: opts.workspaceId, contentHash: hash } },
    select: { id: true },
  });
  if (existing) return { conversationId: existing.id, duplicate: true };

  try {
    const created = await db.conversation.create({
      data: {
        workspaceId: opts.workspaceId,
        source: conv.source,
        externalId: conv.externalId,
        title: conv.title,
        startedAt: conv.startedAt,
        endedAt: conv.endedAt,
        contentHash: hash,
        connectionId: opts.connectionId,
        importBatchId: opts.importBatchId,
        messages: {
          create: conv.messages.map((m, seq) => ({
            seq,
            role: m.role,
            authorAlias: m.authorAlias,
            content: m.content,
            sentAt: m.sentAt,
          })),
        },
      },
      select: { id: true },
    });
    return { conversationId: created.id, duplicate: false };
  } catch (error) {
    // 같은 대화가 동시에 들어와 unique 제약에 걸린 경우
    if ((error as { code?: string }).code === "P2002") {
      const row = await db.conversation.findUniqueOrThrow({
        where: { workspaceId_contentHash: { workspaceId: opts.workspaceId, contentHash: hash } },
        select: { id: true },
      });
      return { conversationId: row.id, duplicate: true };
    }
    throw error;
  }
}

export async function storeConversations(db: PrismaClient, convs: ParsedConversation[], opts: StoreOptions) {
  const results: StoreResult[] = [];
  for (const conv of convs) results.push(await storeConversation(db, conv, opts));
  return {
    results,
    created: results.filter((r) => !r.duplicate).length,
    duplicates: results.filter((r) => r.duplicate).length,
  };
}
