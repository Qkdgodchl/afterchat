/**
 * 번들 모드의 LLM: 외부 모델을 부르지 않는다 (이 파일은 Anthropic SDK를 불러오지 않는다).
 * 미리 분석한 결과(번들)에 있으면 그 결과를, 없으면 서버 안의 규칙 분석 결과를 돌려준다.
 * 캐시 키는 미리 분석할 때와 같은 파이프라인 버전으로 만든다 (그래야 번들의 결과를 찾는다).
 */
import type { Config } from "../config.js";
import { CachedLlm, makeVersionOf } from "../llm/cache.js";
import { HeuristicLlm } from "../llm/heuristic.js";
import { BundleLlmCacheStore, type Bundle } from "./bundle.js";

export function createBundledLlm(config: Config, bundle: Pick<Bundle, "llmCache" | "versionParams">): CachedLlm {
  return new CachedLlm({
    provider: new HeuristicLlm(),
    store: new BundleLlmCacheStore(bundle.llmCache),
    maxConcurrent: config.LLM_MAX_CONCURRENCY,
    versionOf: makeVersionOf(bundle.versionParams),
  });
}
