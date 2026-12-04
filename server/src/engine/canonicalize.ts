import { z } from "zod";
import type { EngineLlm } from "./llm.js";
import { normalizeLabel } from "./text.js";
import type { Extraction } from "./types.js";

/**
 * 같은 대상을 다르게 부른 개념 이름을 하나로 묶는다 (예: "구독료" = "구독 가격").
 * 대화마다 따로 추출한 개념을 대화 사이에서 비교할 수 있게 만드는 단계.
 */
export const CanonicalizeOutput = z.object({
  groups: z.array(
    z.object({
      canonical: z.string().describe("묶음을 대표하는 이름"),
      members: z.array(z.string()).describe("입력 목록의 이름을 글자 그대로"),
    }),
  ),
});

export const CANONICALIZE_SYSTEM = `여러 대화에서 따로 뽑은 개념 이름 목록을 받습니다. 같은 대상을 가리키는 이름끼리 묶어 주세요.

- 같은 대상의 다른 표기·줄임말·동의어만 묶습니다 (예: "구독료"와 "구독 가격", "AWS RDS"와 "RDS").
- 상위·하위 관계는 묶지 않습니다 ("가격 정책"과 "연 구독"은 다른 개념).
- 같은 분야의 다른 대상은 묶지 않습니다 ("인덱스 설계"와 "쿼리 튜닝"은 다른 개념).
- 확신이 없으면 묶지 않습니다.
- 두 개 이상이 모인 묶음만 돌려줍니다. members에는 목록의 이름을 글자 그대로 씁니다.`;

/** 개념 이름 → 대표 키. 묶이지 않은 이름은 자기 자신의 정규화 이름. */
export async function canonicalize(llm: EngineLlm, extractions: Extraction[]): Promise<Map<string, string>> {
  const labels = new Map<string, string>(); // 정규화 이름 → 표시 이름 (처음 나온 것)
  for (const e of extractions) {
    for (const c of e.concepts) if (!labels.has(c.key)) labels.set(c.key, c.label);
  }
  const map = new Map<string, string>([...labels.keys()].map((k) => [k, k]));
  if (labels.size < 2) return map;

  const list = [...labels.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([, label]) => label);
  const { data } = await llm.generate({
    task: "canonicalize",
    system: CANONICALIZE_SYSTEM,
    input: list.map((l) => `- ${l}`).join("\n"),
    schema: CanonicalizeOutput,
    maxTokens: 8000,
  });

  for (const g of data.groups) {
    const members = [...new Set(g.members.map(normalizeLabel).filter((k) => map.has(k)))].sort();
    if (members.length < 2) continue;
    // 대표 키는 묶음 안에서 사전순으로 가장 앞선 이름 (LLM 표기와 무관하게 결정적).
    const head = members[0]!;
    for (const m of members) map.set(m, head);
  }
  return map;
}

export const GroupProjectsOutput = z.object({
  groups: z.array(
    z.object({
      name: z.string().describe("이 프로젝트를 부르는 이름"),
      members: z.array(z.string()).describe("입력의 프로젝트 이름을 글자 그대로"),
    }),
  ),
});

export const GROUP_PROJECTS_SYSTEM = `여러 대화에서 따로 붙인 "프로젝트·목표 이름"과, 그 이름이 붙은 대화의 요약을 받습니다. 같은 프로젝트를 다르게 부른 이름끼리 묶어 주세요.

- 요약을 보고 실제로 같은 일인지 판단합니다. 고유 이름(앱 이름, 모임 이름)과 일반 이름이 같은 대상을 가리키면 묶습니다.
- 같은 분야라도 목적이 다른 일은 묶지 않습니다 (예: 이직 준비용 기술 블로그와 사내 스터디 발표).
- 큰 목표의 일부인 일(예: "이직 준비"와 그 안의 "기술 블로그 운영")은, 요약에서 그 일이 큰 목표를 위해 하는 것으로 드러날 때만 묶습니다.
- 두 개 이상이 모인 묶음만 돌려줍니다.`;

/**
 * 프로젝트 이름 묶기. 개념 이름과 달리 이름만으로는 판단이 어려워 대화 요약을 함께 본다.
 * 돌려주는 값: 정규화한 프로젝트 이름 → 대표 키.
 */
export async function groupProjects(llm: EngineLlm, extractions: Extraction[]): Promise<Map<string, string>> {
  const byKey = new Map<string, { name: string; summaries: string[] }>();
  for (const e of [...extractions].sort((a, b) => a.conversationId.localeCompare(b.conversationId))) {
    if (!e.project) continue;
    const k = normalizeLabel(e.project);
    if (!k) continue;
    const entry = byKey.get(k) ?? { name: e.project, summaries: [] };
    if (entry.summaries.length < 3) entry.summaries.push(e.summary);
    byKey.set(k, entry);
  }
  const map = new Map<string, string>([...byKey.keys()].map((k) => [k, k]));
  if (byKey.size < 2) return map;

  const input = [...byKey.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([, v]) => `## ${v.name}\n${v.summaries.map((s) => `- ${s}`).join("\n")}`)
    .join("\n\n");
  const { data } = await llm.generate({
    task: "group_projects",
    system: GROUP_PROJECTS_SYSTEM,
    input,
    schema: GroupProjectsOutput,
    maxTokens: 4000,
  });
  for (const g of data.groups) {
    const members = [...new Set(g.members.map(normalizeLabel).filter((k) => map.has(k)))].sort();
    if (members.length < 2) continue;
    for (const m of members) map.set(m, members[0]!);
  }
  return map;
}
