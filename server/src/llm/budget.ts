import type { PrismaClient } from "@prisma/client";
import type { LlmTask } from "./types.js";

/** 100만 토큰당 달러 (입력, 출력). 캐시 읽기도 입력 단가로 세므로 실제보다 약간 크게 잡힌다. */
const PRICES: [prefix: string, input: number, output: number][] = [
  ["claude-opus-5-5", 4, 20],
  ["claude-sonnet-5-5", 2, 10],
  ["claude-haiku-5-5", 0.1, 0.5],
];
const FALLBACK_PRICE: [number, number] = [5, 25];

export function priceOf(model: string): [number, number] {
  const hit = PRICES.find(([p]) => model.startsWith(p));
  return hit ? [hit[1], hit[2]] : FALLBACK_PRICE;
}

export class BudgetExceededError extends Error {
  constructor(
    readonly spentUsd: number,
    readonly limitUsd: number,
  ) {
    super(`오늘 분석 예산(${limitUsd}달러)을 다 썼습니다.`);
    this.name = "BudgetExceededError";
  }
}

/** 한국 시각 오늘 0시 (UTC Date) */
export function startOfKstDay(now = new Date()): Date {
  const kst = new Date(now.getTime() + 9 * 3600_000);
  return new Date(Date.UTC(kst.getUTCFullYear(), kst.getUTCMonth(), kst.getUTCDate()) - 9 * 3600_000);
}

/** 오늘 새로 계산한 LLM 결과(캐시에 쌓인 것)의 추정 비용 */
export async function spentToday(db: PrismaClient, now = new Date()): Promise<number> {
  const rows = await db.llmCache.groupBy({
    by: ["model"],
    where: { createdAt: { gte: startOfKstDay(now) } },
    _sum: { inputTokens: true, outputTokens: true },
  });
  return rows.reduce((sum, r) => {
    const [pi, po] = priceOf(r.model);
    return sum + ((r._sum.inputTokens ?? 0) * pi + (r._sum.outputTokens ?? 0) * po) / 1_000_000;
  }, 0);
}

/**
 * 하루 상한을 넘어도 조금 더(EXEMPT_HEADROOM배까지) 부르는 작업. 보관함 질문에 답하는 호출 한 번짜리 작업이라 비용이 작고,
 * 이것까지 같이 막으면 미리 분석해 둔 데모 보관함 질문도 문구만 바뀌면 실패한다.
 */
export const BUDGET_EXEMPT_TASKS: ReadonlySet<LlmTask> = new Set<LlmTask>(["answer", "find_conflicts"]);

/** 보관함 답변 작업은 하루 상한의 이 배수까지 허용한다 (무제한으로 두면 공개 주소로 잔액을 다 쓸 수 있다). */
export const EXEMPT_HEADROOM = 1.5;

export function budgetGuard(db: PrismaClient, limitUsd: number) {
  return async (task?: LlmTask) => {
    const cap = task && BUDGET_EXEMPT_TASKS.has(task) ? limitUsd * EXEMPT_HEADROOM : limitUsd;
    const spent = await spentToday(db);
    if (spent >= cap) throw new BudgetExceededError(spent, cap);
  };
}
