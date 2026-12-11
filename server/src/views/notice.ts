import { kstDate } from "../engine/text.js";
import { bigrams, coverage, type GraphIndex } from "./graph.js";
import { conflicts, decisions, openThreads } from "./summary.js";

/**
 * 단톡방에 그대로 올릴 공지 초안. LLM을 부르지 않는다.
 *
 * 분석 결과(지금 유효한 결정과 바로 앞 결정, 아직 안 정한 질문, 맡은 일, 서로 어긋나는 결정)를
 * 정해진 순서로 늘어놓기만 하므로 같은 분석이면 글자 하나까지 같은 글이 나온다.
 * 문장은 추출 단계가 원문에서 뽑은 기록 문장을 그대로 쓰고 날짜만 붙인다. 근거 번호는 넣지 않는다 (단톡방에 올리는 글).
 */

export const NOTICE_LIMITS = { decisions: 8, questions: 5, todos: 4, conflicts: 3, maxChars: 1_500 } as const;

const DATED_TITLE = /\s*\(\d{4}-\d{2}-\d{2}(?:~\d{4}-\d{2}-\d{2})?\)\s*$/;
const GENERIC_TITLE = /^(붙여 넣은 대화 \d+|카카오톡 대화|대화|흐름)$/;

/** 한국 시각 "11/18" (서버 시간대와 무관) */
function md(d: Date): string {
  const s = kstDate(d);
  return `${Number(s.slice(5, 7))}/${Number(s.slice(8, 10))}`;
}

function titleOf(ix: GraphIndex): string | null {
  if (ix.g.flows.length === 1) {
    const flow = ix.g.flows[0]!.title.trim();
    if (flow && !GENERIC_TITLE.test(flow)) return flow;
  }
  const first = [...ix.conv.values()].sort((a, b) => ix.byTime(a.id, b.id))[0];
  const room = first?.title?.replace(DATED_TITLE, "").trim() ?? "";
  return room && !GENERIC_TITLE.test(room) ? room : null;
}

function lastDate(ix: GraphIndex): Date | null {
  let last: Date | null = null;
  for (const c of ix.conv.values()) if (c.startedAt && (!last || c.startedAt > last)) last = c.startedAt;
  return last;
}

/**
 * "이전:"에 쓸 앞 결정. 바뀐 이력이 여러 갈래(숙소·저녁 등)로 섞여 있으면 바로 앞 기록이 다른 이야기일 수 있어서,
 * 지금 결정과 글자쌍이 가장 많이 겹치는 기록을 고른다. 같으면 더 최근 것.
 */
export function closestPrev<T extends { statement: string }>(current: string, history: T[]): T | undefined {
  const cur = bigrams(current);
  let best: T | undefined;
  let bestScore = -1;
  history.forEach((h) => {
    const score = coverage(bigrams(h.statement), cur);
    if (score >= bestScore) {
      best = h;
      bestScore = score;
    }
  });
  return best;
}

export function buildNotice(ix: GraphIndex): string | null {
  const decs = decisions(ix, 500);
  const questions = openThreads(ix, ["QUESTION"]);
  const todos = openThreads(ix, ["TODO"]);
  const bad = conflicts(ix);
  if (decs.length === 0 && questions.length === 0 && todos.length === 0) return null;

  const dateOfConv = (convId: string) => {
    const d = ix.conv.get(convId)?.startedAt;
    return d ? md(d) : null;
  };
  const title = titleOf(ix);
  const last = lastDate(ix);
  const head = `[공지] ${title ? `${title} ` : ""}지금 기준 정리${last ? ` (${md(last)} 대화까지)` : ""}`;

  const render = (caps: { decisions: number; questions: number; todos: number; conflicts: number }) => {
    const lines: string[] = [head];
    const section = (name: string, items: string[], total: number) => {
      if (total === 0) return;
      lines.push("", name, ...items.map((s) => `- ${s}`));
      if (total > items.length) lines.push(`- 그 밖에 ${total - items.length}개`);
    };
    section(
      "정해진 것",
      decs.slice(0, caps.decisions).map((d) => {
        const date = dateOfConv(d.current.conversation.id);
        const prev = closestPrev(d.current.statement, d.history);
        const meta = [date, prev ? `이전: ${prev.statement}` : null].filter(Boolean).join(", ");
        return meta ? `${d.current.statement} (${meta})` : d.current.statement;
      }),
      decs.length,
    );
    section(
      "확인이 필요한 것",
      // 조사를 붙이지 않는다 (인용 끝 글자의 받침에 따라 와/과가 달라진다)
      bad.slice(0, caps.conflicts).map((c) => `서로 다름: "${c.a.statement}" / "${c.b.statement}"`),
      bad.length,
    );
    section("아직 안 정한 것", questions.slice(0, caps.questions).map((q) => q.statement), questions.length);
    section("맡은 일", todos.slice(0, caps.todos).map((t) => t.statement), todos.length);
    lines.push("", FOOTER);
    return lines.join("\n");
  };

  // 길면 맡은 일 → 안 정한 것 → 어긋나는 것 → 정해진 것 순으로 줄 수를 줄인다 (각각 최소 2·3·1·3줄은 남긴다).
  const caps = { ...NOTICE_LIMITS } as { decisions: number; questions: number; todos: number; conflicts: number };
  let text = render(caps);
  while (text.length > NOTICE_LIMITS.maxChars) {
    if (caps.todos > 2) caps.todos--;
    else if (caps.questions > 3) caps.questions--;
    else if (caps.conflicts > 1) caps.conflicts--;
    else if (caps.decisions > 3) caps.decisions--;
    else break;
    text = render(caps);
  }
  if (text.length <= NOTICE_LIMITS.maxChars) return text;
  // 그래도 길면(기록 문장 하나하나가 아주 긴 경우) 줄 단위로 자르고 끝맺음 줄은 다시 붙인다.
  // 줄 중간에서 자르지 않아야 "참여자12" 같은 가명이 잘려 다른 사람 이름으로 되돌려지지 않는다.
  const body = text.slice(0, text.length - FOOTER.length).trimEnd();
  const room = NOTICE_LIMITS.maxChars - FOOTER.length - 6;
  let cut = body.lastIndexOf("\n", room);
  if (cut <= head.length) cut = head.length;
  return `${body.slice(0, cut)}\n- …\n\n${FOOTER}`;
}

const FOOTER = "※ 대화에서 정리한 내용입니다. 틀린 곳이 있으면 알려 주세요.";
