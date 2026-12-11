// Afterchat 관심 지도. '나'를 가운데 두고 관심 흐름과 대화를 잇는 움직이는 그래프.
// 캔버스 2D와 작은 물리 계산만 쓴다 (외부 라이브러리 없음). 데이터를 밖으로 보내지 않는다.
//
//   나 (꿀렁이는 블롭) ── 관심 흐름 (색 구슬) ── 대화 (작은 점) ── 대화끼리 관계선
//
// 처음 열면 '나'가 뜨고, 흐름이 터져 나오고, 대화가 돋아나고, 관계선이 그려진다.
// 노드를 누르면 onSelect로 알리고 그 흐름을 펼쳐 확대한다. 끌면 스프링으로 출렁인다.

const TAU = Math.PI * 2;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const ease = (x) => 1 - (1 - clamp(x, 0, 1)) ** 3;
const pop = (x) => {
  x = clamp(x, 0, 1);
  const c = 1.15; // 살짝만 넘쳤다 돌아온다
  return 1 + (c + 1) * (x - 1) ** 3 + c * (x - 1) ** 2;
};
function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967296;
}

/** 관계 종류별 모양. rgb가 null이면 흐름 색을 쓴다. speed가 있으면 선을 따라 빛이 흐른다 (예전 → 나중). */
export const REL_STYLE = {
  CONTINUES: { label: "이어짐", rgb: null, a: 0.32, w: 0.9, speed: 0.12 },
  SUPERSEDES: { label: "결정이 바뀜", rgb: [214, 140, 40], a: 0.7, w: 1.3, speed: 0.14 },
  CONTRADICTS: { label: "어긋남", rgb: [206, 64, 92], a: 0.7, w: 1.3, dash: true },
  RESOLVES: { label: "해결", rgb: [44, 150, 110], a: 0.62, w: 1.2, speed: 0.12 },
  REFINES: { label: "구체화", rgb: null, a: 0.32, w: 0.9, speed: 0.12 },
  SAME_PROJECT: { label: "같은 일", rgb: [120, 116, 108], a: 0.1, w: 0.7 },
};

/**
 * @param {HTMLElement} host 그래프를 넣을 상자 (크기를 따른다)
 * @param {{label:string, me:{label:string}, flows:{id,label,count,hue}[], convs:{id,label,flowId,open,claims,conflict}[], relations:{from,to,type}[]}} model
 * @param {{onSelect?:(kind:string|null, id:string|null)=>void, onInteract?:()=>void, reducedMotion?:boolean, skipIntro?:boolean}} opts
 */
export function createGraph(host, model, opts = {}) {
  const reduce = !!opts.reducedMotion;
  const canvas = document.createElement("canvas");
  canvas.className = "graph-canvas";
  canvas.setAttribute("role", "img");
  canvas.setAttribute("aria-label", model.label);
  host.append(canvas);
  const ctx = canvas.getContext("2d");
  let W = 1, H = 1, DPR = 1, S = 1;

  // ───── 노드와 선 ─────
  const nodes = [];
  const links = [];
  const byId = new Map();
  const node = (n) => {
    const o = { x: 0, y: 0, vx: 0, vy: 0, jelly: 0, seed: hash(n.id), mass: 1, ...n };
    nodes.push(o);
    byId.set(o.id, o);
    return o;
  };
  const me = node({ id: "me", kind: "me", label: model.me.label, born: 0, mass: 7 });
  const nf = Math.max(1, model.flows.length);
  model.flows.forEach((f, i) => {
    const angle = -Math.PI / 2 + (i * TAU) / nf;
    const n = node({ id: f.id, kind: "flow", label: f.label, count: f.count, hue: f.hue, born: 280 + i * 150, mass: 2.6, angle });
    links.push({ a: me, b: n, kind: "stem" });
  });
  const groups = new Map();
  for (const c of model.convs) {
    const parent = (c.flowId && byId.get(c.flowId)) || me;
    const list = groups.get(parent.id) || [];
    groups.set(parent.id, list);
    const loose = parent === me;
    const n = node({
      id: c.id, kind: "conv", label: c.label, parent, loose,
      hue: loose ? 232 : parent.hue, sat: loose ? 22 : 88,
      born: (loose ? 2300 : parent.born + 480) + list.length * 75,
      open: c.open || 0, claims: c.claims || 0, conflict: !!c.conflict,
    });
    list.push(n);
    links.push({ a: parent, b: n, kind: "branch" });
  }
  for (const r of model.relations) {
    const a = byId.get(r.from), b = byId.get(r.to);
    if (a && b && REL_STYLE[r.type]) links.push({ a, b, kind: "rel", type: r.type });
  }
  for (const l of links) {
    l.seed = hash(l.a.id + l.b.id);
    l.born = Math.max(l.a.born, l.b.born) + (l.kind === "rel" ? 650 : 0);
  }
  const radius = (n) => (n.kind === "me" ? 25 : n.kind === "flow" ? 11 + 2.3 * Math.sqrt(n.count || 1) : 3.6 + Math.min(2.6, (n.claims || 0) * 0.4)) * S;

  // 처음 자리: 흐름은 고리 위 방향으로, 대화는 흐름 둘레에
  for (const n of nodes) {
    if (n.kind === "flow") { n.x = Math.cos(n.angle) * 20; n.y = Math.sin(n.angle) * 20; }
  }

  // ───── 상태 ─────
  let focus = null; // 펼친 흐름
  let selected = null;
  let selAt = 0; // 고른 시각 (잔물결 시작)
  let hlType = null; // 범례로 강조한 관계 종류
  const cam = { x: 0, y: 0, k: 0.9, tx: 0, ty: 0, tk: 0.9 };
  let userMoved = false;
  // 시간은 프레임마다 쌓는다. timeScale을 1보다 작게 주면 느리게 돈다 (영상 녹화용)
  const TS = opts.timeScale > 0 ? opts.timeScale : 1;
  let now = opts.skipIntro || reduce ? 6000 : 0;

  // ───── 물리 ─────
  const Q = { me: { me: 0, flow: 8000, conv: 2000 }, flow: { me: 8000, flow: 11000, conv: 1400 }, conv: { me: 2000, flow: 1400, conv: 480 } };
  function rest(l) {
    if (l.kind === "stem") return 146 * S * (focus && focus !== l.b ? 1.12 : 1);
    if (l.kind === "branch") {
      if (l.a === me) return 235 * S;
      const n = groups.get(l.a.id)?.length || 1;
      let r = (36 + 11 * Math.sqrt(n)) * S;
      if (focus) r *= focus === l.a ? 1.85 : 0.7;
      return r;
    }
    return 34 * S;
  }
  const stiff = (l) => (l.kind === "stem" ? 0.012 : l.kind === "branch" ? 0.06 : l.type === "SAME_PROJECT" ? 0.0015 : 0.006);

  function step(t) {
    const alive = nodes.filter((n) => t >= n.born);
    if (!reduce) {
      for (const n of alive) {
        if (drag && drag.node === n) continue;
        const w = (n.kind === "conv" ? 0.012 : n.kind === "flow" ? 0.02 : 0.015) * S; // 천천히 떠다니는 정도
        n.vx += Math.sin(t * 0.00045 + n.seed * 40) * w;
        n.vy += Math.cos(t * 0.00038 + n.seed * 70) * w;
      }
    }
    for (let i = 0; i < alive.length; i++) {
      const a = alive[i];
      for (let j = i + 1; j < alive.length; j++) {
        const b = alive[j];
        let dx = b.x - a.x, dy = b.y - a.y;
        let d2 = dx * dx + dy * dy;
        if (d2 > 160000 * S * S) continue;
        if (d2 < 1) { dx = hash(a.id + b.id) - 0.5; dy = 0.5 - hash(b.id + a.id); d2 = 1; }
        const d = Math.sqrt(d2);
        const f = Math.min(3, (Q[a.kind][b.kind] * S * S * S) / d2);
        const fx = (f * dx) / d, fy = (f * dy) / d;
        a.vx -= fx / a.mass; a.vy -= fy / a.mass;
        b.vx += fx / b.mass; b.vy += fy / b.mass;
      }
    }
    for (const l of links) {
      if (t < l.born) continue;
      const { a, b } = l;
      const dx = b.x - a.x, dy = b.y - a.y;
      const d = Math.sqrt(dx * dx + dy * dy) || 1;
      const f = stiff(l) * (d - rest(l));
      const fx = (f * dx) / d, fy = (f * dy) / d;
      const m = a.mass + b.mass;
      a.vx += (fx * b.mass) / m; a.vy += (fy * b.mass) / m;
      b.vx -= (fx * a.mass) / m; b.vy -= (fy * a.mass) / m;
    }
    me.vx -= me.x * 0.02; me.vy -= me.y * 0.02;
    // 흐름은 세로로 긴 타원 위 제자리로 살짝 끌린다 (휴대폰 화면을 고르게 쓰게). 끌어도 놓으면 돌아온다
    const aspect = clamp(W / Math.max(1, H - 280), 0.5, 2);
    const ax = aspect ** 0.7, ay = aspect ** -0.7;
    for (const n of alive) {
      if (n.kind !== "flow" || (drag && drag.node === n)) continue;
      const R = 150 * S * (focus && focus !== n ? 1.1 : 1);
      n.vx += (Math.cos(n.angle) * R * ax - n.x) * 0.006;
      n.vy += (Math.sin(n.angle) * R * ay - n.y) * 0.006;
    }
    for (const n of alive) {
      if (drag && drag.node === n) { n.vx = n.vy = 0; continue; }
      n.vx *= 0.84; n.vy *= 0.84;
      const v = Math.hypot(n.vx, n.vy);
      if (v > 28) { n.vx *= 28 / v; n.vy *= 28 / v; }
      n.x += n.vx; n.y += n.vy;
      n.jelly *= 0.95;
    }
  }

  // 새로 돋아나는 대화는 부모 자리에서 바깥으로 튀어나온다
  const sprouted = new Set();
  function sprout(t) {
    for (const n of nodes) {
      if (sprouted.has(n) || t < n.born) continue;
      sprouted.add(n);
      if (n.kind === "conv") {
        const a = n.seed * TAU;
        n.x = n.parent.x + Math.cos(a) * 4; n.y = n.parent.y + Math.sin(a) * 4;
        n.vx = Math.cos(a) * 3.2 * S; n.vy = Math.sin(a) * 3.2 * S;
        n.parent.jelly = Math.min(1, n.parent.jelly + 0.18);
      } else if (n.kind === "flow") {
        n.vx = Math.cos(n.angle) * 10 * S; n.vy = Math.sin(n.angle) * 10 * S;
        me.jelly = Math.min(1, me.jelly + 0.3);
      }
    }
  }

  // ───── 카메라 ─────
  // 화면에서 그래프가 보이는 칸: 위 제목(약 110px) 아래부터, 아래 범례·탭 막대 또는 열린 시트 위까지
  let insetB = 0;
  const center = () => ({ cx: W / 2, cy: insetB ? (110 + H - insetB) / 2 : (H + 110 - 170) / 2 });
  function fit() {
    if (userMoved) return;
    // 전체 보기에서는 흐름에 안 묶인 대화(바깥 회색 점)는 화면 가장자리로 넘쳐도 된다
    const set = focus ? [focus, ...(groups.get(focus.id) || [])] : nodes.filter((n) => now >= n.born && !n.loose);
    if (!set.length) return;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const n of set) {
      const r = radius(n) + (n.kind === "conv" ? 40 * S : 30 * S);
      x0 = Math.min(x0, n.x - r); x1 = Math.max(x1, n.x + r);
      y0 = Math.min(y0, n.y - r); y1 = Math.max(y1, n.y + r);
    }
    cam.tx = (x0 + x1) / 2; cam.ty = (y0 + y1) / 2;
    const k = Math.min((W - 24) / (x1 - x0), (insetB ? H - insetB - 130 : H - 300) / (y1 - y0));
    cam.tk = clamp(k, 0.45, focus ? 2.1 : 1.3);
  }
  const toWorld = (sx, sy) => { const { cx, cy } = center(); return { x: (sx - cx) / cam.k + cam.x, y: (sy - cy) / cam.k + cam.y }; };
  const toScreen = (x, y) => { const { cx, cy } = center(); return { x: (x - cam.x) * cam.k + cx, y: (y - cam.y) * cam.k + cy }; };

  // ───── 그리기 ─────
  function curve(l, t) {
    const { a, b } = l;
    const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
    const dx = b.x - a.x, dy = b.y - a.y;
    const d = Math.hypot(dx, dy) || 1;
    const amp = (l.kind === "stem" ? 8 : l.kind === "branch" ? 3 : 14) * S;
    // 휘는 정도는 거의 고정, 아주 천천히만 흔들린다
    const bend = reduce ? amp * (l.seed - 0.5) : amp * (l.seed - 0.5) + amp * 0.25 * Math.sin(t * 0.0005 + l.seed * TAU);
    return { x0: a.x, y0: a.y, cx: mx - (dy / d) * bend, cy: my + (dx / d) * bend, x1: b.x, y1: b.y };
  }
  const at = (c, p) => {
    const q = 1 - p;
    return { x: q * q * c.x0 + 2 * q * p * c.cx + p * p * c.x1, y: q * q * c.y0 + 2 * q * p * c.cy + p * p * c.y1 };
  };
  function strokeCurve(c, prog) {
    ctx.beginPath();
    ctx.moveTo(c.x0, c.y0);
    if (prog >= 1) ctx.quadraticCurveTo(c.cx, c.cy, c.x1, c.y1);
    else {
      // 그려지는 중: 앞부분만 (de Casteljau로 자른다)
      const p = prog;
      const qx = c.x0 + (c.cx - c.x0) * p, qy = c.y0 + (c.cy - c.y0) * p;
      const e = at(c, p);
      ctx.quadraticCurveTo(qx, qy, e.x, e.y);
    }
    ctx.stroke();
  }
  function blob(r, t, seed, amp) {
    ctx.beginPath();
    const N = 36;
    const pts = [];
    for (let i = 0; i < N; i++) {
      const th = (i / N) * TAU;
      const w = amp ? amp * (0.5 * Math.sin(3 * th + t * 0.0011 + seed * 9) + 0.3 * Math.sin(5 * th - t * 0.0016 + seed * 17) + 0.2 * Math.sin(2 * th + t * 0.0007)) : 0;
      const rr = r * (1 + w);
      pts.push([Math.cos(th) * rr, Math.sin(th) * rr]);
    }
    for (let i = 0; i < N; i++) {
      const p = pts[i], q = pts[(i + 1) % N];
      const mx = (p[0] + q[0]) / 2, my = (p[1] + q[1]) / 2;
      if (i === 0) ctx.moveTo(mx, my);
      else ctx.quadraticCurveTo(p[0], p[1], mx, my);
    }
    const p = pts[0], q = pts[1];
    ctx.quadraticCurveTo(p[0], p[1], (p[0] + q[0]) / 2, (p[1] + q[1]) / 2);
    ctx.closePath();
  }
  // 움직이는 방향으로 늘어나고(꿀렁), 눌리면 출렁인다
  function squash(n, t) {
    const v = Math.hypot(n.vx, n.vy);
    const st = reduce ? 0 : clamp(v * 0.025, 0, 0.18) + n.jelly * 0.16 * Math.sin(t * 0.02 + n.seed * 9);
    return { rot: Math.atan2(n.vy, n.vx), sx: 1 + st, sy: 1 - st * 0.55 };
  }

  const dimOf = (n) => {
    if (selected && selected.kind === "conv") {
      if (n === selected || n === selected.parent || n === me) return 1;
      return links.some((l) => l.kind === "rel" && ((l.a === selected && l.b === n) || (l.b === selected && l.a === n))) ? 1 : 0.28;
    }
    if (!focus) return 1;
    if (n === me || n === focus) return 1;
    if (n.kind === "conv") return n.parent === focus ? 1 : 0.22;
    return 0.45;
  };
  const linkDim = (l) => {
    if (hlType) return l.kind === "rel" && l.type === hlType ? 1 : 0.18;
    if (selected && selected.kind === "conv" && l.kind === "rel") return l.a === selected || l.b === selected ? 1 : 0.12;
    return Math.min(dimOf(l.a), dimOf(l.b));
  };

  // 색: 밝은 종이 바탕에 먹색 선, 흐름은 차분한 색 한 가지씩
  const BG = "#f5f3ee";
  const INK = "28,27,25";
  const flowFill = (h, l = 50) => `hsl(${h},46%,${l}%)`;
  const px = (v) => (v * S) / cam.k; // 확대해도 화면에서 같은 굵기

  function draw(t) {
    const { cx, cy } = center();
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    ctx.fillStyle = BG;
    ctx.fillRect(0, 0, W, H);
    // 옅은 점 격자: 카메라를 반만 따라가 깊이가 느껴지게
    {
      const gap = 24;
      const ox = (((cx - cam.x * cam.k * 0.5) % gap) + gap) % gap;
      const oy = (((cy - cam.y * cam.k * 0.5) % gap) + gap) % gap;
      ctx.fillStyle = `rgba(${INK},0.075)`;
      for (let x = ox; x < W; x += gap) for (let y = oy; y < H; y += gap) ctx.fillRect(x - 0.7, y - 0.7, 1.4, 1.4);
    }

    ctx.setTransform(DPR * cam.k, 0, 0, DPR * cam.k, DPR * (cx - cam.x * cam.k), DPR * (cy - cam.y * cam.k));
    ctx.lineCap = "round";

    // 선: 관계 → 가지 → 줄기 순 (줄기가 위)
    const curves = new Map();
    const order = links.filter((l) => t >= l.born).sort((p, q) => (p.kind === "rel" ? 0 : p.kind === "branch" ? 1 : 2) - (q.kind === "rel" ? 0 : q.kind === "branch" ? 1 : 2));
    for (const l of order) {
      const c = curve(l, t);
      curves.set(l, c);
      const prog = reduce ? 1 : ease((t - l.born) / 900);
      const dim = linkDim(l);
      ctx.setLineDash([]);
      if (l.kind === "stem") {
        ctx.strokeStyle = `rgba(${INK},${0.3 * dim})`;
        ctx.lineWidth = px(1.1);
      } else if (l.kind === "branch") {
        ctx.strokeStyle = l.a === me ? `rgba(${INK},${0.1 * dim})` : `hsla(${l.b.hue},40%,48%,${0.38 * dim})`;
        ctx.lineWidth = px(0.8);
      } else {
        const st = REL_STYLE[l.type];
        const on = hlType === l.type || (selected && (l.a === selected || l.b === selected));
        const a = Math.min(1, st.a * (on ? 1.5 : 1)) * dim;
        ctx.strokeStyle = st.rgb ? `rgba(${st.rgb.join(",")},${a})` : `hsla(${l.b.hue},42%,48%,${a})`;
        ctx.lineWidth = px(st.w * (on ? 1.6 : 1));
        if (st.dash) ctx.setLineDash([px(3), px(3)]);
      }
      strokeCurve(c, prog);
    }
    ctx.setLineDash([]);

    // 선을 따라 가는 작은 점: 흐름 → 나 (천천히), 강조한 관계는 예전 대화 → 나중 대화
    if (!reduce) {
      for (const [l, c] of curves) {
        if (t < l.born + 900) continue;
        const dim = linkDim(l);
        if (dim < 0.5) continue;
        let speed, color, r;
        if (l.kind === "stem") {
          speed = 0.07; r = px(1.9); color = flowFill(l.b.hue, 46);
        } else if (l.kind === "rel" && REL_STYLE[l.type].speed && (hlType === l.type || (selected && (l.a === selected || l.b === selected)))) {
          const st = REL_STYLE[l.type];
          speed = st.speed; r = px(2.2); color = st.rgb ? `rgb(${st.rgb.join(",")})` : flowFill(l.b.hue, 46);
        } else continue;
        let p = (t * 0.001 * speed + l.seed) % 1;
        if (l.kind === "stem") p = 1 - p; // 흐름에서 나로 모인다
        const q = at(c, p);
        ctx.globalAlpha = Math.sin(p * Math.PI) * dim * 0.9;
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(q.x, q.y, r, 0, TAU);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    }

    // 노드: 대화 → 흐름 → 나
    const alive = nodes.filter((n) => t >= n.born);
    for (const n of alive) {
      if (n.kind !== "conv") continue;
      const age = t - n.born;
      const sc = reduce ? 1 : pop(age / 560);
      const dim = dimOf(n);
      const r = radius(n) * sc * (1 + n.jelly * 0.2);
      ctx.globalAlpha = dim * ease(age / 300);
      // 바탕색 테두리로 선과 떼어 놓는다
      ctx.fillStyle = BG;
      ctx.beginPath();
      ctx.arc(n.x, n.y, r + px(1.6), 0, TAU);
      ctx.fill();
      ctx.fillStyle = n.loose ? `rgba(${INK},0.32)` : flowFill(n.hue, n === selected ? 40 : 62);
      ctx.beginPath();
      ctx.arc(n.x, n.y, r, 0, TAU);
      ctx.fill();
      if (n.conflict) {
        ctx.strokeStyle = "rgba(206,64,92,0.9)";
        ctx.lineWidth = px(1.1);
        ctx.beginPath();
        ctx.arc(n.x, n.y, r + px(3), 0, TAU);
        ctx.stroke();
      }
      if (n.open) {
        const a = n.seed * TAU;
        ctx.fillStyle = "rgb(214,140,40)";
        ctx.beginPath();
        ctx.arc(n.x + Math.cos(a) * (r + px(3.2)), n.y + Math.sin(a) * (r + px(3.2)), px(1.6), 0, TAU);
        ctx.fill();
      }
      if (n === selected) {
        ctx.strokeStyle = `rgba(${INK},0.9)`;
        ctx.lineWidth = px(1.3);
        ctx.beginPath();
        ctx.arc(n.x, n.y, r + px(3.6), 0, TAU);
        ctx.stroke();
        if (!reduce) {
          // 고른 점에서 잔물결이 한 번씩 퍼진다
          const ph = ((t - (selAt || 0)) % 1800) / 1800;
          ctx.strokeStyle = `rgba(${INK},${0.25 * (1 - ph)})`;
          ctx.lineWidth = px(1);
          ctx.beginPath();
          ctx.arc(n.x, n.y, r + px(3.6) + px(18) * ease(ph), 0, TAU);
          ctx.stroke();
        }
      }
    }
    ctx.globalAlpha = 1;

    for (const n of alive) {
      if (n.kind !== "flow") continue;
      const age = t - n.born;
      const dim = dimOf(n);
      const r = radius(n) * (reduce ? 1 : pop(age / 700));
      const breath = reduce ? 1 : 1 + 0.02 * Math.sin(t * 0.0016 + n.seed * 9);
      ctx.globalAlpha = Math.max(0.3, dim);
      if (n === focus || n === selected) {
        ctx.strokeStyle = flowFill(n.hue, 50);
        ctx.globalAlpha *= 0.45;
        ctx.lineWidth = px(1.1);
        ctx.beginPath();
        ctx.arc(n.x, n.y, r * breath + px(6), 0, TAU);
        ctx.stroke();
        ctx.globalAlpha = Math.max(0.3, dim);
      }
      const q = squash(n, t);
      ctx.save();
      ctx.translate(n.x, n.y);
      ctx.rotate(q.rot);
      ctx.scale(q.sx, q.sy);
      ctx.rotate(-q.rot);
      blob(r * breath, t, n.seed, reduce ? 0 : 0.022 + n.jelly * 0.1);
      ctx.shadowColor = "rgba(40,30,20,0.16)";
      ctx.shadowBlur = 10 * cam.k * DPR;
      ctx.shadowOffsetY = 2 * cam.k * DPR;
      ctx.fillStyle = flowFill(n.hue);
      ctx.fill();
      ctx.shadowColor = "transparent";
      ctx.strokeStyle = BG;
      ctx.lineWidth = px(1.6);
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = "#fffdf8";
      ctx.font = `600 ${Math.round(11 * S)}px -apple-system, "Apple SD Gothic Neo", sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(String(n.count), n.x, n.y + 0.5);
    }
    ctx.globalAlpha = 1;

    // 나: 먹색 덩어리가 천천히 숨 쉬고, 잔물결이 퍼진다
    {
      const n = me;
      const r = radius(n) * (reduce ? 1 : pop((t - n.born) / 800));
      const breath = reduce ? 1 : 1 + 0.03 * Math.sin(t * 0.0014);
      if (!reduce && t > 900) {
        for (let i = 0; i < 2; i++) {
          const ph = ((t + i * 2200) % 4400) / 4400;
          ctx.strokeStyle = `rgba(${INK},${0.16 * (1 - ph)})`;
          ctx.lineWidth = px(1);
          ctx.beginPath();
          ctx.arc(n.x, n.y, r * (1 + 1.6 * ease(ph)), 0, TAU);
          ctx.stroke();
        }
      }
      const q = squash(n, t);
      ctx.save();
      ctx.translate(n.x, n.y);
      ctx.rotate(q.rot);
      ctx.scale(q.sx, q.sy);
      ctx.rotate(-q.rot);
      blob(r * breath, t, 0.37, reduce ? 0 : 0.04 + n.jelly * 0.12);
      ctx.shadowColor = "rgba(30,25,20,0.22)";
      ctx.shadowBlur = 16 * cam.k * DPR;
      ctx.shadowOffsetY = 4 * cam.k * DPR;
      ctx.fillStyle = "#1f1e1b";
      ctx.fill();
      ctx.shadowColor = "transparent";
      ctx.restore();
      ctx.fillStyle = BG;
      ctx.font = `700 ${Math.round(15 * S)}px -apple-system, "Apple SD Gothic Neo", sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(n.label, n.x, n.y + 1);
    }

    // 글자: 화면 좌표로 (확대해도 크기가 같게). 바탕색 테두리를 둘러 선 위에서도 읽히게
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    ctx.textBaseline = "middle";
    // 글자 상자가 겹치면 반대쪽에 두고, 그래도 겹치면 그리지 않는다
    const placed = [];
    const overlaps = (r) => placed.some((q) => r.x < q.x + q.w && q.x < r.x + r.w && r.y < q.y + q.h && q.y < r.y + r.h);
    const pill = (text, x, y, size, alpha, align = "center", color = `rgb(${INK})`, force = false, flipX = null, weight = 600) => {
      ctx.font = `${weight} ${size}px -apple-system, "Apple SD Gothic Neo", sans-serif`;
      const w = ctx.measureText(text).width;
      let left = align === "center" ? x - w / 2 : x;
      const box = (l) => ({ x: l - 3, y: y - size / 2 - 3, w: w + 6, h: size + 6 });
      if (!force && overlaps(box(left))) {
        if (flipX !== null && !overlaps(box(flipX - w))) left = flipX - w;
        else return false;
      }
      placed.push(box(left));
      ctx.globalAlpha = alpha;
      ctx.textAlign = "left";
      ctx.lineJoin = "round";
      ctx.lineWidth = 4;
      ctx.strokeStyle = BG;
      ctx.strokeText(text, left, y + 0.5);
      ctx.fillStyle = color;
      ctx.fillText(text, left, y + 0.5);
      return true;
    };
    const cut = (s, n) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
    // 순서: 고른 노드 → 흐름 → 대화 (먼저 그린 것이 자리를 차지한다)
    if (selected && selected.kind === "conv" && t >= selected.born) {
      const p = toScreen(selected.x, selected.y);
      const off = radius(selected) * cam.k + 10;
      pill(cut(selected.label, 18), p.x + off, p.y, 12, 1, "left", `rgb(${INK})`, true, null, 700);
    }
    for (const n of alive) {
      if (n.kind !== "flow") continue;
      const p = toScreen(n.x, n.y);
      const rr = radius(n) * cam.k;
      const a = ease((t - n.born) / 600) * Math.max(0.4, dimOf(n));
      const lab = cut(n.label, 14);
      // 아래가 막히면 위에, 그래도 막히면 아래에 겹쳐서라도 그린다 (흐름 이름은 빠지면 안 된다)
      if (!pill(lab, p.x, p.y + rr + 13, 12.5, a, "center") && !pill(lab, p.x, p.y - rr - 13, 12.5, a, "center"))
        pill(lab, p.x, p.y + rr + 13, 12.5, a, "center", `rgb(${INK})`, true);
    }
    for (const n of alive) {
      if (n.kind !== "conv" || n === selected) continue;
      const show = (focus && n.parent === focus) || cam.k > 1.55;
      if (!show) continue;
      const p = toScreen(n.x, n.y);
      const off = radius(n) * cam.k + 8;
      pill(cut(n.label, 14), p.x + off, p.y, 10.5, ease((t - n.born) / 500) * 0.95, "left", `rgba(${INK},0.62)`, false, p.x - off, 500);
    }
    ctx.globalAlpha = 1;
  }

  // ───── 크기 ─────
  function resize() {
    const r = host.getBoundingClientRect();
    W = Math.max(1, r.width);
    H = Math.max(1, r.height);
    DPR = Math.min(2, window.devicePixelRatio || 1);
    S = clamp(Math.min(W, H) / 400, 0.85, 1.25);
    canvas.width = Math.round(W * DPR);
    canvas.height = Math.round(H * DPR);
    canvas.style.width = W + "px";
    canvas.style.height = H + "px";
  }
  const ro = new ResizeObserver(() => {
    // 탭을 바꿔 떼어 낸 동안(0x0)은 무시한다. 돌아왔을 때 화면이 튀지 않게
    if (!host.isConnected) return;
    const r = host.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return;
    resize();
    fit();
    dirty = true; // 크기가 바뀌면 캔버스가 비므로 바로 다시 그린다
  });
  ro.observe(host);
  resize();

  // ───── 손으로 만지기 ─────
  const pointers = new Map();
  let drag = null;
  let pinch = null;
  function hit(sx, sy) {
    const p = toWorld(sx, sy);
    let best = null, bd = Infinity;
    for (const n of nodes) {
      if (now < n.born) continue;
      const d = Math.hypot(n.x - p.x, n.y - p.y);
      const reach = radius(n) + (n.kind === "conv" ? 12 : 8) / cam.k;
      const biased = d - (n.kind === "me" ? 20 : n.kind === "flow" ? 10 : 0);
      if (d < reach && biased < bd) { best = n; bd = biased; }
    }
    return best;
  }
  const local = (e) => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  canvas.addEventListener("pointerdown", (e) => {
    if (pointers.size >= 2) return; // 세 번째 손가락은 무시
    const p = local(e);
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, p);
    opts.onInteract?.();
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), k: cam.k };
      drag = null;
      return;
    }
    const n = hit(p.x, p.y);
    drag = { node: n, sx: p.x, sy: p.y, lx: p.x, ly: p.y, vx: 0, vy: 0, moved: false, at: performance.now() };
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!pointers.has(e.pointerId)) return;
    const p = local(e);
    pointers.set(e.pointerId, p);
    if (pinch && pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      cam.k = cam.tk = clamp((pinch.k * Math.hypot(a.x - b.x, a.y - b.y)) / pinch.d, 0.4, 3);
      userMoved = true;
      return;
    }
    if (!drag) return;
    if (!drag.moved && Math.hypot(p.x - drag.sx, p.y - drag.sy) > 6) drag.moved = true;
    if (!drag.moved) return;
    if (drag.node) {
      const w = toWorld(p.x, p.y);
      drag.vx = (p.x - drag.lx) / cam.k;
      drag.vy = (p.y - drag.ly) / cam.k;
      drag.node.x = w.x;
      drag.node.y = w.y;
      drag.node.jelly = Math.min(1, drag.node.jelly + 0.05);
    } else {
      cam.x -= (p.x - drag.lx) / cam.k;
      cam.y -= (p.y - drag.ly) / cam.k;
      cam.tx = cam.x;
      cam.ty = cam.y;
      userMoved = true;
    }
    drag.lx = p.x;
    drag.ly = p.y;
  });
  const up = (e) => {
    pointers.delete(e.pointerId);
    if (pinch) { if (pointers.size < 2) pinch = null; return; }
    if (!drag) return;
    const d = drag;
    drag = null;
    if (d.moved && d.node) {
      d.node.vx = d.vx * 0.9;
      d.node.vy = d.vy * 0.9;
      d.node.jelly = 1;
      return;
    }
    if (!d.moved && performance.now() - d.at < 600) tap(d.node);
  };
  canvas.addEventListener("pointerup", up);
  canvas.addEventListener("pointercancel", up);
  canvas.addEventListener("wheel", (e) => {
    e.preventDefault();
    const p = local(e);
    const before = toWorld(p.x, p.y);
    cam.k = cam.tk = clamp(cam.k * Math.exp(-e.deltaY * 0.0015), 0.4, 3);
    const after = toWorld(p.x, p.y);
    cam.x += before.x - after.x;
    cam.y += before.y - after.y;
    cam.tx = cam.x;
    cam.ty = cam.y;
    userMoved = true;
  }, { passive: false });

  function kick(n) {
    n.jelly = 1;
    for (const l of links) {
      const o = l.a === n ? l.b : l.b === n ? l.a : null;
      if (!o || o === me) continue;
      const dx = o.x - n.x, dy = o.y - n.y;
      const d = Math.hypot(dx, dy) || 1;
      o.vx += (dx / d) * 2.2 * S;
      o.vy += (dy / d) * 2.2 * S;
      o.jelly = Math.max(o.jelly, 0.5);
    }
  }
  function select(n, notify = true) {
    selected = n;
    selAt = now;
    focus = !n || n === me ? null : n.kind === "flow" ? n : n.loose ? null : n.parent;
    userMoved = false;
    if (reduce) for (let i = 0; i < 300; i++) step(now); // 움직임 줄이기: 자리를 먼저 잡고 한 번에 보인다
    fit(); // 고르면 그 흐름으로, 풀면 전체 지도로 돌아간다
    refitUntil = now + 1500; // 펼쳐지는 동안 몇 번 더 맞춘다
    dirty = true;
    if (n) kick(n);
    if (notify) opts.onSelect?.(n ? n.kind : null, n ? n.id : null);
  }
  function tap(n) {
    select(n || null);
  }

  // ───── 돌리기 ─────
  let raf = 0, running = false, last = 0, acc = 0, frames = 0, refitUntil = 0, dirty = true;
  function frame(ts) {
    if (!running) return;
    if (!host.isConnected) { running = false; return; }
    const dt = Math.max(0, Math.min(64, ts - last)) * TS;
    now += dt;
    acc += dt;
    last = ts;
    sprout(now);
    let steps = 0;
    while (acc >= 16.67 && steps < 4) { step(now); acc -= 16.67; steps++; }
    if (frames++ % 20 === 0 && (now < 4500 || focus || now < refitUntil)) fit();
    const f = reduce ? 1 : 1 - Math.pow(1 - 0.075, dt / 16.67);
    cam.x += (cam.tx - cam.x) * f;
    cam.y += (cam.ty - cam.y) * f;
    cam.k += (cam.tk - cam.k) * f;
    // 움직임 줄이기에서는 손대는 동안만 매 프레임 그리고, 그 밖에는 가끔만 그린다
    if (!reduce || dirty || pointers.size || frames % 6 === 0) draw(now);
    dirty = false;
    raf = requestAnimationFrame(frame);
  }
  if (reduce) {
    // 움직임 줄이기: 자리를 미리 잡아 두고 정지 화면에 가깝게
    now = 6000;
    sprout(now);
    for (let i = 0; i < 500; i++) step(now);
    fit();
    cam.x = cam.tx; cam.y = cam.ty; cam.k = cam.tk;
  }

  return {
    start() {
      if (running) return;
      running = true;
      last = performance.now();
      resize();
      dirty = true;
      raf = requestAnimationFrame(frame);
    },
    stop() {
      running = false;
      cancelAnimationFrame(raf);
    },
    destroy() {
      this.stop();
      ro.disconnect();
      canvas.remove();
    },
    /** 앱에서 고른 노드를 그래프에도 표시 (시트 안의 '관련 대화' 버튼 등) */
    select(id) {
      select(id ? byId.get(id) || null : null, false);
    },
    /** 아래쪽이 시트로 가려진 높이 (px). 그만큼 위로 올려 맞춘다 */
    setInset(px) {
      insetB = Math.max(0, px || 0);
      userMoved = false;
      fit();
      refitUntil = now + 1500;
      dirty = true;
    },
    /** 화면 좌표의 노드 자리 (영상 녹화와 시험용) */
    positions() {
      return nodes.filter((n) => now >= n.born).map((n) => ({ id: n.id, kind: n.kind, label: n.label, ...toScreen(n.x, n.y) }));
    },
    highlight(type) {
      hlType = type || null;
      dirty = true;
    },
    reset() {
      select(null, false);
      fit();
    },
  };
}
