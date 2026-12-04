// 卓の上の「席の帯」（STREAM_UI §3.2）：席ごとのプレイヤーの札と、その席の最後の判断の「判断カード」。
// 判断カードは注釈（D-022）をそのまま並べるだけ：選んだ行動、確率の高い順に上位 4 件、価値、選んだ行動が最大確率でないか。
// 視点は回さない。並びは画面の上の席の位置に合わせる（左の席 → 左、右の席 → 右、下の席 → 真ん中）
import type { Annotation, TableView } from "@mj/log-types";
import { WIND_JA, actionLabel, relPos, tilesNow } from "@mj/render-2d";

/** 牌譜の players の name（学習のセッションが席ごとのモデルを書く予定：s1a@u2066・pool@u1700・rulebot）を見せる名前に */
export function displayName(raw: string, runName: string | null): { short: string; long: string } {
  if (raw === "rulebot") return { short: "ボット", long: "ルールベースのボット" };
  const m = /^(.+)@u0*(\d+)$/.exec(raw);
  if (m) {
    const u = `u${m[2]}`;
    if (m[1] === "pool") return { short: `過去 ${u}`, long: `過去の AI（${u}）` };
    if (runName && m[1] === runName) return { short: `AI ${u}`, long: `最新の AI（${u}）` };
    return { short: `${m[1]} ${u}`, long: `AI（${m[1]} ${u}）` };
  }
  return { short: raw, long: raw };
}

const ARROW: Record<number, string> = { 0: "↓", 1: "→", 2: "↑", 3: "←" };
/** 帯の中の並び（左から）：左の席・上の席・下の席・右の席 */
const ORDER = [3, 2, 0, 1];
const TOP = 4;

function tilesOf(tiles: string[], cls: string): HTMLElement {
  const box = document.createElement("span");
  box.className = cls;
  for (const t of tiles) box.append(tilesNow().render(t));
  return box;
}

/** 行動の表記（「打 [5p]」「立直 [5p]」「ポン [5p][5p]」「見送り」） */
function actionEl(action: string): HTMLElement {
  const a = actionLabel(action);
  const box = document.createElement("span");
  box.className = "act";
  const verb = document.createElement("span");
  verb.className = "act-verb";
  verb.textContent = a.verb;
  box.append(verb);
  if (a.tiles.length > 0) box.append(tilesOf(a.tiles, "act-tiles"));
  if (a.tsumogiri || a.extra) {
    const x = document.createElement("span");
    x.className = "act-extra";
    x.textContent = a.tsumogiri ? "ツモ切り" : a.extra;
    box.append(x);
  }
  return box;
}

/** その局の、その席の最後の判断（今の時点まで） */
export function lastDecisions(all: Annotation[], view: TableView): Map<number, Annotation> {
  const out = new Map<number, Annotation>();
  for (const a of all) {
    if (a.kyoku_idx !== view.kyoku_idx || a.event_idx > view.event_idx) continue;
    const prev = out.get(a.seat);
    if (!prev || a.event_idx >= prev.event_idx) out.set(a.seat, a);
  }
  return out;
}

function cardEl(a: Annotation, fresh: boolean): HTMLElement {
  const card = document.createElement("div");
  card.className = fresh ? "dcard dcard-fresh" : "dcard";
  card.dataset.part = "decision-card";
  card.dataset.seat = String(a.seat);
  card.dataset.event = String(a.event_idx);
  const policy = [...(a.policy ?? [])].sort((x, y) => y[1] - x[1]);
  const best = policy[0];
  const chosenP = policy.find(([act]) => act === a.decision)?.[1] ?? null;
  const differs = best !== undefined && chosenP !== null && chosenP < best[1];
  const head = document.createElement("div");
  head.className = "dcard-head";
  const label = document.createElement("span");
  label.className = "dcard-label";
  label.textContent = fresh ? "いまの判断" : "前の判断";
  head.append(label, actionEl(a.decision));
  if (chosenP !== null) {
    const p = document.createElement("span");
    p.className = "dcard-p";
    p.textContent = `${Math.round(chosenP * 100)}%`;
    head.append(p);
  }
  card.append(head);
  if (policy.length > 0) {
    const list = document.createElement("div");
    list.className = "dcard-list";
    for (const [i, [act, p]] of policy.slice(0, TOP).entries()) {
      const row = document.createElement("div");
      row.className = act === a.decision ? "drow drow-chosen" : "drow";
      const rank = document.createElement("span");
      rank.className = "drow-rank";
      rank.textContent = i === 0 ? "★" : String(i + 1);
      const bar = document.createElement("span");
      bar.className = "drow-bar";
      const fill = document.createElement("i");
      fill.style.width = `${Math.max(1, Math.round(p * 100))}%`;
      bar.append(fill);
      const pct = document.createElement("span");
      pct.className = "drow-p";
      pct.textContent = p >= 0.995 ? "100%" : p < 0.005 ? "0%" : `${(p * 100).toFixed(0)}%`;
      row.append(rank, actionEl(act), bar, pct);
      list.append(row);
    }
    card.append(list);
  } else if (a.choices && a.choices.length > 0) {
    // 確率のない打ち手（ルールベースのボット）：選択肢を並べるだけ（選んだ行動は黄色）
    const list = document.createElement("div");
    list.className = "dcard-list";
    list.dataset.part = "choices";
    const note = document.createElement("div");
    note.className = "drow-note";
    note.textContent = `選択肢 ${a.choices.length} 件（ボットは確率を出さない）`;
    list.append(note);
    const chosenFirst = [a.decision, ...a.choices.filter((c) => c !== a.decision)];
    for (const act of chosenFirst.slice(0, TOP - 1)) {
      const row = document.createElement("div");
      row.className = act === a.decision ? "drow drow-plain drow-chosen" : "drow drow-plain";
      const mark = document.createElement("span");
      mark.className = "drow-rank";
      mark.textContent = act === a.decision ? "▶" : "・";
      row.append(mark, actionEl(act));
      list.append(row);
    }
    card.append(list);
  }
  const foot = document.createElement("div");
  foot.className = "dcard-foot";
  if (typeof a.value === "number") {
    const v = document.createElement("span");
    v.className = "dcard-value";
    v.textContent = `価値 ${a.value >= 0 ? "+" : ""}${a.value.toFixed(2)}`;
    foot.append(v);
  }
  if (differs) {
    const d = document.createElement("span");
    d.className = "dcard-differs";
    d.dataset.part = "differs";
    d.textContent = "最大確率ではない手を選んだ";
    foot.append(d);
  }
  card.append(foot);
  return card;
}

/** 席の帯を描く */
export function renderSeatBand(host: HTMLElement, view: TableView, all: Annotation[], viewSeat: number, runName: string | null): void {
  const n = view.seats.length;
  const last = lastDecisions(all, view);
  const panels = view.seats
    .map((s) => ({ s, p: relPos(s.seat, viewSeat, n) }))
    .sort((a, b) => ORDER.indexOf(a.p) - ORDER.indexOf(b.p));
  const frag = document.createDocumentFragment();
  for (const { s, p } of panels) {
    const panel = document.createElement("section");
    panel.className = `seatp seatp-${p}`;
    panel.dataset.seat = String(s.seat);
    const name = displayName(s.name, runName);
    const head = document.createElement("div");
    head.className = "seatp-head";
    head.innerHTML = `<span class="seatp-arrow">${ARROW[p]}</span><span class="seatp-wind">${WIND_JA[s.wind] ?? s.wind}${s.seat === view.oya ? "<i>親</i>" : ""}</span>`;
    const nm = document.createElement("span");
    nm.className = "seatp-name";
    nm.dataset.part = "seat-name";
    nm.textContent = name.long;
    head.append(nm);
    panel.append(head);
    const a = last.get(s.seat);
    if (a) panel.append(cardEl(a, a.event_idx === view.event_idx));
    else {
      const none = document.createElement("div");
      none.className = "dcard dcard-none";
      none.textContent = "まだ判断なし";
      panel.append(none);
    }
    frag.append(panel);
  }
  host.replaceChildren(frag);
  host.style.setProperty("--cols", String(n));
}
