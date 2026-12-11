/**
 * 결과 웹 화면(web/)에 넣을 데이터를 만든다.
 *
 *   실제 데이터 (제출용):  배포된 MCP 서버를 구조화 출력(x-afterchat-output: full)으로 불러 받은 결과를 그대로 쓴다.
 *     npm run export:web -- --url=https://<MCP 서버 주소>/mcp   (토큰 없이 데모 연결로 부른다)
 *     → web/data/afterchat.js  (source=real, 커밋한다)
 *     운영 엔드포인트와 같은 서버·같은 캐시의 결과라 화면과 엔드포인트가 어긋나지 않는다.
 *     예시 단톡방은 캐시가 있으면 비용 0이다 (시나리오 S7·S10을 이미 돌렸으면 캐시가 있다). 데모 보관함은 LLM을 부르지 않는다.
 *
 *   개발용 데이터 (화면 확인용): 규칙 기반 가짜 LLM으로 같은 엔진을 돌린다. DB·키가 필요 없다.
 *     npm run export:web -- --dev
 *     → web/data/afterchat.dev.js  (source=dev, .gitignore. 화면은 ?dev 로 열 때만 읽고 맨 위에 경고를 띄운다)
 *
 * 원문 메시지는 도구가 돌려주지 않으므로 예시 단톡방 원문(src/demo/samples.ts)을 서버와 같은 규칙으로 다시 읽어 붙인다
 * (대화 id p1, p2…가 서버 분석과 같다). 데모 보관함은 인용만 보여 준다.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { SERVER_VERSION } from "../src/mcp/server.js";
import { collect, devCall, type Call, type Json } from "./lib/web-data.js";

const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, "..", "..", "web", "data");
const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=").slice(1).join("=");

/**
 * 기본은 토큰 없이(데모 연결) 부른다. 공개 페이지에 올릴 데이터라 개인 보관함이 섞이면 안 된다.
 * 데모 연결에 토큰이 꼭 필요한 서버면 --use-token 으로 AFTERCHAT_TOKEN을 쓴다 (그 토큰이 데모 보관함 것인지 확인할 것).
 */
async function realCall(url: string, useToken: boolean): Promise<{ call: Call; close: () => Promise<void>; version: string }> {
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js");
  const headers: Record<string, string> = { "x-afterchat-output": "full" };
  const token = process.env.AFTERCHAT_TOKEN;
  if (useToken) {
    if (!token) throw new Error("--use-token 을 주었지만 AFTERCHAT_TOKEN이 없습니다.");
    headers.Authorization = `Bearer ${token}`;
  }
  const client = new Client({ name: "afterchat-export-web", version: SERVER_VERSION });
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }));
  return {
    call: async (name, args) => {
      // 처음 분석하는 예시는 수십 초 걸린다 (서버 LLM 제한 시간 120초). SDK 기본 60초로는 끊길 수 있다.
      const r = await client.callTool({ name, arguments: args }, undefined, { timeout: 300_000 });
      if (r.isError || !r.structuredContent) throw new Error(`${name} 실패: ${JSON.stringify(r.content).slice(0, 300)}`);
      return r.structuredContent as Json;
    },
    close: () => client.close(),
    version: client.getServerVersion()?.version ?? "알 수 없음",
  };
}

async function main() {
  const dev = process.argv.includes("--dev");
  const url = arg("url");
  if (!dev && !url) throw new Error("--url=<MCP 서버 주소>/mcp 또는 --dev 를 주세요.");

  let sets: Json[];
  let from: string;
  let serverVersion = SERVER_VERSION;
  if (dev) {
    sets = await collect(await devCall(join(here, "..", "..", "fixtures")));
    from = "heuristic";
  } else {
    // 은 예전 사용법 호환용 (이제 기본이 토큰 없음)
    const { call, close, version } = await realCall(url!, process.argv.includes("--use-token"));
    try {
      sets = await collect(call);
    } finally {
      await close();
    }
    from = new URL(url!).host;
    serverVersion = version;
  }

  const data = { meta: { source: dev ? "dev" : "real", generatedAt: new Date().toISOString(), serverVersion, from }, sets };
  await mkdir(outDir, { recursive: true });
  const file = join(outDir, dev ? "afterchat.dev.js" : "afterchat.js");
  const json = JSON.stringify(data);
  // <script>로 싣는 파일이라 문자열 안의 "</script" 같은 조각이 HTML로 읽히지 않게 막는다.
  const safe = json.replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
  await writeFile(file, `// ${dev ? "개발용 예시 데이터 (가짜 LLM). 실제 분석 결과가 아니다." : `Afterchat MCP 서버(${data.meta.from})의 실제 결과.`} 만든 시각 ${data.meta.generatedAt}\nwindow.AFTERCHAT = ${safe};\n`);
  console.log(`${file} (${(json.length / 1024).toFixed(0)}KB, 세트 ${sets.length}개, source=${data.meta.source})`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
