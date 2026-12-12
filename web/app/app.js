// Afterchat 앱 (서비스 예시). 에이전트와 같은 MCP 서버가 만든 실제 분석 결과(../data/afterchat.js)와
// 에이전트의 실제 답(answers.js)을 아이폰 앱 모양으로 보여 준다.
// 데이터의 문자열은 모두 textContent로만 넣는다 (innerHTML을 쓰지 않는다). 외부로 요청을 보내지 않는다.

import { createGraph, REL_STYLE } from "./graph.js";

const DATA = window.AFTERCHAT;
const ANSWERS = window.AFTERCHAT_ANSWERS;
const DAY = 86_400_000;

// ───────── 작은 도구 ─────────

function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "text") el.textContent = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

// 날짜는 늘 한국 시간으로 (UTC 날짜를 자르면 한국 오전 9시 전 대화가 하루 앞당겨진다)
const kstParts = (iso, opts) => (iso ? new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", ...opts }).formatToParts(new Date(iso)) : []);
function md(iso) {
  const p = kstParts(iso, { month: "numeric", day: "numeric" });
  const m = p.find((x) => x.type === "month");
  const d = p.find((x) => x.type === "day");
  return m && d ? `${m.value}/${d.value}` : "";
}
const kstDay = (iso) => Math.floor((new Date(iso).getTime() + 9 * 3600_000) / DAY);

async function copyText(text, btn, label) {
  try {
    await navigator.clipboard.writeText(text);
    btn.textContent = "복사했습니다";
  } catch {
    btn.textContent = "복사하지 못했습니다";
  }
  setTimeout(() => (btn.textContent = label), 1800);
}

function glassButton(label, onClick, attrs = {}) {
  const b = h("glass-button", { role: "button", ...attrs }, label);
  b.addEventListener("click", () => onClick(b));
  return b;
}

// ───────── 데이터 ─────────

const archive = DATA?.sets?.find((s) => s.kind === "archive");
const samples = (DATA?.sets || []).filter((s) => s.kind !== "archive");
const flows = archive?.map?.flows || [];
const convs = archive?.map?.conversations || [];
const flowById = new Map(flows.map((f) => [f.id, f]));
const flowOfConv = new Map(convs.map((c) => [c.id, c.flowId || null]));
const pageOfFlow = new Map((archive?.pages || []).map((p) => [p.flowId, p]));
const openItems = archive?.open?.open || [];
const lastAll = convs.reduce((a, c) => (c.startedAt && (!a || c.startedAt > a) ? c.startedAt : a), null);
const isLocal = /localhost|127\.0\.0\.1/.test(DATA?.meta?.from || "");
const madeOn = DATA?.meta?.generatedAt ? md(DATA.meta.generatedAt) : "";

// 흐름별 바뀐 결정 수: SUPERSEDES 관계를 바뀐 쪽(to) 대화의 흐름으로 센다 (흐름 합 = status.summary의 바뀐 결정)
const changedByFlow = new Map();
for (const r of archive?.map?.relations || []) {
  if (r.type !== "SUPERSEDES") continue;
  const f = flowOfConv.get(r.to?.id);
  if (f) changedByFlow.set(f, (changedByFlow.get(f) || 0) + 1);
}
// 어긋나는 결정 수: 정리 문서의 "어긋나는" 소제목 아래 글머리 수
function conflictCount(page) {
  let section = "";
  let n = 0;
  for (const line of String(page?.content || "").split("\n")) {
    if (line.startsWith("## ")) section = line;
    else if (section.includes("어긋나") && /^- /.test(line)) n++;
  }
  return n;
}

const openInFlow = (flowId) => openItems.filter((o) => flowOfConv.get(o.conversation?.id) === flowId);

// ───────── 정리 문서 (시트) ─────────

function renderPage(page) {
  const box = h("div", { class: "doc" });
  const cites = new Map((page.citations || []).map((c) => [c.anchor, c.claim]));
  let ul = null;
  const line = (tag, text) => {
    const el = h(tag);
    const quotes = h("span", { class: "quotes" });
    for (const part of text.split(/(\[\d+\])/)) {
      if (/^\[\d+\]$/.test(part) && cites.has(part)) {
        const claim = cites.get(part);
        const ev = (claim.evidence || [])[0];
        const q = h("span", { class: "quote", hidden: true }, ev ? `"${ev.quote}" (${ev.role}, ${md(claim.conversation.startedAt)}, ${claim.conversation.title || ""})` : claim.statement);
        const btn = h("button", { class: "cite", type: "button", "aria-expanded": "false", "aria-label": `근거 ${part} 원문 보기` }, part);
        btn.addEventListener("click", () => {
          q.hidden = !q.hidden;
          btn.setAttribute("aria-expanded", String(!q.hidden));
        });
        el.append(btn);
        quotes.append(q);
      } else if (part) el.append(part.replace(/\((\d{4})-(\d{2})-(\d{2})\)/g, (_, y, m, d) => `(${Number(m)}/${Number(d)})`));
    }
    if (quotes.childNodes.length) el.append(quotes);
    return el;
  };
  let skip = false;
  for (const raw of String(page.content || "").split("\n")) {
    const text = raw.trimEnd();
    // "관련 대화" 절은 시트 아래에 대화 목록을 따로 그리므로 뺀다
    if (/^## /.test(text)) skip = /관련 대화/.test(text);
    if (skip) continue;
    if (!text.trim()) {
      ul = null;
      continue;
    }
    let m;
    if (/^# /.test(text)) continue; // 제목은 시트 머리에 따로 둔다
    if ((m = /^## (.*)$/.exec(text))) box.append(h("h4", {}, m[1]));
    else if ((m = /^\s+- (.*)$/.exec(text)) && ul && ul.lastChild) ul.lastChild.append(h("ul", {}, line("li", m[1])));
    else if ((m = /^- (.*)$/.exec(text))) {
      if (!ul) {
        ul = h("ul");
        box.append(ul);
      }
      ul.append(line("li", m[1]));
    } else box.append(line("p", text));
  }
  return box;
}

const sheet = document.getElementById("sheet");
const sheetBody = document.getElementById("sheet-body");
let lastFocus = null;

function openSheet(...children) {
  // 시트 안 버튼으로 다른 대화를 열 때는 처음 연 자리를 그대로 기억한다 (그 버튼은 곧 사라진다)
  if (!sheet.contains(document.activeElement)) lastFocus = document.activeElement;
  sheetBody.replaceChildren(...children.flat(2).filter(Boolean), h("div", { class: "row" }, glassButton("닫기", closeSheet)));
  sheetBody.scrollTop = 0;
  sheet.setAttribute("open", "");
  graph?.setInset(document.body.classList.contains("on-map") ? window.innerHeight * 0.5 : 0);
}
function closeSheet() {
  sheet.removeAttribute("open");
  graph?.setInset(0);
  graph?.reset(); // 닫으면 전체 지도로 돌아간다
  if (lastFocus && lastFocus.focus) lastFocus.focus();
}
sheet.addEventListener("toggle", (e) => {
  if (e.detail && e.detail.open === false) {
    graph?.setInset(0);
    graph?.reset();
  }
  if (e.detail && e.detail.open === false && lastFocus && lastFocus.focus) lastFocus.focus();
});

// 분석 근거는 두 대화를 A·B로 부른다. 화면에서는 앞 대화·뒤 대화로 읽히게 바꾼다.
const plainRationale = (t) => String(t).replace(/(^|[^A-Za-z])A(?=에서|의 |는 |가 |와 |\))/g, "$1앞 대화").replace(/(^|[^A-Za-z])B(?=에서|의 |는 |가 |와 |\))/g, "$1뒤 대화");

// 흐름 안에서 결정이 바뀌거나(SUPERSEDES) 어긋나거나(CONTRADICTS) 풀린(RESOLVES) 순서. 바뀐 쪽 대화 날짜순.
const TIMELINE_TYPES = ["SUPERSEDES", "CONTRADICTS", "RESOLVES"];
function flowTimeline(flowId) {
  const steps = (archive?.map?.relations || [])
    .filter((r) => TIMELINE_TYPES.includes(r.type) && r.fromClaim && r.toClaim)
    .filter((r) => flowOfConv.get(r.to?.id) === flowId || flowOfConv.get(r.from?.id) === flowId)
    .sort((a, b) => (a.to.startedAt < b.to.startedAt ? -1 : a.to.startedAt > b.to.startedAt ? 1 : 0));
  if (steps.length === 0) return null;
  const verb = { SUPERSEDES: "결정이 바뀜", CONTRADICTS: "서로 어긋남", RESOLVES: "풀림" };
  const before = { SUPERSEDES: "전", CONTRADICTS: "앞 결정", RESOLVES: "열려 있던 것" };
  const after = { SUPERSEDES: "지금", CONTRADICTS: "뒤 결정", RESOLVES: "풀린 내용" };
  return h(
    "ol",
    { class: "timeline" },
    steps.map((r) =>
      h(
        "li",
        { class: `step ${r.type.toLowerCase()}` },
        h("div", { class: "step-head" }, h("time", { datetime: r.to.startedAt, text: md(r.to.startedAt) }), h("b", { text: verb[r.type] })),
        h("p", { class: "was" }, h("span", { class: "step-tag", text: `${before[r.type]} ${md(r.from.startedAt)}` }), h("span", { class: "step-text", text: r.fromClaim })),
        h("p", { class: "now" }, h("span", { class: "step-tag", text: `${after[r.type]} ${md(r.to.startedAt)}` }), h("span", { class: "step-text", text: r.toClaim })),
        r.rationale ? h("p", { class: "why", text: plainRationale(r.rationale) }) : null,
      ),
    ),
  );
}

function flowSheet(flow) {
  const page = pageOfFlow.get(flow.id);
  const list = convs.filter((c) => c.flowId === flow.id).sort((a, b) => (a.startedAt < b.startedAt ? -1 : 1));
  const timeline = flowTimeline(flow.id);
  openSheet(
    h("h3", { text: flow.title }),
    h("p", { class: "small", text: `대화 ${flow.conversationCount}개 · ${md(flow.firstAt)}~${md(flow.lastAt)}${page ? ` · 정리 문서 v${page.version}` : ""}` }),
    timeline ? h("h4", { text: "결정이 바뀐 순서" }) : null,
    timeline,
    page ? renderPage(page) : h("p", { class: "small", text: "이 흐름의 정리 문서가 아직 없습니다." }),
    h("h4", { text: `이 흐름의 대화 ${list.length}개` }),
    h("ul", { class: "convs" }, list.map((c) => h("li", {}, h("time", { datetime: c.startedAt, text: md(c.startedAt) }), h("span", { text: c.title })))),
  );
}

// ───────── 탭: 관심 지도 (그래프) ─────────

// 흐름 색: 시작한 날짜 순으로 고정 (다시 열어도 같은 색)
const HUES = [16, 44, 158, 202, 272, 330];
const flowHue = new Map([...flows].sort((a, b) => (a.firstAt < b.firstAt ? -1 : 1)).map((f, i) => [f.id, HUES[i % HUES.length]]));
// 알려진 관계 종류만 그린다 (모르는 종류가 오면 그림·정렬이 깨지지 않게 뺀다)
const relations = (archive?.map?.relations || []).filter((r) => REL_STYLE[r.type] && r.from?.id && r.to?.id);
const convById = new Map(convs.map((c) => [c.id, c]));

// 대화마다 정리 문서에 인용된 결정·사실 (흐름 정리 문서의 근거에서 모은다)
const claimsByConv = new Map();
for (const p of archive?.pages || []) {
  for (const c of p.citations || []) {
    const id = c.claim?.conversation?.id;
    if (!id) continue;
    const list = claimsByConv.get(id) || [];
    if (!list.some((x) => x.id === c.claim.id)) list.push(c.claim);
    claimsByConv.set(id, list);
  }
}
const openByConv = new Map();
for (const o of openItems) {
  const id = o.conversation?.id;
  if (id) openByConv.set(id, [...(openByConv.get(id) || []), o]);
}
const conflictConvs = new Set(relations.filter((r) => r.type === "CONTRADICTS").flatMap((r) => [r.from.id, r.to.id]));

// 단톡방 제목 끝의 " (2026-11-07)"은 떼고 날짜를 앞에 붙인다 (같은 방 대화끼리 구별되게)
const convLabel = (c) => `${md(c.startedAt)} ${String(c.title || "").replace(/\s*\(\d{4}-\d{2}-\d{2}\)\s*$/, "")}`;

function graphModel() {
  return {
    label: `관심 지도 그림. 가운데 나를 중심으로 대화 ${convs.length}개가 관심 흐름 ${flows.length}개로 이어져 있습니다. 그림 아래 버튼 목록이나 목록으로 보기에서 같은 흐름과 대화를 글로 열 수 있습니다.`,
    me: { label: "나" },
    flows: [...flows].sort((a, b) => (a.firstAt < b.firstAt ? -1 : 1)).map((f) => ({ id: f.id, label: f.title, count: f.conversationCount, hue: flowHue.get(f.id) })),
    convs: convs.map((c) => ({ id: c.id, label: convLabel(c), flowId: c.flowId || null, open: (openByConv.get(c.id) || []).length, claims: (claimsByConv.get(c.id) || []).length, conflict: conflictConvs.has(c.id) })),
    relations: relations.map((r) => ({ from: r.from.id, to: r.to.id, type: r.type })),
  };
}

const LEGEND = ["SUPERSEDES", "CONTRADICTS", "RESOLVES", "CONTINUES"];
const LEGEND_ALL = [...LEGEND, "SAME_PROJECT"];
// 이어짐·구체화 선은 흐름 색으로 그리므로 범례 점도 여러 흐름 색을 섞어 보인다
const legendColor = (type) => (REL_STYLE[type].rgb ? `rgb(${REL_STYLE[type].rgb.join(",")})` : "conic-gradient(hsl(16 46% 55%), hsl(44 46% 55%), hsl(158 46% 45%), hsl(272 46% 60%), hsl(16 46% 55%))");
let graph = null;
let graphHost = null;
let mapMode = "graph";
let hlType = null;
let hinted = false;
const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

function onGraphSelect(kind, id) {
  if (kind === "me") meSheet();
  else if (kind === "flow") flowSheet(flowById.get(id));
  else if (kind === "conv") convSheet(convById.get(id));
  else if (sheet.hasAttribute("open")) closeSheet(); // 빈 곳을 누르면 닫고 전체 지도로
}
function ensureGraph() {
  if (!graphHost) {
    graphHost = h("div", { class: "graph-host" });
  }
  return graphHost;
}
function mountGraph() {
  if (!graphHost?.isConnected) return;
  if (!graph) {
    const slow = Number(new URLSearchParams(location.search).get("slow")) || 1; // 영상 녹화 때만 느리게
    graph = createGraph(graphHost, graphModel(), {
      reducedMotion,
      timeScale: 1 / Math.max(1, slow),
      onSelect: onGraphSelect,
      onInteract: () => {
        if (hinted) return;
        hinted = true;
        document.querySelector(".map-hint")?.classList.add("gone");
      },
    });
  }
  graph.highlight(hlType);
  graph.start();
}

// 시험·영상 녹화용: 주소에 ?debug 또는 ?slow 가 있을 때만 노드 자리를 밖에서 읽을 수 있게 한다.
// 다른 출처 액자 안에서는 window 변수를 못 읽으므로, 문서 이벤트를 받으면 data 속성에 적어 둔다.
if (/[?&](debug|slow)(=|&|$)/.test(location.search)) {
  Object.defineProperty(window, "__afterchatGraph", { get: () => graph, configurable: true });
  document.addEventListener("afterchat:positions", () => {
    document.documentElement.dataset.graphPos = JSON.stringify(graph ? graph.positions() : []);
  });
}

function relLabel(r, c) {
  const st = REL_STYLE[r.type];
  const out = r.from.id === c.id;
  if (r.type === "SUPERSEDES") return out ? "이 대화의 결정을 나중에 바꾼 대화" : "이 대화가 결정을 바꾼 이전 대화";
  if (r.type === "RESOLVES") return out ? "이 대화의 물음을 해결한 대화" : "이 대화가 해결한 이전 대화";
  if (r.type === "CONTRADICTS") return "서로 어긋나는 대화";
  if (r.type === "CONTINUES" || r.type === "REFINES") return out ? `${st.label} (다음 대화)` : `${st.label} (이전 대화)`;
  return st.label;
}
const REL_ORDER = { CONTRADICTS: 0, SUPERSEDES: 1, RESOLVES: 2, REFINES: 3, CONTINUES: 4, SAME_PROJECT: 5 };

function convSheet(c) {
  if (!c) return;
  const flow = flowById.get(c.flowId);
  const opens = openByConv.get(c.id) || [];
  const openIds = new Set(opens.map((o) => o.id));
  // 안 풀린 할 일·질문은 아래 칸에만 (정리 문서 근거에도 같은 항목이 있다)
  const claims = (claimsByConv.get(c.id) || [])
    .filter((x) => !openIds.has(x.id) && x.type !== "TODO" && x.type !== "QUESTION")
    .sort((a, b) => (a.status === "SUPERSEDED") - (b.status === "SUPERSEDED")); // 바뀐 것은 뒤로
  const rels = relations.filter((r) => r.from.id === c.id || r.to.id === c.id).sort((a, b) => REL_ORDER[a.type] - REL_ORDER[b.type]);
  const claimLi = (x) => {
    const ev = (x.evidence || [])[0];
    const later = x.status === "SUPERSEDED";
    return h(
      "li",
      { class: later ? "superseded" : "" },
      h("p", { class: "stmt" }, later ? h("span", { class: "pill-old", text: "나중에 바뀜" }) : null, x.statement),
      ev ? h("blockquote", { text: `"${ev.quote}" (${ev.role})` }) : null,
    );
  };
  openSheet(
    h("p", { class: "kicker" }, h("i", { class: "dot", style: `background:hsl(${flowHue.get(c.flowId) ?? 232},80%,60%)` }), flow ? flow.title : "흐름에 묶이지 않은 대화"),
    h("h3", { text: c.title }),
    h("p", { class: "small", text: `${md(c.startedAt)} 대화 · 다른 대화와 관계 ${rels.length}개` }),
    claims.length ? h("div", { class: "doc" }, h("h4", { text: "이 대화에서 나온 결정·사실" }), h("ul", { class: "items" }, claims.map(claimLi))) : null,
    opens.length ? h("div", { class: "doc" }, h("h4", { text: "아직 안 풀린 것" }), h("ul", { class: "items" }, opens.map(claimLi))) : null,
    !claims.length && !opens.length ? h("p", { class: "small", text: "정리 문서에 인용된 결정은 없습니다. 아래 관계로 다른 대화와 이어집니다." }) : null,
    rels.length
      ? [
          h("h4", { text: "다른 대화와의 관계" }),
          h(
            "ul",
            { class: "rels" },
            rels.map((r) => {
              const other = r.from.id === c.id ? r.to : r.from;
              return h(
                "li",
                {},
                h(
                  "button",
                  {
                    type: "button",
                    class: "rel",
                    onclick: () => {
                      graph?.select(other.id);
                      convSheet(convById.get(other.id));
                    },
                  },
                  h("span", { class: "rel-type" }, h("i", { class: "dot", style: `background:${legendColor(r.type)}` }), relLabel(r, c)),
                  h("span", { class: "rel-title", text: convLabel(other) }),
                  // 판단 근거 글은 앞 대화를 A, 뒤 대화를 B로 쓴다. 같은 일 관계의 근거는 내부 메모에 가까워 뺀다
                  r.rationale && r.type !== "SAME_PROJECT"
                    ? h("span", { class: "rel-why", text: `${r.from.id === c.id ? "A=이 대화, B=상대 대화" : "A=상대 대화, B=이 대화"} · ${r.rationale}` })
                    : null,
                ),
              );
            }),
          ),
        ]
      : null,
    flow ? h("div", { class: "row" }, glassButton("흐름 정리 문서 보기", () => { graph?.select(flow.id); flowSheet(flow); }, { size: "small" })) : null,
  );
}

function meSheet() {
  const sum = archive.status?.summary || {};
  const rel = sum.relations || {};
  const first = convs.reduce((a, c) => (!a || c.startedAt < a ? c.startedAt : a), null);
  const stat = (n, label) => h("div", { class: "stat" }, h("b", { text: String(n ?? 0) }), h("span", { text: label }));
  const sorted = [...flows].sort((a, b) => (a.lastAt < b.lastAt ? 1 : -1));
  openSheet(
    h("p", { class: "kicker", text: "가상 인물의 데모 보관함" }),
    h("h3", { text: "나의 관심 지도" }),
    h("p", { text: `${md(first)}~${md(lastAll)}에 AI와 단톡방에서 나눈 대화 ${convs.length}개를 관심 흐름 ${flows.length}개로 묶었습니다. 색 원은 흐름, 작은 점은 대화, 점 사이 선은 대화끼리의 관계입니다.` }),
    h("div", { class: "stats" }, stat(convs.length, "대화"), stat(flows.length, "관심 흐름"), stat(rel.SUPERSEDES, "바뀐 결정"), stat(rel.CONTRADICTS, "어긋남")),
    h("h4", { text: "선 색" }),
    h("ul", { class: "legend-list" }, LEGEND_ALL.map((t) => h("li", {}, h("i", { class: "dot", style: `background:${legendColor(t)}` }), REL_STYLE[t].label))),
    h("p", { class: "small", text: "점 옆 노란 점은 아직 안 풀린 것이 있는 대화, 빨간 고리는 다른 대화와 어긋나는 대화입니다." }),
    h("h4", { text: "관심 흐름" }),
    h(
      "ul",
      { class: "rels" },
      sorted.map((f) =>
        h(
          "li",
          {},
          h(
            "button",
            { type: "button", class: "rel", onclick: () => { graph?.select(f.id); flowSheet(f); } },
            h("span", { class: "rel-type" }, h("i", { class: "dot", style: `background:hsl(${flowHue.get(f.id)},80%,60%)` }), `대화 ${f.conversationCount}개 · ${md(f.firstAt)}~${md(f.lastAt)}`),
            h("span", { class: "rel-title", text: f.title }),
          ),
        ),
      ),
    ),
  );
}

function renderMap() {
  if (mapMode === "list") {
    return [h("div", { class: "row map-switch" }, glassButton("지도로 보기", () => { mapMode = "graph"; show("map"); }, { size: "small" })), renderFlows()];
  }
  const legend = h(
    "div",
    { class: "legend", role: "group", "aria-label": "관계 종류 강조" },
    LEGEND.map((t) => {
      const b = h("button", { type: "button", "aria-pressed": String(hlType === t) }, h("i", { class: "dot", style: `background:${legendColor(t)}` }), REL_STYLE[t].label);
      b.addEventListener("click", () => {
        hlType = hlType === t ? null : t;
        graph?.highlight(hlType);
        for (const x of legend.querySelectorAll("button")) x.setAttribute("aria-pressed", "false");
        b.setAttribute("aria-pressed", String(hlType === t));
      });
      return b;
    }),
  );
  const pickNode = (kind, id) => { graph?.select(id); onGraphSelect(kind, id); };
  const a11y = h(
    "nav",
    { class: "sr-only", "aria-label": "지도 속 흐름과 대화" },
    h("button", { type: "button", onclick: () => pickNode("me", "me") }, "나의 관심 지도 요약"),
    h(
      "ul",
      {},
      [...flows].sort((a, b) => (a.firstAt < b.firstAt ? -1 : 1)).map((f) =>
        h(
          "li",
          {},
          h("button", { type: "button", onclick: () => pickNode("flow", f.id) }, `흐름: ${f.title}, 대화 ${f.conversationCount}개`),
          h("ul", {}, convs.filter((c) => c.flowId === f.id).map((c) => h("li", {}, h("button", { type: "button", onclick: () => pickNode("conv", c.id) }, `대화: ${convLabel(c)}`)))),
        ),
      ),
      convs.some((c) => !c.flowId)
        ? h("li", {}, "흐름에 묶이지 않은 대화", h("ul", {}, convs.filter((c) => !c.flowId).map((c) => h("li", {}, h("button", { type: "button", onclick: () => pickNode("conv", c.id) }, `대화: ${convLabel(c)}`)))))
        : null,
    ),
  );
  return [
    ensureGraph(),
    a11y,
    h("div", { class: "map-top" }, glassButton("목록으로 보기", () => { mapMode = "list"; show("map"); }, { size: "small" })),
    h("p", { class: `map-hint${hinted ? " gone" : ""}`, text: "흐름과 대화 점을 눌러 보세요 · 끌어서 옮길 수 있습니다" }),
    legend,
  ];
}

// ───────── 탭: 흐름 (목록) ─────────

function renderFlows() {
  const sum = archive.status?.summary || {};
  const rel = sum.relations || {};
  const stat = (n, label) => h("div", { class: "stat" }, h("b", { text: String(n ?? 0) }), h("span", { text: label }));
  const sorted = [...flows].sort((a, b) => (a.lastAt < b.lastAt ? 1 : -1));
  const unlinked = Number(archive.map.unlinkedConversations) || convs.filter((c) => !c.flowId).length;
  return [
    h("p", { class: "lead", text: "AI와 나눈 대화와 단톡방을 관심 흐름으로 묶었습니다. 흐름을 누르면 지금 유효한 결정, 바뀐 이력, 아직 안 풀린 것을 원문 근거와 함께 봅니다." }),
    h("div", { class: "stats" }, stat(archive.status?.conversations?.total, "대화"), stat(sum.flows, "관심 흐름"), stat(rel.SUPERSEDES, "바뀐 결정"), stat(rel.CONTRADICTS, "어긋남")),
    sorted.map((f) => {
      const c = { changed: changedByFlow.get(f.id) || 0, conflicts: conflictCount(pageOfFlow.get(f.id)) };
      const open = openInFlow(f.id).length;
      return h(
        "article",
        { class: "card flow-card" },
        h("h2", {}, h("button", { class: "card-link", type: "button", onclick: () => flowSheet(f), text: f.title })),
        h("p", { class: "meta", text: `대화 ${f.conversationCount}개 · ${md(f.firstAt)}~${md(f.lastAt)}` }),
        h("p", { class: "clamp", text: f.summary }),
        h(
          "div",
          { class: "chips" },
          c.changed ? h("span", { class: "chip", text: `바뀐 결정 ${c.changed}` }) : null,
          c.conflicts ? h("span", { class: "chip warn", text: `어긋남 ${c.conflicts}` }) : null,
          open ? h("span", { class: "chip", text: `안 풀린 것 ${open}` }) : null,
        ),
      );
    }),
    unlinked ? h("p", { class: "note", text: `어느 흐름에도 묶이지 않은 대화 ${unlinked}개는 흐름 목록에서 뺐습니다.` }) : null,
  ];
}

// ───────── 탭: 멈춘 것 ─────────

function renderDormant() {
  const rows = openItems.map((o) => {
    const flow = flowById.get(flowOfConv.get(o.conversation?.id)) || null;
    const at = o.conversation?.startedAt;
    const ref = flow?.lastAt || lastAll;
    const gap = at && ref ? kstDay(ref) - kstDay(at) : 0;
    return { o, flow, at, gap };
  });
  const stalled = rows.filter((r) => r.gap >= 7).sort((a, b) => (a.at < b.at ? -1 : 1));
  const recent = rows.filter((r) => r.gap < 7).sort((a, b) => (a.at < b.at ? 1 : -1));
  const kind = (t) => (t === "TODO" ? "할 일" : t === "QUESTION" ? "안 정한 것" : "남은 것");
  const item = (r, withGap) => {
    const ev = (r.o.evidence || [])[0];
    return h(
      "li",
      {},
      h("p", { class: "stmt" }, h("span", { class: `badge${r.o.type === "TODO" ? "" : " quiet"}`, text: kind(r.o.type) }), r.o.statement),
      h("p", { class: "small", text: `${md(r.at)} · ${r.flow ? r.flow.title : "흐름 밖 대화"} · ${r.o.conversation?.title || ""}` }),
      ev ? h("blockquote", { text: `"${ev.quote}" (${ev.role})` }) : null,
      withGap
        ? h("p", { class: "gap", text: r.flow ? `이 흐름은 ${md(r.flow.lastAt)}까지 ${r.gap}일 더 이어졌는데, 이 일은 아직 남아 있습니다.` : `보관함은 그 뒤 ${r.gap}일 더 이어졌지만, 이 이야기로 이어진 대화는 없습니다.` })
        : null,
    );
  };
  return [
    h("p", { class: "lead", text: "아직 안 풀린 질문과 할 일 가운데, 그 뒤에도 대화는 이어졌는데 남아 있는 것을 오래된 순으로 모았습니다. 기록에 해결 표시가 없다는 뜻이고, 실제로는 해 두었을 수도 있습니다." }),
    h("div", { class: "card" }, h("h2", { text: `멈춘 것 ${stalled.length}개` }), stalled.length ? h("ul", { class: "items" }, stalled.map((r) => item(r, true))) : h("p", { class: "small", text: "멈춘 것이 없습니다." })),
    recent.length ? h("p", { class: "section-title", text: `최근 대화에서 나온 것 ${recent.length}개 (진행 중)` }) : null,
    recent.length ? h("div", { class: "card" }, h("ul", { class: "items" }, recent.map((r) => item(r, false)))) : null,
  ];
}

// ───────── 탭: 단톡방 ─────────

let chatId = samples[0]?.id;

function decisionItem(d) {
  const changed = d.history && d.history.length > 0;
  const prev = changed ? d.history[d.history.length - 1] : null;
  const ev = (d.current.evidence || [])[0];
  return h(
    "li",
    {},
    h("p", { class: "stmt" }, changed ? h("span", { class: "badge", text: "바뀜" }) : null, d.current.statement),
    h("p", { class: "small", text: `${md(d.current.conversation.startedAt)}${ev ? ` · ${ev.role}: "${ev.quote}"` : ""}` }),
    prev ? h("p", { class: "prev" }, "이전 ", h("s", { text: prev.statement }), ` (${md(prev.conversation.startedAt)})`, d.history.length > 1 ? ` · 그 전에도 ${d.history.length - 1}번 바뀜` : "") : null,
  );
}
function claimItem(c) {
  const ev = (c.evidence || [])[0];
  return h("li", {}, h("p", { class: "stmt", text: c.statement }), h("p", { class: "small", text: `${md(c.conversation.startedAt)}${ev ? ` · ${ev.role}: "${ev.quote}"` : ""}` }));
}

function renderChats() {
  const set = samples.find((s) => s.id === chatId) || samples[0];
  if (!set) return [h("p", { class: "empty", text: "예시 단톡방 결과가 없습니다." })];
  const r = set.result || {};
  const decisions = [...(r.decisions || [])].sort((a, b) => (b.history?.length ? 1 : 0) - (a.history?.length ? 1 : 0));
  const questions = (r.open || []).filter((c) => c.type === "QUESTION");
  const todos = (r.open || []).filter((c) => c.type === "TODO");
  const seg = h("glass-segmented", { value: set.id, "aria-label": "예시 단톡방 고르기" }, samples.map((s) => h("glass-segment", { value: s.id }, s.id === "club-trip" ? "동아리 출사" : s.id === "team-chat" ? "팀플" : s.title)));
  seg.addEventListener("change", (e) => {
    const v = e.detail?.value ?? seg.getAttribute("value");
    if (v && v !== chatId) {
      chatId = v;
      show("chats", { keepScroll: true, focusSel: `glass-segment[value="${CSS.escape(v)}"]` });
    }
  });
  const copyBtn = r.notice ? glassButton("공지 복사", (b) => copyText(r.notice, b, "공지 복사"), { variant: "prominent", size: "small" }) : null;
  return [
    h("div", { class: "seg" }, seg),
    h("p", { class: "lead", text: `${set.title}. ${set.subtitle || ""}` }),
    h("div", { class: "card" }, h("h2", { text: "지금 기준으로 정해진 것" }), h("p", { class: "meta", text: `결정 ${decisions.length}개 · 바뀐 것 ${decisions.filter((d) => d.history?.length).length}개` }), h("ul", { class: "items" }, decisions.map(decisionItem))),
    questions.length ? h("div", { class: "card" }, h("h2", { text: "아직 안 정한 것" }), h("ul", { class: "items" }, questions.map(claimItem))) : null,
    todos.length ? h("div", { class: "card" }, h("h2", { text: "맡은 일" }), h("ul", { class: "items" }, todos.map(claimItem))) : null,
    (r.conflicts || []).length
      ? h("div", { class: "card" }, h("h2", { text: "서로 어긋나는 것" }), h("ul", { class: "items" }, r.conflicts.map((c) => h("li", {}, h("p", { class: "stmt", text: `"${c.a.statement}" ↔ "${c.b.statement}"` }), h("p", { class: "small", text: c.explanation })))))
      : null,
    h("div", { class: "card" }, h("h2", { text: "단톡방 공지 초안" }), r.notice ? h("pre", { class: "notice", text: r.notice }) : h("p", { class: "small", text: "공지로 정리할 결정이 아직 없습니다." }), copyBtn ? h("div", { class: "row" }, copyBtn) : null),
    (r.notes || []).length ? h("p", { class: "note", text: r.notes.join(" ") }) : null,
  ];
}

// ───────── 탭: 물어보기 ─────────

let askId = ANSWERS?.items?.[0]?.id;

// 에이전트 답(마크다운 일부)을 텍스트 노드로만 그린다: 소제목, 글머리표, 인용, 굵게
function inline(text) {
  return text.split(/(\*\*[^*]+\*\*)/).filter(Boolean).map((p) => (/^\*\*[^*]+\*\*$/.test(p) ? h("strong", { text: p.slice(2, -2) }) : p));
}
function renderAnswer(text) {
  const box = h("div", { class: "answer" });
  let ul = null;
  for (const raw of String(text || "").split("\n")) {
    const t = raw.trimEnd();
    let m;
    if (!t.trim() || /^-{3,}$/.test(t.trim())) {
      ul = null;
      continue;
    }
    if ((m = /^#{1,6}\s+(.*)$/.exec(t))) {
      ul = null;
      box.append(h("h5", {}, inline(m[1])));
    } else if ((m = /^\s+[-*]\s+(.*)$/.exec(t)) && ul && ul.lastChild) ul.lastChild.append(h("ul", {}, h("li", {}, inline(m[1]))));
    else if ((m = /^[-*]\s+(.*)$/.exec(t)) || (m = /^\d+\.\s+(.*)$/.exec(t))) {
      if (!ul) {
        ul = h("ul");
        box.append(ul);
      }
      ul.append(h("li", {}, inline(m[1])));
    } else if ((m = /^\s*>\s?(.*)$/.exec(t))) {
      const bq = h("blockquote", {}, inline(m[1]));
      if (ul && ul.lastChild) ul.lastChild.append(bq);
      else box.append(bq);
    } else {
      ul = null;
      box.append(h("p", {}, inline(t)));
    }
  }
  return box;
}

function renderAsk() {
  const items = ANSWERS?.items || [];
  if (!items.length) return [h("p", { class: "empty", text: "기록된 에이전트 답이 없습니다." })];
  const cur = items.find((x) => x.id === askId) || items[0];
  const where = ANSWERS.where || "로컬 실행";
  return [
    h("p", { class: "lead", text: `${ANSWERS.ranOn || ""} ${where === "운영 엔드포인트" ? "운영 엔드포인트에서" : "로컬에서"} 돌린 에이전트의 실제 답입니다. 같은 문장을 심사 엔드포인트에 보내 볼 수 있습니다 (문장은 실행마다 조금 다를 수 있습니다).` }),
    h(
      "div",
      { class: "qs" },
      items.map((x) =>
        glassButton(x.question.length > 34 ? `${x.question.slice(0, 33)}…` : x.question, () => {
          askId = x.id;
          show("ask", { keepScroll: true, focusAnswer: true });
        }, { variant: x.id === cur.id ? "prominent" : "glass", size: "small", "aria-pressed": String(x.id === cur.id) }),
      ),
    ),
    h(
      "div",
      { class: "card", id: "answer-card", tabindex: "-1" },
      h("p", { class: "ask-q", text: cur.question }),
      h("p", { class: "meta", text: `에이전트 실제 답 · ${ANSWERS.ranOn || ""} ${where}${cur.seconds ? ` · ${cur.seconds}초` : ""}` }),
      renderAnswer(cur.answer),
      h("div", { class: "row" }, glassButton("질문 복사", (b) => copyText(cur.fullInput || cur.question, b, "질문 복사"), { size: "small" })),
    ),
  ];
}

// ───────── 화면 전환 ─────────

const TABS = {
  map: { title: "관심 지도", render: renderMap },
  flows: { title: "관심 흐름", render: renderFlows },
  dormant: { title: "멈춘 것", render: renderDormant },
  chats: { title: "단톡방", render: renderChats },
  ask: { title: "물어보기", render: renderAsk },
};
const view = document.getElementById("view");
const shell = document.querySelector(".shell");
const title = document.getElementById("title");

function footer() {
  return h(
    "div",
    { class: "foot" },
    h("p", { text: `Afterchat 에이전트로 만들 수 있는 서비스의 예시 화면입니다. 결과는 공모전 MCP 서버가 가상 인물의 대화를 실제로 분석한 것입니다 (${madeOn} ${isLocal ? "로컬 실행" : "배포 서버"}). 심사는 빌더 운영 엔드포인트로 합니다.` }),
    archive?.meta?.source && archive.meta.source !== "real" ? h("p", { class: "warn-note", text: "주의: 이 데이터는 개발용 가짜 분석 결과입니다." }) : null,
    h("p", {}, h("a", { href: "../", text: "결과 웹 화면" }), " · ", h("a", { href: "https://github.com/Qkdgodchl/afterchat", text: "GitHub" }), " · 팀 동백"),
  );
}

function show(tab, opts = {}) {
  const t = TABS[tab] || TABS.map;
  const y = shell.scrollTop;
  const onGraph = tab === "map" && mapMode === "graph";
  if (!onGraph) graph?.stop();
  document.body.classList.toggle("on-map", onGraph);
  // 지도에서는 시트를 반만 띄우고 그래프를 계속 만질 수 있게, 다른 탭에서는 예전처럼 크게 띄우고 포커스를 가둔다
  sheet.toggleAttribute("modal", !onGraph);
  sheet.setAttribute("detents", onGraph ? "medium large" : "large");
  title.textContent = tab === "map" && mapMode === "list" ? TABS.flows.title : t.title;
  document.title = `${title.textContent} · Afterchat`;
  view.replaceChildren(...[t.render(), onGraph ? null : footer()].flat(4).filter(Boolean));
  if (onGraph) mountGraph();
  if (opts.keepScroll) shell.scrollTop = y;
  else shell.scrollTop = 0;
  if (opts.focusAnswer) {
    const card = document.getElementById("answer-card");
    card?.focus({ preventScroll: true });
    card?.scrollIntoView({ block: "start", behavior: "smooth" });
  }
  if (opts.focusSel) view.querySelector(opts.focusSel)?.focus();
}

function boot() {
  const sub = document.getElementById("sub");
  if (!archive) {
    view.replaceChildren(h("p", { class: "empty", text: "아직 결과 데이터가 없습니다." }));
    return;
  }
  sub.textContent = `가상 인물의 AI 대화·단톡방 ${archive.status?.conversations?.total ?? convs.length}개 · ${madeOn} 분석`;
  const tabs = document.getElementById("tabs");
  tabs.addEventListener("change", (e) => show(e.detail?.value ?? tabs.getAttribute("value")));
  const start = new URLSearchParams(location.search).get("tab");
  // 예전 주소(?tab=flows)는 지도 탭의 목록 보기로
  if (start === "flows") mapMode = "list";
  const first = start && TABS[start] ? (start === "flows" ? "map" : start) : "map";
  tabs.setAttribute("value", first);
  show(first);
  if ("serviceWorker" in navigator && location.protocol !== "file:") navigator.serviceWorker.register("sw.js").catch(() => {});
}

boot();
