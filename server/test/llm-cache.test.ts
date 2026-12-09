import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { PrismaClient } from "@prisma/client";
import { BUDGET_EXEMPT_TASKS, BudgetExceededError, budgetGuard } from "../src/llm/budget.js";
import { Semaphore } from "../src/llm/cache.js";
import { CachedLlm, LlmError, MemoryLlmCacheStore, makeVersionOf, type LlmProvider } from "../src/llm/index.js";

const Schema = z.object({ answer: z.string() });

function fakeProvider(responses: Array<{ answer: string } | LlmError>) {
  let calls = 0;
  const provider: LlmProvider = {
    name: "fake",
    model: "fake-model",
    async generate(req) {
      const next = responses[Math.min(calls, responses.length - 1)];
      calls++;
      if (next instanceof LlmError) throw next;
      return { data: req.schema.parse(next), model: "fake-model", usage: { inputTokens: 1, outputTokens: 1 }, cached: false };
    },
  };
  return { provider, calls: () => calls };
}

const req = { task: "extract" as const, system: "sys", input: "hello", schema: Schema };

describe("CachedLlm", () => {
  it("즉석 분석 결과는 보관 구분을 붙여 남기고, 캐시 키는 그대로다", async () => {
    const { provider, calls } = fakeProvider([{ answer: "A" }]);
    const store = new MemoryLlmCacheStore();
    const llm = new CachedLlm({ provider, store, versionOf: makeVersionOf({ revision: "1", provider: "fake", model: "m", effort: "low" }) });

    await llm.generate({ ...req, retention: "paste" });
    const again = await llm.generate(req);

    expect([...store.entries.values()].map((e) => e.task)).toEqual(["paste:extract"]);
    expect(again.cached).toBe(true);
    expect(calls()).toBe(1);
  });

  it("같은 요청은 공급자를 한 번만 호출하고 같은 결과를 돌려준다", async () => {
    const { provider, calls } = fakeProvider([{ answer: "A" }, { answer: "B" }]);
    const llm = new CachedLlm({ provider, store: new MemoryLlmCacheStore(), versionOf: makeVersionOf({ revision: "1", provider: "fake", model: "m", effort: "low" }) });

    const first = await llm.generate(req);
    const second = await llm.generate(req);

    expect(first.data).toEqual({ answer: "A" });
    expect(second.data).toEqual({ answer: "A" });
    expect(second.cached).toBe(true);
    expect(calls()).toBe(1);
  });

  it("개정 번호가 바뀌면 다시 계산한다", async () => {
    const { provider, calls } = fakeProvider([{ answer: "A" }, { answer: "B" }]);
    const store = new MemoryLlmCacheStore();
    const v1 = new CachedLlm({ provider, store, versionOf: makeVersionOf({ revision: "1", provider: "fake", model: "m", effort: "low" }) });
    const v2 = new CachedLlm({ provider, store, versionOf: makeVersionOf({ revision: "2", provider: "fake", model: "m", effort: "low" }) });

    expect((await v1.generate(req)).data.answer).toBe("A");
    expect((await v2.generate(req)).data.answer).toBe("B");
    expect(calls()).toBe(2);
  });

  it("입력이 다르면 다른 키", async () => {
    const { provider, calls } = fakeProvider([{ answer: "A" }]);
    const llm = new CachedLlm({ provider, store: new MemoryLlmCacheStore(), versionOf: () => "v" });
    await llm.generate(req);
    await llm.generate({ ...req, input: "other" });
    expect(calls()).toBe(2);
  });

  it("재시도 가능한 오류는 한 번 더 시도하고, 거절은 바로 실패", async () => {
    const retryable = fakeProvider([new LlmError("x", "unparseable", true), { answer: "ok" }]);
    const llm = new CachedLlm({ provider: retryable.provider, store: new MemoryLlmCacheStore(), versionOf: () => "v" });
    expect((await llm.generate(req)).data.answer).toBe("ok");

    const refused = fakeProvider([new LlmError("no", "refusal", false), { answer: "never" }]);
    const llm2 = new CachedLlm({ provider: refused.provider, store: new MemoryLlmCacheStore(), versionOf: () => "v" });
    await expect(llm2.generate(req)).rejects.toThrow("no");
    expect(refused.calls()).toBe(1);
  });
});

describe("동시 요청", () => {
  const versionOf = makeVersionOf({ revision: "1", provider: "fake", model: "m", effort: "low" });

  it("같은 입력이 동시에 들어오면 공급자를 한 번만 부르고 같은 결과를 나눠 준다", async () => {
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const provider: LlmProvider = {
      name: "fake",
      model: "fake-model",
      async generate(r) {
        calls++;
        await gate;
        return { data: r.schema.parse({ answer: `A${calls}` }), model: "fake-model", usage: { inputTokens: 1, outputTokens: 1 }, cached: false };
      },
    };
    const llm = new CachedLlm({ provider, store: new MemoryLlmCacheStore(), versionOf });
    const a = llm.generate(req);
    const b = llm.generate(req);
    release();
    const [ra, rb] = await Promise.all([a, b]);
    expect(calls).toBe(1);
    expect(ra.data).toEqual({ answer: "A1" });
    expect(rb.data).toEqual({ answer: "A1" });
  });

  it("공급자 동시 호출 수를 넘지 않는다", async () => {
    let active = 0;
    let peak = 0;
    const provider: LlmProvider = {
      name: "fake",
      model: "fake-model",
      async generate(r) {
        active++;
        peak = Math.max(peak, active);
        await new Promise((res) => setTimeout(res, 5));
        active--;
        return { data: r.schema.parse({ answer: "x" }), model: "fake-model", usage: { inputTokens: 1, outputTokens: 1 }, cached: false };
      },
    };
    const llm = new CachedLlm({ provider, store: new MemoryLlmCacheStore(), versionOf, maxConcurrent: 3 });
    await Promise.all(Array.from({ length: 10 }, (_, i) => llm.generate({ ...req, input: `q${i}` })));
    expect(peak).toBe(3);
  });

  it("세마포어는 자리를 순서대로 넘기고 오류가 나도 자리를 돌려준다", async () => {
    const sem = new Semaphore(1);
    const order: number[] = [];
    await Promise.allSettled([
      sem.run(async () => {
        order.push(1);
        throw new Error("x");
      }),
      sem.run(async () => order.push(2)),
      sem.run(async () => order.push(3)),
    ]);
    expect(order).toEqual([1, 2, 3]);
  });
});

describe("하루 예산", () => {
  const db = (spentTokens: number) =>
    ({
      llmCache: { groupBy: async () => [{ model: "claude-opus-5-5", _sum: { inputTokens: spentTokens, outputTokens: 0 } }] },
    }) as unknown as PrismaClient;

  it("넘으면 즉석 분석 작업은 막고, 보관함 답변 작업은 상한의 1.5배까지 부른다", async () => {
    const guard = budgetGuard(db(6_250_000), 20); // opus 입력 625만 토큰 = 25달러
    await expect(guard("extract")).rejects.toBeInstanceOf(BudgetExceededError);
    await expect(guard("judge_relation")).rejects.toBeInstanceOf(BudgetExceededError);
    for (const t of BUDGET_EXEMPT_TASKS) await expect(guard(t)).resolves.toBeUndefined();
  });

  it("보관함 답변 작업도 1.5배를 넘으면 막는다 (공개 주소로 잔액을 다 쓰지 못하게)", async () => {
    const guard = budgetGuard(db(10_000_000), 20); // 40달러 > 30달러
    for (const t of BUDGET_EXEMPT_TASKS) await expect(guard(t)).rejects.toBeInstanceOf(BudgetExceededError);
  });

  it("안 넘으면 통과", async () => {
    await expect(budgetGuard(db(1000), 20)("extract")).resolves.toBeUndefined();
  });
});
