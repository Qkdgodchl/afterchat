import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { z } from "zod";
import { LlmError, type LlmProvider, type LlmRequest, type LlmResult } from "./types.js";

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export interface AnthropicProviderOptions {
  model: string;
  effort: Effort;
  apiKey?: string;
  baseURL?: string;
  client?: Anthropic;
}

/**
 * 구조화 출력으로 JSON을 받는다.
 * 안전 분류기가 거절하면 서버 측 fallback이 다른 모델로 이어 받는다.
 * 현재 모델은 temperature를 받지 않으므로 일관성은 상위의 캐시가 맡는다.
 */
export class AnthropicProvider implements LlmProvider {
  readonly name = "anthropic";
  readonly model: string;
  private readonly effort: Effort;
  private readonly client: Anthropic;

  constructor(opts: AnthropicProviderOptions) {
    this.model = opts.model;
    this.effort = opts.effort;
    this.client =
      opts.client ??
      new Anthropic({
        ...(opts.apiKey ? { apiKey: opts.apiKey } : {}),
        ...(opts.baseURL ? { baseURL: opts.baseURL } : {}),
      });
  }

  async generate<S extends z.ZodType>(req: LlmRequest<S>): Promise<LlmResult<z.infer<S>>> {
    let response;
    try {
      response = await this.client.beta.messages.parse({
        model: this.model,
        max_tokens: req.maxTokens ?? 16000,
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        // 작업별 지시문이 길고 매번 같으므로 프롬프트 캐시를 켠다.
        cache_control: { type: "ephemeral" },
        system: req.system,
        messages: [{ role: "user", content: req.input }],
        output_config: {
          effort: this.effort,
          format: betaZodOutputFormat(req.schema),
        },
      });
    } catch (error) {
      if (error instanceof Anthropic.RateLimitError || error instanceof Anthropic.InternalServerError) {
        throw new LlmError(`일시적 API 오류: ${error.message}`, "api", true, { cause: error });
      }
      if (error instanceof Anthropic.APIConnectionError) {
        throw new LlmError(`API 연결 실패: ${error.message}`, "api", true, { cause: error });
      }
      if (error instanceof Anthropic.APIError) {
        throw new LlmError(`API 오류 ${error.status}: ${error.message}`, "api", false, { cause: error });
      }
      throw error;
    }

    if (response.stop_reason === "refusal") {
      const category = response.stop_details?.category ?? "unknown";
      throw new LlmError(`모델이 요청을 거절함 (${category})`, "refusal", false);
    }
    if (response.stop_reason === "max_tokens") {
      throw new LlmError("출력이 max_tokens에서 잘림", "max_tokens", false);
    }
    if (response.parsed_output == null) {
      throw new LlmError("구조화 출력을 해석하지 못함", "unparseable", true);
    }

    return {
      data: response.parsed_output as z.infer<S>,
      model: response.model,
      usage: {
        // 프롬프트 캐시에 쓰고 읽은 분량까지 합친 실제 입력량
        inputTokens:
          response.usage.input_tokens +
          (response.usage.cache_creation_input_tokens ?? 0) +
          (response.usage.cache_read_input_tokens ?? 0),
        outputTokens: response.usage.output_tokens,
      },
      cached: false,
    };
  }
}
