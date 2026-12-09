import { SAMPLE_CHATS } from "../demo/samples.js";
import { ImportFormatError } from "./normalize.js";

/**
 * 붙여 넣은 내용이 대화 원문이 아니라 "예시 단톡방 이름"이나 "원문 파일 주소" 하나뿐이면 그 원문으로 바꾼다.
 *
 * 왜 필요한가: 빌더 에이전트는 붙여 넣은 원문을 도구 인자로 한 글자씩 다시 적어야 한다. 긴 단톡방은
 * 옮겨 적는 데만 수 분이 걸리고, 한 글자라도 달라지면 캐시를 못 써 같은 질문에 다른 답이 나올 수 있다.
 * 이름이나 주소 하나만 넘기면 옮겨 적을 것이 없다.
 *   - 예시 단톡방(`sample:club-trip` 등): 서버에 넣어 둔 원문. 네트워크 없이 늘 같은 원문이다.
 *   - 원문 파일 주소: 공개 GitHub 원문 파일만. 공모전 운영 답변도 "시험용 파일은 주소로 불러올 수 있게 준비하라"고 안내한다.
 *
 * 안전: https, 허용한 호스트(GitHub raw·gist)만, 인증 정보·포트·쿼리 없는 주소, 다른 곳으로 넘기는 응답(redirect) 거절,
 * 받는 동안 크기를 세어 1MB에서 끊음, 10초 제한. 읽어 온 원문은 저장하지 않는다 (같은 주소는 잠시 메모리에만 둔다).
 */

/** 원문을 불러올 수 있는 호스트. 공개 저장소의 원문 파일 주소만 허용한다. */
export const URL_SOURCE_HOSTS = ["raw.githubusercontent.com", "gist.githubusercontent.com"] as const;

const MAX_BYTES = 1_000_000;
const MAX_CHARS = 200_000;
const TIMEOUT_MS = 10_000;
/** 커밋 SHA로 고정된 주소는 내용이 바뀌지 않으므로 계속 두고, 브랜치 주소는 잠깐만 둔다. */
const BRANCH_TTL_MS = 10 * 60_000;
const MAX_CACHED = 50;

/** 예시 단톡방을 부르는 이름. 에이전트 지시문은 `sample:<id>`를 쓰고, 나머지는 에이전트가 이름을 그대로 넘긴 경우를 받아 준다. */
const SAMPLE_ALIASES: Record<string, string> = {
  "sample:club-trip": "club-trip",
  "club-trip": "club-trip",
  "예시 단톡방": "club-trip",
  "예시 동아리 단톡방": "club-trip",
  "sample:team-chat": "team-chat",
  "team-chat": "team-chat",
  "예시 팀플 단톡방": "team-chat",
};

/** 예시 원문을 눈으로 볼 수 있는 주소 (답의 안내 문구에 쓴다) */
export const SAMPLE_VIEW_URL = (id: string) => `https://github.com/Qkdgodchl/afterchat/blob/main/fixtures/paste/${id}.txt`;

export function sampleIdOf(text: string): string | null {
  const id = SAMPLE_ALIASES[text.trim().toLowerCase()];
  return id && SAMPLE_CHATS[id] ? id : null;
}

/** github.com의 파일 화면 주소와 gist 화면 주소는 같은 파일의 원문 주소로 바꾼다. */
function toRawUrl(u: URL): URL {
  if (u.hostname === "github.com") {
    const m = /^\/([^/]+)\/([^/]+)\/(?:blob|raw)\/(.+)$/.exec(u.pathname);
    if (m) return new URL(`https://raw.githubusercontent.com/${m[1]}/${m[2]}/${m[3]}`);
  }
  if (u.hostname === "gist.github.com") {
    const m = /^\/([^/]+)\/([0-9a-f]+)\/?$/i.exec(u.pathname);
    if (m) return new URL(`https://gist.githubusercontent.com/${m[1]}/${m[2]}/raw`);
  }
  return u;
}

/** 내용 전체가 주소 하나인지. 맞으면 불러올 주소를, 아니면 null. 허용하지 않는 주소면 던진다. */
export function sourceUrlOf(text: string): URL | null {
  const t = text.trim();
  if (!/^https?:\/\/\S+$/i.test(t)) return null;
  let u: URL;
  try {
    u = new URL(t);
  } catch {
    return null;
  }
  u = toRawUrl(u);
  const allowed = (URL_SOURCE_HOSTS as readonly string[]).includes(u.hostname);
  if (u.protocol !== "https:" || u.username || u.password || u.port || u.search || !allowed) {
    throw new ImportFormatError(
      `이 주소에서는 대화를 불러올 수 없습니다. 원문을 직접 붙여 넣거나, 공개 GitHub 원문 파일 주소(${URL_SOURCE_HOSTS.join(", ")}, 쿼리 없이)를 주세요.`,
    );
  }
  u.hash = "";
  return u;
}

export type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

const PASTE_DIRECTLY = "원문을 직접 붙여 넣어 주세요.";

/** 응답 본문을 받으면서 크기를 센다. 넘으면 그 자리에서 끊는다 (압축을 풀면 커지는 파일도 메모리에 다 올리지 않는다). */
async function readLimited(res: Response): Promise<Uint8Array> {
  const reader = res.body?.getReader();
  if (!reader) return new Uint8Array(await res.arrayBuffer()).slice(0, MAX_BYTES + 1);
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BYTES) {
      await reader.cancel().catch(() => {});
      throw new ImportFormatError("주소의 파일이 너무 큽니다 (1MB까지).");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

/** 주소에서 원문을 읽는다. 실패하면 사용자에게 보일 문구로 ImportFormatError를 던진다. */
export async function fetchSourceText(u: URL, fetcher: Fetcher = fetch): Promise<string> {
  let res: Response;
  try {
    res = await fetcher(u.toString(), {
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { accept: "text/plain, application/json", "accept-encoding": "identity" },
    });
  } catch {
    throw new ImportFormatError(`주소에서 대화를 불러오지 못했습니다 (연결 실패 또는 시간 초과). ${PASTE_DIRECTLY}`);
  }
  if (res.status !== 200) {
    const busy = res.status === 429 || res.status >= 500;
    throw new ImportFormatError(`주소에서 대화를 불러오지 못했습니다 (응답 ${res.status}).${busy ? ` ${PASTE_DIRECTLY}` : ""}`);
  }
  const len = Number(res.headers.get("content-length") ?? 0);
  if (len > MAX_BYTES) throw new ImportFormatError("주소의 파일이 너무 큽니다 (1MB까지).");
  let bytes: Uint8Array;
  try {
    bytes = await readLimited(res);
  } catch (e) {
    if (e instanceof ImportFormatError) throw e;
    throw new ImportFormatError(`주소에서 대화를 끝까지 받지 못했습니다. ${PASTE_DIRECTLY}`);
  }
  const text = new TextDecoder("utf-8").decode(bytes);
  if (!text.trim()) throw new ImportFormatError("주소의 파일이 비어 있습니다.");
  if (text.length > MAX_CHARS) throw new ImportFormatError(`주소의 원문이 ${MAX_CHARS.toLocaleString()}자를 넘습니다. 최근 부분만 붙여 넣어 주세요.`);
  return text;
}

const fetched = new Map<string, { text: string; at: number; pinned: boolean }>();

/** 커밋 SHA(40자리)가 경로에 있으면 내용이 바뀌지 않는 주소다. */
const isPinned = (u: URL) => /\/[0-9a-f]{40}\//i.test(u.pathname);

async function fetchCached(u: URL, fetcher?: Fetcher): Promise<string> {
  const key = u.toString();
  const hit = fetched.get(key);
  if (hit && (hit.pinned || Date.now() - hit.at < BRANCH_TTL_MS)) return hit.text;
  const text = await fetchSourceText(u, fetcher);
  if (fetched.size >= MAX_CACHED) fetched.delete(fetched.keys().next().value!);
  fetched.set(key, { text, at: Date.now(), pinned: isPinned(u) });
  return text;
}

/** 테스트용: 주소 메모리를 비운다. */
export function clearFetchedForTest(): void {
  fetched.clear();
}

export interface ResolvedSource {
  text: string;
  /** 사용자에게 알릴 출처 안내. 원문을 그대로 받았으면 null */
  note: string | null;
}

/** 붙여 넣은 내용이 예시 단톡방 이름이나 주소 하나면 원문으로 바꿔 돌려준다. 원문이면 그대로. */
export async function resolvePastedText(text: string, fetcher?: Fetcher): Promise<ResolvedSource> {
  const sample = sampleIdOf(text);
  if (sample) {
    const s = SAMPLE_CHATS[sample]!;
    return { text: s.text, note: `예시 단톡방 "${s.title}"을 분석했습니다. 원문: ${SAMPLE_VIEW_URL(sample)}` };
  }
  const u = sourceUrlOf(text);
  if (!u) return { text, note: null };
  return { text: await fetchCached(u, fetcher), note: `주소에서 불러온 대화를 분석했습니다: ${u.origin}${u.pathname}` };
}
