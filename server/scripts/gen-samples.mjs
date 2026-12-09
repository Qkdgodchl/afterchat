// fixtures/paste/*.txt → src/demo/samples.ts
import { readFileSync, writeFileSync } from "node:fs";
const a = readFileSync(new URL("../../fixtures/paste/club-trip.txt", import.meta.url), "utf8");
const b = readFileSync(new URL("../../fixtures/paste/team-chat.txt", import.meta.url), "utf8");
const head = readFileSync(new URL("../src/demo/samples.ts", import.meta.url), "utf8").split("export const")[0];
writeFileSync(new URL("../src/demo/samples.ts", import.meta.url), head + "export const SAMPLE_CHATS: Readonly<Record<string, { title: string; text: string }>> = {\n  \"club-trip\": { title: \"사진동아리 겨울 출사 (예시)\", text: " + JSON.stringify(a) + " },\n  \"team-chat\": { title: \"캡스톤 4조 (예시)\", text: " + JSON.stringify(b) + " },\n};\n");
