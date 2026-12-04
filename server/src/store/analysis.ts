import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import type { EngineConversation, EngineResult, Extraction } from "../engine/types.js";
import { normalizeLabel } from "../engine/text.js";
import type { Graph, GraphConversation } from "../views/graph.js";

/**
 * 엔진에 넘길 id. 데모 대화는 예시 파일의 id(c05 등)를 써서 미리 계산한 LLM 캐시를 그대로 쓴다.
 * 그 밖의 대화는 DB id.
 */
function engineIdOf(c: { id: string; source: string; externalId: string | null }): string {
  return c.source === "DEMO" && c.externalId ? c.externalId : c.id;
}

/** 작업 공간의 보관된 대화를 엔진 입력으로 읽는다. 돌려주는 map: 엔진 id → DB id */
export async function loadEngineInput(db: PrismaClient, workspaceId: string) {
  const rows = await db.conversation.findMany({
    where: { workspaceId },
    include: { messages: { orderBy: { seq: "asc" } } },
    orderBy: [{ startedAt: "asc" }, { id: "asc" }],
  });
  const idMap = new Map<string, string>();
  const conversations: EngineConversation[] = rows.map((c) => {
    const id = engineIdOf(c);
    idMap.set(id, c.id);
    return {
      id,
      title: c.title ?? undefined,
      startedAt: c.startedAt ?? undefined,
      messages: c.messages.map((m) => ({ seq: m.seq, role: m.role, authorAlias: m.authorAlias ?? undefined, content: m.content })),
    };
  });
  return { conversations, idMap };
}

/**
 * 분석 결과로 작업 공간의 파생 데이터(개념·기록·관계·흐름)를 통째로 바꾼다.
 * 결과가 결정적이므로 부분 갱신 대신 교체해도 같은 상태가 된다.
 */
export async function saveAnalysis(
  db: PrismaClient,
  workspaceId: string,
  idMap: Map<string, string>,
  result: EngineResult,
  pipelineVersion: string,
): Promise<void> {
  const dbConv = (engineId: string) => {
    const id = idMap.get(engineId);
    if (!id) throw new Error(`알 수 없는 대화 id: ${engineId}`);
    return id;
  };
  const messages = await db.message.findMany({
    where: { conversation: { workspaceId } },
    select: { id: true, conversationId: true, seq: true, content: true },
  });
  const msgKey = (convId: string, seq: number) => `${convId}:${seq}`;
  const msgByKey = new Map(messages.map((m) => [msgKey(m.conversationId, m.seq), m]));
  const span = (convId: string, seq: number, quote: string) => {
    const m = msgByKey.get(msgKey(convId, seq));
    if (!m) throw new Error(`메시지 없음: ${convId} #${seq}`);
    const start = Math.max(0, m.content.indexOf(quote));
    return { messageId: m.id, start, end: start + quote.length, quote };
  };

  // 개념: 작업 공간 안에서 정규화 이름 하나당 한 줄
  const concepts = new Map<string, { id: string; label: string; type: string }>();
  for (const e of result.extractions) {
    for (const c of e.concepts) if (!concepts.has(c.key)) concepts.set(c.key, { id: randomUUID(), label: c.label, type: c.type });
  }
  const claimId = new Map<string, string>();
  for (const e of result.extractions) for (const c of e.claims) claimId.set(c.id, randomUUID());

  const subjectOf = (e: Extraction, subject: string) => {
    const k = normalizeLabel(subject);
    return e.concepts.some((c) => c.key === k) ? concepts.get(k)?.id ?? null : null;
  };

  await db.$transaction(
    async (tx) => {
      await tx.flow.deleteMany({ where: { workspaceId } });
      await tx.conversationRelation.deleteMany({ where: { workspaceId } });
      await tx.linkCandidate.deleteMany({ where: { workspaceId } });
      await tx.claim.deleteMany({ where: { workspaceId } });
      await tx.conceptMention.deleteMany({ where: { conversation: { workspaceId } } });
      await tx.concept.deleteMany({ where: { workspaceId } });

      await tx.concept.createMany({
        data: [...concepts.entries()].map(([key, c]) => ({ id: c.id, workspaceId, label: c.label, normalizedLabel: key, type: c.type })),
      });
      await tx.conceptMention.createMany({
        data: result.extractions.flatMap((e) =>
          e.concepts.map((c) => ({ conceptId: concepts.get(c.key)!.id, conversationId: dbConv(e.conversationId), salience: c.salience })),
        ),
      });

      for (const e of result.extractions) {
        await tx.conversation.update({
          where: { id: dbConv(e.conversationId) },
          data: { summary: e.summary, project: e.project, status: "LINKED" },
        });
      }

      const allClaims = result.extractions.flatMap((e) => e.claims.map((c) => ({ e, c })));
      await tx.claim.createMany({
        data: allClaims.map(({ e, c }) => ({
          id: claimId.get(c.id)!,
          workspaceId,
          conversationId: dbConv(c.conversationId),
          type: c.type,
          statement: c.statement,
          status: result.claimStatus[c.id]?.status ?? "ACTIVE",
          subjectConceptId: subjectOf(e, c.subject),
          pipelineVersion,
        })),
      });
      await tx.claimSource.createMany({
        data: allClaims.map(({ c }) => ({
          claimId: claimId.get(c.id)!,
          ...span(dbConv(c.evidence.conversationId), c.evidence.messageSeq, c.evidence.quote),
        })),
      });

      await tx.linkCandidate.createMany({
        data: result.candidates.map((c) => ({
          workspaceId,
          conversationAId: dbConv(c.a),
          conversationBId: dbConv(c.b),
          sharedConceptCount: c.shared.length,
          similarity: 0,
          score: c.score,
          judgedVersion: pipelineVersion,
          judgedAt: new Date(),
        })),
      });

      const relIds = result.relations.map(() => randomUUID());
      await tx.conversationRelation.createMany({
        data: result.relations.map((r, i) => ({
          id: relIds[i]!,
          workspaceId,
          type: r.type,
          fromConversationId: dbConv(r.from),
          toConversationId: dbConv(r.to),
          fromClaimId: r.fromClaim ? claimId.get(r.fromClaim) ?? null : null,
          toClaimId: r.toClaim ? claimId.get(r.toClaim) ?? null : null,
          confidence: r.confidence,
          rationale: r.rationale,
          pipelineVersion,
          dedupeKey: `${workspaceId}:${dbConv(r.from)}:${dbConv(r.to)}`,
        })),
      });
      await tx.relationEvidence.createMany({
        data: result.relations.flatMap((r, i) =>
          r.evidence.map((ev) => ({ relationId: relIds[i]!, ...span(dbConv(ev.conversationId), ev.messageSeq, ev.quote) })),
        ),
      });

      for (const f of result.flows) {
        await tx.flow.create({
          data: {
            workspaceId,
            title: f.title,
            summary: f.summary,
            pipelineVersion,
            members: { create: f.conversationIds.map((id) => ({ conversationId: dbConv(id) })) },
          },
        });
      }
    },
    { timeout: 60_000, maxWait: 15_000 },
  );
}

/** DB의 분석 결과를 도구가 읽는 그래프로 바꾼다. id는 모두 DB id. */
export async function loadGraph(db: PrismaClient, workspaceId: string): Promise<Graph> {
  const [convs, mentions, claims, relations, flows] = await Promise.all([
    db.conversation.findMany({ where: { workspaceId }, include: { messages: { orderBy: { seq: "asc" } } } }),
    db.conceptMention.findMany({ where: { conversation: { workspaceId } }, include: { concept: true } }),
    db.claim.findMany({
      where: { workspaceId },
      include: { sources: { include: { message: { select: { seq: true } } } }, subjectConcept: true },
      orderBy: [{ conversationId: "asc" }, { createdAt: "asc" }, { id: "asc" }],
    }),
    db.conversationRelation.findMany({
      where: { workspaceId, status: "ACTIVE" },
      include: { evidences: { include: { message: { select: { seq: true, conversationId: true } } } } },
    }),
    db.flow.findMany({ where: { workspaceId }, include: { members: true }, orderBy: { createdAt: "asc" } }),
  ]);

  const conversations: GraphConversation[] = convs.map((c) => ({
    id: c.id,
    title: c.title ?? undefined,
    startedAt: c.startedAt ?? undefined,
    source: c.source,
    messages: c.messages.map((m) => ({ seq: m.seq, role: m.role, authorAlias: m.authorAlias ?? undefined, content: m.content })),
  }));
  const startOf = new Map(convs.map((c) => [c.id, c.startedAt?.getTime() ?? 0]));

  const extractions: Extraction[] = convs.map((c) => ({
    conversationId: c.id,
    summary: c.summary ?? "",
    project: c.project,
    concepts: mentions
      .filter((m) => m.conversationId === c.id)
      .map((m) => ({ label: m.concept.label, key: m.concept.normalizedLabel, type: m.concept.type, parent: null, salience: m.salience }))
      .sort((a, b) => b.salience - a.salience || a.key.localeCompare(b.key)),
    claims: claims
      .filter((x) => x.conversationId === c.id)
      .map((x) => ({
        id: x.id,
        conversationId: x.conversationId,
        type: x.type,
        statement: x.statement,
        subject: x.subjectConcept?.label ?? "",
        evidence: { conversationId: x.conversationId, messageSeq: x.sources[0]?.message.seq ?? 0, quote: x.sources[0]?.quote ?? "" },
      })),
    droppedClaims: 0,
  }));

  const claimStatus: Graph["claimStatus"] = {};
  for (const x of claims) claimStatus[x.id] = { status: x.status, by: null };
  for (const r of relations) {
    if (r.fromClaimId && r.toClaimId && (r.type === "SUPERSEDES" || r.type === "RESOLVES")) {
      claimStatus[r.fromClaimId] = { status: claimStatus[r.fromClaimId]?.status ?? "ACTIVE", by: r.toClaimId };
    }
  }

  return {
    conversations,
    extractions,
    relations: relations
      .map((r) => ({
        from: r.fromConversationId,
        to: r.toConversationId,
        type: r.type,
        fromClaim: r.fromClaimId,
        toClaim: r.toClaimId,
        rationale: r.rationale,
        confidence: r.confidence,
        evidence: r.evidences.map((e) => ({ conversationId: e.message.conversationId, messageSeq: e.message.seq, quote: e.quote })),
      }))
      .sort((a, b) => startOf.get(a.from)! - startOf.get(b.from)! || startOf.get(a.to)! - startOf.get(b.to)!),
    flows: flows
      .map((f) => ({
        id: f.id,
        title: f.title,
        summary: f.summary,
        conversationIds: f.members.map((m) => m.conversationId).sort((a, b) => startOf.get(a)! - startOf.get(b)! || a.localeCompare(b)),
      }))
      .sort((a, b) => startOf.get(a.conversationIds[0]!)! - startOf.get(b.conversationIds[0]!)! || a.id.localeCompare(b.id)),
    claimStatus,
  };
}
