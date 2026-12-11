/**
 * 규칙 기반 분석기. 외부 모델 대신 원문에서 정해진 규칙으로 결과를 만든다.
 *
 * 쓰는 곳
 *   - 운영 서버(번들 모드): 미리 분석해 둔 결과(번들)에 없는 새 입력을 외부로 보내지 않고 이 규칙으로 분석한다.
 *     같은 입력이면 늘 같은 결과다. 답 문장은 플랫폼 에이전트 모델이 원문과 근거를 보고 다듬는다.
 *   - 오프라인 전체 점검(test/offline-e2e.test.ts), 웹 화면 개발용 데이터(`npm run export:web -- --dev`).
 *
 * 품질은 실제 모델보다 낮다. 낱말 규칙으로 결정·할 일·질문 줄을 고르고, 같은 대상을 바꾼 줄을 잇는다.
 * 모든 결과는 작업별 형식(zod 스키마)을 통과하고, 인용은 원문에서 글자 그대로 잘라 엔진의 원문 대조를 통과한다.
 */
import type { z } from "zod";
import type { LlmProvider, LlmRequest, LlmResult } from "./types.js";

type Msg = { seq: number; speaker: string; content: string };
type Conv = { label: string; title: string; messages: Msg[] };

const DECISION = /(으?로\s?(하자|해요|하죠|갑시다|가자|할게|하는 걸로|확정|변경)|확정|변경|바꾸기로|바꾸자|바꿨|결정|하기로 했|로 갈게|로 정하|로 올리자|올리자|찬성)/;
const QUESTION = /(나중에|보고 정해|보고 정하|다음 회의 때 정|아직 모르겠|아직요|의견 들어보|분위기 보고|미정|보류|못 정했|안 정했|해야 하나요|해야 할까)/;
const TODO = /((제가|내가)\s?.{0,20}(할게|알아볼게|만들게|사갈게|가져갈게|예약할게|짤게|신청)|할게요?[.!]?$|이번 주에 할게|드릴게|알려 ?줄게)/;
/** 날짜와 시각이 함께 나오는 안내 ("출발은 13일 오전 7시 학교 정문 앞이에요")도 정한 것으로 본다. 물음으로 끝나면 제외 */
const DATED = /(\d{1,2}\s*월\s*)?\d{1,2}\s*일\s*(새벽|아침|오전|낮|점심|오후|저녁|밤)?\s*\d{1,2}\s*시/;
const CHANGE = /(변경|바꾸|바꿔|바꿨|대신|올리자|다시|취소)/;
const PARTICLE = /([가-힣A-Za-z0-9]{2,})(?:은|는|이|가|을|를|으로|로|에서|도|랑|이랑)(?=\s|$|[,.!?])/g;
const STOP = new Set(["그럼", "그건", "이건", "저는", "저희", "우리", "다들", "근데", "그날", "제가", "내가", "나는", "그거", "이번", "지금"]);

function parseConversations(input: string): Conv[] {
  const out: Conv[] = [];
  const re = /<대화 id="([^"]+)"(?: 제목="([^"]*)")?[^>]*>\n([\s\S]*?)\n<\/대화>/g;
  for (let m = re.exec(input); m; m = re.exec(input)) {
    const messages: Msg[] = [];
    for (const line of m[3]!.split("\n")) {
      const x = /^\[(\d+)\] ([^:]+): ([\s\S]*)$/.exec(line);
      if (x) messages.push({ seq: Number(x[1]), speaker: x[2]!, content: x[3]! });
      else if (messages.length) messages.at(-1)!.content += `\n${line}`;
    }
    out.push({ label: m[1]!, title: m[2] ?? m[1]!, messages });
  }
  return out;
}

const roomOf = (title: string) => title.replace(/\s*\(\d{4}-\d{2}-\d{2}(?:~\d{4}-\d{2}-\d{2})?\)\s*$/, "").trim();
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) : s);
const firstLine = (s: string) => s.split("\n")[0]!.trim();

/**
 * 개발용 주제 힌트. 실제 모델은 "KTX"와 "버스 대절"이 둘 다 교통이라는 걸 알지만 규칙은 모른다.
 * 예시 데이터(fixtures)에 나오는 낱말만 적었다. 시험·개발용 데이터의 "바뀐 것"이 비지 않게 하는 용도다.
 */
const TOPIC_HINTS: Record<string, string[]> = {
  교통: ["KTX", "버스", "기차", "교통"],
  숙소: ["펜션", "게스트하우스", "게하", "숙소"],
  저녁: ["바베큐", "횟집", "저녁"],
  장소: ["숯불", "달밤", "이자카야", "장소"],
  회비: ["회비"],
  선물: ["선물", "상한"],
  DB: ["DB", "파이어베이스", "PostgreSQL"],
  가격: ["구독", "무료 체험", "가격"],
  출시: ["iOS", "안드로이드", "출시"],
};

function nounsOf(text: string): string[] {
  const out: string[] = [];
  for (const [topic, words] of Object.entries(TOPIC_HINTS)) if (words.some((w) => text.includes(w))) out.push(topic);
  for (const m of text.matchAll(PARTICLE)) {
    const w = m[1]!;
    if (!STOP.has(w) && !out.includes(w)) out.push(w);
  }
  return out;
}

function grams(s: string): Set<string> {
  const t = s.replace(/\s+/g, "");
  const g = new Set<string>();
  for (let i = 0; i < t.length - 1; i++) g.add(t.slice(i, i + 2));
  return g;
}
function overlap(a: string, b: string): number {
  const ga = grams(a);
  const gb = grams(b);
  if (!ga.size || !gb.size) return 0;
  let hit = 0;
  for (const x of ga) if (gb.has(x)) hit++;
  return hit / Math.min(ga.size, gb.size);
}

function extract(input: string) {
  const conv = parseConversations(input)[0];
  if (!conv) return { summary: "대화", project: null, concepts: [], claims: [] };
  const claims: { type: "DECISION" | "QUESTION" | "TODO"; statement: string; subject: string; messageSeq: number; quote: string }[] = [];
  const concepts = new Map<string, number>();
  const found: (typeof claims[number] & { nouns: string[] })[] = [];
  for (const m of conv.messages) {
    const text = firstLine(m.content);
    const dated = DATED.test(text) && !/[?？]\s*$/.test(text);
    const type = QUESTION.test(text) ? "QUESTION" : DECISION.test(text) || dated ? "DECISION" : TODO.test(text) ? "TODO" : null;
    if (!type) continue;
    const nouns = nounsOf(text);
    const subject = nouns[0] ?? clip(text.replace(/\s+/g, ""), 4);
    // 맡은 일은 누가 맡았는지가 중요하다 ("제가 할게요"만으로는 모른다). 이름은 가명 상태이고 돌려줄 때 되돌린다.
    const statement = type === "TODO" && m.speaker !== "AI" ? `${m.speaker}: ${clip(text, 70)}` : clip(text, 80);
    found.push({ type, statement, subject, messageSeq: m.seq, quote: clip(text, 40), nouns });
  }
  // 한 대화 안에서 같은 대상을 여러 번 정했으면 마지막 결정만 남긴다 ("버스로 해요" → "버스 대절로 변경!").
  const lastDecision = new Map<string, number>();
  found.forEach((c, i) => c.type === "DECISION" && lastDecision.set(c.subject, i));
  for (const [i, c] of found.entries()) {
    if (c.type === "DECISION" && lastDecision.get(c.subject) !== i) continue;
    if (claims.length >= 8) break;
    concepts.set(c.subject, Math.max(concepts.get(c.subject) ?? 0, c.type === "DECISION" ? 0.8 : 0.6));
    for (const n of c.nouns.slice(1, 3)) if (!concepts.has(n)) concepts.set(n, 0.4);
    const { nouns: _nouns, ...claim } = c;
    claims.push(claim);
  }
  const room = roomOf(conv.title);
  if (room && !concepts.has(room)) concepts.set(room, 0.5);
  return {
    summary: claims[0]?.statement ?? clip(firstLine(conv.messages[0]?.content ?? conv.title), 60),
    project: room || null,
    concepts: [...concepts.entries()].slice(0, 8).map(([label, salience]) => ({ label, type: "topic", parent: null, salience })),
    claims,
  };
}

type Rec = { label: string; type: string; statement: string };
function parseClaims(input: string, side: "A" | "B"): Rec[] {
  const block = new RegExp(`${side}의 기록\\n([\\s\\S]*?)(?:\\n\\n|$)`).exec(input)?.[1] ?? "";
  return block
    .split("\n")
    .map((l) => /^([AB]\d+)\. \[([A-Z]+)\] (.*)$/.exec(l))
    .filter((x): x is RegExpExecArray => !!x)
    .map((x) => ({ label: x[1]!, type: x[2]!, statement: x[3]! }));
}

function judge(input: string) {
  const [a, b] = parseConversations(input);
  const ca = parseClaims(input, "A");
  const cb = parseClaims(input, "B");
  const none = { type: "NONE" as const, fromClaim: null, toClaim: null, rationale: "관련 없음", confidence: 0.2, evidence: [], claimUpdates: [] };
  if (!a || !b) return none;
  const evidenceFor = (conv: Conv, statement: string, side: "A" | "B") => {
    const m = conv.messages.find((x) => firstLine(x.content).startsWith(statement.slice(0, 20)) || statement.startsWith(clip(firstLine(x.content), 20)));
    return m ? [{ side, messageSeq: m.seq, quote: clip(firstLine(m.content), 40) }] : [];
  };

  // 1) B의 결정이 A의 결정을 바꿈
  for (const d of cb.filter((c) => c.type === "DECISION" && CHANGE.test(c.statement))) {
    // 같은 대상을 바꾼 것만: 앞 낱말(조사 앞 명사)이 하나 이상 겹쳐야 한다.
    const dn = new Set(nounsOf(d.statement));
    const prev = ca
      .filter((c) => c.type === "DECISION" && nounsOf(c.statement).some((n) => dn.has(n)))
      .map((c) => ({ c, s: overlap(c.statement, d.statement) }))
      .sort((x, y) => y.s - x.s)[0];
    if (prev) {
      const evidence = evidenceFor(b, d.statement, "B");
      if (evidence.length)
        return {
          type: "SUPERSEDES" as const,
          fromClaim: prev.c.label,
          toClaim: d.label,
          rationale: "나중 대화에서 바꾼다고 말함",
          confidence: 0.8,
          evidence,
          claimUpdates: [{ kind: "CHANGED" as const, fromClaim: prev.c.label, toClaim: d.label, confidence: 0.8 }],
        };
    }
  }
  // 2) A의 미룬 질문에 B가 답을 정함
  for (const q of ca.filter((c) => c.type === "QUESTION")) {
    const ans = cb
      .filter((c) => c.type === "DECISION")
      .map((c) => ({ c, s: overlap(q.statement, c.statement) }))
      .sort((x, y) => y.s - x.s)[0];
    if (ans && ans.s >= 0.2) {
      const evidence = evidenceFor(b, ans.c.statement, "B");
      if (evidence.length)
        return {
          type: "RESOLVES" as const,
          fromClaim: q.label,
          toClaim: ans.c.label,
          rationale: "앞에서 미룬 것을 나중에 정함",
          confidence: 0.7,
          evidence,
          claimUpdates: [{ kind: "ANSWERED" as const, fromClaim: q.label, toClaim: ans.c.label, confidence: 0.7 }],
        };
    }
  }
  // 3) 같은 방(제목)의 대화
  if (roomOf(a.title) && roomOf(a.title) === roomOf(b.title)) {
    const m = b.messages[0];
    if (m) return { ...none, type: "SAME_PROJECT" as const, rationale: "같은 방의 대화", confidence: 0.6, evidence: [{ side: "B" as const, messageSeq: m.seq, quote: clip(firstLine(m.content), 40) }] };
  }
  return none;
}

function nameFlow(input: string) {
  const lines = input.split("\n").filter((l) => l.startsWith("- "));
  const title = /"([^"]*)"/.exec(lines[0] ?? "")?.[1] ?? "흐름";
  const summaries = lines.map((l) => l.replace(/^[^:]*:\s*/, "")).slice(0, 2);
  return { title: clip(roomOf(title) || title, 15), summary: summaries.join(" 이어서 ") || "요약 없음" };
}

/** 규칙 분석 답의 첫머리. 에이전트 지시문이 이 표시를 보고 근거를 읽어 답을 직접 쓴다. */
export const RULE_ANSWER_PREFIX = "(규칙 분석: 질문과 낱말이 겹치는 근거입니다. 근거를 읽고 답을 직접 쓰세요.)";

function answer(input: string) {
  const question = /^질문: (.*)$/m.exec(input)?.[1] ?? "";
  const items = [...input.matchAll(/^\[(\d+)\] (.*)$/gm)].map((m) => ({ n: Number(m[1]), text: m[2]! }));
  // 겹치는 근거를 넉넉히(최대 6개) 주되, 지금 유효한 기록을 먼저 둔다.
  const ranked = items
    .map((it) => ({ it, s: overlap(question, it.text) + (/, 유효\)/.test(it.text) ? 0.05 : 0) }))
    .filter((x) => x.s > 0.05)
    .sort((a, b) => b.s - a.s || a.it.n - b.it.n)
    .slice(0, 6)
    .sort((a, b) => a.it.n - b.it.n);
  if (!ranked.length) return { answer: "대화에서 확실한 근거를 찾지 못했습니다.", used: [], confident: false };
  const lines = ranked.map(({ it }) => `- ${clip(it.text, 160)} [${it.n}]`);
  return { answer: `${RULE_ANSWER_PREFIX}\n${lines.join("\n")}`, used: ranked.map((x) => x.it.n), confident: false };
}

/** 규칙 기반 공급자. CachedLlm으로 감싸 쓰면 캐시·통계 경로도 그대로 탄다. */
export class HeuristicLlm implements LlmProvider {
  readonly name = "heuristic";
  readonly model = "heuristic-v1";
  calls = 0;

  async generate<S extends z.ZodType>(req: LlmRequest<S>): Promise<LlmResult<z.infer<S>>> {
    this.calls++;
    let data: unknown;
    switch (req.task) {
      case "extract":
        data = extract(req.input);
        break;
      case "canonicalize":
      case "group_projects":
        data = { groups: [] };
        break;
      case "judge_relation":
        data = judge(req.input);
        break;
      case "name_flow":
        data = nameFlow(req.input);
        break;
      case "answer":
        data = answer(req.input);
        break;
      case "find_conflicts":
        data = { conflicts: [] };
        break;
      default:
        throw new Error(`heuristic LLM: 지원하지 않는 작업 ${req.task}`);
    }
    return { data: req.schema.parse(data) as z.infer<S>, model: this.model, usage: { inputTokens: 0, outputTokens: 0 }, cached: false };
  }
}
