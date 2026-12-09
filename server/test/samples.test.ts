import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SAMPLE_CHATS } from "../src/demo/samples.js";

describe("서버에 넣어 둔 예시 단톡방", () => {
  it("fixtures/paste의 원문과 글자 하나까지 같다 (다르면 npm run gen:samples)", () => {
    for (const id of ["club-trip", "team-chat"]) {
      const file = readFileSync(new URL(`../../fixtures/paste/${id}.txt`, import.meta.url), "utf8");
      expect(SAMPLE_CHATS[id]!.text, id).toBe(file);
    }
  });
});
