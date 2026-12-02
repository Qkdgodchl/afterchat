import type { PrismaClient } from "@prisma/client";
import type { Config } from "../config.js";
import { AnthropicProvider } from "./anthropic.js";
import { CachedLlm, makeVersionOf, PrismaLlmCacheStore } from "./cache.js";

export * from "./types.js";
export { CachedLlm, MemoryLlmCacheStore, cacheKey, makeVersionOf } from "./cache.js";

export function createLlm(config: Config, db: PrismaClient): CachedLlm {
  const provider = new AnthropicProvider({
    model: config.LLM_MODEL,
    effort: config.LLM_EFFORT,
    apiKey: config.ANTHROPIC_API_KEY || undefined,
  });
  return new CachedLlm({
    provider,
    store: new PrismaLlmCacheStore(db),
    versionOf: makeVersionOf({
      revision: config.PIPELINE_REVISION,
      provider: provider.name,
      model: provider.model,
      effort: config.LLM_EFFORT,
    }),
  });
}
