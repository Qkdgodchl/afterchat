import { z } from "zod";

const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(3000),
  /**
   * bundle(기본): 서버 이미지 안의 미리 분석한 결과(data/bundle.json)만 쓴다. 외부 DB·외부 모델을 부르지 않는다 (빌더 호스팅·심사용).
   * db: PostgreSQL과 Anthropic API를 쓰는 개발·개인 연결용 모드.
   */
  DATA_MODE: z.enum(["bundle", "db"]).default("bundle"),
  /** db 모드에서만 필요 */
  DATABASE_URL: z.string().optional(),
  /** 비어 있으면 SDK가 다른 자격 증명(ant auth login 등)을 찾는다. */
  ANTHROPIC_API_KEY: z.string().optional(),
  /** 셸에 다른 도구용 ANTHROPIC_BASE_URL이 있어도 따라가지 않도록 주소를 명시한다. */
  LLM_BASE_URL: z.string().url().default("https://api.anthropic.com"),
  LLM_MODEL: z.string().default("claude-opus-5-5"),
  LLM_EFFORT: z.enum(["low", "medium", "high", "xhigh", "max"]).default("low"),
  /**
   * 하루(한국 시각) LLM 사용 상한, 달러. 넘으면 새 즉석 분석을 멈춘다. 캐시에 있는 결과는 계속 나간다.
   * 보관함 질문의 답변 문장(answer, find_conflicts)은 호출 한 번짜리라 상한의 1.5배까지 계속 답한다.
   */
  LLM_DAILY_BUDGET_USD: z.coerce.number().positive().default(15),
  /** LLM 호출 한 번의 제한 시간 (ms) */
  LLM_TIMEOUT_MS: z.coerce.number().int().positive().default(120_000),
  /** 서버 전체에서 동시에 LLM을 부르는 최대 수 (여러 사용자가 동시에 붙여 넣을 때 API 한도에 몰리지 않게) */
  LLM_MAX_CONCURRENCY: z.coerce.number().int().positive().default(24),
  /** 프롬프트·설정이 바뀌면 올린다. LLM 캐시와 추출·판정 결과의 버전 키에 들어간다. */
  PIPELINE_REVISION: z.string().default("1"),
  /**
   * 토큰 없이 들어온 MCP 요청에 쓸 연결 토큰 (빌더 MCP 카드가 인증 헤더를 못 붙이는 경우).
   * 읽기 전용 보관함의 토큰만 받아들인다 — 쓰기 가능한 보관함 토큰이면 무시하고 거절한다.
   */
  DEMO_TOKEN: z.string().optional(),
});

export type Config = z.infer<typeof EnvSchema>;

let cached: Config | undefined;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  if (cached && env === process.env) return cached;
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`환경 변수 설정 오류:\n${issues}`);
  }
  if (parsed.data.DATA_MODE === "db" && !parsed.data.DATABASE_URL) throw new Error("환경 변수 설정 오류:\nDATABASE_URL: db 모드에는 필요합니다");
  if (env === process.env) cached = parsed.data;
  return parsed.data;
}
