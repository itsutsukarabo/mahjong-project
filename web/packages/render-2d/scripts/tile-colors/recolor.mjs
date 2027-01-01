// 牌の絵の色を替える関数（オーナー 2026-12-27）。ほかの絵の組（新しい牌の絵）にも使えるように、scripts/gen-color-tiles.mjs から切り出した。
// 使い方・新しい絵の組が来た時の手順：assets/tiles/colors/README.md
//
// このファイルは import を持たない（Node からも、ブラウザに data: の URL で読み込んでも使える）。
//   ・DOM の要らない関数（色を数える・確かめる・枠の形）：normColor・svgPaints・problems・doubleFramePath。Node・vitest から使う
//   ・DOM の要る関数（色を替える）：recolorSvg・addDoubleFrame。ブラウザ（Chromium）の中で使う。書き出しは XMLSerializer
// 絵の組ごとの「色の部分の色の一覧」（body）と「残す地の色の一覧」（keep）は scripts/tile-colors/sets.json。

/** 34 種の牌の呼び名（萬・筒・索 1〜9、東南西北白發中）。並びは一覧の行の順。絵の組のファイルの名前はこれから作る（sets.json の file） */
export const KINDS = [
  ...["Man", "Pin", "Sou"].flatMap((s) => [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `${s}${n}`)),
  "Ton", "Nan", "Shaa", "Pei", "Haku", "Hatsu", "Chun",
];
/** 牌の呼び名の日本語（一覧の画像の行の名前） */
export const KIND_JA = Object.fromEntries(
  KINDS.map((k) => {
    const suit = { Man: "萬子", Pin: "筒子", Sou: "索子" }[k.slice(0, 3)];
    return [k, suit && /\d$/.test(k) ? `${suit} ${k.slice(3)}` : { Ton: "東", Nan: "南", Shaa: "西", Pei: "北", Haku: "白", Hatsu: "發", Chun: "中" }[k]];
  }),
);
export const COLORS = ["Red", "Silver", "Gold", "Rainbow"];
export const COLOR_JA = { Red: "赤", Silver: "銀", Gold: "金", Rainbow: "虹" };

/**
 * 作る色の塗り方（値の決めは assets/tiles/colors/SOURCE.md）。
 *   solid：色の部分の色をその 1 色に置き換える（赤。今の赤 5・赤 7 と同じ）
 *   flow：色の部分を型（mask）にして、左上 → 右下の流れの四角を重ねる（虹は今の虹 7 と同じ。銀・金は暗い・明るいを 2 回くり返す明るさの流れ。オーナー 2026-12-27 の決め）
 */
export const PAINTS = {
  Red: { type: "solid", color: "#d71e1e" },
  // 銀：青みのある灰（オーナー 2027-01-02、Q-配信-10 の案 1。前の灰 #363d48〜#76808d は小さく出る所で黒の牌と見分けにくかった：Q-配信-7）
  Silver: { type: "flow", stops: [[0, "#2c4160"], [0.24, "#4f6d96"], [0.42, "#6a86ad"], [0.58, "#38507a"], [0.78, "#5d7aa3"], [1, "#2c4160"]] },
  Gold: { type: "flow", stops: [[0, "#5a3e05"], [0.24, "#946b08"], [0.42, "#b0841a"], [0.58, "#704f06"], [0.78, "#a37810"], [1, "#5a3e05"]] },
  Rainbow: { type: "flow", stops: ["#e0262b", "#f28a17", "#e6c11c", "#2f9e44", "#1c7ed6", "#7048e8"].map((c, i, a) => [Math.round((0.12 + (i * 0.76) / (a.length - 1)) * 1000) / 1000, c]) },
};
/** 流れの向き：絵の幅・高さに対する割合（左上 → 右下） */
const FLOW = { x1: 0.1, y1: 0.08, x2: 0.9, y2: 0.92 };

/**
 * 白の二重の枠（色の部分がない牌に足す形。オーナー 2026-12-27 に案 C と決めた）。
 * 寸法は幅 300 の牌のときの値で、牌の幅に比べて伸び縮みする（t ＝ 幅 ÷ 300）。外の輪は幅 14、間 14、内の輪は幅 8。
 * inset：外の枠の外側の、左右・上下の余白。rings：[外の枠の外側からの入り, 角の丸み] を外から順に（偶奇の塗りで、1・2 番目の間と 3・4 番目の間が塗られる）
 */
export const FRAME = { base: 300, inset: [38, 48], rings: [[0, 28], [14, 18], [28, 12], [36, 8]] };

const n2 = (v) => String(Math.round(v * 100) / 100);
const rr = (x, y, w, h, r) =>
  `M${n2(x + r)},${n2(y)}H${n2(x + w - r)}A${n2(r)},${n2(r)} 0 0 1 ${n2(x + w)},${n2(y + r)}V${n2(y + h - r)}A${n2(r)},${n2(r)} 0 0 1 ${n2(x + w - r)},${n2(y + h)}H${n2(x + r)}A${n2(r)},${n2(r)} 0 0 1 ${n2(x)},${n2(y + h - r)}V${n2(y + r)}A${n2(r)},${n2(r)} 0 0 1 ${n2(x + r)},${n2(y)}Z`;

/** 二重の枠のパス（絵の viewBox の中。DOM は要らない） */
export function doubleFramePath({ x, y, width, height }) {
  const t = width / FRAME.base;
  return FRAME.rings
    .map(([o, r]) => {
      const ix = (FRAME.inset[0] + o) * t;
      const iy = (FRAME.inset[1] + o) * t;
      return rr(x + ix, y + iy, width - 2 * ix, height - 2 * iy, r * t);
    })
    .join("");
}

/** 色を表す書き方の性質（塗り・線のほか、色を持つもの） */
export const PAINT_PROPS = ["fill", "stroke", "stop-color", "flood-color", "lighting-color"];
/** 色を替えるのは塗りと線だけ。ほかの性質に色の部分の色・知らない色があったら止める */
const RECOLORED = ["fill", "stroke"];

/** 色の書き方をそろえる：#rrggbb（小文字）・"none"、扱えない書き方（色の名前・rgb()・url()・currentColor など）は null */
export function normColor(v) {
  const s = String(v).trim().toLowerCase();
  if (s === "none" || s === "transparent") return "none";
  if (/^#[0-9a-f]{6}$/.test(s)) return s;
  if (/^#[0-9a-f]{3}$/.test(s)) return `#${[...s.slice(1)].map((c) => c + c).join("")}`;
  return null;
}

const decls = (style) =>
  style
    .split(";")
    .map((d) => d.split(":"))
    .filter((d) => d.length >= 2)
    .map(([k, ...v]) => [k.trim().toLowerCase(), v.join(":").trim()]);

/**
 * SVG の中で使われている色を全部出す（DOM は要らない。新しい絵の組の色の一覧づくり〔survey.mjs〕と、problems の確かめに使う）。
 * 1 つの色の書き方ごとに { tag, id, inDefs, where（"style" か "attr"）, prop, value, color（normColor の値） }
 */
export function svgPaints(text) {
  const src = String(text).replace(/<!--[\s\S]*?-->/g, "").replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, "");
  const out = [];
  let defs = 0;
  const tagRe = /<(\/?)([A-Za-z][\w:.-]*)((?:\s+[^\s=/>]+(?:\s*=\s*(?:"[^"]*"|'[^']*'))?)*)\s*(\/?)>/g;
  for (const m of src.matchAll(tagRe)) {
    const [, close, tag, attrText, self] = m;
    if (close) {
      if (tag === "defs") defs--;
      continue;
    }
    const attrs = Object.fromEntries([...attrText.matchAll(/([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map((a) => [a[1], a[2] ?? a[3]]));
    const inDefs = defs > 0 || tag === "defs";
    const base = { tag, id: attrs.id ?? null, inDefs };
    if (attrs.style) for (const [k, v] of decls(attrs.style)) if (PAINT_PROPS.includes(k)) out.push({ ...base, where: "style", prop: k, value: v, color: normColor(v) });
    for (const k of PAINT_PROPS) if (attrs[k] != null) out.push({ ...base, where: "attr", prop: k, value: attrs[k], color: normColor(attrs[k]) });
    if (tag === "style") out.push({ ...base, where: "style-element", prop: "css", value: "<style>", color: null });
    if (tag === "use") out.push({ ...base, where: "use", prop: "href", value: attrs["xlink:href"] ?? attrs.href ?? "", color: "none" });
    if (tag === "defs" && !self) defs++;
  }
  return out;
}

/**
 * 色を替える前の確かめ（DOM は要らない）。設定にない色を黙って残さないために、困る所を全部出す（空なら替えてよい）。
 *   set：{ body: 色の部分の色, keep: 残す地の色 }。frame：色の部分がない牌として二重の枠を足すか
 * 見るのは絵の本体（defs の外）だけ。defs の中（型・使われない色など）は変えないので見ない。ただし本体の use が defs の中を指していたら止める（その色が替わらないため）。
 * <style> の要素（CSS）は、どこにあっても止める
 */
export function problems(text, set, { frame = false } = {}) {
  const body = new Set(set.body.map(normColor));
  const keep = new Set(set.keep.map(normColor));
  const bad = [];
  for (const c of body) if (keep.has(c)) bad.push(`設定の誤り：${c} が色の部分（body）と残す地の色（keep）の両方にある`);
  const list = svgPaints(text);
  const defsIds = new Set(list.filter((p) => p.inDefs && p.id).map((p) => p.id));
  const at = (p) => `<${p.tag}${p.id ? ` id="${p.id}"` : ""}> の ${p.where === "attr" ? `属性 ${p.prop}` : `style の ${p.prop}`}`;
  let parts = 0;
  for (const p of list) {
    // CSS は defs の中にあっても本体に効くので、どこにあっても止める
    if (p.where === "style-element") {
      bad.push("<style> の要素（CSS）がある：CSS で付けた色は替えられない（style 属性か fill の属性に直した絵を使う）");
      continue;
    }
    if (p.inDefs) continue;
    if (p.where === "use") {
      const id = p.value.replace(/^#/, "");
      if (defsIds.has(id)) bad.push(`<use> が defs の中（#${id}）を指している：defs の中の色は替えないので、色が残る`);
      continue;
    }
    if (p.color === null) {
      bad.push(`${at(p)} が扱えない書き方（${p.value}）：#rrggbb か none に直す`);
      continue;
    }
    if (p.color === "none" || keep.has(p.color)) continue;
    if (!body.has(p.color)) {
      bad.push(`${at(p)} の ${p.color} は、色の部分（body）にも残す地の色（keep）にもない`);
      continue;
    }
    if (!RECOLORED.includes(p.prop)) {
      bad.push(`${at(p)} に色の部分の色 ${p.color} がある：替えるのは塗りと線だけ`);
      continue;
    }
    if (p.tag === "svg") {
      bad.push(`根の <svg> に色の部分の色 ${p.color} がある：中の形に付け直す`);
      continue;
    }
    parts++;
  }
  if (frame && parts > 0) bad.push(`色の部分がある牌に二重の枠を足そうとした（色の部分 ${parts} か所）：sets.json の frame から外す`);
  if (!frame && parts === 0) bad.push("色の部分がない：色の一覧（body）の漏れか、白のように枠を足す牌（sets.json の frame）");
  return bad;
}

const NS = "http://www.w3.org/2000/svg";
const XL = "http://www.w3.org/1999/xlink";
const PAINT_RE = /(?<![\w-])(fill|stroke)(\s*:\s*)(#[0-9a-fA-F]{6}|#[0-9a-fA-F]{3})(?![0-9a-fA-F])/g;
/** style の塗り・線の色を f で替える（f が null を返したらそのまま） */
const mapStyle = (style, f) => style.replace(PAINT_RE, (m, k, sep, c) => {
  const v = f(normColor(c), c);
  return v == null ? m : `${k}${sep}${v}`;
});
/** 1 つの要素の塗り・線（style と属性）の色を f で替える */
const mapEl = (e, f) => {
  const st = e.getAttribute("style");
  if (st) e.setAttribute("style", mapStyle(st, f));
  for (const k of RECOLORED) {
    const v = e.getAttribute(k);
    const c = v == null ? null : normColor(v);
    if (c && c !== "none") {
      const nv = f(c, v);
      if (nv != null) e.setAttribute(k, nv);
    }
  }
};
/** 絵の本体（defs の外）の要素 */
const bodyEls = (s) => [...s.querySelectorAll("*")].filter((e) => !e.closest("defs"));
const defsOf = (s) => s.querySelector("defs") ?? s.insertBefore(document.createElementNS(NS, "defs"), s.firstChild);
const setAll = (e, o) => {
  for (const [k, v] of Object.entries(o)) e.setAttribute(k, String(v));
};

/** 二重の枠を絵に足す（DOM）。色は color（色の部分の色の 1 つ。そのあと色の部分として塗られる） */
export function addDoubleFrame(s, color) {
  const m = document.createElementNS(NS, "path");
  m.setAttribute("d", doubleFramePath(s.viewBox.baseVal));
  m.setAttribute("style", `fill:${color};fill-rule:evenodd;stroke:none`);
  m.id = "mj-haku-mark";
  s.append(m);
  return m;
}

/** flow：色の部分を消し、同じ形を型にして、流れの四角を重ねる */
function paintFlow(s, key, stops, set) {
  const body = set.body.map(normColor);
  const keep = set.keep.map(normColor);
  const vb = s.viewBox.baseVal;
  const g = document.createElementNS(NS, "linearGradient");
  g.id = `mj-${key}`;
  g.setAttribute("gradientUnits", "userSpaceOnUse");
  for (const [k, v] of Object.entries({ x1: vb.x + vb.width * FLOW.x1, y1: vb.y + vb.height * FLOW.y1, x2: vb.x + vb.width * FLOW.x2, y2: vb.y + vb.height * FLOW.y2 })) g.setAttribute(k, n2(v));
  for (const [o, c] of stops) {
    const st = document.createElementNS(NS, "stop");
    st.setAttribute("offset", String(o));
    st.setAttribute("stop-color", c);
    g.append(st);
  }
  const mask = document.createElementNS(NS, "mask");
  mask.id = `mj-${key}-mask`;
  mask.setAttribute("maskUnits", "userSpaceOnUse");
  setAll(mask, { x: vb.x, y: vb.y, width: vb.width, height: vb.height });
  const copy = document.createElementNS(NS, "g");
  for (const c of [...s.children].filter((c) => c.tagName !== "defs")) copy.append(c.cloneNode(true));
  // 型：色の部分は白（見せる）、残す地の色は黒（見せない）。写しの中の id は付け替え、写しの中の use は写しの中を指す
  // （元の id のままだと、use が色を消した本体のほうを指して型が欠ける：FluffyStuff の 1 筒・2 筒・1 索）
  const ids = new Set();
  for (const e of copy.querySelectorAll("[id]")) {
    ids.add(e.id);
    e.id = `mjm-${e.id}`;
  }
  for (const e of copy.querySelectorAll("use")) {
    const h = e.getAttributeNS(XL, "href") ?? e.getAttribute("href");
    if (h?.startsWith("#") && ids.has(h.slice(1))) {
      if (e.hasAttributeNS(XL, "href")) e.setAttributeNS(XL, "xlink:href", `#mjm-${h.slice(1)}`);
      else e.setAttribute("href", `#mjm-${h.slice(1)}`);
    }
  }
  for (const e of copy.querySelectorAll("*")) mapEl(e, (c, raw) => (body.includes(c) ? "#ffffff" : keep.includes(c) ? "#000000" : raw));
  mask.append(copy);
  defsOf(s).append(g, mask);
  for (const e of bodyEls(s)) mapEl(e, (c) => (body.includes(c) ? "none" : null));
  const r = document.createElementNS(NS, "rect");
  setAll(r, { x: vb.x, y: vb.y, width: vb.width, height: vb.height });
  r.setAttribute("fill", `url(#mj-${key})`);
  r.setAttribute("mask", `url(#mj-${key}-mask)`);
  s.append(r);
}

/**
 * 牌の絵の色を替える（DOM の要る関数。ブラウザの中で使う）。
 *   text：元の牌の SVG の中身。set：{ body: 色の部分の色の一覧, keep: 残す地の色の一覧 }。color：COLORS の 1 つ（"Red"・"Silver"・"Gold"・"Rainbow"）
 *   frame：色の部分がない牌（白）のとき true。二重の枠（addDoubleFrame）を足し、その枠を色の部分として同じ塗り方にかける
 * 返すのは色を替えた SVG（XMLSerializer の文字列。先頭の xml の宣言と説明の行は付けない）。
 * 設定にない色などがあったら、黙って残さずに Error を投げて止まる（problems の中身を全部書く）。
 */
export function recolorSvg(text, set, color, { frame = false } = {}) {
  const paint = PAINTS[color];
  if (!paint) throw new Error(`作る色が分からない：${color}（${COLORS.join("・")} のどれか）`);
  const bad = problems(text, set, { frame });
  if (bad.length) throw new Error(`色を替えずに止めた（${bad.length} 件）：\n${bad.map((b) => `  - ${b}`).join("\n")}`);
  const doc = new DOMParser().parseFromString(text, "image/svg+xml");
  if (doc.documentElement.localName !== "svg" || doc.querySelector("parsererror")) throw new Error("SVG として読めない");
  const s = document.importNode(doc.documentElement, true);
  document.body.append(s);
  try {
    if (frame) addDoubleFrame(s, normColor(set.body[0]));
    const body = set.body.map(normColor);
    if (paint.type === "solid") for (const e of bodyEls(s)) mapEl(e, (c) => (body.includes(c) ? paint.color : null));
    else paintFlow(s, color.toLowerCase(), paint.stops, set);
    return new XMLSerializer().serializeToString(s);
  } finally {
    s.remove();
  }
}
