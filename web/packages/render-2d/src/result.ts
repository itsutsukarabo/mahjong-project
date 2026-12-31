// 局の結果（和了・流局）と対局の終わりの窓。表示する値はすべて牌譜（hora・ryukyoku・game_end）に書かれたもの。
import type { Chips, Hora, ReplayMeta, TableView } from "@mj/log-types";
import { ALICE_FULL_ROW, type ResultStage, WIN_SWAP_MS, winTiles } from "@mj/table-model";
import { DORA_COLUMNS, DORA_KINDS, REASON_JA, WIND_JA, YAKU_JA, doraHan, limitName, signed } from "./labels";
import { el, meldEl } from "./dom";
import { ALICE_MODE_JA, type AliceCell, type FeverHora, aliceCells, aliceFalls, aliceStepText, hanLinearText, horasUpTo, readHora, showAlice } from "./fever-win";
import { horaPayments } from "./payments";
import { scoringNow, tableKindNow } from "./table-kind";
import type { TileRenderer } from "./tiles";

/**
 * どの結果の窓か（閉じたかを見分ける鍵）：局・今出ている和了の数・流局。フィーバーの局では和了の後も局が続き、次の和了で数が 1 に戻るので、
 * この局で何回目の和了か（horas_in_kyoku の数）も足す。この欄はフィーバーのない卓にはないので、鍵は今までと同じ
 */
export function resultKey(v: Pick<TableView, "kyoku_idx" | "result" | "horas_in_kyoku">): string | null {
  if (!v.result) return null;
  const key = `${v.kyoku_idx}:${v.result.horas.length}:${v.result.ryukyoku ? 1 : 0}`;
  return v.horas_in_kyoku ? `${key}:${v.horas_in_kyoku.length}` : key;
}

/**
 * フィーバー中（誰かのフィーバーリーチが成り立った後）の同時の和了は、ルールでは起きない（2026-12-17 オーナー）。起きていたら、その説明。
 * フィーバーに入る前のダブロン・フィーバーのない卓は null
 */
export function feverDouble(v: Pick<TableView, "kyoku_idx" | "event_idx" | "seats" | "result">): string | null {
  const horas = v.result?.horas ?? [];
  const fever = v.seats.flatMap((s, i) => (s.fever ? [i] : []));
  if (horas.length < 2 || fever.length === 0) return null;
  return `フィーバー中に和了が ${horas.length} つ並びました：kyoku_idx ${v.kyoku_idx}・event_idx ${v.event_idx}・フィーバーの席 ${fever.join("・")}・和了した席 ${horas.map((h) => h.actor).join("・")}`;
}
let noted: string | null = null;
/** 窓は止めずに、ブラウザーの記録（console）に残す。窓を描き直しても 1 回だけ */
function noteFeverDouble(v: TableView): void {
  const s = feverDouble(v);
  if (s !== null && s !== noted) console.warn("result", s);
  noted = s ?? noted;
}

/** 結果の窓・対局の終わりの窓の下に置く、画面ごとのボタン（GAME_UI §8.4-12・§9.14-8。対戦は「次の局へ」） */
export interface ResultButton {
  label: string;
  onClick: () => void;
  /** ボタンの id（テスト・キーボードで指すため。省ける） */
  id?: string;
  /** ボタンの中の数え：「OK（5）」の形で出す（GAME_FRIEND_FLOW §7.1）。部品は数えない。字を替えるのは外から（ボタンの id で） */
  count?: number;
  /** 押せなくする（押した後・演出の間） */
  disabled?: boolean;
}

/**
 * 結果の窓の、渡した時だけ効く口（GAME_FRIEND_FLOW §7.1。対戦の窓）。どれも渡さなければ今の DOM のまま（配信・牌譜再生）
 */
export interface ResultMore {
  /** 窓の演出の進み（ResultShow が作る）。全部出す和了の裏ドラ・アリスをこの形にし、点は done まで場所だけ取って見せない */
  stage?: ResultStage;
  /** アリスを 15 枚まで全部、8 枚ずつの段で見せる（オーナー 2026-12-19、案 A）。stage を渡したときの既定は true */
  aliceAll?: boolean;
  /** ボタンの列の左に小さく出す字（「ほかの人を待っています」） */
  note?: string;
  /**
   * その局の祝儀（kyoku_end の chips。table-model の endChips）。窓は和了・流局の行で出て、chips は kyoku_end の卓にだけあるので、外から渡す。
   * 省けば卓の chips（kyoku_end の行の窓）。出すのは祝儀のあるルール（tableKind の chips）で、枚数が動いた局だけ（オーナー 2026-12-28 の案 B）
   */
  chips?: Chips | null;
}

/** 窓の下のボタン：渡されなければ今までの「閉じる」1 つ（配信・牌譜再生画面）。渡されたら右下に並べる。note があれば列の左に字 */
function footer(onClose?: () => void, buttons?: ResultButton[], note?: string): HTMLElement {
  if (!buttons && note === undefined) {
    const b = el("button", "result-close", "閉じる") as HTMLButtonElement;
    b.type = "button";
    b.onclick = () => onClose?.();
    return b;
  }
  const row = el("div", "result-buttons");
  if (note !== undefined) {
    const n = el("span", "result-note", note);
    n.dataset.part = "result-note";
    row.append(n);
  }
  for (const x of buttons ?? [{ label: "閉じる", onClick: () => onClose?.() }]) {
    const b = el("button", "result-close", x.count === undefined ? x.label : `${x.label}（${x.count}）`) as HTMLButtonElement;
    b.type = "button";
    if (x.id) b.id = x.id;
    if (x.disabled) b.disabled = true;
    b.onclick = () => x.onClick();
    row.append(b);
  }
  return row;
}

const seatName = (view: TableView, seat: number) => {
  const s = view.seats[seat];
  return `${WIND_JA[s?.wind ?? ""] ?? ""} ${s?.name || `席${seat}`}`;
};

function tilesRow(list: string[], tiles: TileRenderer, cls = "result-tiles"): HTMLElement {
  const r = el("span", cls);
  for (const t of list) r.append(tiles.render(t));
  return r;
}

/** 各席の点数の増減（増えたら色 A、減ったら色 B） */
function deltasEl(view: TableView, deltas: number[], scores: number[]): HTMLElement {
  const box = el("div", "result-deltas");
  box.dataset.part = "deltas";
  deltas.forEach((d, i) => {
    const row = el("div", "delta-row");
    row.dataset.seat = String(i);
    const cls = d > 0 ? "delta delta-plus" : d < 0 ? "delta delta-minus" : "delta";
    row.append(
      el("span", "delta-name", seatName(view, i)),
      el("span", "delta-before", (scores[i]! - d).toLocaleString("ja-JP")),
      el("span", cls, d === 0 ? "±0" : signed(d)),
      el("span", "delta-after", (scores[i] ?? 0).toLocaleString("ja-JP")),
    );
    box.append(row);
  });
  return box;
}

/** 和了牌の入れ替えを止めて、どちらかに決める（写しのため。null なら入れ替える）。画面の起動の時に URL の swap=pai|drawn から決める */
let winSwapHold: "pai" | "drawn" | null = null;
export function holdWinSwap(hold: "pai" | "drawn" | null): void {
  winSwapHold = hold;
}

/**
 * 和了牌の所：引いた牌（hora.drawn）が和了牌（pai）と違う時は、2 つを同じ場所に重ね、WIN_SWAP_MS ずつ入れ替える（和了牌から。オーナー 2026-12-31 の割り込みの 4、
 * LOG_FORMAT の hora.drawn）。入れ替えは CSS の動き（.win-swap）なので、窓が消えれば止まる。動きを止めた写し（Playwright の toHaveScreenshot）では和了牌、
 * holdWinSwap で決めた時はその牌（data-hold）。違わない時は今までどおり 1 枚
 */
function winEl(h: Hora, tiles: TileRenderer): HTMLElement {
  const list = winTiles(h);
  const r = tilesRow(list, tiles, list.length > 1 ? "result-win win-swap" : "result-win");
  if (list.length > 1) {
    r.style.setProperty("--win-swap", `${2 * WIN_SWAP_MS}ms`);
    const [a, b] = [...r.children] as HTMLElement[];
    a!.dataset.swap = "pai";
    b!.dataset.swap = "drawn";
    if (winSwapHold) r.dataset.hold = winSwapHold;
  }
  return r;
}

/**
 * 和了形：手牌＋和了牌＋副露＋抜いた牌（抜きドラ。和了した人の席の kita を、抜いた順に。抜きのないルール・抜いていない時は何も足さない。
 * 流局の聴牌の画面には出さない。REPLAY_UI §5.3、オーナー 2026-12-31 の割り込みの 3）
 */
function handEl(h: Hora, tiles: TileRenderer, places: number, kita: readonly string[] = []): HTMLElement {
  const hand = el("div", "result-hand");
  hand.append(tilesRow(h.hand.tehai, tiles), winEl(h, tiles));
  const melds = el("span", "melds");
  for (const m of h.hand.melds) melds.append(meldEl(m, h.actor, places, tiles));
  hand.append(melds);
  if (kita.length > 0) {
    const nuki = tilesRow([...kita], tiles, "result-tiles result-kita");
    nuki.dataset.part = "kita";
    hand.append(nuki);
  }
  return hand;
}

/** 役と翻数（ドラの類は分けて出す） */
function yakuEls(h: Hora, stage?: ResultStage): [HTMLElement, HTMLElement] {
  const yaku = el("div", "result-yaku");
  for (const y of h.yaku.filter((x) => !(x.id in DORA_KINDS))) {
    const row = el("div", "yaku-row");
    row.append(el("span", "yaku-name", YAKU_JA[y.id] ?? y.id), el("span", "yaku-han", y.yakuman ? (y.yakuman === 1 ? "役満" : `${y.yakuman}倍役満`) : `${y.han ?? 0}翻`));
    yaku.append(row);
  }
  const dora = el("div", "result-dora");
  // 「ドラ」（裏ドラのほかのドラの類の合計：ドラ・赤ドラ・抜きドラ・赤 7・虹 7 など、labels.ts の DORA_KINDS）と「裏ドラ」の 2 つだけ（オーナー 2026-12-31）
  const han = doraHan(h.yaku);
  for (const id of DORA_COLUMNS) {
    const item = el("span", han[id] > 0 ? "dora-item" : "dora-item dora-zero", `${YAKU_JA[id]} ${han[id]}`);
    item.dataset.dora = id;
    // 演出の窓：「裏ドラ N 翻」は表示牌を全部返してから明るくする（showStage が data-lit を替える）
    if (stage && id === "ura") {
      item.classList.add("dora-ura");
      item.dataset.lit = stage.ura >= h.ura_indicators.length ? "1" : "0";
    }
    dora.append(item);
  }
  return [yaku, dora];
}

/** ドラ表示牌と裏ドラ表示牌。stage があれば、裏ドラは stage.ura 枚目まで表、残りは裏（1 枚ずつ返す演出、showStage） */
function indicatorsEl(view: TableView, h: Hora, tiles: TileRenderer, stage?: ResultStage): HTMLElement {
  const ind = el("div", "result-indicators");
  ind.style.setProperty("--tw", "22px");
  ind.style.setProperty("--th", "30px");
  ind.append(el("span", "ind-label", "ドラ表示"), tilesRow(view.dora_indicators, tiles));
  ind.append(el("span", "ind-label", "裏ドラ表示"), h.ura_indicators.length === 0 ? el("span", "ind-none", "なし") : stage ? uraRow(h.ura_indicators, tiles, stage.ura) : tilesRow(h.ura_indicators, tiles));
  return ind;
}

/** 返す裏ドラ表示牌：1 枚ごとに表と裏を持ち、data-shown で見せる方を替える */
function uraRow(list: string[], tiles: TileRenderer, shown: number): HTMLElement {
  const r = el("span", "result-tiles result-ura");
  list.forEach((t, i) => {
    const c = el("span", "ura-cell");
    c.dataset.shown = i < shown ? "1" : "0";
    const face = tiles.render(t);
    face.classList.add("ura-face");
    const back = tiles.render("?");
    back.classList.add("ura-back");
    c.append(face, back);
    r.append(c);
  });
  return r;
}

/** アリス：めくった牌と、下に「＋2」「転落」。8 枚以上は途中を省く。めくった枚数・ヒット・転落の数は、めくり終わってから大きく出す */
function aliceEl(f: FeverHora, tiles: TileRenderer, all = false, shown?: number): HTMLElement | null {
  if (!f.alice) return null;
  const { steps, hits, mode } = f.alice;
  const box = el("div", "result-alice");
  box.dataset.part = "alice";
  const head = el("div", "alice-head");
  head.append(el("span", "alice-mode", mode ? (ALICE_MODE_JA[mode] ?? mode) : "アリス"));
  if (steps.length === 0) {
    head.append(el("span", "ind-none", "めくれる牌なし"));
    box.append(head);
    return box;
  }
  const falls = aliceFalls(steps);
  const sum = el("span", "alice-sum after-flip");
  sum.append(el("span", "", `${steps.length} 枚`), el("span", "", `ヒット ${hits ?? "—"}`), el("span", "", `転落 ${falls ?? "—"}`));
  head.append(sum);
  // all（対戦の窓）：省かずに全部、8 枚ずつの段に（15 枚なら 8 ＋ 7）。省くと途中の牌の当たりが見えない
  const cells: AliceCell[] = all ? steps.map((step) => ({ step })) : aliceCells(steps);
  const rows: HTMLElement[] = [];
  cells.forEach((c, i) => {
    if (i % (all ? ALICE_FULL_ROW : cells.length) === 0) rows.push(el("div", all ? "alice-row alice-row-all" : "alice-row"));
    const cell = el("span", "more" in c ? "alice-cell alice-more" : "alice-cell");
    cell.dataset.shown = shown === undefined || i < shown ? "1" : "0";
    if ("more" in c) cell.textContent = `…ほか ${c.more} 枚…`;
    else {
      cell.dataset.tile = c.step.tile;
      cell.append(tiles.render(c.step.tile), el("span", "alice-hit", aliceStepText(c.step.hits, null).replace("+", "＋")), el("span", "alice-fall", c.step.fall ? "転落" : ""));
    }
    rows.at(-1)!.append(cell);
  });
  box.append(head, ...rows);
  return box;
}

/**
 * 符のないルール（han_linear、フィーバー）の和了：和了した人 → 和了形 → ドラ・裏ドラ → 役と翻 → アリス → 合計 → 点（2026-12-17 オーナー）。
 * brief は同時のロンの前の方の和了：人と点だけ（中身は 1 つ前の窓で見せた。全部を 2 つ並べると配信の画面で切れる）。
 * 点は牌譜の値。null なら今までの形で描く
 */
function linearHoraEl(view: TableView, h: Hora, tiles: TileRenderer, places: number, head: HTMLElement, brief: boolean, more: ResultMore = {}): HTMLElement[] | null {
  const f = readHora(h);
  const text = hanLinearText(f, scoringNow());
  if (text === null) return null;
  if (brief) {
    head.classList.add("result-brief");
    head.append(el("span", "result-linear", text));
    return [head];
  }
  const alice = aliceEl(f, tiles, more.aliceAll ?? !!more.stage, more.stage?.alice);
  const sum = el("div", "result-sum", h.yakuman > 0 ? "合計 役満" : `合計 ${h.han} 翻`);
  const value = el("div", "result-value after-flip");
  value.append(el("span", "result-linear", text));
  if (h.pao !== undefined) value.append(el("span", "result-pao", `包：${seatName(view, h.pao)}`));
  return [head, handEl(h, tiles, places, view.seats[h.actor]?.kita), indicatorsEl(view, h, tiles, more.stage), ...yakuEls(h, more.stage), ...(alice ? [alice] : []), sum, value];
}

function horaEl(view: TableView, h: Hora, tiles: TileRenderer, places: number, brief: boolean, more: ResultMore = {}): HTMLElement {
  const box = el("section", "result-hora");
  box.dataset.actor = String(h.actor);
  const how = h.actor === h.target ? "ツモ" : `ロン ← ${seatName(view, h.target)}`;
  const head = el("div", "result-head");
  head.append(el("span", "result-who", seatName(view, h.actor)), el("span", "result-how", how));
  const linear = linearHoraEl(view, h, tiles, places, head, brief, more);
  if (linear) {
    box.append(...linear);
    return box;
  }
  box.append(head);
  const name = limitName(h);
  // 演出の窓では、点（点数・支払い）は演出が終わるまで場所だけ取る（after-flip。符のないルールと同じ）
  const value = el("div", more.stage ? "result-value after-flip" : "result-value");
  if (name) value.append(el("span", "result-limit", name));
  value.append(el("span", "result-points", `${h.points.toLocaleString("ja-JP")}点`));
  if (h.pao !== undefined) value.append(el("span", "result-pao", `包：${seatName(view, h.pao)}`));
  box.append(value);
  // 支払いの書き方（ツモ）と、本場・供託の分（牌譜の deltas から分ける。点数は計算しない）
  const pay = horaPayments(h, view.oya);
  const payRow = el("div", more.stage ? "result-pay after-flip" : "result-pay");
  payRow.dataset.part = "payments";
  if (pay.text) payRow.append(el("span", "pay-text", pay.text));
  else if (h.actor === h.target || h.pao !== undefined)
    payRow.append(el("span", "pay-list", pay.paid.map((p) => `${seatName(view, p.seat)} ${p.amount.toLocaleString("ja-JP")}`).join("・")));
  if (pay.honba > 0) payRow.append(el("span", "pay-extra pay-honba", `本場 +${pay.honba.toLocaleString("ja-JP")}`));
  if (pay.kyotaku > 0) payRow.append(el("span", "pay-extra pay-kyotaku", `供託 +${pay.kyotaku.toLocaleString("ja-JP")}`));
  if (payRow.childElementCount > 0) box.append(payRow);
  box.append(handEl(h, tiles, places, view.seats[h.actor]?.kita), ...yakuEls(h, more.stage));
  const sum = el("div", "result-sum");
  sum.append(el("span", "", h.yakuman > 0 ? `役満 ×${h.yakuman}` : `${h.han}翻 ${h.fu}符`));
  box.append(sum);
  box.append(indicatorsEl(view, h, tiles, more.stage));
  return box;
}

/**
 * 符のあるルールの同時のロン（天鳳四麻など）：前の方の和了も全部並べ、窓に入りきらない時だけ、前の方の和了を 1 行（人・点）にする（S-1、オーナー 2026-12-27 の案 A）。
 * 決めるのはルールの名前ではなく、窓に入りきるか（.result の max-height に対して、中身が高さ・幅からはみ出すか）。入りきる時は今のまま（DOM も同じ）。
 * 符のないルール（フィーバー）の前の方の和了は、今までどおりいつも 1 行（linearHoraEl の brief。全部を 2 つ並べると配信の画面で切れるため）なので、ここでは触らない。
 * 窓が画面に置かれて大きさが決まった時（ResizeObserver の最初の知らせ。描く前に届く）に 1 回だけ見る。ResizeObserver のない所（単体テスト）では何もしない
 */
function fitEarlierHoras(view: TableView, box: HTMLElement, horas: readonly Hora[]): void {
  if (typeof ResizeObserver === "undefined") return;
  const full = [...box.querySelectorAll<HTMLElement>(":scope > .result-hora")].slice(0, -1);
  const pairs = full.flatMap((e, i) => (e.querySelector(".result-linear") ? [] : [[e, horas[i]!] as const]));
  if (pairs.length === 0) return;
  const ro = new ResizeObserver(() => {
    if (!box.isConnected || box.clientHeight === 0) return;
    ro.disconnect();
    if (box.scrollHeight - box.clientHeight <= 1 && box.scrollWidth - box.clientWidth <= 1) return;
    for (const [e, h] of pairs) e.replaceWith(briefHoraEl(view, h));
  });
  ro.observe(box);
}

/** 符のあるルールの和了の 1 行：和了した人・ロン（← 放銃した人）かツモ・満貫などの名前と点（点は牌譜の値） */
function briefHoraEl(view: TableView, h: Hora): HTMLElement {
  const box = el("section", "result-hora");
  box.dataset.actor = String(h.actor);
  box.dataset.brief = "fit";
  const head = el("div", "result-head result-brief");
  head.append(el("span", "result-who", seatName(view, h.actor)), el("span", "result-how", h.actor === h.target ? "ツモ" : `ロン ← ${seatName(view, h.target)}`));
  const name = limitName(h);
  head.append(el("span", "result-brief-points", `${name ? `${name} ` : ""}${h.points.toLocaleString("ja-JP")}点`));
  box.append(head);
  return box;
}

/**
 * 局の結果の窓。aliceShown は、最後の和了のアリスを何こま目まで見せるか（fever-win.ts。省けば全部。めくり終わるまで点は出さない）。
 * hora は、同時のロンの何人目の和了を全部出すか（0 から）：その和了までの窓を出す。前の和了は人と点の 1 行、後の和了は次の窓に残し、
 * 点の移動もその和了までの合計（1 人ずつ順に出す画面のため。2026-12-17 オーナー）。省けば全部の和了（最後の和了を全部出す）
 * places は席の場所の数（layout.ts の seatPlaces：和了形の副露も、卓の上と同じ横向きにする）
 */
export function resultEl(view: TableView, tiles: TileRenderer, onClose?: () => void, hidden: (seat: number) => boolean = () => false, places = view.seats.length, buttons?: ResultButton[], aliceShown?: number, hora?: number, more: ResultMore = {}): HTMLElement {
  const r = view.result;
  const box = el("div", "result");
  box.dataset.part = "result";
  if (!r) return box;
  const n = view.seats.length;
  if (r.horas.length > 0) {
    box.dataset.kind = "hora";
    noteFeverDouble(view);
    const horas = horasUpTo(r.horas, hora);
    // 演出（stage・aliceAll）は、全部出す和了（最後）にだけ
    horas.forEach((h, i) => box.append(horaEl(view, h, tiles, places, i < horas.length - 1, i === horas.length - 1 ? more : {})));
    fitEarlierHoras(view, box, horas);
    const total = new Array<number>(n).fill(0);
    for (const h of horas) h.deltas.forEach((d, i) => (total[i] = (total[i] ?? 0) + d));
    const last = horas[horas.length - 1]!;
    const deltas = deltasEl(view, total, last.scores);
    box.append(deltas);
    // 祝儀は局の全部の和了の分なので、同時のロンの途中の窓（前の人まで）には出さない
    const chips = more.chips === undefined ? view.chips : more.chips;
    const chipsBox = horas.length === r.horas.length && chipsShown(chips) ? chipsEl(view, chips) : null;
    if (chipsBox) box.append(chipsBox);
    if (more.stage) {
      // 演出の窓：形は stage だけで決める（aliceShown は見ない）
      deltas.classList.add("after-flip");
      chipsBox?.classList.add("after-flip");
      box.dataset.stage = "1";
      box.dataset.alice = more.stage.done ? "done" : "flipping";
    } else if (scoringNow().hanLinear) {
      deltas.classList.add("after-flip");
      chipsBox?.classList.add("after-flip");
      box.dataset.alice = "done";
      const outer = document.createDocumentFragment();
      outer.append(box);
      if (aliceShown !== undefined) showAlice(outer, aliceShown);
    }
  }
  if (r.ryukyoku) {
    const k = r.ryukyoku;
    box.dataset.kind = "ryukyoku";
    const head = el("div", "result-head");
    head.append(el("span", "result-who", "流局"), el("span", "result-how", REASON_JA[k.reason] ?? k.reason));
    box.append(head);
    const list = el("div", "ryukyoku-hands");
    list.style.setProperty("--tw", "24px");
    list.style.setProperty("--th", "33px");
    k.tenpai.forEach((t, i) => {
      const row = el("div", t ? "ryu-row ryu-tenpai" : "ryu-row");
      row.dataset.seat = String(i);
      row.append(el("span", "ryu-name", seatName(view, i)), el("span", "ryu-state", t ? "聴牌" : "ノーテン"));
      // 手牌を伏せている席は、ノーテンの手を見せない（聴牌の手は流局で公開される）
      const h = hidden(i) && !t ? null : k.hands[i];
      if (h) row.append(tilesRow(h, tiles));
      else row.append(el("span", "ind-none", t ? "（手牌は非公開）" : ""));
      list.append(row);
    });
    // フィーバーに入った局の流局の聴牌賞（ryukyoku.tenpai_bonus。欄のある牌譜だけ。増減に含まれている。オーナー 2026-12-19）
    if (k.tenpai_bonus) box.append(list, tenpaiBonusEl(view, k.tenpai_bonus), deltasEl(view, k.deltas, k.scores));
    else box.append(list, deltasEl(view, k.deltas, k.scores));
    const chips = more.chips === undefined ? view.chips : more.chips;
    if (chipsShown(chips)) box.append(chipsEl(view, chips));
    if (more.stage) box.dataset.stage = "1";
  }
  box.append(footer(onClose, buttons, more.note));
  return box;
}

const CHIP_JA: Record<string, string> = { ippatsu: "一発", aka: "赤", ura: "裏", yakuman: "役満" };

/**
 * 祝儀の欄（CUSTOM_RULES_PLAN §7、オーナー 2026-12-28）：席ごとの枚数の増減（点の増減と同じ色の決まり）と、和了した人ごとの内訳
 * （chips.items の count は 1 人あたり。LOG_FORMAT §4.5）。点には直さない。点の増減の表には混ぜない
 */
function chipsEl(view: TableView, chips: Chips): HTMLElement {
  const box = el("div", "result-chips");
  box.dataset.part = "chips";
  box.append(el("div", "chips-head", "祝儀"));
  chips.deltas.forEach((d, i) => {
    const row = el("div", "chips-row");
    row.dataset.seat = String(i);
    row.append(el("span", "delta-name", seatName(view, i)), el("span", d > 0 ? "delta delta-plus" : d < 0 ? "delta delta-minus" : "delta", d === 0 ? "±0枚" : `${signed(d)}枚`));
    box.append(row);
  });
  const bySeat = new Map<number, string[]>();
  for (const it of chips.items) bySeat.set(it.seat, [...(bySeat.get(it.seat) ?? []), `${CHIP_JA[it.kind] ?? it.kind} ${it.count}`]);
  for (const [seat, list] of bySeat) {
    const row = el("div", "chips-items", `${seatName(view, seat)}：${list.join("・")}（1 人あたりの枚数）`);
    row.dataset.seat = String(seat);
    box.append(row);
  }
  return box;
}

/** 祝儀の欄を出すか：祝儀のあるルールで、枚数が動いた局だけ（動きがない局は出さない。案 B） */
function chipsShown(c: Chips | null | undefined): c is Chips {
  return tableKindNow().chips && !!c && c.deltas.some((d) => d !== 0);
}

/** 聴牌賞の 1 行：動いた席と点。動きがなければ「動きなし」（フィーバーの人が和了した局など、LOG_FORMAT §4.7） */
function tenpaiBonusEl(view: TableView, bonus: number[]): HTMLElement {
  const row = el("div", "result-tenpai-bonus");
  row.dataset.part = "tenpai-bonus";
  row.append(el("span", "tb-label", "聴牌賞"));
  const moved = bonus.flatMap((b, i) => (b !== 0 ? [i] : []));
  if (moved.length === 0) row.append(el("span", "ind-none", "動きなし"));
  for (const i of moved) {
    const b = bonus[i]!;
    row.append(el("span", `tb-item ${b > 0 ? "delta-plus" : "delta-minus"}`, `${seatName(view, i)} ${signed(b)}`));
  }
  row.append(el("span", "tb-note", "（下の増減に含む）"));
  return row;
}

/** 対局の終わりの窓に外から足す要素（RenderOptions.gameEndParts。対戦の ③-5、GAME_FRIEND_FLOW §4） */
export interface GameEndParts {
  /** 見出し「対局終了」の後、順位の表の前（対戦は局のまとめ） */
  before?: HTMLElement[];
  /** 順位の表の後、ボタンの列の前（対戦は通算成績のタブ） */
  after?: HTMLElement[];
}

/**
 * 対局の終わりの窓：順位・点数・精算。more.parts を渡した時だけ、その要素をそのまま入れて窓を広くする（class result-final-parts）。
 * more.note はボタンの列の左に小さく出す字（resultNote と同じ見た目）。どちらも渡さなければ今までと 1 字も同じ DOM
 */
export function gameEndEl(meta: ReplayMeta, onClose?: () => void, buttons?: ResultButton[], more: { parts?: GameEndParts; note?: string } = {}): HTMLElement {
  const g = meta.game_end;
  const box = el("div", "result result-final");
  if (more.parts) box.classList.add("result-final-parts");
  box.dataset.part = "game-end";
  box.append(el("div", "result-head", "対局終了"));
  if (!g) return box;
  box.append(...(more.parts?.before ?? []));
  // 祝儀の列は、祝儀のあるルール（tableKind の chips）なら、枚数が全員 0 でも出す（オーナー 2026-12-28。前は 0 でない時だけ）
  const chips = tableKindNow().chips;
  const table = el("div", chips ? "final-table final-chips-on" : "final-table");
  // 飛びの席があるときだけ、順位の列を「1位 飛び」が 1 行に入る幅にする（ないときは今までの 40px のまま）
  if (g.tobi.some(Boolean)) table.classList.add("final-tobi-on");
  const head = el("div", "final-row final-headrow");
  head.append(el("span", "", "順位"), el("span", "", "名前"), el("span", "", "点数"), el("span", "", "精算"));
  if (chips) head.append(el("span", "", "祝儀（枚）"));
  table.append(head);
  const order = g.ranks.map((r, i) => ({ r, i })).sort((a, b) => a.r - b.r);
  for (const { r, i } of order) {
    const row = el("div", "final-row");
    row.dataset.seat = String(i);
    const st = g.settlement[i] ?? 0;
    row.append(
      el("span", "final-rank", `${r}位`),
      el("span", "final-name", meta.players[i] || `席${i}`),
      el("span", "final-score", (g.scores[i] ?? 0).toLocaleString("ja-JP")),
      el("span", st > 0 ? "delta delta-plus" : st < 0 ? "delta delta-minus" : "delta", signed(st)),
    );
    if (chips) row.append(el("span", "final-chips", signed(g.chips_total[i] ?? 0)));
    if (g.tobi[i]) row.querySelector(".final-rank")?.append(el("span", "final-tobi", " 飛び"));
    table.append(row);
  }
  box.append(table);
  box.append(...(more.parts?.after ?? []));
  box.append(footer(onClose, buttons, more.note));
  return box;
}
