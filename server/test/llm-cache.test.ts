import { describe, expect, it } from "vitest";
import { z } from "zod";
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
