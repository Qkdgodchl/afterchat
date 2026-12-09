import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { checkEvidence, collect, devCall, evidencesOf, sampleMessages } from "../scripts/lib/web-data.js";

/** 결과 웹 화면 데이터: 가짜 LLM으로 모아서 화면이 기대는 연결이 맞는지 본다 (실제 모드도 같은 collect를 쓴다). */
describe("결과 웹 화면 데이터", () => {
  it("예시 단톡방의 모든 근거가 함께 넣은 원문 메시지로 찾아지고, 실명으로 되돌려져 있고, 크기가 작다", async () => {
    const sets = await collect(await devCall(fileURLToPath(new URL("../../fixtures", import.meta.url))));
    expect(sets.map((s) => s.id)).toEqual(["club-trip", "team-chat", "demo"]);

    for (const set of sets.filter((s) => s.kind === "sample")) {
      const convs = set.conversations as { id: string; messages: { seq: number; content: string }[] }[];
      const byId = new Map(convs.flatMap((c) => c.messages.map((m) => [`${c.id}:${m.seq}`, m.content])));
      const result = set.result as Record<string, unknown>;
      const evidences = evidencesOf(result);
      expect(evidences.length).toBeGreaterThan(0);
      for (const ev of evidences) {
        const text = byId.get(`${ev.conversationId}:${ev.messageSeq}`);
        expect(text, `${set.id} ${ev.conversationId}:${ev.messageSeq}`).toBeDefined();
        expect(text!.replace(/\s+/g, " ")).toContain(ev.quote.replace(/\s+/g, " "));
      }
      expect(typeof result.notice).toBe("string");
    }

    // 예시 단톡방은 가명이 실명(가상 인물)으로 되돌아와 있어야 한다. 데모 보관함 일부 대화(c11, c20)는 fixture 자체가 가명이다.
    expect(JSON.stringify(sets.filter((s) => s.kind === "sample"))).not.toMatch(/참여자\d/);
    const json = JSON.stringify(sets);
    expect(JSON.parse(json)).toEqual(sets);
    expect(json.length).toBeLessThan(300_000);
  });

  it("근거가 원문 메시지와 맞지 않으면 멈춘다 (배포 서버의 예시 원문이 다를 때)", () => {
    const conversations = sampleMessages("club-trip");
    const bad = { decisions: [{ current: { evidence: [{ conversationId: "p1", messageSeq: 0, quote: "없는 문장" }] }, history: [] }] };
    expect(() => checkEvidence("club-trip", conversations, bad)).toThrow(/맞지 않습니다/);
  });
});
