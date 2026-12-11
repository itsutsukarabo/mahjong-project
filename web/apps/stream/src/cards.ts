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


// ---- ③ の点の予測の見せ方（2026-12-10・11 オーナー。STREAM_UI §3.2.1）。注釈の gap・rank・value_outlook のまま ----
// 全員の点数の移動をそのまま並べる形（「点 +16,758」）は、どの注釈でも出さない（2026-12-11 オーナー）

/** ③ の欄（gap か rank）のある候補か */
const has3 = (c: PredictCandidate | undefined): boolean => !!c && (Array.isArray(c.gap) || !!c.rank);

/** 相手の札（画面の席の札と同じ矢印と風） */
function oppTag(target: number, view: TableView, viewSeat: number): string {
  const s = view.seats[target];
  return `${ARROW[relPos(target, viewSeat, view.seats.length)]}${s ? (WIND_JA[s.wind] ?? s.wind) : "?"}`;
}

/** 席の風（「南」） */
const windOf = (view: TableView, seat: number): string => {
  const s = view.seats[seat];
  return s ? (WIND_JA[s.wind] ?? s.wind) : "?";
};

/** 今の持ち点で、判断した席が相手より上か下か（2026-12-11 オーナー：この比べだけは許す） */
function standing(view: TableView, me: number, them: number): "above" | "below" | "even" {
  const a = view.seats[me]?.score ?? 0;
  const b = view.seats[them]?.score ?? 0;
  return a > b ? "above" : a < b ? "below" : "even";
}

/** 今の持ち点の差（自分 − 相手）。言い方（逆転するか）を決めるためだけに使う（2026-12-11 オーナー） */
const scoreDiff = (view: TableView, me: number, them: number): number => (view.seats[me]?.score ?? 0) - (view.seats[them]?.score ?? 0);

/** 点の表記（符号なし）：1,200 */
const num = (v: number): string => Math.round(Math.abs(v)).toLocaleString("ja-JP");

/**
 * 点差の言い方（2026-12-11 オーナーの決定）。diff は今の持ち点の差（自分 − 相手）。
 * 上で gap が正：引き離す、下で正：詰める（今の差より大きければ「逆転（△ 点詰める）」）、下で負：離される、
 * 上で負：詰められる（今の差より大きければ「逆転される（△ 点詰められる）」）。同じ持ち点：正「抜け出す」、負「抜け出される」。gap が 0：差は変わらない
 */
export function gapPhrase(opp: string, gap: number, diff: number): string {
  if (Math.round(gap) === 0) return `${opp}との差は変わらない`;
  const n = `${num(gap)} 点`;
  if (diff === 0) return gap > 0 ? `${opp}から ${n}抜け出す` : `${opp}に ${n}抜け出される`;
  if (gap > 0) return diff < 0 ? (gap > -diff ? `${opp}を逆転（${n}詰める）` : `${opp}に ${n}詰める`) : `${opp}を ${n}引き離す`;
  return diff > 0 ? (-gap > diff ? `${opp}に逆転される（${n}詰められる）` : `${opp}に ${n}詰められる`) : `${opp}に ${n}離される`;
}

/** 差が詰まる（−）か開く（＋）か：下で gap 正・上で gap 負は詰まる。同じ持ち点からは開く */
const closes = (gap: number, st: "above" | "below" | "even"): boolean => (st === "below" && gap > 0) || (st === "above" && gap < 0);

/** 各相手との点差（判断した席 seat から見た gap。相対の席 1〜）。long：言い方の文、短い：「東 −1,200」（− 詰まる・＋ 開く。指を合わせると言い方の文） */
function gapEl(gap: number[], seat: number, view: TableView, viewSeat: number, long: boolean): HTMLElement {
  const n = view.seats.length;
  const box = document.createElement("span");
  box.className = long ? "gp gp-long" : "gp";
  box.dataset.part = "gap";
  gap.forEach((v, i) => {
    const target = (seat + i + 1) % n;
    const st = standing(view, seat, target);
    const x = document.createElement("span");
    x.className = "gp-opp";
    x.dataset.seat = String(target);
    // 色は自分にとって得（gap 正）か損か
    x.dataset.sign = Math.round(v) === 0 ? "zero" : v > 0 ? "plus" : "minus";
    x.dataset.dir = Math.round(v) === 0 ? "same" : closes(v, st) ? "close" : "open";
    const phrase = gapPhrase(oppTag(target, view, viewSeat), v, scoreDiff(view, seat, target));
    if (long) x.textContent = phrase;
    else {
      // カードの中は風だけ（「東 −1,200」。オーナーの例のとおり、幅も詰める）
      const s = view.seats[target];
      x.textContent = `${s ? (WIND_JA[s.wind] ?? s.wind) : "?"} ${Math.round(v) === 0 ? "±0" : `${closes(v, st) ? "−" : "+"}${num(v)}`}`;
      x.title = phrase;
    }
    box.append(x);
  });
  return box;
}

const KANJI = ["", "一", "二", "三", "四", "五", "六", "七", "八", "九", "十"];
/**
 * 報酬のプリセットの id から段位の名前（2026-12-11 オーナー：言い換えだけ許す）。tenhou-sanma-7dan-tonnan → 七段、tenhou-sanma-tenhoui → 天鳳位。
 * 知らない id はそのまま
 */
export function presetRankName(id: string): string {
  const m = /^tenhou-sanma-(\d+)dan(?:-tonnan|-tonpu)?$/.exec(id);
  if (m && KANJI[Number(m[1])]) return `${KANJI[Number(m[1])]}段`;
  if (/^tenhou-sanma-tenhoui(?:-tonnan|-tonpu)?$/.test(id)) return "天鳳位";
  return id;
}

/** 想定ポイントの表記（小数 1 桁、符号つき）：+12.0pt・−8.1pt・±0.0pt。sign=false は負だけ符号（見込みの値） */
export const ptText = (v: number, sign = true): string =>
  Math.abs(v) < 0.05 ? (sign ? "±0.0pt" : "0.0pt") : `${v > 0 ? (sign ? "+" : "") : "−"}${Math.abs(v).toFixed(1)}pt`;

/**
 * ③ の判断カード（gap・rank のある注釈）：候補ごとに「放銃」「点差（相手ごと、− 詰まる・＋ 開く）」「自分の期待の着順（rank.expected[0]）」を 1 行で。
 * 着順に指を合わせると value_outlook.change（補助）。simple（今判断している席でない左右のカード）：候補は 3 つ、
 * 確信度の棒・順番の数字・放銃の相手ごとの内訳・価値・選んだ行動の確率を省く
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
  if (simple && typeof a.value === "number") {
    // 簡易のカードも価値は出す（2026-12-11 オーナー：各席のカードに価値）
    const p = document.createElement("span");
    p.className = "dcard-p";
    p.innerHTML = `<small class="dcard-value">価値 ${a.value >= 0 ? "+" : ""}${a.value.toFixed(2)}</small>`;
    head.append(p);
  }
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
  // 想定ポイントの欄（change_pt）があるカードは「想定pt」、なければ今までどおり期待の着順
  const withPt = !!pred.predict.candidates?.some((c) => typeof c.value_outlook?.change_pt === "number");
  cols.innerHTML = `${simple ? "" : "<span></span>"}<span></span>${simple ? "" : "<span></span>"}<span>放銃</span><span title="− 詰まる・＋ 開く">点差</span><span${withPt ? ' title="想定ポイントへの寄与"' : ""}>${withPt ? "想定pt" : "着順"}</span>`;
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
      // 合計は縮めない。内訳は幅が足りなければ「…」で切る（CI の Linux の字は Windows より幅があり、はみ出した）
      const total = document.createElement("span");
      total.className = "drow3-deal-total";
      total.textContent = pc(di);
      d.append(total);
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
    // 点差（各相手、注釈の gap のまま。符号は詰まる・開く）
    const m = document.createElement("span");
    m.className = "drow3-gap";
    if (cand?.gap) m.append(gapEl(cand.gap, a.seat, view, viewSeat, false));
    // 想定ポイントへの寄与（value_outlook.change_pt。指を合わせると期待の着順）。なければ自分の期待の着順（rank.expected[0]）
    const g = document.createElement("span");
    g.className = "drow3-rank";
    const e0 = cand?.rank_expected?.[0];
    const cp = cand?.value_outlook?.change_pt;
    if (withPt) {
      if (typeof cp === "number") {
        g.dataset.part = "change-pt";
        g.dataset.sign = cp > 0.05 ? "plus" : cp < -0.05 ? "minus" : "zero";
        g.textContent = ptText(cp);
        g.title = `想定ポイントへの寄与${typeof e0 === "number" ? `（期待の着順 ${e0.toFixed(2)}）` : ""}`;
      }
    } else if (typeof e0 === "number") {
      g.dataset.part = "rank-exp";
      g.textContent = e0.toFixed(2);
      const ch = cand?.value_outlook?.change;
      g.title = `自分の期待の着順${typeof ch === "number" ? `（V の見込みの局の始まりからの変化 ${ch >= 0 ? "+" : "−"}${Math.abs(ch).toFixed(4)}）` : ""}`;
    }
    row.append(d, m, g);
    list.append(row);
  }
  card.append(list);
  return card;
}

/**
 * 視点の情報の並べ方（?seatview=a|b。2026-12-11 オーナー：推測の値はすべてその席のカードの中に）。
 * a：どのカードも読みと見立ての表を全部（簡易のカードも着順の確率と点差の言い方を出す）
 * b：今判断している席のカードは表を全部、左右の簡易のカードは着順の確率を省き、点差は短く（「南 −2,354」。言い方と着順は指を合わせたとき）
 */
let seatView: "a" | "b" = "b";
export function setSeatView(v: string | null): void {
  seatView = v === "a" ? "a" : "b";
}

/**
 * その席の AI の読みと見立て（2026-12-11 オーナー：ある席の AI が推測した情報は、すべてその席のカードの中に）。
 * 値はすべて、そのカードの判断（a。その席の、今の時点までの最後の判断）の注釈の predict のまま：
 * 聴牌（相手ごと、reads[].tenpai）・和了（winner、自分と相手）・流局（winner の最後）・着順の確率（選んだ候補の rank）・
 * 点差の言い方（相手ごと、選んだ候補の gap）・想定ポイント（自分、選んだ候補の value_outlook.expected_pt と preset）。
 * 席は自分を先に、相手は席の帯と同じ並び（← ↓ →）。札は画面の席の札と同じ矢印と風
 */
function outlookEl(a: Annotation, pred: PredictEntry, view: TableView, viewSeat: number, short: boolean): HTMLElement | null {
  const n = view.seats.length;
  const me = a.seat;
  const win = pred.predict.winner && pred.predict.winner.length === n + 1 ? pred.predict.winner : undefined;
  const reads = pred.predict.reads;
  const cand = pred.predict.candidates?.find((c) => c.action === a.decision);
  const rank = cand?.rank;
  const gap = cand?.gap;
  const vo = cand?.value_outlook;
  const withRank = !!rank && !short;
  const withGap = Array.isArray(gap) || typeof vo?.expected_pt === "number";
  if (!win && !reads && !rank && !withGap) return null;
  const box = document.createElement("div");
  box.className = `vw${withRank ? " vw-rank" : ""}${withGap ? " vw-gap" : ""}${short ? " vw-short" : ""}`;
  box.dataset.part = "seat-outlook";
  box.dataset.seat = String(me);
  box.title = "この席の AI が、見えている情報だけから出した読みと見立て（このカードの判断の注釈の値）";
  // 列は出すものだけ（着順の確率・見立てのない注釈では列を作らない。行の中の数と列の数を合わせる）
  box.style.gridTemplateColumns = `var(--vw-tag) var(--vw-num) var(--vw-num)${withRank ? " var(--vw-rk)".repeat(n) : ""}${withGap ? " minmax(0, 1fr)" : ""}`;
  const cell = (cls: string, html = ""): HTMLElement => {
    const x = document.createElement("span");
    x.className = cls;
    x.innerHTML = html;
    return x;
  };
  // 見出しの行：流局の確率は表の左上に
  const head = document.createElement("div");
  head.className = "vw-row vw-head";
  const ryu = cell("vw-tag");
  if (win && typeof win[n] === "number") {
    ryu.dataset.part = "read-ryukyoku";
    ryu.innerHTML = `流局 ${pc(win[n]!)}`;
  }
  head.append(ryu, cell("vw-t", "聴牌"), cell("vw-w", "和了"));
  if (withRank) for (let k = 1; k <= n; k++) head.append(cell("vw-r", `${k}位`));
  if (withGap) head.append(cell("vw-g", "見立て"));
  box.append(head);
  const others = view.seats
    .map((x) => x.seat)
    .filter((x) => x !== me)
    .sort((x, y) => ORDER.indexOf(relPos(x, viewSeat, n)) - ORDER.indexOf(relPos(y, viewSeat, n)));
  for (const target of [me, ...others]) {
    const rel = (target - me + n) % n;
    const row = document.createElement("div");
    row.className = rel === 0 ? "vw-row vw-self" : "vw-row";
    row.dataset.seat = String(target);
    row.dataset.rel = String(rel);
    const tag = cell("vw-tag", oppTag(target, view, viewSeat));
    tag.title = rel === 0 ? "この席（自分）" : (view.seats[target] ? displayName(view.seats[target]!.name, null).long : "");
    // 聴牌（相手だけ。自分の聴牌は読まない）
    const t = cell("vw-t");
    const r = rel === 0 ? undefined : reads?.find((x) => x.seat_rel === rel);
    if (r && typeof r.tenpai === "number") {
      t.dataset.part = "read-tenpai";
      t.dataset.level = view.seats[target]?.riichi ? "riichi" : r.tenpai >= 0.5 ? "high" : "low";
      t.textContent = pc(r.tenpai);
    } else if (rel === 0) t.textContent = "—";
    const w = cell("vw-w");
    if (win && typeof win[rel] === "number") {
      w.dataset.part = "read-win";
      w.textContent = pc(win[rel]!);
    }
    row.append(tag, t, w);
    // 着順の確率（選んだ候補の rank。期待の着順は指を合わせたとき）
    const probs = rank?.[rel];
    if (withRank) {
      for (let k = 0; k < n; k++) {
        const x = cell("vw-r");
        if (probs && typeof probs[k] === "number") {
          x.dataset.part = "rank-prob";
          x.dataset.rank = String(k + 1);
          x.textContent = pc(probs[k]!);
        }
        row.append(x);
      }
    } else if (probs) tag.title += `　着順 ${probs.map((p, k) => `${k + 1}位 ${pc(p)}`).join(" ")}`;
    if (probs && typeof cand?.rank_expected?.[rel] === "number") row.title = `期待の着順 ${cand.rank_expected[rel]!.toFixed(2)}`;
    // 見立て：相手は点差の言い方（gap のまま）、自分は段位と想定ポイント（value_outlook のまま）
    if (withGap) {
      const g = cell("vw-g");
      if (rel === 0) {
        if (typeof vo?.expected_pt === "number") {
          g.dataset.part = "expected-pt";
          g.textContent = `${vo.preset ? `${presetRankName(vo.preset)}・` : ""}想定 ${ptText(vo.expected_pt, false)}`;
          g.title = "この席の想定ポイント（報酬の段位ポイントの期待値の見込み。この局の後）";
        }
      } else if (Array.isArray(gap) && typeof gap[rel - 1] === "number") {
        const v = gap[rel - 1]!;
        const st = standing(view, me, target);
        g.dataset.part = "gap";
        g.dataset.sign = Math.round(v) === 0 ? "zero" : v > 0 ? "plus" : "minus";
        g.dataset.dir = Math.round(v) === 0 ? "same" : closes(v, st) ? "close" : "open";
        // 言い方の文（相手は風だけ：「南に 2,354 点詰められる」。矢印は行の頭の札にある）
        const phrase = gapPhrase(windOf(view, target), v, scoreDiff(view, me, target));
        if (short) {
          g.textContent = Math.round(v) === 0 ? "±0" : `${closes(v, st) ? "−" : "+"}${num(v)}`;
          g.title = gapPhrase(oppTag(target, view, viewSeat), v, scoreDiff(view, me, target));
        } else g.textContent = phrase;
      }
      row.append(g);
    }
    box.append(row);
  }
  return box;
}

/** 席の帯を描く。reads を渡すと AI の読み（予測）も出す（?reads=0 で渡さない） */
export function renderSeatBand(host: HTMLElement, view: TableView, all: Annotation[], viewSeat: number, runName: string | null, reads: StreamReads | null = null): void {
  const n = view.seats.length;
  const last = lastDecisions(all, view);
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
    // 名前の行は見えている事実だけ（矢印・風・親・名前）。推測の値はカードの中に（2026-12-11 オーナー）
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
    const pa = a ? reads?.at(a) : undefined;
    const simple = s.seat !== deciding;
    let card: HTMLElement;
    if (a && pa && pa.predict.candidates?.some(has3)) card = card3El(a, a.event_idx === view.event_idx, pa, view, viewSeat, runName, simple);
    else if (a) card = cardEl(a, a.event_idx === view.event_idx, pa, view, viewSeat, runName);
    else {
      card = document.createElement("div");
      card.className = "dcard dcard-none";
      card.textContent = "まだ判断なし";
    }
    // その席の AI の読みと見立て（判断の見出しの下）
    const ol = a && pa ? outlookEl(a, pa, view, viewSeat, simple && seatView === "b") : null;
    if (ol) {
      card.classList.add("dcard-vw");
      card.querySelector(".dcard-head")!.after(ol);
    }
    panel.append(card);
    frag.append(panel);
  }
  host.replaceChildren(frag);
  host.style.setProperty("--cols", String(n));
  fitCards(host);
}

/**
 * 描いた後に 1 回測って直す（字の幅・高さは OS で違う。CI の Linux の字は約 7% 広い）：
 * 読みと見立ての表の言い方が切れるなら字を 1 段小さく（それでも切れれば折り返す）、カードの高さに入りきらない候補の行は下から隠す（1 行は残す）
 */
function fitCards(host: HTMLElement): void {
  const cut = (vw: HTMLElement) => [...vw.querySelectorAll<HTMLElement>(".vw-g")].some((g) => g.scrollWidth > g.clientWidth + 1);
  for (const vw of host.querySelectorAll<HTMLElement>(".vw")) {
    if (!cut(vw)) continue;
    vw.dataset.tight = "1";
    // それでも切れるとき（低い画面で逆転の言い方が長いとき）は、言い方を 2 行に折り返す（候補の行が 1 つ減る）
    if (cut(vw)) vw.dataset.wrap = "1";
  }
  for (const card of host.querySelectorAll<HTMLElement>(".dcard")) {
    const rows = [...card.querySelectorAll<HTMLElement>(".drow3:not(.drow3-cols), .dcard-list > .drow")];
    for (let i = rows.length - 1; i >= 1 && card.scrollHeight > card.clientHeight + 1; i--) rows[i]!.hidden = true;
  }
}
