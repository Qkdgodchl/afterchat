import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { EngineConversation } from "../engine/types.js";

interface FixtureConversation {
  id: string;
  title: string;
  startedAt: string;
  messages: { role: "USER" | "ASSISTANT" | "MEMBER"; authorAlias?: string; content: string }[];
}

/** fixtures/demo/conversations/*.json → 엔진 입력. 배열 순서가 메시지 순번. */
export async function loadDemoConversations(dir: string): Promise<EngineConversation[]> {
  const files = (await readdir(dir)).filter((f) => f.endsWith(".json")).sort();
  return Promise.all(
    files.map(async (f) => {
      const raw = JSON.parse(await readFile(join(dir, f), "utf8")) as FixtureConversation;
      return {
        id: raw.id,
        title: raw.title,
        startedAt: new Date(raw.startedAt),
        messages: raw.messages.map((m, seq) => ({ seq, role: m.role, authorAlias: m.authorAlias, content: m.content })),
      };
    }),
  );
}
