import { beforeEach, describe, expect, it } from "vitest";
import { clearFetchedForTest, fetchSourceText, resolvePastedText, sampleIdOf, sourceUrlOf } from "../src/capture/fetch-url.js";
import { ImportFormatError } from "../src/capture/normalize.js";
import { SAMPLE_CHATS } from "../src/demo/samples.js";

const ok = (body: ConstructorParameters<typeof Response>[0], headers: Record<string, string> = {}) =>
  (async () => new Response(body, { status: 200, headers })) as unknown as typeof fetch;

beforeEach(() => clearFetchedForTest());

describe("예시 단톡방 이름", () => {
  it("sample:<id>와 몇 가지 이름을 예시 원문으로 바꾼다", async () => {
    expect(sampleIdOf("sample:club-trip")).toBe("club-trip");
    expect(sampleIdOf("  예시 동아리 단톡방 ")).toBe("club-trip");
    expect(sampleIdOf("SAMPLE:TEAM-CHAT")).toBe("team-chat");
    expect(sampleIdOf("sample:없는거")).toBeNull();
    const r = await resolvePastedText("sample:club-trip", (async () => {
      throw new Error("네트워크를 쓰면 안 됨");
    }) as unknown as typeof fetch);
    expect(r.text).toBe(SAMPLE_CHATS["club-trip"]!.text);
    expect(r.note).toContain("예시 단톡방");
  });
});

describe("원문 파일 주소", () => {
  it("내용 전체가 허용한 주소 하나일 때만 주소로 본다", () => {
    expect(sourceUrlOf("https://raw.githubusercontent.com/o/r/main/a.txt")?.toString()).toBe("https://raw.githubusercontent.com/o/r/main/a.txt");
    expect(sourceUrlOf("  https://gist.githubusercontent.com/u/1/raw/a.txt \n")?.hostname).toBe("gist.githubusercontent.com");
    expect(sourceUrlOf("나: 이 주소 봐 https://raw.githubusercontent.com/o/r/main/a.txt")).toBeNull();
    expect(sourceUrlOf("[2026. 11. 3. 오후 8:01] 철수 : 안녕")).toBeNull();
  });

  it("github.com 파일 화면 주소와 gist 화면 주소는 원문 주소로 바꾼다", () => {
    expect(sourceUrlOf("https://github.com/Qkdgodchl/afterchat/blob/main/fixtures/paste/club-trip.txt")?.toString()).toBe(
      "https://raw.githubusercontent.com/Qkdgodchl/afterchat/main/fixtures/paste/club-trip.txt",
    );
    expect(sourceUrlOf("https://gist.github.com/someone/0123abcd")?.toString()).toBe("https://gist.githubusercontent.com/someone/0123abcd/raw");
  });

  it("허용하지 않은 호스트, http, 포트·인증 정보·쿼리가 붙은 주소는 거절한다", () => {
    for (const bad of [
      "https://example.com/a.txt",
      "http://raw.githubusercontent.com/o/r/main/a.txt",
      "https://raw.githubusercontent.com:8443/o/r/main/a.txt",
      "https://user:pw@raw.githubusercontent.com/o/r/main/a.txt",
      "https://raw.githubusercontent.com/o/r/main/a.txt?token=SECRET",
      "https://169.254.169.254/latest/meta-data",
    ]) {
      expect(() => sourceUrlOf(bad), bad).toThrow(ImportFormatError);
    }
  });

  it("200이 아니거나 너무 크거나 비어 있으면 사용자에게 보일 문구로 거절한다", async () => {
    const u = new URL("https://raw.githubusercontent.com/o/r/main/a.txt");
    const status = (code: number) => (async () => new Response("", { status: code })) as unknown as typeof fetch;
    await expect(fetchSourceText(u, status(404))).rejects.toThrow("응답 404");
    await expect(fetchSourceText(u, status(301))).rejects.toThrow("응답 301");
    await expect(fetchSourceText(u, status(429))).rejects.toThrow("직접 붙여 넣어");
    await expect(fetchSourceText(u, ok("x", { "content-length": "2000000" }))).rejects.toThrow("너무 큽니다");
    await expect(fetchSourceText(u, ok("  \n"))).rejects.toThrow("비어 있습니다");
    await expect(fetchSourceText(u, ok("가".repeat(200_001)))).rejects.toThrow("넘습니다");
    const boom = (async () => {
      throw new Error("timeout");
    }) as unknown as typeof fetch;
    await expect(fetchSourceText(u, boom)).rejects.toThrow("연결 실패");
  });

  it("크기 헤더가 없어도 받는 도중 1MB를 넘으면 끊는다", async () => {
    const u = new URL("https://raw.githubusercontent.com/o/r/main/a.txt");
    let pulled = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled++;
        controller.enqueue(new Uint8Array(300_000).fill(65));
        if (pulled > 20) controller.close();
      },
    });
    await expect(fetchSourceText(u, ok(stream))).rejects.toThrow("너무 큽니다");
    expect(pulled).toBeLessThan(10);
  });

  it("받다가 끊기면 사용자에게 보일 문구로 바꾼다", async () => {
    const u = new URL("https://raw.githubusercontent.com/o/r/main/a.txt");
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(new Error("reset"));
      },
    });
    await expect(fetchSourceText(u, ok(stream))).rejects.toThrow("끝까지 받지 못했습니다");
  });

  it("주소면 원문으로 바꾸고 잠시 기억한다. 원문이면 그대로 둔다", async () => {
    const seen: string[] = [];
    const fetcher = (async (url: string, init: RequestInit) => {
      seen.push(url);
      expect(init.redirect).toBe("manual");
      return new Response("나: 회비 얼마?\nAI: 5만원", { status: 200 });
    }) as unknown as typeof fetch;
    const r = await resolvePastedText("https://raw.githubusercontent.com/o/r/main/a.txt", fetcher);
    expect(r).toEqual({ text: "나: 회비 얼마?\nAI: 5만원", note: "주소에서 불러온 대화를 분석했습니다: https://raw.githubusercontent.com/o/r/main/a.txt" });
    await resolvePastedText("https://raw.githubusercontent.com/o/r/main/a.txt", fetcher);
    expect(await resolvePastedText("나: 안녕", fetcher)).toEqual({ text: "나: 안녕", note: null });
    expect(seen).toHaveLength(1);
  });
});
