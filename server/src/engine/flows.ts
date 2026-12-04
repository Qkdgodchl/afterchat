import { z } from "zod";
import type { EngineLlm } from "./llm.js";
import { byTime, kstDate } from "./text.js";
import type { EngineConversation, Extraction, Flow, Relation } from "./types.js";

/** 관계로 이어진 대화들을 묶는다 (연결 요소). 결정적이다. */
export function groupFlows(conversations: EngineConversation[], relations: Relation[]): string[][] {
  const parent = new Map(conversations.map((c) => [c.id, c.id]));
  const find = (x: string): string => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r)!;
    parent.set(x, r);
    return r;
  };
  for (const rel of relations) {
    const [x, y] = [find(rel.from), find(rel.to)];
    if (x !== y) parent.set(x < y ? y : x, x < y ? x : y);
  }
  const groups = new Map<string, EngineConversation[]>();
  for (const c of conversations) {
    const r = find(c.id);
    groups.set(r, [...(groups.get(r) ?? []), c]);
  }
  return [...groups.values()]
    .filter((g) => g.length >= 2)
    .map((g) => [...g].sort(byTime).map((c) => c.id))
    .sort((x, y) => {
      const cx = conversations.find((c) => c.id === x[0])!;
      const cy = conversations.find((c) => c.id === y[0])!;
      return byTime(cx, cy);
    });
}

export const NameFlowOutput = z.object({
  title: z.string().describe("이 흐름을 부르는 짧은 이름 (15자 이내)"),
  summary: z.string().describe("흐름 전체에서 무엇이 진행됐고 지금 어디까지 왔는지 2~3문장"),
});

export const NAME_FLOW_SYSTEM = `서로 이어진 대화들의 요약을 시간순으로 받습니다. 이 대화들이 함께 다루는 하나의 일(프로젝트·목표)에 이름을 붙이고 진행 상황을 요약하세요.
- title은 그 일을 부르는 짧은 이름입니다 (예: "가계부 앱 개발", "부산 출장 준비").
- summary는 처음 무엇에서 시작해 어떤 결정들을 거쳐 지금 어디까지 왔는지 2~3문장으로 씁니다. 요약에 없는 내용은 지어내지 않습니다.`;

export async function nameFlow(
  llm: EngineLlm,
  ids: string[],
  convs: Map<string, EngineConversation>,
  extractions: Map<string, Extraction>,
): Promise<{ title: string; summary: string }> {
  const lines = ids.map((id) => {
    const c = convs.get(id)!;
    const e = extractions.get(id)!;
    const date = c.startedAt ? kstDate(c.startedAt) : "날짜 없음";
    return `- ${date} "${c.title ?? id}"${e.project ? ` [${e.project}]` : ""}: ${e.summary}`;
  });
  const { data } = await llm.generate({
    task: "name_flow",
    system: NAME_FLOW_SYSTEM,
    input: lines.join("\n"),
    schema: NameFlowOutput,
    maxTokens: 2000,
  });
  return { title: data.title.trim(), summary: data.summary.trim() };
}

export async function buildFlows(
  llm: EngineLlm,
  conversations: EngineConversation[],
  relations: Relation[],
  extractions: Map<string, Extraction>,
): Promise<Flow[]> {
  const convs = new Map(conversations.map((c) => [c.id, c]));
  const groups = groupFlows(conversations, relations);
  const named = await Promise.all(groups.map((ids) => nameFlow(llm, ids, convs, extractions)));
  return groups.map((ids, i) => ({ id: `f${i + 1}`, title: named[i]!.title, summary: named[i]!.summary, conversationIds: ids }));
}
