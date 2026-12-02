import { describe, expect, it } from "vitest";
import { contentHash } from "../src/capture/normalize.js";
import { detectImportKind, parseChatGptExport, parseClaudeExport, parseImport, parseKakaoExport } from "../src/capture/parsers/index.js";

const chatgptExport = [
  {
    conversation_id: "c1",
    title: "가격 정책 고민",
    create_time: 1726000000,
    current_node: "n4",
    mapping: {
      root: { id: "root", parent: null, message: null },
      n1: { id: "n1", parent: "root", message: { author: { role: "system" }, content: { content_type: "text", parts: [""] } } },
      n2: { id: "n2", parent: "n1", message: { author: { role: "user" }, create_time: 1726000001, content: { content_type: "text", parts: ["월 구독으로 갈까?"] } } },
      n3a: { id: "n3a", parent: "n2", message: { author: { role: "assistant" }, content: { content_type: "text", parts: ["버려진 갈래"] } } },
      n3: { id: "n3", parent: "n2", message: { author: { role: "assistant" }, create_time: 1726000002, content: { content_type: "text", parts: ["월 구독이 무난합니다."] } } },
      n4: { id: "n4", parent: "n3", message: { author: { role: "user" }, create_time: 1726000003, content: { content_type: "text", parts: ["좋아, 월 구독으로 하자."] } } },
    },
  },
];

const claudeExport = [
  {
    uuid: "u1",
    name: "여행 계획",
    created_at: "2026-10-01T10:00:00Z",
    chat_messages: [
      { sender: "human", text: "", content: [{ type: "text", text: "교토 3박 4일 일정 짜줘" }], created_at: "2026-10-01T10:00:00Z" },
      { sender: "assistant", text: "1일차는…", created_at: "2026-10-01T10:00:05Z" },
    ],
  },
];

const kakaoPc = `개발 스터디 카카오톡 대화
저장한 날짜 : 2026-11-30 21:00:00

--------------- 2026년 11월 3일 화요일 ---------------
[김철수] [오후 8:01] 이번 주 발표 누가 해?
[이영희] [오후 8:02] 내가 할게
철수 자료 좀 보내줘
[김철수] [오후 8:05] 이영희 고마워
--------------- 2026년 11월 4일 수요일 ---------------
[이영희] [오전 9:00] 자료 받았어`;

const kakaoMobile = `2026년 11월 3일 오후 8:01, 김철수 : 이번 주 발표 누가 해?
2026년 11월 3일 오후 8:02, 이영희 : 내가 할게
2026년 11월 3일 오후 8:03, 이영희님이 들어왔습니다.
2026. 11. 3. 오후 8:05, 김철수 : 고마워`;

describe("ChatGPT 내보내기", () => {
  it("current_node 갈래만 따라가고 system·버려진 갈래는 뺀다", () => {
    const [conv] = parseChatGptExport(chatgptExport);
    expect(conv!.externalId).toBe("c1");
    expect(conv!.title).toBe("가격 정책 고민");
    expect(conv!.messages.map((m) => [m.role, m.content])).toEqual([
      ["USER", "월 구독으로 갈까?"],
      ["ASSISTANT", "월 구독이 무난합니다."],
      ["USER", "좋아, 월 구독으로 하자."],
    ]);
    expect(conv!.startedAt?.toISOString()).toBe(new Date(1726000000 * 1000).toISOString());
  });
});

describe("Claude 내보내기", () => {
  it("content 블록 우선, 없으면 text", () => {
    const [conv] = parseClaudeExport(claudeExport);
    expect(conv!.messages.map((m) => m.content)).toEqual(["교토 3박 4일 일정 짜줘", "1일차는…"]);
    expect(conv!.source).toBe("IMPORT_CLAUDE");
  });
});

describe("카카오톡 내보내기", () => {
  it("PC 형식: 여러 줄 메시지, 날짜 구분, 시간 간격으로 대화 나누기", () => {
    const convs = parseKakaoExport(kakaoPc);
    expect(convs).toHaveLength(2);
    const first = convs[0]!;
    expect(first.messages).toHaveLength(3);
    expect(first.messages[1]!.content).toBe("내가 할게\n철수 자료 좀 보내줘");
    expect(first.title).toBe("개발 스터디 (2026-11-03)");
    // 오후 8:01 KST = 11:01 UTC
    expect(first.messages[0]!.sentAt?.toISOString()).toBe("2026-11-03T11:01:00.000Z");
  });

  it("실명을 가명으로 바꾸고 본문 속 이름도 바꾼다", () => {
    const convs = parseKakaoExport(kakaoPc);
    const all = JSON.stringify(convs);
    expect(all).not.toContain("김철수");
    expect(all).not.toContain("이영희");
    expect(convs[0]!.messages[0]!.authorAlias).toBe("참여자1");
    expect(convs[0]!.messages[2]!.content).toBe("참여자2 고마워");
  });

  it("selfName은 USER 역할의 '나'가 된다", () => {
    const convs = parseKakaoExport(kakaoPc, { selfName: "이영희" });
    expect(convs[0]!.messages[1]!.role).toBe("USER");
    expect(convs[0]!.messages[1]!.authorAlias).toBe("나");
    expect(convs[0]!.messages[0]!.authorAlias).toBe("참여자1");
  });

  it("Android·iOS 형식과 시스템 줄", () => {
    const convs = parseKakaoExport(kakaoMobile);
    expect(convs).toHaveLength(1);
    expect(convs[0]!.messages.map((m) => m.content)).toEqual(["이번 주 발표 누가 해?", "내가 할게", "고마워"]);
  });
});

describe("형식 감지와 지문", () => {
  it("내용으로 형식을 고른다", () => {
    expect(detectImportKind(JSON.stringify(chatgptExport))).toBe("chatgpt");
    expect(detectImportKind(JSON.stringify(claudeExport))).toBe("claude");
    expect(detectImportKind(kakaoPc)).toBe("kakao");
    expect(parseImport(JSON.stringify(claudeExport))).toHaveLength(1);
  });

  it("제목·시각이 달라도 내용이 같으면 같은 지문, 공백 차이는 무시", () => {
    const a = [{ role: "USER" as const, content: "안녕\r\n" }];
    const b = [{ role: "USER" as const, content: "안녕", sentAt: new Date() }];
    const c = [{ role: "USER" as const, content: "안녕하세요" }];
    expect(contentHash(a)).toBe(contentHash(b));
    expect(contentHash(a)).not.toBe(contentHash(c));
  });
});
