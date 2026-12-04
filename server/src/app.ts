import express, { type ErrorRequestHandler } from "express";
import type { PrismaClient } from "@prisma/client";
import type { EngineLlm } from "./engine/llm.js";
import { mcpRouter } from "./mcp/server.js";

export interface AppDeps {
  db: PrismaClient;
  /** 없으면 /mcp를 열지 않는다 (헬스 체크 테스트 등) */
  llm?: EngineLlm;
}

export function createApp(deps: AppDeps) {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "5mb" }));

  app.get("/health", async (_req, res) => {
    try {
      await deps.db.$queryRaw`SELECT 1`;
      res.json({ status: "ok", db: "ok" });
    } catch {
      res.status(503).json({ status: "degraded", db: "unreachable" });
    }
  });

  if (deps.llm) app.use("/mcp", mcpRouter({ db: deps.db, llm: deps.llm }));

  const onError: ErrorRequestHandler = (err, _req, res, _next) => {
    console.error(err);
    res.status(500).json({ error: "internal_error" });
  };
  app.use(onError);

  return app;
}
