import type { PrismaClient } from "@prisma/client";
import type { Config } from "../config.js";
import { AnthropicProvider } from "./anthropic.js";
import { budgetGuard } from "./budget.js";
import { CachedLlm, makeVersionOf, PrismaLlmCacheStore } from "./cache.js";

export * from "./types.js";
export { CachedLlm, MemoryLlmCacheStore, cacheKey, makeVersionOf, purgeExpiredPasteCache, PASTE_RETENTION_DAYS } from "./cache.js";
export { BudgetExceededError } from "./budget.js";

/** 파이프라인 버전 문자열 (저장하는 결과에 함께 남긴다) */
export function pipelineVersion(config: Config): string {
  return `r${config.PIPELINE_REVISION}/anthropic/${config.LLM_MODEL}/${config.LLM_EFFORT}`;
}

export function createLlm(config: Config, db: PrismaClient): CachedLlm {
  const provider = new AnthropicProvider({
    model: config.LLM_MODEL,
    effort: config.LLM_EFFORT,
    apiKey: config.ANTHROPIC_API_KEY || undefined,
    baseURL: config.LLM_BASE_URL,
    timeoutMs: config.LLM_TIMEOUT_MS,
  });
  return new CachedLlm({
    provider,
    store: new PrismaLlmCacheStore(db),
    beforeCall: budgetGuard(db, config.LLM_DAILY_BUDGET_USD),
    maxConcurrent: config.LLM_MAX_CONCURRENCY,
    versionOf: makeVersionOf({
      revision: config.PIPELINE_REVISION,
      provider: provider.name,
      model: provider.model,
      effort: config.LLM_EFFORT,
    }),
  });
}
