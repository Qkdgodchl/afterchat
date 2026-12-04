import type { z } from "zod";
import type { LlmRequest, LlmResult } from "../llm/types.js";
import type { EngineResult } from "./types.js";

/** 엔진이 쓰는 LLM. 실제로는 캐시를 거치는 CachedLlm, 테스트에서는 가짜. */
export interface EngineLlm {
  generate<S extends z.ZodType>(req: LlmRequest<S>): Promise<LlmResult<z.infer<S>>>;
}

/** 호출 수와 토큰을 세며 LLM을 부른다. */
export function counting(llm: EngineLlm, stats: EngineResult["stats"]): EngineLlm {
  return {
    async generate(req) {
      const r = await llm.generate(req);
      stats.llmCalls++;
      if (r.cached) stats.cachedCalls++;
      else {
        stats.inputTokens += r.usage.inputTokens;
        stats.outputTokens += r.usage.outputTokens;
      }
      return r;
    },
  };
}
