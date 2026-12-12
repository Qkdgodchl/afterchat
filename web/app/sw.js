// Afterchat 앱(서비스 예시) 서비스 워커.
// 설치 때 앱 파일과 결과 데이터를 캐시해 두고, 요청은 늘 네트워크 먼저(안 되면 캐시)로 준다.
// 캐시 이름은 "afterchat-app-" 접두사로만 만들고 지운다 (같은 github.io 주소의 다른 앱 캐시는 건드리지 않는다).
const VERSION = "afterchat-app-v7";
const SHELL = [
  "./",
  "index.html",
  "style.css",
  "app.js",
  "graph.js",
  "answers.js",
  "manifest.webmanifest",
  "vendor/glassy-liquid/glassy-liquid.min.js",
  "img/bg.jpg",
  "img/icon-192.png",
  "img/icon-512.png",
  "img/apple-touch-icon.png",
  "../data/afterchat.js",
];

self.addEventListener("install", (e) => {
  // 파일마다 따로 받아 둔다 (하나가 없어도 설치가 실패하지 않게)
  e.waitUntil(caches.open(VERSION).then((c) => Promise.all(SHELL.map((u) => c.add(u).catch(() => {}))).then(() => self.skipWaiting())));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith("afterchat-app-") && k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // 모두 네트워크 먼저(HTTP 캐시도 다시 확인): 새로 올린 파일이 바로 보이게. 안 되면(오프라인) 캐시에서 준다.
  const nav = req.mode === "navigate";
  const key = nav ? new URL("./", self.location).href : url.origin + url.pathname;
  e.respondWith(
    fetch(nav ? req : new Request(req, { cache: "no-cache" }))
      .then((res) => {
        const html = (res.headers.get("content-type") || "").includes("text/html");
        // 시작 화면 캐시는 HTML 응답으로만 덮어쓴다 (다른 파일을 직접 열어도 앱 화면이 지워지지 않게)
        if (res.ok && res.type === "basic" && (!nav || html)) {
          const copy = res.clone();
          e.waitUntil(caches.open(VERSION).then((c) => c.put(key, copy)));
        }
        return res;
      })
      .catch(() => caches.match(key).then((hit) => hit ?? Response.error())),
  );
});
