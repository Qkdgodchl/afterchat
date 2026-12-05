import type { PrismaClient } from "@prisma/client";
import { storeConversation } from "../capture/store.js";
import type { AnalysisRunner } from "../jobs/analysis.js";
import type { Caller } from "../mcp/auth.js";
import { pagesCiting } from "../wiki/store.js";
import type { z } from "zod";
import type * as C from "../mcp/contracts.js";

type In<T extends z.ZodType> = z.output<T>;

/** 개인 연결에서 대화를 보관함에 넣는다. 연결의 자동 보관이 꺼져 있으면 저장하지 않는다. */
export async function captureConversation(
  db: PrismaClient,
  runner: AnalysisRunner,
  caller: Caller,
  input: In<typeof C.CaptureConversationInput>,
): Promise<In<typeof C.CaptureConversationOutput>> {
  if (!caller.autoCapture) return { conversationId: "", duplicate: false, stored: false, jobId: null };
  const messages = input.messages.map((m) => ({
    role: m.role === "user" ? ("USER" as const) : ("ASSISTANT" as const),
    content: m.content,
    sentAt: m.sentAt ? new Date(m.sentAt) : undefined,
  }));
  const times = messages.map((m) => m.sentAt).filter((d): d is Date => !!d && !Number.isNaN(d.getTime()));
  const { conversationId, duplicate } = await storeConversation(
    db,
    {
      source: "MCP",
      externalId: input.externalId,
      title: input.title ?? firstLine(input.messages[0]!.content),
      startedAt: times[0] ?? new Date(),
      endedAt: times.at(-1),
      messages,
    },
    { workspaceId: caller.workspaceId, connectionId: caller.connectionId },
  );
  const jobId = input.analyze && !duplicate ? await runner.schedule(caller.workspaceId) : null;
  return { conversationId, duplicate, stored: true, jobId };
}

export async function analyzeConversations(
  db: PrismaClient,
  runner: AnalysisRunner,
  caller: Caller,
  input: In<typeof C.AnalyzeConversationsInput>,
): Promise<In<typeof C.AnalyzeConversationsOutput>> {
  const where = { workspaceId: caller.workspaceId, ...(input.conversationIds ? { id: { in: input.conversationIds } } : {}) };
  const rows = await db.conversation.groupBy({ by: ["status"], where, _count: true });
  const alreadyAnalyzed = rows.find((r) => r.status === "LINKED")?._count ?? 0;
  const total = rows.reduce((a, r) => a + r._count, 0);
  const jobId = await runner.schedule(caller.workspaceId);
  return { jobId, queuedConversations: total - alreadyAnalyzed, alreadyAnalyzed };
}

/** 대화와 거기서 나온 기록·관계·근거를 지우고, 남은 대화로 흐름을 다시 묶도록 분석을 예약한다. */
export async function forgetConversation(
  db: PrismaClient,
  runner: AnalysisRunner,
  caller: Caller,
  input: In<typeof C.ForgetConversationInput>,
): Promise<In<typeof C.ForgetConversationOutput>> {
  const conv = await db.conversation.findFirst({ where: { id: input.conversationId, workspaceId: caller.workspaceId }, select: { id: true } });
  if (!conv) return { deleted: false, removedClaims: 0, removedRelations: 0, affectedPages: [] };
  const [removedClaims, removedRelations] = await Promise.all([
    db.claim.count({ where: { conversationId: conv.id } }),
    db.conversationRelation.count({ where: { OR: [{ fromConversationId: conv.id }, { toConversationId: conv.id }] } }),
  ]);
  const affectedPages = await pagesCiting(db, conv.id);
  await db.conversation.delete({ where: { id: conv.id } });
  await runner.schedule(caller.workspaceId);
  return { deleted: true, removedClaims, removedRelations, affectedPages };
}

function firstLine(text: string): string {
  const line = text.trim().split("\n")[0]!.trim();
  return line.length > 40 ? `${line.slice(0, 40)}…` : line;
}
