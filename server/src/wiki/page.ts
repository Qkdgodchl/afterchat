import { kstDate } from "../engine/text.js";
import type { GraphIndex } from "../views/graph.js";
import { conflicts, decisions, openThreads, resolved } from "../views/summary.js";

export interface PageDraft {
  flowId: string;
  title: string;
  summary: string;
  /** 마크다운. 문장 끝의 [n]은 citations의 anchor와 대응한다 */
  content: string;
  citations: { anchor: string; claimId: string }[];
}

const MAX_DECISIONS = 12;

/**
 * 흐름 하나를 위키 문서로 정리한다. LLM을 부르지 않는다: 개요는 흐름 요약(분석 때 캐시된 것)을 쓰고,
 * 나머지는 분석 결과(유효한 결정·바뀐 이력·열린 질문·해결·모순)를 정해진 순서로 늘어놓는다. 같은 분석이면 같은 문서.
 */
export function buildPage(ix: GraphIndex, flowId: string): PageDraft | null {
  const flow = ix.g.flows.find((f) => f.id === flowId);
  if (!flow) return null;
  const inFlow = (convId: string) => ix.flowOf.get(convId) === flowId;

  const citations: PageDraft["citations"] = [];
  const cite = (claimId: string) => {
    let n = citations.findIndex((c) => c.claimId === claimId);
    if (n < 0) {
      citations.push({ anchor: `[${citations.length + 1}]`, claimId });
      n = citations.length - 1;
    }
    return citations[n]!.anchor;
  };
  const dateOf = (convId: string) => {
    const d = ix.conv.get(convId)?.startedAt;
    return d ? kstDate(d) : "";
  };

  const lines: string[] = [`# ${flow.title}`, ""];
  if (flow.summary) lines.push(flow.summary, "");

  const decs = decisions(ix, 500).filter((d) => inFlow(d.current.conversation.id));
  if (decs.length) {
    lines.push("## 지금 유효한 결정", "");
    for (const d of decs.slice(0, MAX_DECISIONS)) {
      lines.push(`- ${d.current.statement} ${cite(d.current.id)} (${dateOf(d.current.conversation.id)})`);
      if (d.history.length) {
        lines.push(`  - 바뀐 이력: ${d.history.map((h) => `${h.statement} ${cite(h.id)} (${dateOf(h.conversation.id)})`).join(" → ")}`);
      }
    }
    if (decs.length > MAX_DECISIONS) lines.push(`- 그 밖에 결정 ${decs.length - MAX_DECISIONS}개`);
    lines.push("");
  }

  const open = openThreads(ix, ["QUESTION", "TODO"], flowId);
  if (open.length) {
    lines.push("## 아직 안 풀린 것", "");
    for (const c of open) lines.push(`- ${c.type === "QUESTION" ? "질문" : "할 일"}: ${c.statement} ${cite(c.id)}`);
    lines.push("");
  }

  const done = resolved(ix).filter((r) => inFlow(r.claim.conversation.id));
  if (done.length) {
    lines.push("## 해결된 것", "");
    for (const r of done) lines.push(`- ${r.claim.statement} ${cite(r.claim.id)} → ${r.resolvedBy.statement} ${cite(r.resolvedBy.id)}`);
    lines.push("");
  }

  const bad = conflicts(ix).filter((c) => inFlow(c.a.conversation.id) || inFlow(c.b.conversation.id));
  if (bad.length) {
    lines.push("## 어긋나는 결정 (확인 필요)", "");
    for (const c of bad) lines.push(`- ${c.a.statement} ${cite(c.a.id)} ↔ ${c.b.statement} ${cite(c.b.id)}: ${c.explanation}`);
    lines.push("");
  }

  lines.push("## 관련 대화", "");
  for (const id of [...flow.conversationIds].sort(ix.byTime)) lines.push(`- ${dateOf(id)} · ${ix.conv.get(id)?.title ?? "제목 없음"}`);

  return { flowId, title: flow.title, summary: flow.summary ?? "", content: lines.join("\n").trim() + "\n", citations };
}
