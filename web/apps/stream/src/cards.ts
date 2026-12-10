// 卓の上の「席の帯」（STREAM_UI §3.2）：席ごとのプレイヤーの札と、その席の最後の判断の「判断カード」。
// 判断カードは注釈（D-022）をそのまま並べるだけ：選んだ行動、確率の高い順に上位 4 件、価値、選んだ行動が最大確率でないか。
// 視点は回さない。並びは画面の上の席の位置に合わせる（左の席 → 左、右の席 → 右、下の席 → 真ん中）
import type { Annotation, TableView } from "@mj/log-types";
import { WIND_JA, actionLabel, relPos, tilesNow } from "@mj/render-2d";
import type { PredictCandidate, PredictEntry } from "@mj/table-model";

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
  /**
   * その局の今の時点までの、選んだ行動の候補に点数の移動の期待値（delta）のある最後の判断（どの席の判断でもよい）。
   * 返すのは判断した席と、その候補（delta・rank は判断した席から見た並び）
   */
  latestChosen(kyoku: number, event: number): { seat: number; event: number; cand: PredictCandidate } | undefined {
    let best: { seat: number; event: number; cand: PredictCandidate } | undefined;
    for (const e of this.entries) {
      if (e.kyoku_idx !== kyoku || e.event_idx > event) continue;
      const c = e.predict.candidates?.find((x) => x.action === e.decision);
      if (!c?.delta) continue;
      if (!best || e.event_idx > best.event || (e.event_idx === best.event && e.seat > best.seat)) best = { seat: e.seat, event: e.event_idx, cand: c };
    }
    return best;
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

/**
 * 候補の放銃の確率の、相手ごとの内訳（LOG_FORMAT §6.1 の deal_in_by。判断した席から見た相対の席 1〜の順）。
 * 相対の席 r の相手は絶対席 (判断した席 + r) mod 人数（三麻の空いた位置は画面の配置だけで、席の番号にはない）。
 * 相手は、画面の席の札と同じ矢印（画面の上の位置）と風で示す。値は注釈のまま（計算しない）
 */
function dealByEl(by: number[], seat: number, view: TableView, viewSeat: number, runName: string | null): HTMLElement | null {
  const n = view.seats.length;
  if (by.length !== n - 1) return null;
  const box = document.createElement("span");
  box.className = "drow-by";
  box.dataset.part = "deal-in-by";
  box.title = "放銃の確率の相手ごとの内訳（矢印と風は席の札と同じ）";
  if (dealByLayout === "inline") box.append(document.createTextNode("（"));
  by.forEach((p, i) => {
    if (i > 0 && dealByLayout === "inline") box.append(document.createTextNode("・"));
    const rel = i + 1;
    const target = (seat + rel) % n;
    const s = view.seats[target];
    if (!s) return;
    const pos = relPos(target, viewSeat, n);
    const x = document.createElement("span");
    x.className = "drow-by-seat";
    x.dataset.seat = String(target);
    x.dataset.rel = String(rel);
    x.dataset.pos = String(pos);
    x.dataset.level = p >= 0.1 ? "high" : p >= 0.03 ? "mid" : "low";
    x.title = displayName(s.name, runName).long;
    // inline は詰めて（「←南2%」）、stack は空けて（「←南 2%」）
    x.textContent = `${ARROW[pos]}${WIND_JA[s.wind] ?? s.wind}${dealByLayout === "inline" ? "" : " "}${pc(p)}`;
    box.append(x);
  });
  if (dealByLayout === "inline") box.append(document.createTextNode("）"));
  return box;
}

/**
 * 放銃の相手ごとの内訳の並べ方（?dealby=inline|stack）。既定は inline（合計の後ろに 1 行：行の高さが変わらず、1920×1080 でもカードに収まる。
 * stack は合計の下に 1 人 1 行で、1920×1080 では行が伸びてカードからはみ出す。2026-12-10 の写しの見比べ）
 */
let dealByLayout: "stack" | "inline" = "inline";
export function setDealByLayout(v: string | null): void {
  dealByLayout = v === "stack" ? "stack" : "inline";
}

function cardEl(a: Annotation, fresh: boolean, pred: PredictEntry | undefined, view: TableView, viewSeat: number, runName: string | null): HTMLElement {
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
    // 相手ごとの放銃の確率（deal_in_by）のある注釈か（s2d の案 1 のモデル。ない注釈は今までどおり合計だけ）
    const withBy = !!pred?.predict.candidates?.some((c) => Array.isArray(c.deal_in_by));
    if (withBy) card.dataset.dealInBy = "1";
    for (const [i, [act, p]] of policy.slice(0, TOP).entries()) {
      const row = document.createElement("div");
      row.className = act === a.decision ? "drow drow-chosen" : "drow";
      row.dataset.action = act;
      if (pred?.predict.candidates) row.classList.add("drow-reads");
      const rank = document.createElement("span");
      rank.className = "drow-rank";
      rank.textContent = i === 0 ? "★" : String(i + 1);
      const bar = document.createElement("span");
      bar.className = "drow-bar";
      const fill = document.createElement("i");
      fill.style.width = `${Math.max(1, Math.round(p * 100))}%`;
      bar.append(fill);
      // 候補の行の確信度は棒だけで見せる（数字は放銃の欄と重なるので出さない。2026-12-10 オーナー。カードの右上の選んだ行動の数字は残す）
      bar.title = p >= 0.995 ? "100%" : p < 0.005 ? "0%" : `${(p * 100).toFixed(0)}%`;
      row.dataset.p = String(p);
      row.append(rank, actionEl(act), bar);
      if (pred?.predict.candidates) {
        // 候補ごとの放銃の確率（打牌・立直の候補だけ。鳴き・見送りなどは空ける）
        const cand = pred.predict.candidates.find((c) => c.action === act);
        const di = cand?.deal_in;
        const d = document.createElement("span");
        d.className = "drow-deal";
        if (typeof di === "number") {
          d.dataset.part = "deal-in";
          d.dataset.level = di >= 0.1 ? "high" : di >= 0.03 ? "mid" : "low";
          const total = document.createElement("span");
          total.className = "drow-deal-total";
          total.innerHTML = `<small>放銃</small>${pc(di)}`;
          d.append(total);
        }
        // 相手ごとの内訳（deal_in_by のあるモデルだけ）：合計と同じ列に、右そろえで（DEAL_BY：stack は合計の下に 1 人 1 行、
        // inline は合計の後ろに「（←南 2%・↓西 10%）」）。合計が 1% 未満なら出さない（0% の並びは出さない）
        if (withBy) {
          row.classList.add("drow-withby", `drow-by-${dealByLayout}`);
          const by = cand?.deal_in_by;
          const e = Array.isArray(by) && typeof di === "number" && di >= 0.005 ? dealByEl(by, a.seat, view, viewSeat, runName) : null;
          if (e) d.append(e);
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

/** 点数（整数の点）の表記：+1,230・−450・±0 */
const pts = (v: number): string => {
  const r = Math.round(v);
  return r === 0 ? "±0" : r > 0 ? `+${r.toLocaleString("ja-JP")}` : `−${(-r).toLocaleString("ja-JP")}`;
};

// ---- ③ の点の予測の見せ方（2026-12-10 オーナー）。候補に margin_by（各相手との点差の変化の期待値）のある注釈だけ。値は注釈のまま ----

/**
 * 見立ての置き場（?outlook=seat|strip）。seat：判断した席の名前の行に「西の見立て 対東 … 対南 …」、各席の名前の行にその席の着順の確率。
 * strip：席の帯の上に 1 行（「西の見立て｜点差 …｜着順 …」）
 */
let outlookLayout: "seat" | "strip" = "strip";
export function setOutlookLayout(v: string | null): void {
  // 既定は strip（2026-12-10 の写しの見比べ：seat は 1920×1080 で名前の行に入りきらず、名前・着順・点差が切れた）
  outlookLayout = v === "seat" ? "seat" : "strip";
}

const hasMargin = (c: PredictCandidate | undefined): boolean => !!c && Array.isArray(c.margin_by);

/** 相手の札（画面の席の札と同じ矢印と風） */
function oppTag(target: number, view: TableView, viewSeat: number): string {
  const s = view.seats[target];
  return `${ARROW[relPos(target, viewSeat, view.seats.length)]}${s ? (WIND_JA[s.wind] ?? s.wind) : "?"}`;
}

/** 着順への寄与の表記（符号つき、小数 2 桁） */
const gain = (v: number): string => (Math.abs(v) < 0.005 ? "±0.00" : `${v > 0 ? "+" : "−"}${Math.abs(v).toFixed(2)}`);
const signOf = (v: number, eps: number) => (v > eps ? "plus" : v < -eps ? "minus" : "zero");

/** 各相手との点差（判断した席 seat から見た margin_by。相対の席 1〜）：「←東 +1,200・↓南 −300」。vs：「対」を付ける */
function marginEl(by: number[], seat: number, view: TableView, viewSeat: number, vs: boolean): HTMLElement {
  const n = view.seats.length;
  const box = document.createElement("span");
  box.className = "mg";
  box.dataset.part = "margin";
  by.forEach((v, i) => {
    const target = (seat + i + 1) % n;
    const x = document.createElement("span");
    x.className = "mg-opp";
    x.dataset.seat = String(target);
    x.dataset.sign = signOf(v, 0.5);
    x.textContent = `${vs ? "対" : ""}${oppTag(target, view, viewSeat)}${vs ? " " : ""}${pts(v)}`;
    box.append(x);
  });
  box.title = "各相手との点差の変化の期待値（自分の点数の移動 − その相手の点数の移動。この局の終わりまで）";
  return box;
}

/** 1 席の着順の確率：「1位 45% 2位 35% 3位 20%」（期待の着順は指を合わせたとき） */
function rankDistEl(probs: number[], expected: number | undefined): HTMLElement {
  const x = document.createElement("span");
  x.className = "rk";
  x.dataset.part = "rank-dist";
  x.innerHTML = probs.map((p, i) => `<b data-rank="${i + 1}">${i + 1}位 ${pc(p)}</b>`).join("");
  x.title = `半荘の最後の着順の確率${typeof expected === "number" ? `（期待の着順 ${expected.toFixed(2)}）` : ""}`;
  return x;
}

/** 「西の見立て」の札 */
function viewerEl(view: TableView, seat: number): HTMLElement {
  const s = view.seats[seat];
  const x = document.createElement("span");
  x.className = "viewer";
  x.dataset.part = "viewer";
  x.dataset.seat = String(seat);
  x.textContent = `${s ? (WIND_JA[s.wind] ?? s.wind) : "?"}の見立て`;
  x.title = "この値は、この席の AI が直前の判断で出した予測（選んだ候補の値）";
  return x;
}

/** 見立ての帯（strip）：席の帯の上に 1 行 */
function stripEl(view: TableView, viewSeat: number, chosen: { seat: number; cand: PredictCandidate }): HTMLElement {
  const n = view.seats.length;
  const box = document.createElement("div");
  box.className = "olstrip";
  box.dataset.part = "outlook-strip";
  box.append(viewerEl(view, chosen.seat));
  const mg = document.createElement("span");
  mg.className = "olstrip-sec";
  mg.innerHTML = "<small>点差</small>";
  mg.append(marginEl(chosen.cand.margin_by!, chosen.seat, view, viewSeat, true));
  box.append(mg);
  const probs = chosen.cand.rank;
  if (probs) {
    const rk = document.createElement("span");
    rk.className = "olstrip-sec";
    rk.innerHTML = "<small>着順</small>";
    // 席の帯と同じ並び（← ↓ → ↑）
    const seats = view.seats.map((x) => x.seat).sort((a, b) => ORDER.indexOf(relPos(a, viewSeat, n)) - ORDER.indexOf(relPos(b, viewSeat, n)));
    for (const s of seats) {
      const rel = (s - chosen.seat + n) % n;
      const p = probs[rel];
      if (!p) continue;
      const one = document.createElement("span");
      one.className = "olstrip-seat";
      one.dataset.seat = String(s);
      one.textContent = oppTag(s, view, viewSeat);
      one.append(rankDistEl(p, chosen.cand.rank_expected?.[rel]));
      rk.append(one);
    }
    box.append(rk);
  }
  return box;
}

/** 席の名前の行（seat）：判断した席は「西の見立て 対東 … 対南 …」、各席はその席の着順の確率 */
function seatOutlook3El(view: TableView, seat: number, viewSeat: number, chosen: { seat: number; cand: PredictCandidate }): HTMLElement | null {
  const n = view.seats.length;
  const rel = (seat - chosen.seat + n) % n;
  const box = document.createElement("span");
  box.className = "ol ol3";
  box.dataset.part = "outlook";
  box.dataset.seat = String(seat);
  if (seat === chosen.seat) {
    box.append(viewerEl(view, seat), marginEl(chosen.cand.margin_by!, chosen.seat, view, viewSeat, true));
  }
  const p = chosen.cand.rank?.[rel];
  if (p) box.append(rankDistEl(p, chosen.cand.rank_expected?.[rel]));
  return box.childElementCount > 0 ? box : null;
}

/**
 * ③ の判断カード（margin_by のある注釈）：候補ごとに「放銃」「点差への寄与」「着順への寄与」を 1 行で。
 * simple（今判断している席でない左右のカード）：候補は 3 つ、確信度の棒・順番の数字・放銃の相手ごとの内訳・価値の行を省く
 */
function card3El(a: Annotation, fresh: boolean, pred: PredictEntry, view: TableView, viewSeat: number, runName: string | null, simple: boolean): HTMLElement {
  const card = document.createElement("div");
  card.className = `dcard dcard3${fresh ? " dcard-fresh" : ""}${simple ? " dcard3-simple" : ""}`;
  card.dataset.part = "decision-card";
  card.dataset.seat = String(a.seat);
  card.dataset.event = String(a.event_idx);
  card.dataset.view = simple ? "simple" : "full";
  card.dataset.reads = "1";
  const policy = [...(a.policy ?? [])].sort((x, y) => y[1] - x[1]);
  const chosenP = policy.find(([act]) => act === a.decision)?.[1] ?? null;
  const head = document.createElement("div");
  head.className = "dcard-head";
  const label = document.createElement("span");
  label.className = "dcard-label";
  label.textContent = fresh ? "いまの判断" : "前の判断";
  head.append(label, actionEl(a.decision));
  if (chosenP !== null && !simple) {
    const p = document.createElement("span");
    p.className = "dcard-p";
    // 価値は見出しの行に（行を 1 つ空けて、候補 4 つを見立ての帯の下でも収める）
    p.innerHTML = `${typeof a.value === "number" ? `<small class="dcard-value">価値 ${a.value >= 0 ? "+" : ""}${a.value.toFixed(2)}</small>` : ""}${Math.round(chosenP * 100)}%`;
    head.append(p);
  }
  card.append(head);
  const list = document.createElement("div");
  list.className = "dcard-list";
  const cols = document.createElement("div");
  cols.className = "drow3 drow3-cols";
  cols.innerHTML = `${simple ? "" : "<span></span>"}<span></span>${simple ? "" : "<span></span>"}<span>放銃</span><span>点差への寄与</span><span>着順</span>`;
  list.append(cols);
  for (const [i, [act, p]] of policy.slice(0, simple ? 3 : TOP).entries()) {
    const cand = pred.predict.candidates?.find((c) => c.action === act);
    const row = document.createElement("div");
    row.className = act === a.decision ? "drow3 drow-chosen" : "drow3";
    row.dataset.action = act;
    if (!simple) {
      const rank = document.createElement("span");
      rank.className = "drow-rank";
      rank.textContent = i === 0 ? "★" : String(i + 1);
      row.append(rank);
    }
    row.append(actionEl(act));
    if (!simple) {
      const bar = document.createElement("span");
      bar.className = "drow-bar";
      const fill = document.createElement("i");
      fill.style.width = `${Math.max(1, Math.round(p * 100))}%`;
      bar.append(fill);
      bar.title = `${Math.round(p * 100)}%`;
      row.append(bar);
    }
    // 放銃（合計。詳しいカードは相手ごとの内訳も）
    const d = document.createElement("span");
    d.className = "drow3-deal";
    const di = cand?.deal_in;
    if (typeof di === "number") {
      d.dataset.part = "deal-in";
      d.dataset.level = di >= 0.1 ? "high" : di >= 0.03 ? "mid" : "low";
      d.textContent = pc(di);
      if (!simple && Array.isArray(cand?.deal_in_by) && di >= 0.005) {
        const prev = dealByLayout;
        dealByLayout = "inline";
        const e = dealByEl(cand!.deal_in_by!, a.seat, view, viewSeat, runName);
        dealByLayout = prev;
        // ③ のカードは括弧を付けない（幅を詰める）
        if (e?.firstChild?.nodeType === Node.TEXT_NODE) e.firstChild.remove();
        if (e?.lastChild?.nodeType === Node.TEXT_NODE) e.lastChild.remove();
        if (e) d.append(e);
      }
    }
    // 点差への寄与（各相手、注釈の margin_by のまま）
    const m = document.createElement("span");
    m.className = "drow3-margin";
    if (cand?.margin_by) m.append(marginEl(cand.margin_by, a.seat, view, viewSeat, false));
    // 着順への寄与
    const g = document.createElement("span");
    g.className = "drow3-gain";
    if (typeof cand?.rank_gain === "number") {
      g.dataset.part = "rank-gain";
      g.dataset.sign = signOf(cand.rank_gain, 0.005);
      g.textContent = gain(cand.rank_gain);
      g.title = "着順への寄与（この候補を選んだときの、自分の着順の点の期待値の見込みの変化）";
    }
    row.append(d, m, g);
    list.append(row);
  }
  card.append(list);
  return card;
}

/**
 * ③：その席のこの局の点数の移動の期待値と、半荘の最後の着順の予測（直前の判断の注釈の、選んだ候補の delta・rank のまま。計算しない）。
 * delta・rank は判断した席から見た並び：画面の席 s は相対の席 (s − 判断した席) mod 人数
 */
function outlookEl(view: TableView, seat: number, chosen: { seat: number; cand: PredictCandidate }): HTMLElement | null {
  const n = view.seats.length;
  const rel = (seat - chosen.seat + n) % n;
  const d = chosen.cand.delta?.[rel];
  const r = chosen.cand.rank?.[rel];
  const e = chosen.cand.rank_expected?.[rel];
  if (typeof d !== "number" && typeof e !== "number") return null;
  const box = document.createElement("span");
  box.className = "ol";
  box.dataset.part = "outlook";
  box.dataset.seat = String(seat);
  if (typeof d === "number") {
    const x = document.createElement("span");
    x.className = "ol-delta";
    x.dataset.part = "outlook-delta";
    x.dataset.sign = d > 0.5 ? "plus" : d < -0.5 ? "minus" : "zero";
    x.title = "この局の点数の移動の期待値（直前の判断の AI の予測）";
    x.innerHTML = `<small>点</small>${pts(d)}`;
    box.append(x);
  }
  // 着順の予測：期待の着順（注釈の値のまま。2026-12-10 オーナー：画面では計算しない）。指を合わせると 1 位〜の確率（注釈の値のまま）
  if (typeof e === "number") {
    const x = document.createElement("span");
    x.className = "ol-rank";
    x.dataset.part = "outlook-rank";
    const dist = r && r.length > 0 ? `：${r.map((p, i) => `${i + 1}位 ${pc(p)}`).join("・")}` : "";
    x.title = `半荘の最後の着順の予測（直前の判断の AI の予測）${dist}`;
    x.innerHTML = `<small>着順</small>${e.toFixed(1)}`;
    box.append(x);
  }
  return box;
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
  const chosen = reads ? reads.latestChosen(view.kyoku_idx, view.event_idx) : undefined;
  // ③ の新しい見せ方：直前の判断の注釈に margin_by がある（ない注釈は今までどおり）
  const v3 = chosen && hasMargin(chosen.cand) ? chosen : undefined;
  // 今判断している席：一番新しい判断の席（そのカードを詳しく、左右は簡易に）
  let deciding = -1;
  let decidingEvent = -1;
  for (const [seat, a] of last) if (a.event_idx > decidingEvent) [deciding, decidingEvent] = [seat, a.event_idx];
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
    if (v3) {
      if (outlookLayout === "seat") {
        const o = seatOutlook3El(view, s.seat, viewSeat, v3);
        if (o) head.append(o);
      }
    } else if (chosen) {
      const o = outlookEl(view, s.seat, chosen);
      if (o) head.append(o);
    }
    panel.append(head);
    const a = last.get(s.seat);
    const pa = a ? reads?.at(a) : undefined;
    if (a && pa && pa.predict.candidates?.some(hasMargin)) panel.append(card3El(a, a.event_idx === view.event_idx, pa, view, viewSeat, runName, s.seat !== deciding));
    else if (a) panel.append(cardEl(a, a.event_idx === view.event_idx, pa, view, viewSeat, runName));
    else {
      const none = document.createElement("div");
      none.className = "dcard dcard-none";
      none.textContent = "まだ判断なし";
      panel.append(none);
    }
    frag.append(panel);
  }
  if (v3 && outlookLayout === "strip") {
    frag.prepend(stripEl(view, viewSeat, v3));
    host.dataset.strip = "1";
  } else delete host.dataset.strip;
  host.replaceChildren(frag);
  host.style.setProperty("--cols", String(n));
}
