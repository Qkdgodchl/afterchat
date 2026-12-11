/** 번들 모드의 위키 조회. wiki/store.ts의 getPage·listProposals와 같은 규칙으로 번들에서 읽는다. */
import type { z } from "zod";
import type * as C from "../mcp/contracts.js";
import { bigrams, wordCoverage, type GraphIndex } from "../views/graph.js";
import { WikiError } from "../wiki/store.js";
import type { Bundle } from "./bundle.js";

type Out<T extends z.ZodType> = z.infer<T>;

export function bundleListProposals(bundle: Bundle, ix: GraphIndex, input: Out<typeof C.ListProposalsInput>): Out<typeof C.ListProposalsOutput> {
  const rows = bundle.proposals
    .filter((p) => !input.status || p.status === input.status)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id))
    .slice(0, input.limit);
  return {
    proposals: rows.map((p) => ({
      id: p.id,
      kind: p.kind,
      status: p.status,
      title: p.draft.title,
      rationale: p.rationale,
      draft: p.draft,
      targetPageId: p.targetPageId,
      evidence: p.citationClaimIds.slice(0, 5).flatMap((id) => ix.claimRef(id)?.evidence ?? []),
    })),
  };
}

export function bundleGetPage(bundle: Bundle, ix: GraphIndex, input: Out<typeof C.GetPageInput>): Out<typeof C.GetPageOutput> {
  const pages = [...bundle.pages].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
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
    page ??= pages
      .map((p) => ({ p, s: wordCoverage(t, bigrams(p.content)) }))
      .filter((x) => x.s >= 0.5)
      .sort((a, b) => b.s - a.s)[0]?.p;
  }
  if (!page) {
    const titles = pages.map((p) => `"${p.title}"`).join(", ");
    throw new WikiError(pages.length ? `해당 문서가 없습니다. 있는 문서: ${titles}` : "아직 승인된 위키 문서가 없습니다.");
  }
  const order = (a: string) => Number(a.replace(/\D/g, "")) || 0;
  return {
    id: page.id,
    title: page.title,
    version: page.version,
    summary: page.summary,
    content: page.content,
    flowId: page.flowId,
    citations: [...page.citations]
      .sort((a, b) => order(a.anchor) - order(b.anchor))
      .map((c) => ({ anchor: c.anchor, claim: ix.claimRef(c.claimId)! }))
      .filter((c) => c.claim),
  };
}
