import { kstDate, speakerOf } from "../engine/text.js";
import type { Claim } from "../engine/types.js";
import { flowByTopic, type ClaimRef, type GraphIndex } from "./graph.js";
import { schedule } from "./schedule.js";

/**
 * 사람별 약속 장부: 누가 무엇을 맡았고, 끝냈는지. LLM을 부르지 않는다.
 *
 * 맡은 사람은 이렇게 정한다.
 *   1. 기록 문장이 "지호가 …", "수민이 …", "나는 …", "참여자3: …"처럼 대화에 나온 이름으로 시작하면 그 사람
 *   2. AI와 나눈 대화(단톡방이 아닌 대화)의 할 일은 "나" (AI가 권한 일도 결국 내가 할 일)
 *   3. 그 밖에는 근거 메시지를 쓴 사람
 * 상태는 분석 결과를 그대로 쓴다: 해결됨(RESOLVED) → 끝남, 유효함(ACTIVE) → 남음, 기한이 지났으면 기한 지남.
 * 더 새 기록으로 바뀐 할 일(SUPERSEDED)은 새 기록이 대신하므로 뺀다.
 */

export type CommitmentState = "OPEN" | "OVERDUE" | "DONE";

export interface CommitmentItem {
  /** 맡은 사람 이름을 뗀 할 일 */
  task: string;
  state: CommitmentState;
  /** 처음 나온 대화 날짜 "11/27" */
  saidAt: string | null;
  /** 문장에 나온 기한 "12/15(화)" */
  due: string | null;
  /** 끝났다는 기록 (DONE일 때) */
  doneBy: ClaimRef | null;
  doneAt: string | null;
  flow: string | null;
  claim: ClaimRef;
}

export interface PersonLedger {
  person: string;
  open: number;
  overdue: number;
  done: number;
  items: CommitmentItem[];
}

export interface Ledger {
  asOf: string | null;
  people: PersonLedger[];
  ledgerText: string;
}

const LIMITS = { itemsPerPerson: 5, maxChars: 1_800 } as const;
const STATE_ORDER: Record<CommitmentState, number> = { OVERDUE: 0, OPEN: 1, DONE: 2 };
const MARK: Record<CommitmentState, string> = { OVERDUE: "!", OPEN: "□", DONE: "✓" };

/** 이름 뒤에 붙는 조사 (가장 긴 것부터) */
const NAME_HEAD = /^\s*([가-힣A-Za-z0-9]{1,12}?)(께서|이가|이는|이|가|은|는)\s+(.+)$/s;
const COLON_HEAD = /^\s*([^\s:：]{1,12})\s*[:：]\s*(.+)$/s;

export function ownerOf(ix: GraphIndex, c: Claim, names: Set<string>): { person: string; task: string } {
  const statement = c.statement.trim();
  const colon = COLON_HEAD.exec(statement);
  if (colon && (names.has(colon[1]!) || colon[1] === "나")) return { person: colon[1]!, task: colon[2]!.trim() };
  const head = NAME_HEAD.exec(statement);
  if (head) {
    const name = head[1] === "내" ? "나" : head[1]!;
    if (names.has(name) || name === "나") return { person: name, task: head[3]!.trim() };
  }
  const conv = ix.conv.get(c.conversationId);
  const isGroup = conv?.messages.some((m) => m.role === "MEMBER") ?? false;
  if (!isGroup) return { person: "나", task: statement };
  const m = conv?.messages.find((x) => x.seq === c.evidence.messageSeq);
  const speaker = m ? speakerOf(m) : "나";
  return { person: speaker === "AI" ? "나" : speaker, task: statement };
}

function md(d: Date | undefined | null): string | null {
  if (!d) return null;
  const s = kstDate(d);
  return `${Number(s.slice(5, 7))}/${Number(s.slice(8, 10))}`;
}

export function commitments(ix: GraphIndex, input: { flowId?: string; person?: string; topic?: string } = {}): Ledger {
  const opts = { ...input, flowId: input.flowId ?? flowByTopic(ix, input.topic) };
  const names = new Set<string>();
  for (const conv of ix.conv.values()) for (const m of conv.messages) if (m.authorAlias) names.add(m.authorAlias);

  // 기한은 일정 모아 보기가 읽은 날짜를 쓴다 (같은 규칙으로 읽어야 두 답이 어긋나지 않는다).
  const sched = schedule(ix, opts.flowId);
  const dueOf = new Map<string, { when: string; date: string }>();
  for (const it of [...sched.upcoming, ...sched.past]) dueOf.set(it.claim.id, { when: it.when, date: it.date });
  const flowTitle = new Map(ix.g.flows.map((f) => [f.id, f.title]));

  const byPerson = new Map<string, (CommitmentItem & { order: number })[]>();
  const todos = [...ix.claim.values()]
    .filter((c) => c.type === "TODO" && ix.status(c.id) !== "SUPERSEDED")
    .filter((c) => !opts.flowId || ix.flowOf.get(c.conversationId) === opts.flowId)
    .sort((a, b) => ix.byTime(a.conversationId, b.conversationId) || a.id.localeCompare(b.id));
  for (const c of todos) {
    const { person, task } = ownerOf(ix, c, names);
    const st = ix.g.claimStatus[c.id];
    const done = st?.status === "RESOLVED";
    const due = dueOf.get(c.id) ?? null;
    const overdue = !done && !!due && !!sched.asOf && due.date < sched.asOf;
    const doneBy = done && st?.by ? ix.claimRef(st.by) : null;
    const item = {
      task: task.replace(/[.。]\s*$/, ""),
      state: (done ? "DONE" : overdue ? "OVERDUE" : "OPEN") as CommitmentState,
      saidAt: md(ix.conv.get(c.conversationId)?.startedAt),
      due: due?.when ?? null,
      doneBy,
      doneAt: doneBy ? md(ix.conv.get(doneBy.conversation.id)?.startedAt) : null,
      flow: flowTitle.get(ix.flowOf.get(c.conversationId) ?? "") ?? null,
      claim: ix.claimRef(c.id)!,
      order: ix.order.get(c.conversationId) ?? 0,
    };
    byPerson.set(person, [...(byPerson.get(person) ?? []), item]);
  }

  const wanted = opts.person?.trim();
  const people: PersonLedger[] = [...byPerson.entries()]
    .filter(([p]) => !wanted || p === wanted || p.includes(wanted) || wanted.includes(p))
    .map(([person, items]) => {
      const sorted = items
        .sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state] || b.order - a.order || a.claim.id.localeCompare(b.claim.id))
        .map(({ order: _o, ...rest }) => rest);
      return {
        person,
        open: sorted.filter((x) => x.state !== "DONE").length,
        overdue: sorted.filter((x) => x.state === "OVERDUE").length,
        done: sorted.filter((x) => x.state === "DONE").length,
        items: sorted,
      };
    })
    // 남은 일이 많은 사람부터, 같으면 맡은 일이 많은 사람, 그다음 이름순
    .sort((a, b) => b.open - a.open || b.items.length - a.items.length || a.person.localeCompare(b.person));

  return { asOf: sched.asOf, people, ledgerText: ledgerText(sched.asOf, people) };
}

function ledgerText(asOf: string | null, people: PersonLedger[]): string {
  if (people.length === 0) return "맡은 일로 정리할 기록이 없습니다.";
  const open = people.reduce((n, p) => n + p.open, 0);
  const done = people.reduce((n, p) => n + p.done, 0);
  const asOfText = asOf ? `${Number(asOf.slice(5, 7))}/${Number(asOf.slice(8, 10))} 대화까지 · ` : "";
  const head = [`약속 장부 · ${asOfText}${people.length}명 · 남은 일 ${open} · 끝난 일 ${done}`, "(□ 남음  ! 기한 지남  ✓ 끝남)"];

  const render = (perPerson: number) => {
    const lines = [...head];
    for (const p of people) {
      const counts = [`남은 일 ${p.open}`, p.overdue ? `기한 지남 ${p.overdue}` : null, p.done ? `끝난 일 ${p.done}` : null].filter(Boolean).join(" · ");
      lines.push("", `${p.person} · ${counts}`);
      for (const it of p.items.slice(0, perPerson)) {
        const meta =
          it.state === "DONE"
            ? `${it.saidAt ?? "?"} → ${it.doneAt ?? "?"} 끝남`
            : it.state === "OVERDUE"
              ? `기한 ${it.due} 지남, 끝났다는 기록 없음`
              : [it.saidAt, it.due ? `기한 ${it.due}` : null].filter(Boolean).join(", ");
        lines.push(`  ${MARK[it.state]} ${it.task}${meta ? ` (${meta})` : ""}`);
      }
      if (p.items.length > perPerson) lines.push(`  … 그 밖에 ${p.items.length - perPerson}개`);
    }
    return lines.join("\n");
  };
  let per: number = LIMITS.itemsPerPerson;
  let text = render(per);
  while (text.length > LIMITS.maxChars && per > 1) text = render(--per);
  return text;
}
