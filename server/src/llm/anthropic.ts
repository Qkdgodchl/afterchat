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
  /** 호출 한 번의 제한 시간 (ms). SDK 기본값 10분은 심사 요청 하나가 끝없이 기다리게 만든다. */
  timeoutMs?: number;
  /** SDK 자체 재시도 횟수 */
  maxRetries?: number;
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
        timeout: opts.timeoutMs ?? 120_000,
        // 시간 초과까지 SDK가 재시도하면 호출 한 번이 수 분이 된다. 한 번만 다시 시도한다.
        maxRetries: opts.maxRetries ?? 1,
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
      if (error instanceof Anthropic.APIConnectionTimeoutError) {
        // 제한 시간을 넘긴 호출을 또 기다리면 에이전트 실행 한도(300초)를 넘긴다. 위로 올려 사용자에게 다시 보내 달라고 한다.
        throw new LlmError(`API 시간 초과: ${error.message}`, "timeout", false, { cause: error });
      }
      if (error instanceof Anthropic.APIConnectionError) {
        throw new LlmError(`API 연결 실패: ${error.message}`, "api", true, { cause: error });
      }
      if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError || isBillingError(error)) {
        // 키 오류·잔액 부족은 기다려도 풀리지 않는다. 사용자에게 "잠시 뒤 다시"라고 하지 않도록 따로 구분한다.
        throw new LlmError(`API 설정 오류 ${error.status}: ${error.message}`, "config", false, { cause: error });
      }
      if (error instanceof Anthropic.APIError && error.status === 400 && /prompt is too long|too many tokens|context (length|window)/i.test(error.message)) {
        throw new LlmError(`입력이 너무 김: ${error.message}`, "too_long", false, { cause: error });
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

/** 잔액 부족·결제 문제로 거절된 경우 (400·402 응답 본문에 credit/billing이 들어 있다). */
function isBillingError(error: unknown): error is InstanceType<typeof Anthropic.APIError> {
  if (!(error instanceof Anthropic.APIError)) return false;
  if (error.status !== 400 && error.status !== 402) return false;
  return /credit|billing|balance/i.test(error.message);
}
