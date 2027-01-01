// 対局中のルールのパネル（GAME_UI §9.27、GAME_RULES_EDIT §8 の S1-g、オーナー 2026-12-30）：場所と幅を決める式と、中身を描く所。
// 中身はエンジン（mj-wasm の rules_edit_view）が決めたまま。ここにルールの決まりを書かない（CLAUDE.md 原則 1）
import type { RuleItem, RulesView, TileSetRow } from "@mj/engine/game-protocol";
import { type TileRenderer, tileEffectsEl } from "@mj/render-2d";
import { type LogRules, tileSetOf } from "@mj/table-model";
import type { Rect } from "@mj/table-overlay";
import { shortText, valueText } from "./rules-edit-ui";

/**
 * パネルの幅（画面の px）。下限 200・字 14px（オーナーの決め 2026-12-30 の案 B）。上限は 360（オーナーの目安）。
 * 卓の横の空きが下限より狭い時は、卓に重ねる
 */
export const PANEL = { min: 200, max: 360, gap: 8 } as const;

/** パネルの場所（画面の px）。over：卓に重ねる形（空きが下限より狭い） */
export interface PanelBox {
  over: boolean;
  x: number;
  y: number;
  w: number;
  h: number;
  /** 左の端を決めた行（右上の並びの左の端なら "settings"） */
  by: string;
}

/** 空きを数える時に除く行（右上の並びと持ち時間。空きはこの 2 つの間） */
const OWN = new Set(["settings", "exit", "clock"]);

/**
 * パネルの場所：右上の並び（設定・退出の枠）の下から持ち時間の上まで。左は右上の並びの左の端か、その高さにある卓の部品（右の席の札など）の右の端の、
 * 右にある方。右は窓の右の端（横に長い窓では、卓の外の帯にも出る）。rects は置き場所の表から出した矩形（1920×1080 の座標）、
 * fit は全体の倍率と余りの帯（screenFit）、win は窓の大きさ（画面の px）
 */
export function panelBox(rects: Readonly<Record<string, Rect>>, fit: { scale: number; left: number; top: number }, win: readonly [number, number]): PanelBox {
  const s = rects.settings!;
  const c = rects.clock!;
  const g = PANEL.gap;
  const top = s.y + s.h + g;
  const bottom = c.y - g;
  let left = s.x;
  let by = "settings";
  for (const [id, r] of Object.entries(rects)) {
    if (OWN.has(id) || !(r.y < bottom && r.y + r.h > top) || r.x + r.w + g <= left) continue;
    left = r.x + r.w + g;
    by = id;
  }
  const x = fit.left + left * fit.scale;
  const y = fit.top + top * fit.scale;
  const h = (bottom - top) * fit.scale;
  const room = win[0] - g - x;
  if (room >= PANEL.min) return { over: false, x, y, w: Math.min(PANEL.max, room), h, by };
  // 重ねる形：窓の右の端に寄せ、幅は上限まで（窓がそれより狭ければ窓の幅まで）
  const w = Math.max(0, Math.min(PANEL.max, win[0] - 2 * g));
  return { over: true, x: win[0] - g - w, y, w, h, by };
}

/** 値の字（選ぶ項目はその字、真偽は入・切の字、数は単位を付ける） */
export function panelValue(view: RulesView, it: RuleItem): string {
  const k = it.kind;
  if (k.type === "int") return `${String(it.value)}${k.unit ? ` ${k.unit}` : ""}`;
  if (k.type === "seconds") return `${Number(it.value).toFixed(1)} 秒`;
  if (k.type === "per_rank" && Array.isArray(it.value)) return `${it.value.join("・")}${k.unit ? ` ${k.unit}` : ""}`;
  return valueText(view, it.key, it.value);
}

/**
 * パネルの値の字：短い言葉があればそれ（`rules/edit/table.toml` の `[short]`、オーナー 2026-12-30）。長い文（カタログの今の文、詳細設定の窓と同じ）は
 * マウスを乗せた時（title）と、押した時（スマホ。値の下に出し、もう 1 度押すと隠す）に出す。新しい文は足さない
 */
export function panelShort(view: RulesView, it: RuleItem): { text: string; long: string | null } {
  const long = panelValue(view, it);
  const short = shortText(it);
  return short === null || short === long ? { text: long, long: null } : { text: short, long };
}

function itemBox(view: RulesView, it: RuleItem): HTMLElement {
  const d = document.createElement("div");
  d.className = "rp-item";
  d.dataset.key = it.key;
  const name = Object.assign(document.createElement("div"), { className: "rp-name", textContent: it.title });
  const v = panelShort(view, it);
  const value = Object.assign(document.createElement("div"), { className: "rp-value", textContent: v.text });
  d.append(name, value);
  if (v.long !== null) {
    const long = v.long;
    value.title = long;
    value.dataset.long = "1";
    value.addEventListener("click", () => {
      const open = d.querySelector(".rp-long");
      if (open) open.remove();
      else value.after(Object.assign(document.createElement("div"), { className: "rp-long", textContent: long }));
    });
  }
  // 効かない項目（GAME_RULES_EDIT Q5）：薄く出し、理由を添える
  if (it.inactive !== undefined) {
    d.dataset.inactive = "1";
    d.append(Object.assign(document.createElement("div"), { className: "rp-why", textContent: it.inactive }));
  }
  return d;
}

/** 基本（preset）から値を変えた項目（キーで突き合わせる） */
export function changedItems(view: RulesView, preset: RulesView | null): RuleItem[] {
  const before = new Map<string, unknown>();
  for (const g of preset?.groups ?? []) for (const it of g.items) before.set(it.key, it.value);
  return view.groups.flatMap((g) => g.items).filter((it) => before.has(it.key) && JSON.stringify(before.get(it.key)) !== JSON.stringify(it.value));
}

/** 中身：基本から変えた項目をまとめて上に、その下に全部の項目をまとまりごとに。押せる部品は置かない（見るだけ） */
export function renderRulesPanel(box: HTMLElement, view: RulesView, preset: RulesView | null): void {
  const changed = changedItems(view, preset);
  const top = document.createElement("section");
  top.className = "rp-changed";
  top.dataset.group = "changed";
  top.append(Object.assign(document.createElement("h3"), { textContent: `基本から変えた項目（${changed.length}）` }));
  if (changed.length === 0) top.append(Object.assign(document.createElement("p"), { className: "rp-none", textContent: "ありません（基本の値のまま）" }));
  else top.append(...changed.map((it) => itemBox(view, it)));
  box.replaceChildren(
    top,
    ...view.groups
      .filter((g) => g.items.length > 0)
      .map((g) => {
        const sec = document.createElement("section");
        sec.dataset.group = g.title;
        sec.append(Object.assign(document.createElement("h3"), { textContent: g.title }), ...g.items.map((it) => itemBox(view, it)));
        return sec;
      }),
  );
}

/**
 * まとまり「この対局の牌」（GAME_TILES_UI §4、G3）：色か効果のある牌の行。1 行の描き方は共通の部品（render-2d の tileEffectsEl、
 * 牌譜の再生と同じ）で、ここは置き場と見出しだけ。行はエンジンが返したもの（tiles_view の table_rows）。効果のある行がなければ null
 */
export function tilesPanelSection(rows: readonly TileSetRow[], tiles: TileRenderer): HTMLElement | null {
  const list = tileEffectsEl(tileSetOf({ tiles: { set: rows } } as unknown as LogRules).rows, tiles);
  if (!list) return null;
  const sec = document.createElement("section");
  sec.dataset.group = "tiles";
  // 一枚絵の描き方は、見せる幅の CSS の変数が要る（卓の牌と同じ：render-2d の table.ts）。パネルの牌は幅 26px
  for (const [k, v] of Object.entries(tiles.vars?.(26) ?? {})) sec.style.setProperty(k, v);
  sec.append(Object.assign(document.createElement("h3"), { textContent: "この対局の牌" }), list);
  return sec;
}

