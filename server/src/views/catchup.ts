import { kstDate } from "../engine/text.js";
import { flowByTopic, type ClaimRef, type GraphIndex } from "./graph.js";
import { closestPrev } from "./notice.js";
import { schedule, type ScheduleItem } from "./schedule.js";
import { conflicts, decisions, openThreads, resolved } from "./summary.js";

/**
 * 따라잡기: 어떤 날짜 이후에 달라진 것만 모은다. LLM을 부르지 않는다.
 * "안 읽은 메시지 요약"이 아니라, 그 사이에 바뀐 결정(전 → 지금), 새로 정한 것, 풀린 것,
 * 새로 생긴 질문·할 일, 서로 어긋나는 결정을 분석 결과에서 날짜로 걸러 낸다.
 * 기준은 오늘이 아니라 대화의 마지막 날짜(asOf)라서 언제 물어도 같은 답이 나온다.
 */

export interface CatchUp {
  since: string | null;
  asOf: string | null;
  conversationCount: number;
  changed: { before: ClaimRef | null; now: ClaimRef; flow: string | null }[];
  decided: ClaimRef[];
  resolved: { claim: ClaimRef; resolvedBy: ClaimRef }[];
  opened: ClaimRef[];
  conflicts: { a: ClaimRef; b: ClaimRef; explanation: string }[];
  upcoming: ScheduleItem[];
  catchUpText: string;
}

const DEFAULT_DAYS = 7;
const MAX_TEXT = 2_000;

/**
 * "2026-11-20", "2026.11.20", "11/20", "11월 20일"을 YYYY-MM-DD로. 연도가 없으면 asOf의 연도로 보고,
 * 그 날짜가 asOf보다 두 달 넘게 뒤면 전해로 본다 (1월 대화에서 "12/20"은 작년 12/20).
 */
export function parseSince(raw: string | undefined, asOf: string | null): string | null {
  const s = raw?.trim();
  if (!s) return null;
  const full = /(\d{4})\s*[-./년]\s*(\d{1,2})\s*[-./월]\s*(\d{1,2})/.exec(s);
  if (full) return valid(Number(full[1]), Number(full[2]), Number(full[3]));
  const md = /(\d{1,2})\s*월\s*(\d{1,2})\s*일?|(\d{1,2})\s*[/.]\s*(\d{1,2})/.exec(s);
  if (!md) return null;
  const month = Number(md[1] ?? md[3]);
  const day = Number(md[2] ?? md[4]);
  const year = Number((asOf ?? kstDate(new Date())).slice(0, 4));
  const d = valid(year, month, day);
  // 마지막 대화보다 두 달 넘게 뒤면 작년 날짜로 본다 (1월 대화에서 "12/20"). 그보다 가까우면 그해 그대로 (그 뒤 대화가 없다고 답한다).
  if (d && asOf && d > minusDays(asOf, -62)) return valid(year - 1, month, day);
  return d;
}

function valid(y: number, m: number, d: number): string | null {
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCMonth() !== m - 1) return null;
  return date.toISOString().slice(0, 10);
}

function minusDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

const mdOf = (iso: string | null) => (iso ? `${Number(iso.slice(5, 7))}/${Number(iso.slice(8, 10))}` : "?");

export function catchUp(ix: GraphIndex, input: { since?: string; days?: number; flowId?: string; topic?: string } = {}): CatchUp {
  const opts = { ...input, flowId: input.flowId ?? flowByTopic(ix, input.topic) };
  const inFlow = (convId: string) => !opts.flowId || ix.flowOf.get(convId) === opts.flowId;
  const dateOf = (convId: string) => {
    const d = ix.conv.get(convId)?.startedAt;
    return d ? kstDate(d) : null;
  };
  let asOf: string | null = null;
  for (const c of ix.conv.values()) {
    const d = inFlow(c.id) ? dateOf(c.id) : null;
    if (d && (!asOf || d > asOf)) asOf = d;
  }
  const days = opts.days && opts.days > 0 ? Math.min(Math.floor(opts.days), 366) : DEFAULT_DAYS;
  const since = parseSince(opts.since, asOf) ?? (asOf ? minusDays(asOf, days - 1) : null);
  const inWindow = (convId: string) => {
    const d = dateOf(convId);
    return inFlow(convId) && !!since && !!d && d >= since;
  };
  const flowTitle = new Map(ix.g.flows.map((f) => [f.id, f.title]));
  const flowOf = (convId: string) => flowTitle.get(ix.flowOf.get(convId) ?? "") ?? null;

  const changed = decisions(ix, 500)
    .filter((d) => d.history.length > 0 && inWindow(d.current.conversation.id))
    .map((d) => {
      // 그 날짜 전에 알던 결정을 "전"으로 (없으면 기간 안의 앞 결정). 여러 갈래면 지금 결정과 가장 비슷한 것.
      const seenBefore = d.history.filter((h) => !inWindow(h.conversation.id));
      const before = closestPrev(d.current.statement, seenBefore.length ? seenBefore : d.history) ?? null;
      return { before, now: d.current, flow: flowOf(d.current.conversation.id) };
    })
    .sort((a, b) => ix.byTime(a.now.conversation.id, b.now.conversation.id) || a.now.id.localeCompare(b.now.id));
  const changedIds = new Set(changed.map((c) => c.now.id));
  const decided = decisions(ix, 500)
    .filter((d) => d.history.length === 0 && !changedIds.has(d.current.id) && inWindow(d.current.conversation.id))
    .map((d) => d.current)
    .sort((a, b) => ix.byTime(a.conversation.id, b.conversation.id) || a.id.localeCompare(b.id));
  const done = resolved(ix)
    .filter((r) => inWindow(r.resolvedBy.conversation.id))
    .sort((a, b) => ix.byTime(a.resolvedBy.conversation.id, b.resolvedBy.conversation.id) || a.claim.id.localeCompare(b.claim.id));
  const opened = openThreads(ix, ["QUESTION", "TODO"], opts.flowId)
    .filter((c) => inWindow(c.conversation.id))
    .sort((a, b) => ix.byTime(a.conversation.id, b.conversation.id) || a.id.localeCompare(b.id));
  const bad = conflicts(ix).filter((c) => inWindow(c.a.conversation.id) || inWindow(c.b.conversation.id));
  const upcoming = schedule(ix, opts.flowId).upcoming.slice(0, 5);
  const conversationCount = [...ix.conv.keys()].filter(inWindow).length;

  const result = { since, asOf, conversationCount, changed, decided, resolved: done, opened, conflicts: bad, upcoming };
  return { ...result, catchUpText: catchUpText(ix, result, flowOf) };
}

function catchUpText(
  ix: GraphIndex,
  r: Omit<CatchUp, "catchUpText">,
  flowOf: (convId: string) => string | null,
): string {
  if (!r.since) return "따라잡을 대화가 없습니다.";
  if (r.conversationCount === 0) return `${mdOf(r.since)} 이후 대화가 없습니다 (마지막 대화 ${mdOf(r.asOf)}).`;
  const day = (convId: string) => {
    const d = ix.conv.get(convId)?.startedAt;
    return d ? mdOf(kstDate(d)) : "?";
  };
  const tag = (convId: string) => {
    const f = flowOf(convId);
    return f ? ` [${f}]` : "";
  };
  const render = (cap: number) => {
    const lines = [`${mdOf(r.since)} 이후 달라진 것 · ${mdOf(r.asOf)} 대화까지 · 대화 ${r.conversationCount}개`];
    const section = (name: string, total: number, rows: string[][]) => {
      if (total === 0) return;
      lines.push("", `${name} ${total}`);
      for (const row of rows.slice(0, cap)) lines.push(...row);
      if (total > cap) lines.push(`  … 그 밖에 ${total - cap}개`);
    };
    section(
      "결정 바뀜",
      r.changed.length,
      r.changed.map((c) => [
        `  ${day(c.now.conversation.id)}${c.flow ? ` [${c.flow}]` : ""}`,
        ...(c.before ? [`    전: ${c.before.statement} (${day(c.before.conversation.id)})`] : []),
        `    지금: ${c.now.statement}`,
      ]),
    );
    section("새로 정한 것", r.decided.length, r.decided.map((d) => [`  · ${day(d.conversation.id)} ${d.statement}${tag(d.conversation.id)}`]));
    section(
      "해결된 것",
      r.resolved.length,
      r.resolved.map((x) => [`  · ${x.claim.statement}`, `    → ${day(x.resolvedBy.conversation.id)} ${x.resolvedBy.statement}`]),
    );
    section(
      "새로 생긴 질문·할 일",
      r.opened.length,
      r.opened.map((c) => [`  ${c.type === "QUESTION" ? "?" : "□"} ${day(c.conversation.id)} ${c.statement}${tag(c.conversation.id)}`]),
    );
    section("서로 어긋남", r.conflicts.length, r.conflicts.map((c) => [`  · "${c.a.statement}" / "${c.b.statement}"`]));
    if (r.upcoming.length) {
      lines.push("", "다가오는 일정");
      for (const u of r.upcoming.slice(0, Math.max(cap, 3))) lines.push(`  · ${u.when} ${u.claim.statement}`);
    }
    if (r.changed.length + r.decided.length + r.resolved.length + r.opened.length + r.conflicts.length === 0) {
      lines.splice(1, 0, "", "그 사이 새로 정하거나 바뀐 것은 없습니다.");
    }
    return lines.join("\n");
  };
  let cap = 4;
  let text = render(cap);
  while (text.length > MAX_TEXT && cap > 1) text = render(--cap);
  return text;
}
