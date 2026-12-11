import { kstDate } from "../engine/text.js";
import { bigrams, jaccard, type ClaimRef, type GraphIndex } from "./graph.js";

/**
 * 대화에서 나온 날짜(약속, 마감, 출발일)를 날짜순으로 모은다. LLM을 부르지 않는다.
 *
 * 지금 유효한 기록 문장에서 날짜를 읽는다.
 *   - "12월 19일", "12/15"처럼 달이 있는 날짜를 먼저 쓴다. "11월 27일부터 30일까지", "13일~14일"은 기간으로 읽는다.
 *   - 달 없이 "13일 오전 7시", "12일에"처럼만 쓴 날짜는 결정·할 일·질문에서만 읽는다.
 *     같은 흐름에 같은 날(13일)을 달과 함께 쓴 기록이 있으면 그 달로, 없으면 그 대화 날짜 이후 처음 오는 그날로 본다.
 *   - "7일 무료 체험", "1박 2일", "12일, 19일 둘 다 가능"처럼 날짜가 아닌 숫자는 읽지 않는다.
 * "지난 것"과 "다가오는 것"은 오늘이 아니라 대화의 마지막 날짜(asOf)를 기준으로 나눈다.
 * 그래야 언제 다시 물어도 같은 답이 나온다.
 */

export interface ScheduleItem {
  /** 한국 날짜 YYYY-MM-DD */
  date: string;
  /** 기간이면 끝 날짜 */
  until: string | null;
  /** 사람이 읽는 표시. 예: "12/19(토) 저녁 7시", "11/27(금)~11/30(월)" */
  when: string;
  claim: ClaimRef;
  flow: string | null;
  /** 기준 날짜보다 앞선 할 일인데 끝났다는 기록이 없다 */
  overdue: boolean;
}

export interface Schedule {
  /** 기준 날짜: 대화의 마지막 날짜 */
  asOf: string | null;
  upcoming: ScheduleItem[];
  past: ScheduleItem[];
}

const WEEKDAY = "일월화수목금토";
/** 달이 있는 날짜: "12월 19일", "12/15" (분수·비율·날짜 범위 안의 숫자는 피한다) */
const MONTH_DAY = /(\d{1,2})\s*월\s*(\d{1,2})\s*일|(?<![\d./])(\d{1,2})\/(\d{1,2})(?![\d/%])/g;
/** 기간 끝: "부터 30일까지", "~14일", "~12월 2일" */
const RANGE_END = /^\s*(?:~|부터|-)\s*(?:(\d{1,2})\s*월\s*)?(\d{1,2})\s*일/;
/** 달 없는 날짜: 뒤에 시각이나 조사가 와야 날짜로 본다 */
const DAY_ONLY =
  /(?<![\d월/.])(?<!박\s?)(\d{1,2})\s*일(?=\s*(?:새벽|아침|오전|낮|점심|오후|저녁|밤|\d{1,2}\s*시|까지|에\b|에\s|에$|로\b|로\s|부터|[월화수목금토일]요일|~))/g;
const TIME = /(새벽|아침|오전|낮|점심|오후|저녁|밤)?\s*(\d{1,2})\s*시(?:\s*(\d{1,2})\s*분|\s*(반))?/;

interface Found {
  month: number | null;
  day: number;
  endMonth: number | null;
  endDay: number | null;
}

function findDate(statement: string, allowDayOnly: boolean): Found | null {
  for (const m of statement.matchAll(MONTH_DAY)) {
    const month = Number(m[1] ?? m[3]);
    const day = Number(m[2] ?? m[4]);
    if (!validMonthDay(month, day)) continue;
    const end = RANGE_END.exec(statement.slice(m.index! + m[0].length));
    const endMonth = end?.[1] ? Number(end[1]) : end ? month : null;
    const endDay = end ? Number(end[2]) : null;
    const okEnd = endMonth !== null && endDay !== null && validMonthDay(endMonth, endDay);
    return { month, day, endMonth: okEnd ? endMonth : null, endDay: okEnd ? endDay : null };
  }
  if (!allowDayOnly) return null;
  for (const m of statement.matchAll(DAY_ONLY)) {
    const day = Number(m[1]);
    if (day < 1 || day > 31) continue;
    const end = RANGE_END.exec(statement.slice(m.index! + m[0].length));
    const endDay = end && !end[1] ? Number(end[2]) : null;
    return { month: null, day, endMonth: null, endDay: endDay && endDay > day && endDay <= 31 ? endDay : null };
  }
  return null;
}

function validMonthDay(month: number, day: number): boolean {
  return month >= 1 && month <= 12 && day >= 1 && day <= 31;
}

/** 대화 날짜(KST) 기준으로 연도를 붙인다. 대화보다 두 달 넘게 앞서면 다음 해로 본다 (12월 대화의 "1월 5일"). */
function withYear(convDate: string, month: number, day: number): string {
  const y = Number(convDate.slice(0, 4));
  const convMonth = Number(convDate.slice(5, 7));
  const year = month < convMonth - 2 ? y + 1 : y;
  return iso(year, month, day);
}

/** 대화 날짜 이후 처음 오는 그날 (같은 날 포함) */
function nextDay(convDate: string, day: number): string {
  let y = Number(convDate.slice(0, 4));
  let m = Number(convDate.slice(5, 7));
  if (day < Number(convDate.slice(8, 10))) {
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return iso(y, m, day);
}

function iso(y: number, m: number, d: number): string {
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** "12/19(토)". 원문에 쓴 요일이 달력과 다르면 어느 쪽이 맞는지 알 수 없어서 요일을 붙이지 않는다. */
function md(isoDate: string, statement: string): string {
  const [y, m, d] = isoDate.split("-").map(Number) as [number, number, number];
  const wd = WEEKDAY[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]!;
  const stated = /([월화수목금토일])요일/.exec(statement)?.[1];
  return stated && stated !== wd ? `${m}/${d}` : `${m}/${d}(${wd})`;
}

function timeOf(statement: string): { text: string; minutes: number } | null {
  const t = TIME.exec(statement);
  if (!t) return null;
  const period = t[1] ?? "";
  let hour = Number(t[2]);
  const minute = t[4] ? 30 : t[3] ? Number(t[3]) : 0;
  if (hour > 24 || minute > 59) return null;
  if (/오후|저녁|밤/.test(period) && hour < 12) hour += 12;
  const text = `${period ? `${period} ` : ""}${t[2]}시${t[4] ? " 반" : t[3] ? ` ${t[3]}분` : ""}`;
  return { text, minutes: hour * 60 + minute };
}

export function schedule(ix: GraphIndex, flowId?: string): Schedule {
  const flowTitle = new Map(ix.g.flows.map((f) => [f.id, f.title]));
  const convDate = (convId: string) => {
    const d = ix.conv.get(convId)?.startedAt;
    return d ? kstDate(d) : null;
  };
  const active = [...ix.claim.values()]
    .filter((c) => ix.status(c.id) === "ACTIVE")
    .filter((c) => !flowId || ix.flowOf.get(c.conversationId) === flowId)
    .sort((a, b) => ix.byTime(a.conversationId, b.conversationId) || a.id.localeCompare(b.id));

  // 흐름마다 달과 함께 쓴 날짜: 일 → 달 (가장 최근 대화의 것)
  const monthOfDay = new Map<string, Map<number, number>>();
  for (const c of ix.claim.values()) {
    const flow = ix.flowOf.get(c.conversationId) ?? `solo:${c.conversationId}`;
    for (const m of c.statement.matchAll(MONTH_DAY)) {
      const month = Number(m[1] ?? m[3]);
      const day = Number(m[2] ?? m[4]);
      if (!validMonthDay(month, day)) continue;
      const byDay = monthOfDay.get(flow) ?? new Map<number, number>();
      byDay.set(day, month);
      monthOfDay.set(flow, byDay);
    }
  }

  const items: (Omit<ScheduleItem, "overdue"> & { minutes: number; flowKey: string; grams: Set<string>; order: number })[] = [];
  for (const c of active) {
    const base = convDate(c.conversationId);
    if (!base) continue;
    const found = findDate(c.statement, c.type !== "FACT");
    if (!found) continue;
    const flowKey = ix.flowOf.get(c.conversationId) ?? `solo:${c.conversationId}`;
    const month = found.month ?? monthOfDay.get(flowKey)?.get(found.day) ?? null;
    const date = month !== null ? withYear(base, month, found.day) : nextDay(base, found.day);
    let until: string | null = null;
    if (found.endDay !== null) {
      const endMonth = found.endMonth ?? Number(date.slice(5, 7));
      until = iso(Number(date.slice(0, 4)) + (endMonth < Number(date.slice(5, 7)) ? 1 : 0), endMonth, found.endDay);
      if (until <= date) until = null;
    }
    const time = timeOf(c.statement);
    const when = `${md(date, c.statement)}${until ? `~${md(until, "")}` : ""}${time ? ` ${time.text}` : ""}`;
    items.push({
      date,
      until,
      when,
      claim: ix.claimRef(c.id)!,
      flow: flowTitle.get(ix.flowOf.get(c.conversationId) ?? "") ?? null,
      minutes: time?.minutes ?? -1,
      flowKey,
      grams: bigrams(c.statement),
      order: ix.order.get(c.conversationId) ?? 0,
    });
  }

  // 같은 흐름·같은 날의 거의 같은 기록은 가장 최근 것 하나만
  const kept = items
    .sort((a, b) => b.order - a.order || a.claim.id.localeCompare(b.claim.id))
    .filter((it, i, all) => !all.slice(0, i).some((k) => k.flowKey === it.flowKey && k.date === it.date && jaccard(k.grams, it.grams) >= 0.35))
    .sort((a, b) => a.date.localeCompare(b.date) || a.minutes - b.minutes || a.order - b.order || a.claim.id.localeCompare(b.claim.id));

  let last: string | null = null;
  for (const c of ix.conv.values()) {
    if (flowId && ix.flowOf.get(c.id) !== flowId) continue;
    const d = c.startedAt ? kstDate(c.startedAt) : null;
    if (d && (!last || d > last)) last = d;
  }
  const isPast = (it: { date: string }) => last !== null && it.date < last;
  const strip = ({ minutes: _m, flowKey: _f, grams: _g, order: _o, ...rest }: (typeof kept)[number]): ScheduleItem => ({
    ...rest,
    // 기한이 지난 할 일 (해결됐으면 ACTIVE가 아니라 여기 오지 않는다)
    overdue: isPast(rest) && rest.claim.type === "TODO",
  });
  return {
    asOf: last,
    upcoming: kept.filter((it) => !isPast(it)).map(strip),
    past: kept.filter(isPast).map(strip),
  };
}
