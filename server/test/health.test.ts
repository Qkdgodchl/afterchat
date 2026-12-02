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
