/**
 * 에이전트에게 돌려줄 압축 응답.
 *
 * 빌더 에이전트는 도구 응답의 앞부분(약 5천 자)만 모델에 넣는다. 전체 응답을 그대로 주면
 * 관계 목록 같은 앞쪽 항목만 들어가고 결정·열린 질문·위키 초안이 잘린다. 그래서
 *   1. 모델이 쓰지 않는 값(내부 id, 확신도, ISO 시각, 출처 종류)을 뺀다.
 *   2. 대화 참조는 "제목 (월/일)" 한 줄로, 근거는 첫 인용 하나로 줄인다.
 *   3. 도구마다 중요한 항목을 앞에 두고, 상한을 넘으면 덜 중요한 목록의 뒤쪽부터 덜어 낸다.
 *      덜어 낸 개수는 `생략`에 남긴다.
 * 결정적이라 같은 입력이면 같은 응답이 된다.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { kstDate } from "../engine/text.js";

/** 압축 응답의 최대 길이 (글자) */
export const COMPACT_BUDGET = 4_500;

/** 길이가 넘쳐도 자르지 않는 문자열 필드 */
const KEEP_WHOLE = new Set(["notice", "mapText", "timelineText", "catchUpText", "ledgerText"]);

interface Plan {
  /** 앞에 둘 키 순서. 나머지 키는 뒤에 원래 순서대로 */
  order: string[];
  /** 상한을 넘으면 이 순서대로 목록의 뒤쪽을 덜어 낸다 (앞쪽 목록부터 비운다) */
  trim: string[];
  /** 아예 빼는 키 */
  drop?: string[];
}

const PLANS: Record<string, Plan> = {
  analyze_pasted_chats: {
    order: ["answer", "catchUp", "commitments", "notice", "notes", "schedule", "flows", "relationCounts", "decisions", "open", "resolved", "conflicts", "conversations", "relations"],
    trim: ["relations", "conversations", "resolved", "open", "decisions", "conflicts", "flows"],
    // 위키 초안은 결정·열린 항목과 같은 내용의 긴 글이라 압축 예산을 먹는다. 단톡방용으로는 공지 초안(notice)이 대신한다.
    drop: ["stored", "wikiDrafts"],
  },
  get_conversation_map: {
    order: ["mapText", "flows", "unlinkedConversations", "relationCounts", "relations", "conversations"],
    trim: ["conversations", "relations", "flows"],
  },
  trace_topic: { order: ["topic", "current", "timelineText", "timeline"], trim: ["timeline"] },
  list_schedule: { order: ["asOf", "upcoming", "past"], trim: ["past", "upcoming"] },
  // 글자 정리(catchUpText)가 목록 내용을 담고 있으므로 넘치면 목록부터 덜어 낸다.
  catch_up: {
    order: ["since", "asOf", "conversationCount", "catchUpText", "changed", "decided", "resolved", "opened", "conflicts", "upcoming"],
    trim: ["upcoming", "opened", "decided", "resolved", "conflicts", "changed"],
  },
  list_commitments: { order: ["asOf", "ledgerText", "people"], trim: ["people"] },
  find_related: { order: ["conflicts", "related"], trim: ["related", "conflicts"] },
  list_open_threads: { order: ["open", "recentlyResolved"], trim: ["recentlyResolved", "open"] },
  ask_wiki: { order: ["answer", "confident", "citations"], trim: ["citations"] },
  // 요약은 본문 첫 문단과 같다. 인용은 본문 [n]의 원문으로, 남는 만큼 앞에서부터 둔다.
  get_page: { order: ["title", "version", "content", "citations"], trim: ["citations"], drop: ["summary"] },
  list_proposals: { order: ["proposals"], trim: ["proposals"] },
};

/** `생략`에 적을 이름: 덜어 낸 목록이 무엇인지 에이전트가 알 수 있게 */
const OMITTED_LABEL: Record<string, string> = {
  relations: "대화 사이 관계(유형별 개수는 relationCounts)",
  conversations: "대화 목록 항목",
  flows: "흐름",
  decisions: "결정",
  open: "아직 안 풀린 항목",
  resolved: "해결된 항목",
  recentlyResolved: "최근 해결된 항목",
  upcoming: "다가오는 일정",
  past: "지난 일정",
  wikiDrafts: "위키 초안",
  timeline: "타임라인 항목",
  related: "관련 대화",
  conflicts: "어긋나는 결정",
  citations: "인용",
  proposals: "위키 제안",
  changed: "바뀐 결정",
  decided: "새로 정한 것",
  opened: "새로 생긴 질문·할 일",
  people: "사람별 목록(내용은 ledgerText에 있음)",
};

/** 관계도에서 덜어 낼 때 남길 순서: 결정 변경·모순·해결이 먼저, 같은 프로젝트는 마지막 */
const RELATION_RANK: Record<string, number> = {
  SUPERSEDES: 0,
  CONTRADICTS: 1,
  RESOLVES: 2,
  REFINES: 3,
  CONTINUES: 4,
  SAME_PROJECT: 5,
};

export function compactResult(tool: string, data: unknown, budget = COMPACT_BUDGET): string {
  const plan = PLANS[tool] ?? { order: [], trim: [] };
  let body = slim(data, null) as Record<string, any>;
  if (!isObject(body)) return clip(JSON.stringify(body), budget);

  if (Array.isArray(body.relations) && tool !== "analyze_pasted_chats") {
    body.relations = stableSortBy(body.relations, (r: any) => RELATION_RANK[r.type] ?? 9);
  }
  for (const k of plan.drop ?? []) delete body[k];
  // 관계 목록이 덜려 나가도 유형별 개수는 남긴다.
  if (Array.isArray(body.relations) && body.relations.length) {
    const counts: Record<string, number> = {};
    for (const r of body.relations) counts[r.type] = (counts[r.type] ?? 0) + 1;
    body.relationCounts = counts;
  }
  body = reorder(body, plan.order);

  const omitted: Record<string, number> = {};
  const text = () => {
    const shown: Record<string, any> = {};
    for (const [k, v] of Object.entries(body)) if (!(Array.isArray(v) && v.length === 0 && omitted[k])) shown[k] = v;
    if (!Object.keys(omitted).length) return JSON.stringify(shown);
    // 키 이름만 주면 에이전트가 "그 밖에 86개"처럼 엉뚱한 칸에 붙인다. 무엇을 덜었는지 말로 남긴다.
    const described: Record<string, string> = {};
    for (const [k, n] of Object.entries(omitted)) described[k] = `${OMITTED_LABEL[k] ?? k} ${n}개 (응답 길이 때문에 목록에서 뺌)`;
    return JSON.stringify({ ...shown, 생략: described });
  };
  for (const key of plan.trim) {
    const list = body[key];
    if (!Array.isArray(list)) continue;
    while (list.length > 0 && text().length > budget) {
      list.pop();
      omitted[key] = (omitted[key] ?? 0) + 1;
    }
    if (text().length <= budget) break;
  }
  // 근거 답변(answer)이 길면 인용을 뒤에서부터 덜고, 그래도 길면 답 문장을 자른다. 공지 초안보다 앞에 있어 잘리면 공지가 깨진다.
  const answer = body.answer;
  if (isObject(answer) && text().length > budget) {
    const cites = (answer as any).citations;
    while (Array.isArray(cites) && cites.length > 1 && text().length > budget) {
      cites.pop();
      omitted.citations = (omitted.citations ?? 0) + 1;
    }
    const a = answer as any;
    if (typeof a.answer === "string" && text().length > budget) {
      const over = text().length - budget + 40;
      a.answer = `${a.answer.slice(0, Math.max(0, a.answer.length - over))}\n…(이하 ${over.toLocaleString()}자 생략)`;
    }
  }
  // 목록을 다 덜어도 넘치면(긴 위키 본문 등) 긴 문자열 필드를 자른다. 공지 초안은 그대로 옮겨 쓰는 글이라 자르지 않는다.
  if (text().length > budget) {
    const longest = Object.keys(body)
      .filter((k) => typeof body[k] === "string" && !KEEP_WHOLE.has(k))
      .sort((a, b) => body[b].length - body[a].length)[0];
    if (longest) {
      const over = text().length - budget + 40;
      const s: string = body[longest];
      body[longest] = `${s.slice(0, Math.max(0, s.length - over))}\n…(이하 ${over.toLocaleString()}자 생략)`;
    }
  }
  return clip(text(), budget + 200);
}

/** 모델이 쓰지 않는 값을 빼고 참조를 한 줄로 줄인다. */
function slim(v: unknown, key: string | null): unknown {
  if (Array.isArray(v)) {
    if (key === "evidence") return v.length ? quoteOf(v[0]) : undefined;
    return v.map((x) => slim(x, null));
  }
  if (!isObject(v)) return typeof v === "string" ? shortDate(v) : v;

  if (isConversationRef(v)) {
    // 다른 객체 안의 대화 참조는 한 줄로. 목록의 대화 항목은 id를 남긴다 (다른 도구 입력에 쓰인다).
    if (key !== null) return label(v);
    const { source: _s, startedAt: _t, title: _ti, ...rest } = v as any;
    return { ...slimObject(rest), title: label(v) };
  }
  if (isClaimRef(v)) {
    const c = v as any;
    const out: Record<string, unknown> = { type: c.type, statement: c.statement };
    if (c.status !== "ACTIVE") out.status = c.status;
    out.conversation = label(c.conversation);
    const q = c.evidence?.[0];
    if (q) out.quote = quoteOf(q);
    return out;
  }
  if (isRelationRef(v)) {
    const r = v as any;
    const out: Record<string, unknown> = { type: r.type, from: label(r.from), to: label(r.to) };
    if (r.fromClaim) out.fromClaim = r.fromClaim;
    if (r.toClaim) out.toClaim = r.toClaim;
    out.rationale = r.rationale;
    return out;
  }
  return slimObject(v);
}

const DROP_KEYS = new Set(["confidence", "conversationIds", "messageSeq", "conversationId", "targetPageId"]);

function slimObject(o: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, val] of Object.entries(o)) {
    if (DROP_KEYS.has(k)) continue;
    const s = slim(val, k);
    if (s !== undefined && s !== null) out[k] = s;
  }
  return out;
}

function quoteOf(e: any): string {
  return e.role ? `${e.role}: "${e.quote}"` : `"${e.quote}"`;
}

/** "제목 (11/20)". 제목에 이미 날짜가 있으면 그대로. */
function label(c: any): string {
  const title = c.title ?? "(제목 없음)";
  if (!c.startedAt || /\(\d{4}-\d{2}-\d{2}\)$/.test(title)) return title;
  const d = new Date(c.startedAt);
  const kst = new Date(d.getTime() + 9 * 3600_000);
  return `${title} (${kst.getUTCMonth() + 1}/${kst.getUTCDate()})`;
}

/** ISO 시각은 한국 날짜만 남긴다 (UTC 날짜를 그대로 자르면 한국 오전 9시 전 대화가 하루 앞당겨진다). */
function shortDate(s: string): string {
  // 시각 하나로만 된 문자열(ISO, 시간대 표시 있음)만 바꾼다. 인용문이 날짜로 시작해도 건드리지 않는다
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(s)) return s;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? s.slice(0, 10) : kstDate(d);
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function isConversationRef(v: Record<string, unknown>): boolean {
  return "id" in v && "title" in v && "startedAt" in v && "source" in v;
}
function isClaimRef(v: Record<string, unknown>): boolean {
  return "statement" in v && "conversation" in v && "evidence" in v;
}
function isRelationRef(v: Record<string, unknown>): boolean {
  return "from" in v && "to" in v && "rationale" in v && "type" in v;
}

function reorder(o: Record<string, any>, order: string[]): Record<string, any> {
  const out: Record<string, any> = {};
  for (const k of order) if (k in o) out[k] = o[k];
  for (const k of Object.keys(o)) if (!(k in out)) out[k] = o[k];
  return out;
}

function stableSortBy<T>(xs: T[], rank: (x: T) => number): T[] {
  return xs
    .map((x, i) => [x, i] as const)
    .sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1])
    .map(([x]) => x);
}

function clip(s: string, n: number): string {
  return s.length <= n ? s : `${s.slice(0, n)}…`;
}
