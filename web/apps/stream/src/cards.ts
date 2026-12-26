// 卓の上の「席の帯」（STREAM_UI §3.2）：席ごとのプレイヤーの札と、その席の最後の判断の「判断カード」。
// 判断カードは注釈（D-022）をそのまま並べるだけ：選んだ行動、確率の高い順に上位 4 件、価値、選んだ行動が最大確率でないか。
// 視点は回さない。並びは画面の上の席の位置に合わせる（左の席 → 左、右の席 → 右、下の席 → 真ん中）
import type { Annotation, FeverStart, TableView } from "@mj/log-types";
import { type Seating, WIND_JA, actionLabel, relPos, tilesNow } from "@mj/render-2d";
import { type PredictCandidate, type PredictEntry, modelLabel, parseModelName } from "@mj/table-model";
import type { ModelOrigin } from "../shared/protocol";

/**
 * AI の読み（STREAM_UI §3.2.1、LOG_FORMAT §6.1 の predict）。注釈の predict は見えている情報だけから出した予測なので配信に出してよい
 * （本当の値・相手の手牌・山は出さない）。エンジンの注釈の型は predict を持たないので、注釈の文を @mj/table-model の
 * parsePredictEntries で読み、(kyoku_idx, event_idx, seat) のキーで判断カードと結び付ける
 */
export class StreamReads {
  private readonly byKey = new Map<string, PredictEntry>();
  private readonly presets = new Map<number, string>();
  /** 点の見込み（value_outlook.unit "points"、フィーバーの②）の行がある牌譜か。言葉の説明の「想定点差」に使う（2026-12-26 オーナー） */
  readonly points: boolean;
  /** 着順の予測（候補の rank）の行がある牌譜か。ない牌譜（フィーバーの②）は、読みの表に 1位〜n位の列を出さない（2026-12-26 オーナー）。ルールの名前では分けない */
  readonly ranks: boolean;
  constructor(readonly entries: PredictEntry[]) {
    this.points = entries.some((e) => e.predict.candidates?.some((c) => c.value_outlook?.unit === "points"));
    this.ranks = entries.some((e) => e.predict.candidates?.some((c) => Array.isArray(c.rank)));
    for (const e of entries) {
      this.byKey.set(`${e.kyoku_idx}:${e.event_idx}:${e.seat}`, e);
      const preset = this.presets.has(e.seat) ? undefined : e.predict.candidates?.find((c) => c.value_outlook?.preset)?.value_outlook?.preset;
      if (preset) this.presets.set(e.seat, preset);
    }
  }
  /** その席の報酬のプリセット（段位）。1 つの牌譜の中では変わらないので、名前の行に 1 回だけ出す（2026-12-14 オーナー） */
  preset(seat: number): string | undefined {
    return this.presets.get(seat);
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

/** 見せる名前を決めるのに使う、今の実験のこと：名前（config.json の name）と、始まりのモデルの元（server/origin.ts） */
export interface RunNames {
  name: string | null;
  origin?: ModelOrigin | null;
}

/**
 * 牌譜の players の name（s3c@u150・pool@u1700・rulebot）を見せる名前に（STREAM_UI §3.3）。形は決めた形（GAME_UI §8.6-5）で、作るのは共通の modelLabel。
 * short（札・結果の窓）：今の実験と過去の相手（pool）は実験の名前を書かない「AI（u560）」、ほかの実験は「AI（s3c u150）」、抽選は「・抽選」。
 * long（カードの見出し・隅の表示）：配信だけ「最新の」「過去の」を足す（「最新の AI（u560）」）。
 * pool@u0 は始まりのモデル：別の実験から始めた run（init_from）なら元の実験と更新で「AI（s3 u560）」（2026-12-15 オーナー）。たどれなければ「AI（u0）」
 */
export function displayName(raw: string, run: RunNames | null): { short: string; long: string } {
  if (raw === "rulebot") return { short: "ボット", long: "ルールベースのボット" };
  const m = parseModelName(raw);
  if (!m) return { short: raw, long: raw };
  const runName = run?.name ?? null;
  const origin = m.run === "pool" && m.update === 0 ? (run?.origin ?? null) : null;
  const own = (r: string) => r === "pool" || (runName !== null && r === runName);
  const short = origin ? modelLabel(`${origin.run}@u${origin.update}${m.sample ? "（抽選）" : ""}`, (r) => runName !== null && r === runName)! : modelLabel(raw, own)!;
  const pre = m.run === "pool" ? "過去の " : own(m.run) ? "最新の " : "";
  return { short, long: `${pre}${short}` };
}

const ARROW: Record<number, string> = { 0: "↓", 1: "→", 2: "↑", 3: "←" };
/** 帯の中の並び（左から）：左の席・上の席・下の席・右の席 */
const ORDER = [3, 2, 0, 1];

function tilesOf(tiles: string[], cls: string): HTMLElement {
  const box = document.createElement("span");
  box.className = cls;
  for (const t of tiles) box.append(tilesNow().render(t));
  return box;
}

/** 行動の表記（「打 [5p]」「立直 [5p]」「ポン [5p][5p]」「見送り」） */
function actionEl(action: string, fever?: FeverStart): HTMLElement {
  const a = actionLabel(action, fever);
  const box = document.createElement("span");
  box.className = "act";
  const verb = document.createElement("span");
  verb.className = "act-verb";
  if (fever) {
    // 「ダブル｜フィーバー｜立直」に分けておき、候補の表では段に組む（1 行では数字の欄を押し出す。§3.2.3。段の数は index.html の .act-fever）
    verb.classList.add("act-fever");
    for (const t of a.verb.split(/(?<=ダブル)|(?=立直)/)) verb.append(Object.assign(document.createElement("span"), { textContent: t }));
  } else verb.textContent = a.verb;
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
function dealByEl(by: number[], seat: number, view: TableView, viewSeat: number, run: RunNames | null, arrow = true): HTMLElement | null {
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
    const pos = posOf(target, viewSeat, n);
    const x = document.createElement("span");
    x.className = "drow-by-seat";
    x.dataset.seat = String(target);
    x.dataset.rel = String(rel);
    x.dataset.pos = String(pos);
    x.dataset.level = p >= 0.1 ? "high" : p >= 0.03 ? "mid" : "low";
    x.title = displayName(s.name, run).long;
    // inline は詰めて（「←南2%」）、stack は空けて（「←南 2%」）
    x.textContent = `${arrow ? ARROW[pos] : ""}${WIND_JA[s.wind] ?? s.wind}${dealByLayout === "inline" ? "" : " "}${pc(p)}`;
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

/**
 * 席の場所の決め方（矢印・並び）：skip-top は今の配置（三麻はいつも上が空く）、four は固定レイアウト（4 人の卓の 4 つの場所、北の席が空く。
 * ?layout=fixed。GAME_UI §9.20）。卓の上の場所とカードの矢印をそろえる
 */
let seating: Seating = "skip-top";
export function setSeating(v: Seating): void {
  seating = v;
}
const posOf = (seat: number, viewSeat: number, n: number): number => relPos(seat, viewSeat, n, seating);
export function setDealByLayout(v: string | null): void {
  dealByLayout = v === "stack" ? "stack" : "inline";
}

// ---- ③ の点の予測の見せ方（2026-12-10・11 オーナー。STREAM_UI §3.2.1）。注釈の gap・rank・value_outlook のまま ----
// 全員の点数の移動をそのまま並べる形（「点 +16,758」）は、どの注釈でも出さない（2026-12-11 オーナー）


/** 相手の札（画面の席の札と同じ矢印と風） */
function oppTag(target: number, view: TableView, viewSeat: number): string {
  const s = view.seats[target];
  return `${ARROW[posOf(target, viewSeat, view.seats.length)]}${s ? (WIND_JA[s.wind] ?? s.wind) : "?"}`;
}

/** 席の風（「南」） */
const windOf = (view: TableView, seat: number): string => {
  const s = view.seats[seat];
  return s ? (WIND_JA[s.wind] ?? s.wind) : "?";
};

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

/**
 * 点差の短い形（2026-12-18 オーナー）：自分にとって得（gap 正）なら「得754」、損（gap 負）なら「損975」、0 は「±0」。
 * 前の形は − が「差が詰まる」・＋ が「開く」の印で、同じ印が持ち点の上下で得にも損にもなった。▲▼ は ▲754 が −754 とも読めるので使わない
 */
export const gapText = (gap: number): string => (Math.round(gap) === 0 ? "±0" : `${gap > 0 ? "得" : "損"}${num(gap)}`);

/** 各相手との点差（判断した席 seat から見た gap。相対の席 1〜）。long：言い方の文、短い：「東 得1,200」（詰まるか開くかは、指を合わせると出る言い方の文） */
function gapEl(gap: number[], seat: number, view: TableView, viewSeat: number, long: boolean): HTMLElement {
  const n = view.seats.length;
  const box = document.createElement("span");
  box.className = long ? "gp gp-long" : "gp";
  box.dataset.part = "gap";
  gap.forEach((v, i) => {
    const target = (seat + i + 1) % n;
    const x = document.createElement("span");
    x.className = "gp-opp";
    x.dataset.seat = String(target);
    // 色は自分にとって得（gap 正）か損か
    x.dataset.sign = Math.round(v) === 0 ? "zero" : v > 0 ? "plus" : "minus";
    const phrase = gapPhrase(oppTag(target, view, viewSeat), v, scoreDiff(view, seat, target));
    if (long) x.textContent = phrase;
    else {
      // カードの中は風だけ（「東 得1,200」。オーナーの例のとおり、幅も詰める）
      const s = view.seats[target];
      x.textContent = `${s ? (WIND_JA[s.wind] ?? s.wind) : "?"} ${gapText(v)}`;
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

/**
 * 選んだ手との想定ポイントの差の表記（value_outlook.vs_chosen_pt。小数 1 桁、単位なし：見出しが「想定pt差」）：+1.3・−0.4・0.0（選んだ手）。
 * 値は注釈のまま（画面で引き算はしない。STREAM_UI §3.2「数字は注釈に書かれたものを並べるだけ」）
 */
export const vsChosenText = (v: number): string => (Math.abs(v) < 0.05 ? "0.0" : `${v > 0 ? "+" : "−"}${Math.abs(v).toFixed(1)}`);

/**
 * 想定ポイントの表記（小数 1 桁、符号つき）：+12.0pt・−8.1pt・±0.0pt。sign=false は負だけ符号（見込みの値）。
 * unit "点"：フィーバーの② の点の見込み（value_outlook.unit "points"、2026-12-26 オーナー）：+3.6点・−3.6点・±0.0点
 */
export const ptText = (v: number, sign = true, unit: "pt" | "点" = "pt"): string =>
  Math.abs(v) < 0.05 ? (sign ? `±0.0${unit}` : `0.0${unit}`) : `${v > 0 ? (sign ? "+" : "") : "−"}${Math.abs(v).toFixed(1)}${unit}`;

/**
 * 判断カード（STREAM_UI §3.2.3。2026-12-12 オーナー：どのカードも同じ列の表。詳しい形・簡易の形の切り替えはしない）。
 * 中身はその席の今の時点までの最後の判断（注釈）だけで決まり、その席の次の判断まで変わらない（ほかの席の判断では変わらない）。
 * 見出し：「いまの判断／前の判断」・選んだ行動・「抽選」の印（最大確率でない手を選んだとき）・想定ポイント（選んだ行動の value_outlook.expected_pt）・価値・選んだ行動の確率。段位は名前の行に 1 回だけ。
 * 読みの表（reads を渡したとき）：outlookEl。候補の表：どのカードも同じ列「順位・行動・確信度の棒・放銃（合計と相手ごと）・点差・想定pt差」。
 * 想定pt差は value_outlook.vs_chosen_pt（選んだ手との差、選んだ行は 0.0）。指を合わせると change_pt（局の始まりとの差）と期待の着順（補助）。
 * データがない所は行・列ごと省かずに空欄（北抜き・鳴き・見送りの放銃、③ より前の注釈の点差・想定pt差、ボットの棒など）。
 * 候補の数は全部のカードで同じ（candidateRows：画面の高さで決める）
 */
function decisionCardEl(a: Annotation, fresh: boolean, pred: PredictEntry | undefined, view: TableView, viewSeat: number, run: RunNames | null, withReads: boolean, ranks = true): HTMLElement {
  const card = document.createElement("div");
  card.className = fresh ? "dcard dcard-fresh" : "dcard";
  card.dataset.part = "decision-card";
  card.dataset.seat = String(a.seat);
  card.dataset.event = String(a.event_idx);
  const cands = pred?.predict.candidates;
  if (cands) card.dataset.reads = "1";
  const policy = [...(a.policy ?? [])].sort((x, y) => y[1] - x[1]);
  const best = policy[0];
  const chosenP = policy.find(([act]) => act === a.decision)?.[1] ?? null;
  const differs = best !== undefined && chosenP !== null && chosenP < best[1];
  // 見出し
  const head = document.createElement("div");
  head.className = "dcard-head";
  const label = document.createElement("span");
  label.className = "dcard-label";
  label.textContent = fresh ? "いまの判断" : "前の判断";
  label.dataset.short = fresh ? "いま" : "前"; // 見出しが入りきらないときの短い形（fitHead）
  head.append(label, actionEl(a.decision, a.fever_reaches?.[a.decision]));
  if (differs) {
    const d = document.createElement("span");
    d.className = "dcard-differs";
    d.dataset.part = "differs";
    d.textContent = "抽選";
    d.title = "最大確率ではない手を選んだ（抽選で選んだとき）";
    head.append(d);
  }
  // 想定ポイント（その席の 1 つだけ。選んだ行動の value_outlook。欄がなければ空欄）。段位は名前の行（seatPanel）
  const vo = cands?.find((c) => c.action === a.decision)?.value_outlook;
  // 点の見込み（フィーバーの②、value_outlook.unit "points"。2026-12-26 オーナー）：見出しは「想定 ±○点」、最後の列は「想定点差」。③ の行（unit なし）は pt のまま
  const points = cands?.some((c) => c.value_outlook?.unit === "points") ?? false;
  const unit = points ? "点" : "pt";
  const ept = document.createElement("span");
  ept.className = "dcard-pt";
  if (typeof vo?.expected_pt === "number") {
    ept.dataset.part = "expected-pt";
    ept.textContent = `想定 ${ptText(vo.expected_pt, false, unit)}`;
    ept.title = points ? "この席のこの局の点の見込み（局の始まりからの点の動き、レーキの後。選んだ手で）" : "この席の想定ポイント（報酬の段位ポイントの期待値の見込み。この局の後、選んだ手で）";
  }
  head.append(ept);
  const p = document.createElement("span");
  p.className = "dcard-p";
  const value = typeof a.value === "number" ? `<small class="dcard-value">価値 ${a.value >= 0 ? "+" : ""}${a.value.toFixed(2)}</small>` : "";
  p.innerHTML = `${value}${chosenP !== null ? `${Math.round(chosenP * 100)}%` : ""}`;
  if (chosenP === null && (a.choices?.length ?? 0) > 0) p.title = "ボットは確率を出さない";
  head.append(p);
  card.append(head);
  // 読みと見立ての表
  if (withReads) card.append(outlookEl(a, pred, view, viewSeat, ranks));
  // 候補の表
  const list = document.createElement("div");
  list.className = "dcard-list";
  const cols = document.createElement("div");
  cols.className = "drow3 drow3-cols";
  cols.innerHTML = `<span></span><span></span><span></span><span>放銃</span><span title="${GAP_TITLE}">点差</span><span title="${points ? VS_CHOSEN_TITLE_POINTS : VS_CHOSEN_TITLE}">${points ? "想定点差" : "想定pt差"}</span>`;
  list.append(cols);
  // 確率のない打ち手（ルールベースのボット）は選択肢を並べる（選んだ行動が先頭。棒・放銃・点差は空欄）
  const bot = policy.length === 0 && (a.choices?.length ?? 0) > 0;
  if (bot) list.dataset.part = "choices";
  const rows: [string, number | null][] = bot ? [a.decision, ...a.choices!.filter((c) => c !== a.decision)].map((x) => [x, null]) : policy;
  for (const [i, [act, prob]] of rows.slice(0, candidateRows()).entries()) {
    const cand = cands?.find((c) => c.action === act);
    const row = document.createElement("div");
    row.className = act === a.decision ? "drow3 drow-chosen" : "drow3";
    if (cands) row.classList.add("drow-reads");
    row.dataset.action = act;
    if (prob !== null) row.dataset.p = String(prob);
    const rank = document.createElement("span");
    rank.className = "drow-rank";
    rank.textContent = bot ? (act === a.decision ? "▶" : "・") : i === 0 ? "★" : String(i + 1);
    // 確信度の棒（数字は棒の title。ボットは空欄）
    const bar = document.createElement("span");
    bar.className = "drow-bar";
    if (prob !== null) {
      const fill = document.createElement("i");
      fill.style.width = `${Math.max(1, Math.round(prob * 100))}%`;
      bar.append(fill);
      bar.title = prob >= 0.995 ? "100%" : prob < 0.005 ? "0%" : `${Math.round(prob * 100)}%`;
    } else bar.classList.add("drow-bar-none");
    // 放銃（合計と相手ごと。打牌・立直の候補だけ。ほかは空欄）
    const d = document.createElement("span");
    d.className = "drow3-deal";
    const di = cand?.deal_in;
    if (typeof di === "number") {
      d.dataset.part = "deal-in";
      d.dataset.level = di >= 0.1 ? "high" : di >= 0.03 ? "mid" : "low";
      const total = document.createElement("span");
      total.className = "drow3-deal-total drow-deal-total";
      total.textContent = pc(di);
      d.append(total);
      if (Array.isArray(cand?.deal_in_by)) {
        row.classList.add("drow-withby");
        const prev = dealByLayout;
        dealByLayout = "inline";
        // カードの中は風だけ（点差の欄と同じ。矢印は相手の札と行の頭にある。2026-12-12：全部のカードに出すので幅を詰める）
        const e = di >= 0.005 ? dealByEl(cand!.deal_in_by!, a.seat, view, viewSeat, run, false) : null;
        dealByLayout = prev;
        if (e?.firstChild?.nodeType === Node.TEXT_NODE) e.firstChild.remove();
        if (e?.lastChild?.nodeType === Node.TEXT_NODE) e.lastChild.remove();
        if (e) d.append(e);
      }
    }
    // 点差（各相手、注釈の gap のまま。印は自分にとっての得・損）
    const m = document.createElement("span");
    m.className = "drow3-gap";
    if (cand?.gap) m.append(gapEl(cand.gap, a.seat, view, viewSeat, false));
    // 想定pt差（value_outlook.vs_chosen_pt：選んだ手との差。選んだ行は 0.0、正は緑・負は赤。欄がなければ空欄）。
    // 指を合わせると局の始まりとの差（change_pt）と期待の着順（rank.expected[0]）：補助
    const g = document.createElement("span");
    g.className = "drow3-rank";
    const e0 = cand?.rank_expected?.[0];
    const cp = cand?.value_outlook?.change_pt;
    const vs = cand?.value_outlook?.vs_chosen_pt;
    if (typeof vs === "number") {
      g.dataset.part = "vs-chosen-pt";
      g.dataset.sign = vs > 0.05 ? "plus" : vs < -0.05 ? "minus" : "zero";
      g.textContent = vsChosenText(vs);
    }
    // 点の行の change_pt は「これからの見込み」（見込み − この局で今までに動いた点）で、③ の「局の始まりとの差」とは違う。着順の予測はない
    const aux = [typeof cp === "number" ? (points ? `これからの見込み ${ptText(cp, true, "点")}` : `局の始まりとの差 ${ptText(cp)}`) : "", typeof e0 === "number" ? `期待の着順 ${e0.toFixed(2)}` : ""].filter((x) => x);
    if (aux.length > 0) g.title = `${typeof vs === "number" ? (points ? "想定点（選んだ手との差）。" : "想定pt（選んだ手との差）。") : ""}${aux.join("・")}`;
    row.append(rank, actionEl(act, a.fever_reaches?.[act]), bar, d, m, g);
    list.append(row);
  }
  card.append(list);
  return card;
}

/** 候補の表の最後の欄の見出しの説明（見出しは短く「想定pt差」。STREAM_UI §3.2.3・§3.4） */
const GAP_TITLE = "相手との差の動き（AI の予測）。得 は自分に得（緑）、損 は自分に損（赤）。詰まるか開くかは、値に指を合わせると出る";
const VS_CHOSEN_TITLE = "想定pt（選んだ手との差）：その候補を選んだときの想定ポイント − 選んだ手の想定ポイント（AI の予測）。＋ は AI の予測で選んだ手より良いと見ている手";
/** フィーバーの② の点の見込みのとき（value_outlook.unit "points"、2026-12-26 オーナー） */
const VS_CHOSEN_TITLE_POINTS = "想定点（選んだ手との差）：その候補を選んだときのこの局の点の見込み − 選んだ手の点の見込み（AI の予測、レーキの後）。＋ は AI の予測で選んだ手より良いと見ている手";

/** 候補の表の行の数（全部のカードで同じ。画面の高さで決める：高さ 800px より大きい画面は 3、低い画面は 2） */
const candidateRows = (): number => (seating === "four" || window.innerHeight > 800 ? 3 : 2); // 固定レイアウトは画面の大きさによらず 3（全体を zoom で縮めるだけ）

/**
 * その席の AI の読みの表（2026-12-11・12 オーナー：ある席の AI が推測した情報は、すべてその席のカードの中に。
 * どのカードも同じ列「札・聴牌・和了・1位〜n位」、データがない所は空欄。着順の予測〔rank〕が 1 つもない牌譜は 1位〜n位の列を出さない、2026-12-26）。値はすべて、そのカードの判断の注釈の predict のまま：
 * 聴牌（相手ごと、reads[].tenpai）・和了（winner）・流局（winner の最後、左上）・着順の確率（選んだ候補の rank）。
 * 「見立て」の列（相手との点差の言い方・自分の段位と想定ポイント）は第23版でやめた（点差は候補の表の選んだ行と同じ値、段位と想定ポイントはカードの見出し）。
 * 席は自分を先に、相手は席の帯と同じ並び（← ↓ →）。札は画面の席の札と同じ矢印と風
 */
function outlookEl(a: Annotation, pred: PredictEntry | undefined, view: TableView, viewSeat: number, ranks: boolean): HTMLElement {
  const n = view.seats.length;
  const rk = ranks ? n : 0; // 着順の列の数（着順の予測がない牌譜は 0）
  const me = a.seat;
  const win = pred?.predict.winner && pred.predict.winner.length === n + 1 ? pred.predict.winner : undefined;
  const reads = pred?.predict.reads;
  const cand = pred?.predict.candidates?.find((c) => c.action === a.decision);
  const rank = cand?.rank;
  const box = document.createElement("div");
  box.className = "vw";
  box.dataset.part = "seat-outlook";
  box.dataset.seat = String(me);
  box.title = "この席の AI が、見えている情報だけから出した読み（このカードの判断の注釈の値）";
  box.style.gridTemplateColumns = `var(--vw-tag) var(--vw-num) var(--vw-num)${" var(--vw-rk)".repeat(rk)}`;
  const cell = (cls: string, text = ""): HTMLElement => {
    const x = document.createElement("span");
    x.className = cls;
    x.textContent = text;
    return x;
  };
  const head = document.createElement("div");
  head.className = "vw-row vw-head";
  const ryu = cell("vw-tag");
  if (win && typeof win[n] === "number") {
    ryu.dataset.part = "read-ryukyoku";
    ryu.textContent = `流局 ${pc(win[n]!)}`;
  }
  head.append(ryu, cell("vw-t", "聴牌"), cell("vw-w", "和了"));
  for (let k = 1; k <= rk; k++) head.append(cell("vw-r", `${k}位`));
  box.append(head);
  const others = view.seats
    .map((x) => x.seat)
    .filter((x) => x !== me)
    .sort((x, y) => ORDER.indexOf(posOf(x, viewSeat, n)) - ORDER.indexOf(posOf(y, viewSeat, n)));
  for (const target of [me, ...others]) {
    const rel = (target - me + n) % n;
    const row = document.createElement("div");
    row.className = rel === 0 ? "vw-row vw-self" : "vw-row";
    row.dataset.seat = String(target);
    row.dataset.rel = String(rel);
    const tag = cell("vw-tag", oppTag(target, view, viewSeat));
    tag.title = rel === 0 ? "この席（自分）" : view.seats[target] ? displayName(view.seats[target]!.name, null).long : "";
    // 聴牌（相手だけ。自分の聴牌は読まないので空欄）
    const t = cell("vw-t");
    const r = rel === 0 ? undefined : reads?.find((x) => x.seat_rel === rel);
    if (r && typeof r.tenpai === "number") {
      t.dataset.part = "read-tenpai";
      t.dataset.level = view.seats[target]?.riichi ? "riichi" : r.tenpai >= 0.5 ? "high" : "low";
      t.textContent = pc(r.tenpai);
    }
    const w = cell("vw-w");
    if (win && typeof win[rel] === "number") {
      w.dataset.part = "read-win";
      w.textContent = pc(win[rel]!);
    }
    row.append(tag, t, w);
    const probs = rank?.[rel];
    for (let k = 0; k < rk; k++) {
      const x = cell("vw-r");
      if (probs && typeof probs[k] === "number") {
        x.dataset.part = "rank-prob";
        x.dataset.rank = String(k + 1);
        x.textContent = pc(probs[k]!);
      }
      row.append(x);
    }
    if (probs && typeof cand?.rank_expected?.[rel] === "number") row.title = `期待の着順 ${cand.rank_expected[rel]!.toFixed(2)}`;
    box.append(row);
  }
  return box;
}

/** 帯の席の札とカードの、作った時点の中身（HTML の文字列。字の大きさの調整〔fitCards の data-tight・data-squeeze〕の前） */
const built = new WeakMap<Element, string>();
/** 字の大きさの調整をしたときの、帯の大きさ */
const fittedAt = new WeakMap<HTMLElement, string>();
/**
 * 帯の今の大きさ（ResizeObserver が、大きさが変わった時だけ書く。STREAM_UI §3.10 の案 A）。前は 1 手ごとに clientWidth を読み、
 * 直前に書いた変更のレイアウトをその場でさせていた。大きさが変わったら、その時に（描く前のコマのうちに）全部の席を測り直す
 */
const sizeNow = new WeakMap<HTMLElement, string>();
const sizeText = (host: HTMLElement) => `${host.clientWidth}x${host.clientHeight}`;
const resizes = typeof ResizeObserver === "undefined" ? null : new ResizeObserver((entries) => {
  for (const { target } of entries) {
    const host = target as HTMLElement;
    const size = sizeText(host);
    sizeNow.set(host, size);
    if (!host.isConnected || fittedAt.get(host) === undefined || fittedAt.get(host) === size) continue;
    fittedAt.set(host, size);
    fitCards(host);
  }
});
/** 書いた後にまとめて測る席（fitSeatCards で。読みと書きを交互にしない） */
let pending: { host: HTMLElement; fresh: HTMLElement[] }[] = [];

/**
 * 帯の中身を next に替える。**作った中身が今と 1 文字も違わない席は、今の要素をそのまま残す**（STREAM_UI §3.10）：
 * 席の帯は 1 手ごとに作り直していて、中身が同じ席のカードも毎回レイアウト・描画・字の大きさの測り直しをしていた。
 * 「何が変わったら描き直すか」の条件を書き並べず、できた中身そのものを比べるので、条件の書き漏れによる描き直し漏れがない。
 * 帯の大きさが変わったときは、残した席も測り直す。替えた席の数を返す
 */
function replacePanels(host: HTMLElement, next: HTMLElement[]): number {
  const now = [...host.children];
  const same = now.length === next.length && next.every((e, i) => (e.dataset.seat ?? "") === ((now[i] as HTMLElement).dataset.seat ?? ""));
  const fresh: HTMLElement[] = [];
  next.forEach((e, i) => {
    const html = e.outerHTML;
    if (same && built.get(now[i]!) === html) return;
    built.set(e, html);
    fresh.push(e);
    if (same) now[i]!.replaceWith(e);
  });
  if (!same) host.replaceChildren(...next);
  host.style.setProperty("--cols", String(next.length));
  pending.push({ host, fresh });
  return fresh.length;
}

/**
 * 描いた席の字の大きさを測って直す（renderSeatBand・renderSeatCards の後、画面のほかの書き替えも終えてから 1 回呼ぶ）。
 * 帯の大きさが前に測った時と違えば、残した席も測り直す。大きさは ResizeObserver が知っている値（初めての帯だけ読む）
 */
export function fitSeatCards(): void {
  const list = pending;
  pending = [];
  for (const { host, fresh } of list) {
    if (resizes && !sizeNow.has(host)) resizes.observe(host);
    const size = (resizes && sizeNow.get(host)) || sizeText(host);
    sizeNow.set(host, size);
    const resized = fittedAt.get(host) !== size;
    fittedAt.set(host, size);
    for (const e of resized ? [host] : fresh) fitCards(e);
  }
}

/** 1 つの席の札（矢印・風・親・名前）と判断カード */
function seatPanel(s: TableView["seats"][number], p: number, view: TableView, last: Map<number, Annotation>, viewSeat: number, run: RunNames | null, reads: StreamReads | null): HTMLElement {
  const panel = document.createElement("section");
  panel.className = `seatp seatp-${p}`;
  panel.dataset.seat = String(s.seat);
  const name = displayName(s.name, run);
  // 名前の行は見えている事実だけ（矢印・風・親・名前）。推測の値はカードの中に（2026-12-11 オーナー）
  const head = document.createElement("div");
  head.className = "seatp-head";
  head.innerHTML = `<span class="seatp-arrow">${ARROW[p]}</span><span class="seatp-wind">${WIND_JA[s.wind] ?? s.wind}${s.seat === view.oya ? "<i>親</i>" : ""}</span>`;
  const nm = document.createElement("span");
  nm.className = "seatp-name";
  nm.dataset.part = "seat-name";
  nm.textContent = name.long;
  head.append(nm);
  // 段位（報酬の段位ポイントの表。判断で変わらない席の設定なので、ここに 1 回だけ。欄のない注釈では出さない）
  const preset = reads?.preset(s.seat);
  if (preset) {
    const rk = document.createElement("span");
    rk.className = "seatp-rank";
    rk.dataset.part = "seat-rank";
    rk.textContent = presetRankName(preset);
    rk.title = "この席の段位（AI の報酬の段位ポイントの表）";
    head.append(rk);
  }
  panel.append(head);
  const a = last.get(s.seat);
  let card: HTMLElement;
  if (a) card = decisionCardEl(a, a.event_idx === view.event_idx, reads?.at(a), view, viewSeat, run, !!reads, reads?.ranks ?? true);
  else {
    card = document.createElement("div");
    card.className = "dcard dcard-none";
    card.textContent = "まだ判断なし";
  }
  panel.append(card);
  return panel;
}

/** 席の帯を描く（中身の変わった席だけ描き直し、その数を返す。字の大きさは後で fitSeatCards）。reads を渡すと AI の読み（予測）も出す（?reads=0 で渡さない） */
export function renderSeatBand(host: HTMLElement, view: TableView, all: Annotation[], viewSeat: number, run: RunNames | null, reads: StreamReads | null = null): number {
  const n = view.seats.length;
  const last = lastDecisions(all, view);
  const panels = view.seats
    .map((s) => ({ s, p: posOf(s.seat, viewSeat, n) }))
    .sort((a, b) => ORDER.indexOf(a.p) - ORDER.indexOf(b.p));
  const next = panels.map(({ s, p }) => seatPanel(s, p, view, last, viewSeat, run, reads));
  const count = replacePanels(host, next);
  // 字体の読み込みの前に測ると幅が違う（読み込んだら測り直す。読み込んだ後は毎回ここを通らない）
  if (document.fonts.status !== "loaded") void document.fonts.ready.then(() => host.isConnected && fitCards(host));
  return count;
}

/**
 * 固定レイアウトの判断カード（?layout=fixed、GAME_UI §9.20）：枠 id → 席（cards の cardOrder）ごとに、その枠に 1 つの席の札とカード。
 * 中身・決まりは席の帯と同じ（同じ列・空欄・次の判断まで同じ中身・想定pt差）。中身の変わった枠だけ描き直し、その数を返す
 */
export function renderSeatCards(hosts: Record<string, HTMLElement>, order: Record<string, number | null>, view: TableView, all: Annotation[], viewSeat: number, run: RunNames | null, reads: StreamReads | null = null): number {
  const n = view.seats.length;
  const last = lastDecisions(all, view);
  let count = 0;
  for (const [id, seat] of Object.entries(order)) {
    const host = hosts[id];
    if (!host) continue;
    const s = seat === null ? undefined : view.seats[seat];
    count += replacePanels(host, s ? [seatPanel(s, posOf(s.seat, viewSeat, n), view, last, viewSeat, run, reads)] : []);
  }
  if (document.fonts.status !== "loaded") void document.fonts.ready.then(() => Object.values(hosts).forEach((h) => h.isConnected && fitCards(h)));
  return count;
}

/** 見出し・候補の行の欄（数字と「ツモ切り」）が、欄か見出しの外に出ているか。1px でもはみ出せば切れるので、余裕を見ない */
const headCut = (h: HTMLElement): boolean => h.scrollWidth > h.clientWidth;

/**
 * 見出しを 1 行に収める（STREAM_UI §3.2.3 の決まり、2026-12-14 オーナー）：数字（想定pt・確率）と「ツモ切り」は切らない。
 * 入らなければ順に、言葉を短くする（「いまの判断」→「いま」）→ 字を 1 段・2 段小さくする（固定レイアウトは 12px まで）→
 * 欄ごと出さない（価値 → 抽選の印 → 想定pt）
 */
function fitHead(h: HTMLElement): void {
  delete h.dataset.tight;
  delete h.dataset.hide;
  const label = h.querySelector<HTMLElement>(".dcard-label");
  if (label) {
    label.dataset.full ??= label.textContent ?? "";
    // 同じ字なら書かない（書くとレイアウトをやり直す）
    if (label.textContent !== label.dataset.full) label.textContent = label.dataset.full;
  }
  const steps: (() => void)[] = [
    () => {
      if (label?.dataset.short) label.textContent = label.dataset.short;
    },
    () => (h.dataset.tight = "1"),
    () => (h.dataset.tight = "2"),
    () => (h.dataset.hide = "1"),
    () => (h.dataset.hide = "2"),
    () => (h.dataset.hide = "3"),
  ];
  for (const step of steps) {
    if (!headCut(h)) return;
    step();
  }
}

/**
 * 放銃の欄（合計・相手ごとの内訳）が欄の左にはみ出して切れる行だけ、点差を相手ごとに 1 段ずつ（2 段）に組んで幅を空ける（data-narrow）。
 * 放銃の欄が 2 段なので、行の高さは変わらない。固定レイアウトは内訳と点差が 2 行目にあり、欄の箱がない（display: contents）ので対象外
 */
function fitRows(host: HTMLElement): void {
  const rows = [...host.querySelectorAll<HTMLElement>(".drow3:not(.drow3-cols)")];
  for (const r of rows) delete r.dataset.narrow;
  const cut = rows.filter((r) => {
    const deal = r.querySelector<HTMLElement>(".drow3-deal");
    const box = deal?.getBoundingClientRect();
    return !!box && box.width > 0 && [...deal!.children].some((x) => x.getBoundingClientRect().left < box.left);
  });
  for (const r of cut) r.dataset.narrow = "1";
}

/**
 * 描いた後に 1 回測って直す（字の幅・高さは OS で違う）。カードの中身（行・列・候補の数）は変えない。
 * カードの高さに入りきらないときだけ、候補の表の字を詰める（data-squeeze）
 */
function fitCards(host: HTMLElement): void {
  for (const h of host.querySelectorAll<HTMLElement>(".dcard-head")) fitHead(h);
  fitRows(host);
  for (const card of host.querySelectorAll<HTMLElement>(".dcard")) {
    delete card.dataset.squeeze;
    if (card.scrollHeight > card.clientHeight + 1) card.dataset.squeeze = "1";
  }
}
