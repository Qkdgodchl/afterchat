import { ClaimTypeSchema, RelationTypeSchema } from "../mcp/contracts.js";
import type { ClaimType, RelationType } from "../engine/types.js";
import type { GraphIndex } from "./graph.js";
import { mapText } from "./text-art.js";

export function conversationMap(ix: GraphIndex, flowId?: string, types?: RelationType[]) {
  const inFlow = (id: string) => !flowId || ix.flowOf.get(id) === flowId;
  const relations = ix.g.relations.filter((r) => inFlow(r.from) && inFlow(r.to) && (!types || types.includes(r.type)));
  const linked = new Set(ix.g.relations.flatMap((r) => [r.from, r.to]));
  const convIds = [...ix.conv.keys()].filter(inFlow).sort(ix.byTime);
  const flows = ix.g.flows.filter((f) => !flowId || f.id === flowId);
  return {
    mapText: mapText(ix, flowId),
    flows: flows.map((f) => {
      const first = ix.conv.get(f.conversationIds[0]!);
      const last = ix.conv.get(f.conversationIds.at(-1)!);
      return {
        id: f.id,
        title: f.title,
        summary: f.summary,
        conversationCount: f.conversationIds.length,
        firstAt: first?.startedAt?.toISOString() ?? null,
        lastAt: last?.startedAt?.toISOString() ?? null,
      };
    }),
    conversations: convIds.map((id) => ({ ...ix.convRef(id), flowId: ix.flowOf.get(id) ?? null })),
    relations: relations.map((r) => ix.relationRef(r)),
    unlinkedConversations: [...ix.conv.keys()].filter((id) => !linked.has(id)).length,
  };
}

export function analysisSummary(ix: GraphIndex) {
  const relations = Object.fromEntries(RelationTypeSchema.options.map((t) => [t, 0])) as Record<RelationType, number>;
  for (const r of ix.g.relations) relations[r.type]++;
  const claims = Object.fromEntries(ClaimTypeSchema.options.map((t) => [t, 0])) as Record<ClaimType, number>;
  for (const c of ix.claim.values()) claims[c.type]++;
  const openQuestions = [...ix.claim.values()].filter((c) => c.type === "QUESTION" && ix.status(c.id) === "ACTIVE").length;
  return { flows: ix.g.flows.length, relations, claims, openQuestions };
}
