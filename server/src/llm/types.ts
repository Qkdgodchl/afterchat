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
    readonly reason: "refusal" | "max_tokens" | "unparseable" | "api",
    readonly retryable: boolean,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "LlmError";
  }
}
