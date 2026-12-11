import express, { type ErrorRequestHandler } from "express";
import type { PrismaClient } from "@prisma/client";
import { mcpRouter, type McpDeps } from "./mcp/server.js";

export interface AppDeps {
  /** 번들 모드에는 없다 */
  db?: PrismaClient;
  /** 없으면 /mcp를 열지 않는다 (헬스 체크 테스트 등) */
  mcp?: Omit<McpDeps, "db">;
}

export function createApp(deps: AppDeps) {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "5mb" }));

  app.get("/health", async (_req, res) => {
    if (!deps.db) {
      res.json({ status: "ok", mode: "bundle" });
      return;
    }
    try {
      await deps.db.$queryRaw`SELECT 1`;
      res.json({ status: "ok", db: "ok" });
    } catch {
      res.status(503).json({ status: "degraded", db: "unreachable" });
    }
  });

  if (deps.mcp) app.use("/mcp", mcpRouter({ db: deps.db, ...deps.mcp }));

  const onError: ErrorRequestHandler = (err, _req, res, _next) => {
    console.error(err);
    res.status(500).json({ error: "internal_error" });
  };
  app.use(onError);

  return app;
}
