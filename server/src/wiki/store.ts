import { createHash } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import type { z } from "zod";
import type * as C from "../mcp/contracts.js";
import { bigrams, wordCoverage, type GraphIndex } from "../views/graph.js";
import { buildPage, type PageDraft } from "./page.js";

type Out<T extends z.ZodType> = z.output<T>;
type StoredDraft = PageDraft;

const hash = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);

/**
 * 분석이 끝난 뒤: 흐름마다 문서 초안을 만들어, 문서가 없으면 새 문서 제안, 있고 내용이 달라졌으면 갱신 제안을 올린다.
 * 같은 내용의 제안은 다시 만들지 않는다 (거절한 제안도 같은 내용이면 다시 올라오지 않음).
 * 더 새 초안이 나오면 같은 흐름의 대기 중인 이전 제안은 STALE로 돌린다.
 */
export async function proposeWikiUpdates(db: PrismaClient, workspaceId: string, ix: GraphIndex): Promise<{ created: number }> {
  let created = 0;
  for (const flow of ix.g.flows) {
    const draft = buildPage(ix, flow.id);
    if (!draft) continue;
    const page = await db.wikiPage.findFirst({
      where: { workspaceId, flowId: flow.id, status: "ACTIVE" },
      include: { versions: { orderBy: { version: "desc" }, take: 1 } },
    });
    const current = page?.versions[0];
    const pendingSameFlow = { workspaceId, status: "PENDING" as const, draft: { path: ["flowId"], equals: flow.id } };

    if (current && current.content === draft.content) {
      await db.proposal.updateMany({ where: pendingSameFlow, data: { status: "STALE" } });
      continue;
    }
    const dedupeKey = page ? `update:${page.id}:${page.currentVersion}:${hash(draft.content)}` : `create:${workspaceId}:${flow.id}:${hash(draft.content)}`;
    if (await db.proposal.findUnique({ where: { dedupeKey }, select: { id: true } })) continue;

    await db.proposal.updateMany({ where: pendingSameFlow, data: { status: "STALE" } });
    await db.proposal.create({
      data: {
        workspaceId,
        kind: page ? "UPDATE_PAGE" : "CREATE_PAGE",
        targetPageId: page?.id ?? null,
        baseVersion: page?.currentVersion ?? null,
        draft: draft as unknown as Prisma.InputJsonValue,
        rationale: page ? updateRationale(current?.content ?? "", draft.content) : `새 흐름 "${flow.title}"(대화 ${flow.conversationIds.length}개)을 문서로 정리합니다.`,
        dedupeKey,
        claims: { create: [...new Set(draft.citations.map((c) => c.claimId))].map((claimId) => ({ claimId })) },
      },
    });
    created++;
  }
  return { created };
}

function updateRationale(before: string, after: string): string {
  const items = (s: string) => new Set(s.split("\n").filter((l) => l.trimStart().startsWith("- ")).map((l) => l.replace(/\s*\[\d+\]/g, "").trim()));
  const a = items(before);
  const b = items(after);
  const added = [...b].filter((x) => !a.has(x));
  const removed = [...a].filter((x) => !b.has(x));
  const head = `새 항목 ${added.length}개, 빠진 항목 ${removed.length}개.`;
  const sample = added.slice(0, 3).map((x) => x.replace(/^- /, "")).join(" / ");
  return sample ? `${head} 예: ${sample}` : head;
}

export async function listProposals(db: PrismaClient, ix: GraphIndex, workspaceId: string, input: Out<typeof C.ListProposalsInput>): Promise<Out<typeof C.ListProposalsOutput>> {
  const rows = await db.proposal.findMany({
    where: { workspaceId, status: input.status },
    orderBy: [{ createdAt: "desc" }, { id: "asc" }],
    take: input.limit,
  });
  return {
    proposals: rows.map((p) => {
      const d = p.draft as unknown as StoredDraft;
      return {
        id: p.id,
        kind: p.kind,
        status: p.status,
        title: d.title,
        rationale: p.rationale,
        draft: { title: d.title, summary: d.summary, content: d.content },
        targetPageId: p.targetPageId,
        evidence: d.citations.slice(0, 5).flatMap((c) => ix.claimRef(c.claimId)?.evidence ?? []),
      };
    }),
  };
}

export async function decideProposal(
  db: PrismaClient,
  workspaceId: string,
  userId: string,
  input: Out<typeof C.DecideProposalInput>,
): Promise<Out<typeof C.DecideProposalOutput>> {
  const p = await db.proposal.findFirst({ where: { id: input.proposalId, workspaceId } });
  if (!p) throw new WikiError("제안을 찾을 수 없습니다.");
  if (p.status !== "PENDING") {
    if (p.status === "ACCEPTED" || p.status === "REJECTED" || p.status === "STALE") return { proposalId: p.id, status: p.status, pageId: p.targetPageId, pageVersion: null };
  }
  const decided = { decidedById: userId, decidedAt: new Date() };
  if (input.decision === "reject") {
    await db.proposal.update({ where: { id: p.id }, data: { status: "REJECTED", ...decided } });
    return { proposalId: p.id, status: "REJECTED", pageId: p.targetPageId, pageVersion: null };
  }

  const d = p.draft as unknown as StoredDraft;
  const title = input.edits?.title?.trim() || d.title;
  const content = input.edits?.content ?? d.content;
  const alive = new Set(
    (await db.claim.findMany({ where: { id: { in: d.citations.map((c) => c.claimId) } }, select: { id: true } })).map((c) => c.id),
  );
  const citations = d.citations.filter((c) => alive.has(c.claimId));

  return db.$transaction(async (tx) => {
    let pageId: string;
    let version: number;
    if (p.kind === "UPDATE_PAGE" && p.targetPageId) {
      const page = await tx.wikiPage.findUnique({ where: { id: p.targetPageId } });
      if (!page || page.currentVersion !== p.baseVersion) {
        await tx.proposal.update({ where: { id: p.id }, data: { status: "STALE" } });
        return { proposalId: p.id, status: "STALE" as const, pageId: p.targetPageId, pageVersion: null };
      }
      version = page.currentVersion + 1;
      pageId = page.id;
      await tx.wikiPage.update({ where: { id: pageId }, data: { title, currentVersion: version, flowId: d.flowId } });
    } else {
      const page = await tx.wikiPage.create({ data: { workspaceId, title, flowId: d.flowId, currentVersion: 1 } });
      pageId = page.id;
      version = 1;
    }
    await tx.wikiPageVersion.create({
      data: {
        pageId,
        version,
        summary: d.summary,
        content,
        proposalId: p.id,
        citations: { create: citations.map((c) => ({ claimId: c.claimId, anchor: c.anchor })) },
      },
    });
    await tx.proposal.update({ where: { id: p.id }, data: { status: "ACCEPTED", targetPageId: pageId, ...decided } });
    return { proposalId: p.id, status: "ACCEPTED" as const, pageId, pageVersion: version };
  });
}

export async function getPage(db: PrismaClient, ix: GraphIndex, workspaceId: string, input: Out<typeof C.GetPageInput>): Promise<Out<typeof C.GetPageOutput>> {
  const pages = await db.wikiPage.findMany({
    where: { workspaceId, status: "ACTIVE" },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    include: { versions: { orderBy: { version: "desc" }, take: 1, select: { content: true } } },
  });
  let page = input.pageId ? pages.find((p) => p.id === input.pageId) : undefined;
  if (!page && input.title) {
    const t = input.title.trim();
    page =
      pages.find((p) => p.title === t) ??
      pages.find((p) => p.title.includes(t) || t.includes(p.title)) ??
      pages
        .map((p) => ({ p, s: wordCoverage(t, bigrams(p.title)) }))
        .filter((x) => x.s >= 0.5)
        .sort((a, b) => b.s - a.s)[0]?.p;
    // 제목이 안 맞으면 주제어가 본문에 가장 많이 나오는 문서 (예: "가격" → 가격 정책이 들어 있는 앱 개발 문서)
    page ??= pages
      .map((p) => ({ p, s: wordCoverage(t, bigrams(p.versions[0]?.content ?? "")) }))
      .filter((x) => x.s >= 0.5)
      .sort((a, b) => b.s - a.s)[0]?.p;
  }
  if (!page) {
    const titles = pages.map((p) => `"${p.title}"`).join(", ");
    throw new WikiError(pages.length ? `해당 문서가 없습니다. 있는 문서: ${titles}` : "아직 승인된 위키 문서가 없습니다.");
  }
  const v = await db.wikiPageVersion.findUniqueOrThrow({
    where: { pageId_version: { pageId: page.id, version: page.currentVersion } },
    include: { citations: true },
  });
  const order = (a: string) => Number(a.replace(/\D/g, "")) || 0;
  return {
    id: page.id,
    title: page.title,
    version: v.version,
    summary: v.summary,
    content: v.content,
    flowId: page.flowId,
    citations: v.citations
      .sort((a, b) => order(a.anchor) - order(b.anchor))
      .map((c) => ({ anchor: c.anchor, claim: ix.claimRef(c.claimId)! }))
      .filter((c) => c.claim),
  };
}

/** 대화를 지우면 근거를 잃는 문서 (현재 버전이 그 대화의 기록을 인용) */
export async function pagesCiting(db: PrismaClient, conversationId: string): Promise<string[]> {
  const rows = await db.pageCitation.findMany({
    where: { claim: { conversationId } },
    select: { pageVersion: { select: { version: true, page: { select: { id: true, currentVersion: true } } } } },
  });
  return [...new Set(rows.filter((r) => r.pageVersion.version === r.pageVersion.page.currentVersion).map((r) => r.pageVersion.page.id))].sort();
}

export class WikiError extends Error {}
