import { kstDate } from "../engine/text.js";
import type { RelationType } from "../engine/types.js";
import type { ClaimRef, GraphIndex } from "./graph.js";
import { decisions, openThreads } from "./summary.js";

/**
 * 채팅 답에 그대로 붙이는 글자 그림 (관계도, 결정이 바뀐 순서). LLM을 부르지 않는다.
 * 에이전트는 이 글을 코드 블록에 그대로 옮긴다. 같은 분석이면 글자 하나까지 같다.
 */

export const RELATION_LABEL: Record<RelationType, string> = {
  SUPERSEDES: "결정 바뀜",
  CONTRADICTS: "어긋남",
  RESOLVES: "해결",
  REFINES: "구체화",
  CONTINUES: "이어짐",
  SAME_PROJECT: "같은 프로젝트",
};
const RELATION_ORDER: RelationType[] = ["SUPERSEDES", "CONTRADICTS", "RESOLVES", "REFINES", "CONTINUES", "SAME_PROJECT"];

const DATED_TITLE = /\s*\(\d{4}-\d{2}-\d{2}(?:~\d{4}-\d{2}-\d{2})?\)\s*$/;
const MAX_FLOW_CONVERSATIONS = 12;
const MAX_TIMELINE = 10;

function md(d: Date | string | null | undefined): string {
  if (!d) return "";
  const s = kstDate(typeof d === "string" ? new Date(d) : d);
  return `${Number(s.slice(5, 7))}/${Number(s.slice(8, 10))}`;
}

export function clip(s: string, n: number): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}

function convTitle(ix: GraphIndex, id: string): string {
  return (ix.conv.get(id)?.title ?? "(제목 없음)").replace(DATED_TITLE, "").trim();
}

/** 흐름 하나의 대표 결정: 가장 많이 바뀐 결정, 같으면 가장 최근 것 */
function headline(ix: GraphIndex, flowId: string): ClaimRef | null {
  const inFlow = decisions(ix, 500).filter((d) => ix.flowOf.get(d.current.conversation.id) === flowId);
  inFlow.sort(
    (a, b) =>
      b.history.length - a.history.length ||
      ix.byTime(b.current.conversation.id, a.current.conversation.id) ||
      a.current.id.localeCompare(b.current.id),
  );
  return inFlow[0]?.current ?? null;
}

/**
 * 관계도. flowId가 없으면 흐름별 요약(대화 수, 관계 수, 지금 결정, 안 풀린 것),
 * 있으면 그 흐름의 대화를 시간순으로 늘어놓고 앞 대화와의 관계를 붙인다.
 */
export function mapText(ix: GraphIndex, flowId?: string): string {
  if (flowId) return flowText(ix, flowId);
  const flows = [...ix.g.flows].sort(
    (a, b) => b.conversationIds.length - a.conversationIds.length || a.title.localeCompare(b.title) || a.id.localeCompare(b.id),
  );
  const inAnyFlow = new Set(ix.g.flows.flatMap((f) => f.conversationIds));
  const loose = [...ix.conv.keys()].filter((id) => !inAnyFlow.has(id)).length;

  const lines = [`관심 지도 · 대화 ${ix.conv.size}개 · 흐름 ${flows.length}개`, "나"];
  flows.forEach((f, i) => {
    const lastBranch = i === flows.length - 1 && loose === 0;
    const ids = [...f.conversationIds].sort(ix.byTime);
    const first = ix.conv.get(ids[0]!)?.startedAt;
    const last = ix.conv.get(ids.at(-1)!)?.startedAt;
    const span = first ? ` · ${md(first)}${last && md(last) !== md(first) ? `~${md(last)}` : ""}` : "";
    lines.push(`${lastBranch ? "└─" : "├─"} ${f.title} · 대화 ${ids.length}${span}`);
    const pad = lastBranch ? "     " : "│    ";
    const set = new Set(ids);
    const counts = new Map<RelationType, number>();
    for (const r of ix.g.relations) if (set.has(r.from) && set.has(r.to)) counts.set(r.type, (counts.get(r.type) ?? 0) + 1);
    const rel = RELATION_ORDER.filter((t) => t !== "SAME_PROJECT" && counts.get(t)).map((t) => `${RELATION_LABEL[t]} ${counts.get(t)}`);
    const open = openThreads(ix, ["QUESTION", "TODO"], f.id).length;
    const stats = [...rel, ...(open ? [`안 풀린 것 ${open}`] : [])];
    if (stats.length) lines.push(`${pad}${stats.join(" · ")}`);
    const now = headline(ix, f.id);
    if (now) lines.push(`${pad}지금: ${clip(now.statement, 44)}`);
  });
  if (loose) lines.push(`└─ 흐름에 묶이지 않은 대화 ${loose}개`);
  return lines.join("\n");
}

function flowText(ix: GraphIndex, flowId: string): string {
  const flow = ix.g.flows.find((f) => f.id === flowId);
  if (!flow) return "";
  const ids = [...flow.conversationIds].sort(ix.byTime);
  const rank = (t: RelationType) => RELATION_ORDER.indexOf(t);
  const lines = [`${flow.title} · 대화 ${ids.length}`];
  const shown = ids.slice(-MAX_FLOW_CONVERSATIONS);
  if (shown.length < ids.length) lines.push(`│  (앞의 대화 ${ids.length - shown.length}개 생략)`);
  shown.forEach((id, i) => {
    // 앞선 대화에서 들어오는 관계 중 가장 중요한 것 하나
    const incoming = ix.g.relations
      .filter((r) => r.to === id && ids.includes(r.from) && ix.byTime(r.from, id) < 0)
      .sort((a, b) => rank(a.type) - rank(b.type) || ix.byTime(b.from, a.from) || a.from.localeCompare(b.from))[0];
    const when = md(ix.conv.get(id)?.startedAt);
    const link = incoming ? `  ← ${RELATION_LABEL[incoming.type]} (${md(ix.conv.get(incoming.from)?.startedAt)})` : "";
    lines.push(`${i === shown.length - 1 ? "└─" : "├─"} ${when} ${clip(convTitle(ix, id), 28)}${link}`);
  });
  return lines.join("\n");
}

/** 결정이 바뀐 순서. 바뀐 자리에는 "↓ 결정 바뀜" 줄을, 지금 결정에는 "← 지금"을 붙인다. */
export function timelineText(
  topic: string,
  timeline: { at: string | null; claim: ClaimRef; change: RelationType | null }[],
  current: ClaimRef | null,
): string | null {
  if (timeline.length === 0) return null;
  const shown = timeline.slice(-MAX_TIMELINE);
  const lines = [`${topic} · 바뀐 순서`];
  if (shown.length < timeline.length) lines.push(`(앞의 기록 ${timeline.length - shown.length}개 생략)`);
  shown.forEach((t, i) => {
    if (t.change && i > 0) lines.push(`   ↓ ${RELATION_LABEL[t.change]}`);
    const when = md(t.at).padEnd(6, " ");
    const mark =
      current && t.claim.id === current.id
        ? "  ← 지금"
        : t.claim.type === "QUESTION"
          ? t.claim.status === "ACTIVE"
            ? "  (아직 안 정함)"
            : "  (풀림)"
          : "";
    lines.push(`${when}${clip(t.claim.statement, 46)}${mark}`);
  });
  return lines.join("\n");
}
