// Afterchat 결과 화면. data/afterchat.js(서버의 실제 결과, meta.from에 어디서 만들었는지)를 읽어 그린다.
// 데이터의 문자열은 모두 textContent로만 넣는다 (innerHTML을 쓰지 않는다). 외부로 요청을 보내지 않는다.
"use strict";

(function () {
  const RELATION_KO = {
    SUPERSEDES: "결정 변경",
    CONTRADICTS: "모순",
    RESOLVES: "해결",
    REFINES: "구체화",
    CONTINUES: "이어감",
    SAME_PROJECT: "같은 일",
  };
  const SVG = "http://www.w3.org/2000/svg";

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

  function s(tag, attrs, ...children) {
    const el = document.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(attrs || {})) if (v !== undefined && v !== null) el.setAttribute(k, String(v));
    for (const c of children) el.append(c);
    return el;
  }

  const kst = (iso, opts) => (iso ? new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", ...opts }).formatToParts(new Date(iso)) : []);
  function md(iso) {
    const p = kst(iso, { month: "numeric", day: "numeric" });
    const m = p.find((x) => x.type === "month");
    const d = p.find((x) => x.type === "day");
    return m && d ? `${m.value}/${d.value}` : "";
  }
  function dayLabel(iso) {
    const p = kst(iso, { year: "numeric", month: "long", day: "numeric", weekday: "short" });
    return p.map((x) => x.value).join("");
  }
  function clock(iso) {
    const p = kst(iso, { hour: "numeric", minute: "2-digit", hour12: true });
    return p.map((x) => x.value).join("");
  }

  // ───────── 원문 찾아가기 ─────────

  function msgId(convId, seq) {
    return `m-${convId}-${seq}`;
  }

  function jumpTo(convId, seq) {
    const el = document.getElementById(msgId(convId, seq));
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    el.classList.add("hit");
    el.setAttribute("tabindex", "-1");
    el.focus({ preventScroll: true });
    setTimeout(() => el.classList.remove("hit"), 2200);
  }

  function evButton(ev, label) {
    if (!ev) return null;
    return h("button", { class: "ev", type: "button", onclick: () => jumpTo(ev.conversationId, ev.messageSeq), title: `"${ev.quote}"`, "aria-label": `원문 보기: ${ev.quote}` }, label || "원문 보기");
  }

  // ───────── 흐름 그림 ─────────

  function timeline(conversations, relations) {
    const convs = [...conversations].sort((a, b) => String(a.startedAt).localeCompare(String(b.startedAt)) || a.id.localeCompare(b.id));
    if (convs.length === 0) return h("p", { class: "none", text: "그릴 대화가 없습니다." });
    const W = 640;
    const pad = 28;
    const base = 132;
    const step = convs.length > 1 ? (W - pad * 2) / (convs.length - 1) : 0;
    const x = new Map(convs.map((c, i) => [c.id, convs.length > 1 ? pad + step * i : W / 2]));
    const svg = s("svg", { class: "timeline", viewBox: `0 0 ${W} 168`, role: "img", "aria-label": "대화 사이 관계를 시간순으로 그린 그림" });
    svg.append(s("line", { class: "base", x1: pad - 10, x2: W - pad + 10, y1: base, y2: base }));
    // 같은 일·이어감 관계를 먼저 깔고, 의미 있는 관계를 위에, 결정 변경을 맨 위에 그린다
    const order = (r) => ({ SAME_PROJECT: 0, CONTINUES: 1, SUPERSEDES: 3 })[r.type] ?? 2;
    const pos = new Map(convs.map((c, i) => [c.id, i]));
    for (const r of [...relations].sort((a, b) => order(a) - order(b))) {
      const x1 = x.get(r.from.id);
      const x2 = x.get(r.to.id);
      if (x1 === undefined || x2 === undefined || x1 === x2) continue;
      // "같은 일" 관계는 이웃한 대화끼리만 그린다 (모두 그리면 의미 있는 선이 묻힌다. 개수는 범례에 남는다)
      if (r.type === "SAME_PROJECT" && Math.abs(pos.get(r.from.id) - pos.get(r.to.id)) > 1) continue;
      const hgt = Math.min(110, 18 + Math.abs(x2 - x1) * 0.45);
      const path = s("path", { class: `arc ${r.type}`, d: `M ${x1} ${base} C ${x1} ${base - hgt}, ${x2} ${base - hgt}, ${x2} ${base}` });
      const t = s("title");
      t.textContent = `${RELATION_KO[r.type] || r.type}: ${md(r.from.startedAt)} → ${md(r.to.startedAt)}${r.rationale ? ` · ${r.rationale}` : ""}`;
      path.append(t);
      svg.append(path);
    }
    convs.forEach((c, i) => {
      const cx = x.get(c.id);
      const dot = s("circle", { class: "dot", cx, cy: base, r: 4.5 });
      const t = s("title");
      t.textContent = `${c.title || c.id}`;
      dot.append(t);
      svg.append(dot);
      if (convs.length <= 14 || i % Math.ceil(convs.length / 14) === 0) {
        const lbl = s("text", { class: "lbl", x: cx, y: base + 22, "text-anchor": "middle" });
        lbl.textContent = md(c.startedAt);
        svg.append(lbl);
      }
    });
    const types = [...new Set(relations.map((r) => r.type))].sort((a, b) => Object.keys(RELATION_KO).indexOf(a) - Object.keys(RELATION_KO).indexOf(b));
    const legend = h("ul", { class: "legend" }, types.map((t) => h("li", { class: t }, h("i"), `${RELATION_KO[t] || t} ${relations.filter((r) => r.type === t).length}`)));
    return h("div", {}, svg, legend);
  }

  // ───────── 예시 단톡방 ─────────

  function chatColumn(set) {
    const col = h("div", { class: "col chat" }, h("h2", { text: "원문" }));
    col.append(h("p", { class: "sub" }, "가상 인물의 가상 대화 · ", h("a", { href: set.viewUrl, rel: "noopener" }, "원문 파일 보기")));
    const cited = new Set();
    const r = set.result;
    const add = (ev) => ev && cited.add(msgId(ev.conversationId, ev.messageSeq));
    for (const d of r.decisions || []) [d.current, ...d.history].forEach((c) => (c.evidence || []).forEach(add));
    for (const c of r.open || []) (c.evidence || []).forEach(add);
    for (const rel of r.relations || []) (rel.evidence || []).forEach(add);
    for (const conv of set.conversations) {
      col.append(h("p", { class: "day", text: conv.startedAt ? dayLabel(conv.startedAt) : conv.title || conv.id }));
      for (const m of conv.messages) {
        const id = msgId(conv.id, m.seq);
        col.append(
          h(
            "div",
            { class: `msg${cited.has(id) ? " cited" : ""}`, id },
            h("span", { class: "who", text: m.speaker }),
            m.sentAt ? h("span", { class: "time", text: clock(m.sentAt) }) : null,
            h("p", { class: "text", text: m.content }),
          ),
        );
      }
    }
    return col;
  }

  function decisionItem(d) {
    const changed = d.history && d.history.length > 0;
    const prev = changed ? d.history[d.history.length - 1] : null;
    const ev = (d.current.evidence || [])[0];
    return h(
      "li",
      {},
      h("p", { class: "stmt" }, changed ? h("span", { class: "tag", text: "바뀜" }) : null, d.current.statement),
      h("p", { class: "sub" }, `${md(d.current.conversation.startedAt)} · `, evButton(ev)),
      prev
        ? h(
            "p",
            { class: "prev" },
            "이전 ",
            h("s", { text: prev.statement }),
            ` (${md(prev.conversation.startedAt)}) `,
            evButton((prev.evidence || [])[0], "원문"),
            d.history.length > 1 ? ` · 그 전에도 ${d.history.length - 1}번 바뀜` : "",
          )
        : null,
    );
  }

  function claimItem(c) {
    return h("li", {}, h("p", { class: "stmt", text: c.statement }), h("p", { class: "sub" }, `${md(c.conversation.startedAt)} · `, evButton((c.evidence || [])[0])));
  }

  function list(items, render, emptyText) {
    if (!items || items.length === 0) return h("p", { class: "none", text: emptyText });
    return h("ul", { class: "items" }, items.map(render));
  }

  function noticeBlock(text) {
    if (!text) return h("p", { class: "none", text: "공지로 정리할 결정이 아직 없습니다." });
    const pre = h("pre", { class: "notice", text });
    const btn = h("button", {
      class: "copy",
      type: "button",
      "aria-live": "polite",
      onclick: async () => {
        try {
          await navigator.clipboard.writeText(text);
          btn.textContent = "복사했습니다";
        } catch {
          const range = document.createRange();
          range.selectNodeContents(pre);
          const sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(range);
          btn.textContent = "선택했습니다. 복사해 주세요";
        }
        setTimeout(() => (btn.textContent = "공지 복사"), 2000);
      },
    }, "공지 복사");
    return h("div", {}, pre, btn);
  }

  function renderSample(set) {
    const r = set.result;
    const decisions = r.decisions || [];
    const changed = decisions.filter((d) => d.history && d.history.length);
    const questions = (r.open || []).filter((c) => c.type === "QUESTION");
    const todos = (r.open || []).filter((c) => c.type === "TODO");
    const right = h(
      "div",
      { class: "col result" },
      h("h2", { text: `지금 기준 · 결정 ${decisions.length}개 중 바뀐 것 ${changed.length}개` }),
      list(decisions, decisionItem, "정해진 결정이 없습니다."),
      h("h2", { text: "아직 안 정한 것" }),
      list(questions, claimItem, "남은 질문이 없습니다."),
      todos.length ? h("h2", { text: "맡은 일" }) : null,
      todos.length ? list(todos, claimItem, "") : null,
      (r.conflicts || []).length ? h("h2", { text: "확인이 필요한 것 (서로 어긋남)" }) : null,
      (r.conflicts || []).length
        ? list(r.conflicts, (c) => h("li", {}, h("p", { class: "stmt" }, `"${c.a.statement}" ↔ "${c.b.statement}"`), h("p", { class: "sub", text: c.explanation })), "")
        : null,
      h("h2", { text: `흐름 · 대화 ${set.conversations.length}개, 관계 ${(r.relations || []).length}개` }),
      timeline(r.conversations || [], r.relations || []),
      h("h2", { text: "단톡방 공지 초안" }),
      noticeBlock(r.notice),
      (r.notes || []).length ? h("p", { class: "sub", text: r.notes.join(" ") }) : null,
    );
    return h("div", {}, h("div", { class: "intro" }, h("h1", { text: set.title }), h("p", { text: set.subtitle })), h("div", { class: "grid" }, chatColumn(set), right));
  }

  // ───────── 데모 보관함 ─────────

  function renderPage(page) {
    const box = h("div", { class: "page" });
    const cites = new Map((page.citations || []).map((c) => [c.anchor, c.claim]));
    let ul = null;
    // 본문 한 줄: [n]은 근거 버튼으로 바꾸고, 펼친 인용은 그 줄 끝에 모아 둔다 (문장 중간이 끊기지 않게).
    const line = (tag, text) => {
      const el = h(tag);
      const quotes = h("span", { class: "quotes" });
      for (const part of text.split(/(\[\d+\])/)) {
        if (/^\[\d+\]$/.test(part) && cites.has(part)) {
          const claim = cites.get(part);
          const ev = (claim.evidence || [])[0];
          const q = h("span", { class: "quote", hidden: true }, ev ? `${part} "${ev.quote}" (${ev.role}, ${md(claim.conversation.startedAt)}, ${claim.conversation.title || ""})` : `${part} ${claim.statement}`);
          const btn = h("button", { class: "cite", type: "button", "aria-expanded": "false", title: "근거 보기" }, part);
          btn.addEventListener("click", () => {
            q.hidden = !q.hidden;
            btn.setAttribute("aria-expanded", String(!q.hidden));
          });
          el.append(btn);
          quotes.append(q);
        } else if (part) el.append(part);
      }
      if (quotes.childNodes.length) el.append(quotes);
      return el;
    };
    for (const raw of String(page.content || "").split("\n")) {
      const text = raw.trimEnd();
      if (!text.trim()) {
        ul = null;
        continue;
      }
      let m;
      if ((m = /^# (.*)$/.exec(text))) box.append(h("h3", {}, m[1]));
      else if ((m = /^## (.*)$/.exec(text))) box.append(h("h4", {}, m[1]));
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

  function renderArchive(set) {
    const flows = set.map.flows || [];
    const st = set.status && set.status.summary;
    const stats = st
      ? `대화 ${set.status.conversations ? set.status.conversations.total : (set.map.conversations || []).length}개 · 흐름 ${st.flows}개 · 관계 ${Object.values(st.relations || {}).reduce((a, b) => a + b, 0)}개 · 열린 질문 ${st.openQuestions}개`
      : "";
    const pageBox = h("div", { class: "col" });
    const buttons = [];
    const show = (i) => {
      buttons.forEach((b, j) => b.setAttribute("aria-pressed", String(i === j)));
      const f = flows[i];
      const page = (set.pages || []).find((p) => p.flowId === f.id) || (set.pages || [])[i];
      const ids = new Set((set.map.conversations || []).filter((c) => c.flowId === f.id).map((c) => c.id));
      const convs = (set.map.conversations || []).filter((c) => ids.has(c.id));
      const rels = (set.map.relations || []).filter((r) => ids.has(r.from.id) && ids.has(r.to.id));
      pageBox.replaceChildren(
        h("h2", { text: `흐름 · 대화 ${convs.length}개, 관계 ${rels.length}개` }),
        timeline(convs, rels),
        h("h2", { text: "정리 문서 (근거 번호를 누르면 원문 인용)" }),
        page ? renderPage(page) : h("p", { class: "none", text: "정리 문서가 없습니다." }),
      );
    };
    const flowList = h(
      "ul",
      { class: "flows" },
      flows.map((f, i) => {
        const b = h("button", { type: "button", "aria-pressed": "false", onclick: () => show(i) }, h("span", { class: "t", text: f.title }), h("span", { class: "s", text: `대화 ${f.conversationCount}개 · ${md(f.firstAt)}~${md(f.lastAt)}` }), f.summary ? h("span", { class: "s", text: f.summary }) : null);
        buttons.push(b);
        return h("li", {}, b);
      }),
    );
    const left = h("div", { class: "col" }, h("h2", { text: "흐름(일)" }), h("p", { class: "stats", text: stats }), flowList);
    const view = h("div", {}, h("div", { class: "intro" }, h("h1", { text: set.title }), h("p", { text: `${set.subtitle} · 엔드포인트에서 "동기 송년회 회비 얼마로 정했지?"처럼 물을 수 있습니다` })), h("div", { class: "grid" }, left, pageBox));
    if (flows.length) show(0);
    else pageBox.append(h("p", { class: "none", text: "흐름이 없습니다." }));
    return view;
  }

  // ───────── 시작 ─────────

  function start(data) {
    const meta = document.getElementById("meta");
    const banner = document.getElementById("banner");
    const view = document.getElementById("view");
    const nav = document.getElementById("sets");
    if (!data || !Array.isArray(data.sets)) {
      view.replaceChildren(h("p", { class: "empty", text: "아직 결과 데이터를 넣지 않았습니다. 배포한 서버로 `npm run export:web -- --url=…`을 돌려 web/data/afterchat.js를 만든 뒤 다시 열어 주세요." }));
      return;
    }
    const when = kst(data.meta.generatedAt, { year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }).map((x) => x.value).join("");
    const local = /localhost|127\.0\.0\.1/.test(data.meta.from || "");
    meta.textContent = data.meta.source === "real" ? `${local ? "로컬에서 띄운" : "배포된"} Afterchat 서버(${data.meta.serverVersion})의 결과 (데모와 예시 단톡방은 Claude로 미리 분석) · ${when} 기준` : `개발용 데이터 · ${when}`;
    if (data.meta.source !== "real") {
      banner.hidden = false;
      banner.textContent = "개발용 예시 데이터입니다 (규칙 기반 가짜 LLM). 실제 분석 결과가 아닙니다.";
    }
    const buttons = data.sets.map((set, i) =>
      h("button", { type: "button", "aria-pressed": "false", onclick: () => select(i) }, set.title),
    );
    nav.replaceChildren(...buttons);
    function select(i) {
      buttons.forEach((b, j) => b.setAttribute("aria-pressed", String(i === j)));
      const set = data.sets[i];
      view.replaceChildren(set.kind === "archive" ? renderArchive(set) : renderSample(set));
      if (history.replaceState) history.replaceState(null, "", `#${set.id}`);
    }
    const wanted = data.sets.findIndex((x) => `#${x.id}` === location.hash);
    select(wanted >= 0 ? wanted : 0);
  }

  function boot() {
    if (window.AFTERCHAT) return start(window.AFTERCHAT);
    // 실제 데이터가 없을 때만, 주소에 ?dev 가 있으면 개발용 데이터를 읽는다.
    if (/[?&]dev\b/.test(location.search)) {
      const sc = document.createElement("script");
      sc.src = "data/afterchat.dev.js";
      sc.onload = () => start(window.AFTERCHAT);
      sc.onerror = () => start(null);
      document.head.append(sc);
      return;
    }
    start(null);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
