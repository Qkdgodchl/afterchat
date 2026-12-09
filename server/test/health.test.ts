import { describe, expect, it } from "vitest";
import request from "supertest";
import type { PrismaClient } from "@prisma/client";
import { createApp } from "../src/app.js";

function fakeDb(ok: boolean) {
  return {
    $queryRaw: async () => {
      if (!ok) throw new Error("down");
      return [{ "?column?": 1 }];
    },
  } as unknown as PrismaClient;
}

describe("GET /health", () => {
  it("DB가 응답하면 ok", async () => {
    const res = await request(createApp({ db: fakeDb(true) })).get("/health");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ok", db: "ok" });
  });

  it("DB가 응답하지 않으면 503", async () => {
    const res = await request(createApp({ db: fakeDb(false) })).get("/health");
    expect(res.status).toBe(503);
  });
});

describe("POST /mcp", () => {
  it("저장소(DB)에 닿지 못하면 MCP 클라이언트가 읽을 수 있는 503 오류를 돌려준다", async () => {
    const db = {
      $queryRaw: async () => [],
      connection: {
        findUnique: async () => {
          throw new Error("db down");
        },
      },
    } as unknown as PrismaClient;
    const app = createApp({ db, mcp: { llm: { generate: () => Promise.reject(new Error("unused")) }, runner: {} as never, fallbackToken: "demo" } });
    const res = await request(app)
      .post("/mcp")
      .set("accept", "application/json, text/event-stream")
      .send({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(res.status).toBe(503);
    expect(res.body.error.message).toContain("저장소에 연결하지 못했습니다");
  });
});
