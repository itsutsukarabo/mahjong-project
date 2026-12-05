// 卓の上の「席の帯」（STREAM_UI §3.2）：席ごとのプレイヤーの札と、その席の最後の判断の「判断カード」。
// 判断カードは注釈（D-022）をそのまま並べるだけ：選んだ行動、確率の高い順に上位 4 件、価値、選んだ行動が最大確率でないか。
// 視点は回さない。並びは画面の上の席の位置に合わせる（左の席 → 左、右の席 → 右、下の席 → 真ん中）
import type { Annotation, TableView } from "@mj/log-types";
import { WIND_JA, actionLabel, relPos, tilesNow } from "@mj/render-2d";
import type { PredictEntry } from "@mj/table-model";

/**
 * AI の読み（STREAM_UI §3.2.1、LOG_FORMAT §6.1 の predict）。注釈の predict は見えている情報だけから出した予測なので配信に出してよい
 * （本当の値・相手の手牌・山は出さない）。エンジンの注釈の型は predict を持たないので、注釈の文を @mj/table-model の
 * parsePredictEntries で読み、(kyoku_idx, event_idx, seat) のキーで判断カードと結び付ける
 */
export class StreamReads {
  private readonly byKey = new Map<string, PredictEntry>();
  constructor(readonly entries: PredictEntry[]) {
    for (const e of entries) this.byKey.set(`${e.kyoku_idx}:${e.event_idx}:${e.seat}`, e);
  }
  get size(): number {
    return this.entries.length;
  }
  at(a: Pick<Annotation, "kyoku_idx" | "event_idx" | "seat">): PredictEntry | undefined {
    return this.byKey.get(`${a.kyoku_idx}:${a.event_idx}:${a.seat}`);
  }
  /** その局の、その席の今の時点までの最後の読み（reads か winner のあるもの） */
  latest(kyoku: number, event: number, seat: number): PredictEntry | undefined {
    let best: PredictEntry | undefined;
    for (const e of this.entries) {
      if (e.kyoku_idx !== kyoku || e.seat !== seat || e.event_idx > event) continue;
      if (!e.predict.reads && !e.predict.winner) continue;
      if (!best || e.event_idx > best.event_idx) best = e;
    }
    return best;
  }
}

/** 確率の表記（整数の %。0.5% 未満は「<1%」） */
const pc = (p: number): string => (p >= 0.995 ? "100%" : p < 0.005 ? "<1%" : `${Math.round(p * 100)}%`);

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

function cardEl(a: Annotation, fresh: boolean, pred: PredictEntry | undefined): HTMLElement {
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
    if (pred?.predict.candidates) card.dataset.reads = "1";
    list.className = "dcard-list";
    for (const [i, [act, p]] of policy.slice(0, TOP).entries()) {
      const row = document.createElement("div");
      row.className = act === a.decision ? "drow drow-chosen" : "drow";
      if (pred?.predict.candidates) row.classList.add("drow-reads");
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
      if (pred?.predict.candidates) {
        // 候補ごとの放銃の確率（打牌・立直の候補だけ。鳴き・見送りなどは空ける）
        const di = pred.predict.candidates.find((c) => c.action === act)?.deal_in;
        const d = document.createElement("span");
        d.className = "drow-deal";
        if (typeof di === "number") {
          d.dataset.part = "deal-in";
          d.dataset.level = di >= 0.1 ? "high" : di >= 0.03 ? "mid" : "low";
          d.innerHTML = `<small>放銃</small>${pc(di)}`;
        }
        row.append(d);
      }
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

/** 名前の行の右の、AI（下の席）の読み：他家は聴牌の確率の目盛りと和了の確率、下の席は自分の和了と流局の確率 */
function readsEl(view: TableView, seat: number, viewSeat: number, e: PredictEntry): HTMLElement | null {
  const n = view.seats.length;
  const rel = (seat - viewSeat + n) % n;
  const box = document.createElement("span");
  box.className = "rd";
  box.dataset.part = "reads";
  box.dataset.seat = String(seat);
  const win = e.predict.winner;
  if (rel !== 0) {
    const r = e.predict.reads?.find((x) => x.seat_rel === rel);
    if (r && typeof r.tenpai === "number") {
      const riichi = !!view.seats[seat]?.riichi;
      const t = document.createElement("span");
      t.className = "rd-tenpai";
      t.dataset.part = "read-tenpai";
      // 立直していない相手を聴牌 50% 以上と読んだ（察知）
      t.dataset.level = riichi ? "riichi" : r.tenpai >= 0.5 ? "high" : "low";
      const meter = document.createElement("span");
      meter.className = "rd-meter";
      const fill = document.createElement("i");
      fill.style.width = `${Math.max(2, Math.round(r.tenpai * 100))}%`;
      meter.append(fill);
      t.innerHTML = "<small>聴牌</small>";
      t.append(meter, document.createTextNode(pc(r.tenpai)));
      box.append(t);
    }
  }
  if (win && win.length === n + 1 && typeof win[rel] === "number") {
    const w = document.createElement("span");
    w.className = "rd-win";
    w.dataset.part = "read-win";
    w.innerHTML = `<small>和了</small>${pc(win[rel]!)}`;
    box.append(w);
    if (rel === 0 && typeof win[n] === "number") {
      const r = document.createElement("span");
      r.className = "rd-win";
      r.dataset.part = "read-ryukyoku";
      r.innerHTML = `<small>流局</small>${pc(win[n]!)}`;
      box.append(r);
    }
  }
  return box.childElementCount > 0 ? box : null;
}

/** 席の帯を描く。reads を渡すと AI の読み（予測）も出す（?reads=0 で渡さない） */
export function renderSeatBand(host: HTMLElement, view: TableView, all: Annotation[], viewSeat: number, runName: string | null, reads: StreamReads | null = null): void {
  const n = view.seats.length;
  const last = lastDecisions(all, view);
  const mine = reads ? reads.latest(view.kyoku_idx, view.event_idx, viewSeat) : undefined;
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
    if (mine) {
      const r = readsEl(view, s.seat, viewSeat, mine);
      if (r) head.append(r);
    }
    panel.append(head);
    const a = last.get(s.seat);
    if (a) panel.append(cardEl(a, a.event_idx === view.event_idx, reads?.at(a)));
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
