// 局の結果（和了・流局）と対局の終わりの窓。表示する値はすべて牌譜（hora・ryukyoku・game_end）に書かれたもの。
import type { Hora, ReplayMeta, TableView } from "@mj/log-types";
import { DORA_IDS, REASON_JA, WIND_JA, YAKU_JA, limitName, signed } from "./labels";
import { el, meldEl } from "./dom";
import { ALICE_MODE_JA, type FeverHora, aliceCells, aliceFalls, aliceStepText, hanLinearText, horasUpTo, readHora, showAlice } from "./fever-win";
import { horaPayments } from "./payments";
import { scoringNow } from "./table-kind";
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
}

/** 窓の下のボタン：渡されなければ今までの「閉じる」1 つ（配信・牌譜再生画面）。渡されたら右下に並べる */
function footer(onClose?: () => void, buttons?: ResultButton[]): HTMLElement {
  if (!buttons) {
    const b = el("button", "result-close", "閉じる") as HTMLButtonElement;
    b.type = "button";
    b.onclick = () => onClose?.();
    return b;
  }
  const row = el("div", "result-buttons");
  for (const x of buttons) {
    const b = el("button", "result-close", x.label) as HTMLButtonElement;
    b.type = "button";
    if (x.id) b.id = x.id;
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

/** 和了形：手牌＋和了牌＋副露 */
function handEl(h: Hora, tiles: TileRenderer, places: number): HTMLElement {
  const hand = el("div", "result-hand");
  hand.append(tilesRow(h.hand.tehai, tiles), tilesRow([h.pai], tiles, "result-win"));
  const melds = el("span", "melds");
  for (const m of h.hand.melds) melds.append(meldEl(m, h.actor, places, tiles));
  hand.append(melds);
  return hand;
}

/** 役と翻数（ドラの類は分けて出す） */
function yakuEls(h: Hora): [HTMLElement, HTMLElement] {
  const yaku = el("div", "result-yaku");
  const doraIds: readonly string[] = DORA_IDS;
  for (const y of h.yaku.filter((x) => !doraIds.includes(x.id))) {
    const row = el("div", "yaku-row");
    row.append(el("span", "yaku-name", YAKU_JA[y.id] ?? y.id), el("span", "yaku-han", y.yakuman ? (y.yakuman === 1 ? "役満" : `${y.yakuman}倍役満`) : `${y.han ?? 0}翻`));
    yaku.append(row);
  }
  const dora = el("div", "result-dora");
  for (const id of DORA_IDS) {
    const y = h.yaku.find((x) => x.id === id);
    dora.append(el("span", y ? "dora-item" : "dora-item dora-zero", `${YAKU_JA[id]} ${y?.han ?? 0}`));
  }
  return [yaku, dora];
}

/** ドラ表示牌と裏ドラ表示牌 */
function indicatorsEl(view: TableView, h: Hora, tiles: TileRenderer): HTMLElement {
  const ind = el("div", "result-indicators");
  ind.style.setProperty("--tw", "22px");
  ind.style.setProperty("--th", "30px");
  ind.append(el("span", "ind-label", "ドラ表示"), tilesRow(view.dora_indicators, tiles));
  ind.append(el("span", "ind-label", "裏ドラ表示"), h.ura_indicators.length > 0 ? tilesRow(h.ura_indicators, tiles) : el("span", "ind-none", "なし"));
  return ind;
}

/** アリス：めくった牌と、下に「＋2」「転落」。8 枚以上は途中を省く。めくった枚数・ヒット・転落の数は、めくり終わってから大きく出す */
function aliceEl(f: FeverHora, tiles: TileRenderer): HTMLElement | null {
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
  const row = el("div", "alice-row");
  for (const c of aliceCells(steps)) {
    const cell = el("span", "more" in c ? "alice-cell alice-more" : "alice-cell");
    cell.dataset.shown = "1";
    if ("more" in c) cell.textContent = `…ほか ${c.more} 枚…`;
    else {
      cell.dataset.tile = c.step.tile;
      cell.append(tiles.render(c.step.tile), el("span", "alice-hit", aliceStepText(c.step.hits, null).replace("+", "＋")), el("span", "alice-fall", c.step.fall ? "転落" : ""));
    }
    row.append(cell);
  }
  box.append(head, row);
  return box;
}

/**
 * 符のないルール（han_linear、フィーバー）の和了：和了した人 → 和了形 → ドラ・裏ドラ → 役と翻 → アリス → 合計 → 点（2026-12-17 オーナー）。
 * brief は同時のロンの前の方の和了：人と点だけ（中身は 1 つ前の窓で見せた。全部を 2 つ並べると配信の画面で切れる）。
 * 点は牌譜の値。null なら今までの形で描く
 */
function linearHoraEl(view: TableView, h: Hora, tiles: TileRenderer, places: number, head: HTMLElement, brief: boolean): HTMLElement[] | null {
  const f = readHora(h);
  const text = hanLinearText(f, scoringNow());
  if (text === null) return null;
  if (brief) {
    head.classList.add("result-brief");
    head.append(el("span", "result-linear", text));
    return [head];
  }
  const alice = aliceEl(f, tiles);
  const sum = el("div", "result-sum", h.yakuman > 0 ? "合計 役満" : `合計 ${h.han} 翻`);
  const value = el("div", "result-value after-flip");
  value.append(el("span", "result-linear", text));
  if (h.pao !== undefined) value.append(el("span", "result-pao", `包：${seatName(view, h.pao)}`));
  return [head, handEl(h, tiles, places), indicatorsEl(view, h, tiles), ...yakuEls(h), ...(alice ? [alice] : []), sum, value];
}

function horaEl(view: TableView, h: Hora, tiles: TileRenderer, places: number, brief: boolean): HTMLElement {
  const box = el("section", "result-hora");
  box.dataset.actor = String(h.actor);
  const how = h.actor === h.target ? "ツモ" : `ロン ← ${seatName(view, h.target)}`;
  const head = el("div", "result-head");
  head.append(el("span", "result-who", seatName(view, h.actor)), el("span", "result-how", how));
  const linear = linearHoraEl(view, h, tiles, places, head, brief);
  if (linear) {
    box.append(...linear);
    return box;
  }
  box.append(head);
  const name = limitName(h);
  const value = el("div", "result-value");
  if (name) value.append(el("span", "result-limit", name));
  value.append(el("span", "result-points", `${h.points.toLocaleString("ja-JP")}点`));
  if (h.pao !== undefined) value.append(el("span", "result-pao", `包：${seatName(view, h.pao)}`));
  box.append(value);
  // 支払いの書き方（ツモ）と、本場・供託の分（牌譜の deltas から分ける。点数は計算しない）
  const pay = horaPayments(h, view.oya);
  const payRow = el("div", "result-pay");
  payRow.dataset.part = "payments";
  if (pay.text) payRow.append(el("span", "pay-text", pay.text));
  else if (h.actor === h.target || h.pao !== undefined)
    payRow.append(el("span", "pay-list", pay.paid.map((p) => `${seatName(view, p.seat)} ${p.amount.toLocaleString("ja-JP")}`).join("・")));
  if (pay.honba > 0) payRow.append(el("span", "pay-extra pay-honba", `本場 +${pay.honba.toLocaleString("ja-JP")}`));
  if (pay.kyotaku > 0) payRow.append(el("span", "pay-extra pay-kyotaku", `供託 +${pay.kyotaku.toLocaleString("ja-JP")}`));
  if (payRow.childElementCount > 0) box.append(payRow);
  box.append(handEl(h, tiles, places), ...yakuEls(h));
  const sum = el("div", "result-sum");
  sum.append(el("span", "", h.yakuman > 0 ? `役満 ×${h.yakuman}` : `${h.han}翻 ${h.fu}符`));
  box.append(sum);
  box.append(indicatorsEl(view, h, tiles));
  return box;
}

/**
 * 局の結果の窓。aliceShown は、最後の和了のアリスを何こま目まで見せるか（fever-win.ts。省けば全部。めくり終わるまで点は出さない）。
 * hora は、同時のロンの何人目の和了を全部出すか（0 から）：その和了までの窓を出す。前の和了は人と点の 1 行、後の和了は次の窓に残し、
 * 点の移動もその和了までの合計（1 人ずつ順に出す画面のため。2026-12-17 オーナー）。省けば全部の和了（最後の和了を全部出す）
 * places は席の場所の数（layout.ts の seatPlaces：和了形の副露も、卓の上と同じ横向きにする）
 */
export function resultEl(view: TableView, tiles: TileRenderer, onClose?: () => void, hidden: (seat: number) => boolean = () => false, places = view.seats.length, buttons?: ResultButton[], aliceShown?: number, hora?: number): HTMLElement {
  const r = view.result;
  const box = el("div", "result");
  box.dataset.part = "result";
  if (!r) return box;
  const n = view.seats.length;
  if (r.horas.length > 0) {
    box.dataset.kind = "hora";
    noteFeverDouble(view);
    const horas = horasUpTo(r.horas, hora);
    horas.forEach((h, i) => box.append(horaEl(view, h, tiles, places, i < horas.length - 1)));
    const total = new Array<number>(n).fill(0);
    for (const h of horas) h.deltas.forEach((d, i) => (total[i] = (total[i] ?? 0) + d));
    const last = horas[horas.length - 1]!;
    const deltas = deltasEl(view, total, last.scores);
    box.append(deltas);
    if (scoringNow().hanLinear) {
      deltas.classList.add("after-flip");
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
    box.append(list, deltasEl(view, k.deltas, k.scores));
  }
  box.append(footer(onClose, buttons));
  return box;
}

/** 対局の終わりの窓：順位・点数・精算 */
export function gameEndEl(meta: ReplayMeta, onClose?: () => void, buttons?: ResultButton[]): HTMLElement {
  const g = meta.game_end;
  const box = el("div", "result result-final");
  box.dataset.part = "game-end";
  box.append(el("div", "result-head", "対局終了"));
  if (!g) return box;
  const table = el("div", g.chips_total.some((c) => c !== 0) ? "final-table final-chips-on" : "final-table");
  // 飛びの席があるときだけ、順位の列を「1位 飛び」が 1 行に入る幅にする（ないときは今までの 40px のまま）
  if (g.tobi.some(Boolean)) table.classList.add("final-tobi-on");
  const head = el("div", "final-row final-headrow");
  head.append(el("span", "", "順位"), el("span", "", "名前"), el("span", "", "点数"), el("span", "", "精算"));
  const chips = g.chips_total.some((c) => c !== 0);
  if (chips) head.append(el("span", "", "祝儀"));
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
  box.append(footer(onClose, buttons));
  return box;
}
