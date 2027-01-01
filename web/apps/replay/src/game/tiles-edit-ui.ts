// 牌の設定のまとまり（GAME_TILES_UI §1、段 3）：詳細設定の窓の中、「牌と王牌」の下。中身はエンジン（mj-wasm の tiles_view）が決め、
// ここは描くだけ。行を変えるのも、断る・直すのもエンジン（tiles_edit・validate）。枚数の上限・色の付く牌・効果の範囲はここに書かない（CLAUDE.md 原則 1）
import type { TileOp, TileSetRow, TilesView } from "@mj/engine/game-protocol";
import { EFFECTS } from "@mj/log-types";
import { effectText, effectTitle, tileLabel } from "@mj/table-model";

/** 色の言葉（CSV の「色」の列と同じ：mj-wasm の tiles_edit.rs の COLOR_WORDS）。並びは mj-core の TileColor の順 */
export const COLOR_WORDS: readonly (readonly [TileSetRow["color"], string])[] = [
  ["plain", "なし"],
  ["red", "赤"],
  ["silver", "銀"],
  ["gold", "金"],
  ["rainbow", "虹"],
  ["pocchi", "白ポッチ"],
  ["fi", "フィ萬"],
  ["ba", "バ萬"],
];
const colorWord = (c: TileSetRow["color"]): string => COLOR_WORDS.find(([x]) => x === c)?.[1] ?? c;

export interface TilesHandlers {
  /** 1 つの行の変更（エンジンへ） */
  op: (op: TileOp) => void;
  /** CSV のファイルを選んだ */
  importFile: (file: File) => void;
  /** CSV に書き出す */
  exportCsv: () => void;
  /** 見出しを押して畳む・開く */
  fold: (open: boolean) => void;
}

/** 牌の設定のまとまりを作る。open：開いているか（窓を描き直しても残すので、持つのは呼ぶ側） */
export function tilesSection(view: TilesView, open: boolean, h: TilesHandlers): HTMLElement {
  const sec = document.createElement("section");
  sec.className = "ruleGroup tilesGroup";
  sec.id = "tilesGroup";
  const head = document.createElement("h3");
  const fold = document.createElement("button");
  fold.className = "fold";
  fold.setAttribute("aria-expanded", String(open));
  fold.textContent = `${open ? "▼" : "▶"} 牌の設定`;
  fold.onclick = () => h.fold(!open);
  head.append(fold);
  sec.append(head);
  if (!open) return sec;

  const body = document.createElement("div");
  body.className = "tilesBody";
  const now = document.createElement("p");
  now.className = "why tilesNow";
  now.textContent = view.using
    ? "牌の設定を使っています（今の牌の項目は使いません）"
    : "今の牌の形（基本のまま）。「牌の設定を使う」で今の牌を表にするか、CSV から取り込めます";
  body.append(now);
  if (view.using && view.rows) body.append(rowsTable(view, h), addLine(view, h));
  const total = document.createElement("p");
  total.className = "tilesTotal";
  total.textContent = `牌山の合計 ${view.totals.tiles} 枚`;
  body.append(total);

  const tools = document.createElement("div");
  tools.className = "row tilesTools";
  const file = document.createElement("input");
  file.type = "file";
  file.accept = ".csv,text/csv";
  file.hidden = true;
  file.id = "tilesFile";
  // ファイルを選んだのは人なので、選ぶ間に窓を描き直して外れた欄からでも取り込む（古い値の change とは違う）
  file.onchange = () => {
    const f = file.files?.[0];
    if (f) h.importFile(f);
  };
  if (!view.using) {
    const use = button("牌の設定を使う", () => h.op({ op: "use" }));
    use.id = "tilesUse";
    tools.append(use);
  }
  const imp = button("CSV を取り込む", () => file.click());
  imp.id = "tilesImport";
  tools.append(file, imp);
  if (view.using) {
    const exp = button("CSV に書き出す", h.exportCsv);
    exp.id = "tilesExport";
    const stop = button("牌の設定をやめる", () => h.op({ op: "stop" }));
    stop.id = "tilesStop";
    tools.append(exp, stop);
  }
  body.append(tools);
  sec.append(body);
  return sec;
}

function button(text: string, click: () => void): HTMLButtonElement {
  const b = document.createElement("button");
  b.textContent = text;
  b.onclick = () => {
    if (b.isConnected) click();
  };
  return b;
}

/** 行の表：34 種類の黒の行はいつも出す（表にない種類は 0 枚）、その下に同じ種類の色の行。並びはエンジンが返した順（種類 → 色） */
function rowsTable(view: TilesView, h: TilesHandlers): HTMLElement {
  const rows = view.rows ?? [];
  const t = document.createElement("div");
  t.className = "tilesRows";
  for (const k of view.totals.kinds) {
    const mine = rows.filter((r) => r.tile === k.tile);
    const plain = mine.find((r) => r.color === "plain") ?? { tile: k.tile, color: "plain" as const, count: 0, effects: [] };
    t.append(tileRow(plain, k.count, h));
    for (const r of mine) if (r.color !== "plain") t.append(tileRow(r, null, h));
  }
  return t;
}

/** 1 行：牌・色・枚数・効果の札・（色の行は）消す。kindTotal：黒の行には種類ごとの合計（色を足した数）を添える */
function tileRow(r: TileSetRow, kindTotal: number | null, h: TilesHandlers): HTMLElement {
  const row = document.createElement("div");
  row.className = "row tileRow";
  row.dataset.tile = r.tile;
  row.dataset.color = r.color;
  const name = `${tileLabel(r.tile)}の${colorWord(r.color)}`;
  const label = document.createElement("span");
  label.className = "tileName";
  label.textContent = r.color === "plain" ? tileLabel(r.tile) : `${tileLabel(r.tile)}（${colorWord(r.color)}）`;
  const count = document.createElement("input");
  count.type = "number";
  Object.assign(count, { min: "0", step: "1", value: String(r.count) });
  count.className = "tileCount";
  count.setAttribute("aria-label", `${name}の枚数`);
  count.onchange = () => {
    const n = Number(count.value);
    if (count.isConnected && Number.isInteger(n) && n >= 0 && n !== r.count) h.op({ op: "count", tile: r.tile, color: r.color, count: n });
  };
  const unit = document.createElement("span");
  unit.textContent = kindTotal === null ? "枚" : `枚（計 ${kindTotal}）`;
  row.append(label, count, unit);
  const chips = document.createElement("span");
  chips.className = "chips";
  for (const [id, value] of r.effects) chips.append(effectChip(r, id, value, h));
  const add = document.createElement("select");
  add.className = "addEffect";
  add.setAttribute("aria-label", `${name}に効果を足す`);
  add.append(new Option("＋ 効果", ""), ...EFFECTS.filter((e) => !r.effects.some(([id]) => id === e.id)).map((e) => new Option(e.title, String(e.id))));
  add.onchange = () => {
    const e = EFFECTS.find((x) => String(x.id) === add.value);
    if (add.isConnected && e) h.op({ op: "effect", tile: r.tile, color: r.color, id: e.id, value: e.max === 0 ? 0 : 1 });
  };
  chips.append(add);
  row.append(chips);
  if (r.color !== "plain") {
    const rm = button("消す", () => h.op({ op: "remove", tile: r.tile, color: r.color }));
    rm.className = "removeRow";
    rm.setAttribute("aria-label", `${name}の行を消す`);
    row.append(rm);
  }
  return row;
}

/** 効果の札：言葉（配信の effectText）、数の欄（数のある効果だけ）、消す */
function effectChip(r: TileSetRow, id: number, value: number, h: TilesHandlers): HTMLElement {
  const chip = document.createElement("span");
  chip.className = "chip";
  chip.dataset.effect = String(id);
  // 数の欄のある効果は名前と欄、ない効果は言葉だけ。札の言葉（「ドラ ＋2」）は title にも
  const max = EFFECTS.find((e) => e.id === id)?.max ?? 0;
  chip.title = effectText(id, value);
  const text = document.createElement("span");
  text.textContent = max > 0 ? effectTitle(id) : effectText(id, value);
  chip.append(text);
  if (max > 0) {
    const n = document.createElement("input");
    n.type = "number";
    Object.assign(n, { min: "0", step: "1", value: String(value) });
    n.setAttribute("aria-label", `${tileLabel(r.tile)}の${colorWord(r.color)}の${effectTitle(id)}の数`);
    n.onchange = () => {
      const v = Number(n.value);
      if (n.isConnected && Number.isInteger(v) && v >= 0 && v !== value) h.op({ op: "effect", tile: r.tile, color: r.color, id, value: v });
    };
    chip.append(n);
  }
  const rm = button("×", () => h.op({ op: "effect_remove", tile: r.tile, color: r.color, id }));
  rm.setAttribute("aria-label", `${tileLabel(r.tile)}の${colorWord(r.color)}の${effectTitle(id)}を消す`);
  chip.append(rm);
  return chip;
}

/**
 * 「色の行を足す」で選んでいる牌と色。窓は 1 つ変えるたびに描き直す（前の変更の答えが、選んでいる間に届くこともある）ので、
 * 描き直しても選んだものを残す（残さないと、選んだ 5p が 1m に戻り、押すと 1m の行が足された：2027-01-01 の game-rules-edit.spec）
 */
const addPick: { tile: string; color: TileSetRow["color"] } = { tile: "", color: "red" };

/** 色の行を足す：牌（34 種類）と色を選んで足す。足せるかはエンジンが決める（中の赤・白ポッチの牌など） */
function addLine(view: TilesView, h: TilesHandlers): HTMLElement {
  const line = document.createElement("div");
  line.className = "row tilesAdd";
  const tile = document.createElement("select");
  tile.id = "tilesAddTile";
  tile.setAttribute("aria-label", "足す行の牌");
  tile.append(...view.totals.kinds.map((k) => new Option(tileLabel(k.tile), k.tile)));
  const color = document.createElement("select");
  color.id = "tilesAddColor";
  color.setAttribute("aria-label", "足す行の色");
  color.append(...COLOR_WORDS.filter(([c]) => c !== "plain").map(([c, w]) => new Option(w, c)));
  if (view.totals.kinds.some((k) => k.tile === addPick.tile)) tile.value = addPick.tile;
  color.value = addPick.color;
  tile.onchange = () => {
    addPick.tile = tile.value;
  };
  color.onchange = () => {
    addPick.color = color.value as TileSetRow["color"];
  };
  const add = button("＋ 色の行を足す", () => h.op({ op: "add", tile: tile.value, color: color.value as TileSetRow["color"] }));
  add.id = "tilesAdd";
  line.append(tile, color, add);
  return line;
}

/** CSV のファイルの字：UTF-8（BOM があっても）で読めなければ Shift_JIS。どちらでもなければ null（GAME_TILES_UI §2.4） */
export function decodeCsv(bytes: ArrayBuffer): string | null {
  for (const code of ["utf-8", "shift_jis"]) {
    try {
      return new TextDecoder(code, { fatal: true }).decode(bytes);
    } catch {
      // 次の文字コードで
    }
  }
  return null;
}

/** 文字コードが読めない時の言葉（GAME_TILES_UI §2.3） */
export const CSV_BAD_CODE = "UTF-8 か Shift_JIS の CSV を選んでください";

/** 書き出すファイル：BOM 付きの UTF-8（Excel でそのまま開ける）、名前は tiles-<基本>-<日付>.csv（GAME_TILES_UI §2.4） */
export function csvFile(text: string, base: string, now: Date): { name: string; blob: Blob } {
  const d = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}${String(now.getDate()).padStart(2, "0")}`;
  return { name: `tiles-${base}-${d}.csv`, blob: new Blob(["\ufeff", text], { type: "text/csv" }) };
}
