import type { z } from "zod";

/** 파이프라인 안에서 LLM이 맡는 작업 이름. 캐시 키와 버전에 들어간다. */
export type LlmTask =
  | "extract"
  | "canonicalize"
  | "group_projects"
  | "judge_relation"
  | "name_flow"
  | "answer"
  | "find_conflicts"
  | "propose_page";

export interface LlmRequest<S extends z.ZodType> {
  task: LlmTask;
  /** 작업마다 고정된 지시문. 바뀌면 PIPELINE_REVISION을 올린다. */
  system: string;
  /** 정규화된 입력. 같은 입력이면 같은 문자열이 되도록 호출하는 쪽이 만든다. */
  input: string;
  schema: S;
  maxTokens?: number;
  /** 캐시에 남길 때 붙이는 보관 구분. "paste"는 보관 기한이 지나면 지운다. 캐시 키에는 들어가지 않는다. */
  retention?: "paste";
}

export interface LlmUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface LlmResult<T> {
  data: T;
  model: string;
  usage: LlmUsage;
  /** 캐시에서 나온 결과인지 */
  cached: boolean;
}

export interface LlmProvider {
  readonly name: string;
  readonly model: string;
  generate<S extends z.ZodType>(req: LlmRequest<S>): Promise<LlmResult<z.infer<S>>>;
}

export class LlmError extends Error {
  constructor(
    message: string,
    /**
     * config: 키 오류·잔액 부족처럼 기다려도 풀리지 않는 설정 문제
     * timeout: 호출 제한 시간 초과 (다시 시도하지 않는다. 같은 요청을 다시 보내면 끝난 단계는 캐시로 건너뛴다)
     * too_long: 입력이 모델 한도를 넘음
     */
    readonly reason: "refusal" | "max_tokens" | "unparseable" | "api" | "config" | "timeout" | "too_long",
    readonly retryable: boolean,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "LlmError";
  }
}
