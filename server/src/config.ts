import { z } from "zod";

const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(3000),
  DATABASE_URL: z.string().min(1),
  /** 비어 있으면 SDK가 다른 자격 증명(ant auth login 등)을 찾는다. */
  ANTHROPIC_API_KEY: z.string().optional(),
  LLM_MODEL: z.string().default("claude-opus-5-5"),
  LLM_EFFORT: z.enum(["low", "medium", "high", "xhigh", "max"]).default("low"),
  /** 프롬프트·설정이 바뀌면 올린다. LLM 캐시와 추출·판정 결과의 버전 키에 들어간다. */
  PIPELINE_REVISION: z.string().default("1"),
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
  if (env === process.env) cached = parsed.data;
  return parsed.data;
}
