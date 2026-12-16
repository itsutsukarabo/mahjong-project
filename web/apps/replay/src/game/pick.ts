// アクションの選び方（GAME_UI §9.1・§9.3〜§9.5）：エンジンから受け取った人の選択肢を、アクションの段のボタンと「選ぶモード」に割り当てる。
// DOM を使わない。合法かは決めない：選択肢の 1 つずつを「要る牌の組」に直し、選んだ牌の組と同じものを引くだけ（原則1）。
import type { FeverReaches } from "@mj/engine/game-protocol";
import type { TableView } from "@mj/log-types";
import { placeKey, tileLabel } from "@mj/table-model";
import { plain } from "./tiles";

/** 手の中の 1 枚（key は placeKey。描いた牌と同じもの） */
export interface HandTile {
  key: string;
  tile: string;
  /** ツモ牌か */
  drawn: boolean;
}

/** 選ぶモード。鳴きはポンとチー、立直はフィーバーになるかで分ける（ボタンが別） */
export type PickMode = "reach" | "feverReach" | "doubleReach" | "kan" | "pon" | "chi" | "nuki";
/** 道：選択肢 1 つと、それに要る牌（drawn が null ならどちらでもよい） */
export interface Route {
  action: string;
  need: { tile: string; drawn: boolean | null }[];
}

/** ボタン 1 つ。道が 1 つなら action（押したら送る）、2 つ以上なら mode（選ぶモードに入る） */
export interface ActionButton {
  kind: string;
  label: string;
  /** 2 行に分けて書く長い名前（つなぐと label） */
  lines?: readonly [string, string];
  /** 指を合わせたときの文（どの牌の槓か など） */
  title: string;
  action?: string;
  mode?: PickMode;
}

/** 抜きの行動（`kita`・`kita:1m`、ツモった牌なら後ろに `:tsumogiri`）の牌。牌のない表記は北 */
const nukiTile = (a: string): { tile: string; drawn: boolean } => {
  const p = a.split(":").slice(1);
  return { tile: p.find((x) => x !== "tsumogiri") ?? "N", drawn: p.includes("tsumogiri") };
};

const head = (a: string) => a.split(":")[0]!;

/**
 * 選択肢 → ボタンの種類。打牌はボタンにしない（手牌を押す）。
 * marks（update.fever_reaches）にある立直は「フィーバーリーチ」「ダブルフィーバーリーチ」（GAME_UI §10.2.18）。どれがなるかは、エンジンの印だけで決める
 */
const KIND: Record<string, string> = { ankan: "kan", kakan: "kan", daiminkan: "kan", kita: "nuki" };
const kindOf = (a: string, marks?: FeverReaches) => {
  const f = marks?.[a];
  return f ? (f.double ? "doubleReach" : "feverReach") : (KIND[head(a)] ?? head(a));
};
/** 2 行に書くボタンの名前 */
const LINES: Record<string, readonly [string, string]> = { feverReach: ["フィーバー", "リーチ"], doubleReach: ["ダブルフィーバー", "リーチ"] };

/** ボタンの並び（左 → 右）と名前（§9.3）。スキップは一番右 */
const BUTTONS: readonly [kind: string, label: string][] = [
  ["tsumo", "ツモ"],
  ["ron", "ロン"],
  ["reach", "立直"],
  ["feverReach", "フィーバーリーチ"],
  ["doubleReach", "ダブルフィーバーリーチ"],
  ["kyushu", "九種九牌"],
  ["kan", "カン"],
  ["pon", "ポン"],
  ["chi", "チー"],
  ["nuki", "抜き"],
  ["pass", "スキップ"],
];

const KAN: Record<string, string> = { ankan: "暗槓", kakan: "加槓", daiminkan: "大明槓" };

/** 行動の説明（ボタンの title） */
function describe(a: string, reach = "立直"): string {
  const [h, t, flag] = a.split(":");
  const tiles = t && t !== "tsumogiri" ? t.split(",").map(tileLabel).join("・") : "";
  if (KAN[h!]) return `${KAN[h!]} ${tiles}`.trim();
  if (h === "kita") return `${nukiTile(a).drawn ? "ツモった" : "手牌の"}${tileLabel(nukiTile(a).tile)}を抜く`;
  if (h === "reach") return `${reach}して ${tiles} を切る${flag ? "（ツモ切り）" : ""}`;
  if (h === "pon" || h === "chi") return `${tiles} で鳴く`;
  return "";
}

/** 選択肢の要る牌（§9.5 の表）。選ぶモードのない行動は null */
export function routeOf(action: string): Route | null {
  const [h, t, flag] = action.split(":");
  switch (h) {
    case "reach":
      return { action, need: [{ tile: t!, drawn: flag === "tsumogiri" }] };
    case "pon":
    case "chi":
      return { action, need: t!.split(",").map((tile) => ({ tile, drawn: null })) };
    case "ankan":
    case "kakan":
      return { action, need: [{ tile: t!, drawn: null }] };
    case "kita":
      return { action, need: [nukiTile(action)] };
    default:
      return null;
  }
}

/**
 * ボタンの並び。暗槓・加槓・大明槓は「カン」1 つ、ポンの赤の有無も「ポン」1 つにまとめる。
 * marks のあるルール（フィーバー）では、ふつうの立直は「リーチ」と書く（天鳳三麻は「立直」のまま）
 */
export function actionButtons(choices: readonly string[], marks?: FeverReaches): ActionButton[] {
  const out: ActionButton[] = [];
  for (const [kind, name] of BUTTONS) {
    const list = choices.filter((c) => kindOf(c, marks) === kind);
    const label = kind === "reach" && marks ? "リーチ" : name;
    const about = { kind, label, title: list.map((c) => describe(c, label)).join("／"), ...(LINES[kind] ? { lines: LINES[kind] } : {}) };
    if (list.length === 1) out.push({ ...about, action: list[0]! });
    else if (list.length > 1) out.push({ ...about, mode: kind as PickMode });
  }
  return out;
}

export const routesOf = (choices: readonly string[], mode: PickMode, marks?: FeverReaches): Route[] =>
  choices
    .filter((c) => kindOf(c, marks) === mode)
    .map(routeOf)
    .filter((r): r is Route => r !== null);

/** 槓の種類は赤 5 と普通の 5 を分けない（`ankan:5p` は 5p・5pr のどれを押してもよい）。ほかは別の牌（§9.5） */
const fits = (r: Route, need: Route["need"][number], t: HandTile) =>
  (need.drawn === null || need.drawn === t.drawn) && (need.tile === t.tile || (r.action.startsWith("ankan:") && need.tile === plain(t.tile)));

/** 選んだ牌を道の要る牌に 1 枚ずつ当てて、残りの要る牌を返す（当てはまらない牌があれば null） */
function rest(r: Route, picked: readonly HandTile[]): Route["need"] | null {
  const need = [...r.need];
  for (const t of picked) {
    const i = need.findIndex((n) => fits(r, n, t));
    if (i < 0) return null;
    need.splice(i, 1);
  }
  return need;
}

const tilesOf = (hand: readonly HandTile[], keys: readonly string[]): HandTile[] => keys.map((k) => hand.find((t) => t.key === k)).filter((t): t is HandTile => !!t);

/** 何枚でも選べるモード（抜き：選んだ牌をまとめて抜く。GAME_UI §9.1 B）。1 枚ずつがそれぞれ 1 つの道になる */
export const multiPick = (mode: PickMode): boolean => mode === "nuki";

/** 選ぶモードで、今選べる牌（まだ選んでいない牌のうち、足しても残る道があるもの）。1 枚で決まるモードは、選び直せる。
 * multi（何枚でも選べるモード）は、どれかの道に当たる牌ならいつでも足せる */
export function pickable(routes: readonly Route[], hand: readonly HandTile[], picked: readonly string[], multi = false): Set<string> {
  const done = multi || routes.every((r) => r.need.length === 1) ? [] : tilesOf(hand, picked);
  const out = new Set<string>();
  for (const t of hand) {
    if (!picked.includes(t.key) && routes.some((r) => rest(r, [...done, t]) !== null)) out.add(t.key);
  }
  return out;
}

/** 牌を押した後の選んだ牌：選んであれば外す、選べるなら足す（1 枚で決まるモードは入れ替える）、ほかは変えない */
export function toggle(routes: readonly Route[], hand: readonly HandTile[], picked: readonly string[], key: string, multi = false): string[] {
  if (picked.includes(key)) return picked.filter((k) => k !== key);
  if (!pickable(routes, hand, picked, multi).has(key)) return [...picked];
  return !multi && routes.every((r) => r.need.length === 1) ? [key] : [...picked, key];
}

/** 何枚でも選べるモードで、選んだ牌のそれぞれの行動（選んだ順。当たらない牌があれば null、1 枚も選んでいなければ空） */
export function pickedActions(routes: readonly Route[], hand: readonly HandTile[], picked: readonly string[]): string[] | null {
  const out: string[] = [];
  for (const t of tilesOf(hand, picked)) {
    const r = routes.find((x) => rest(x, [t])?.length === 0);
    if (!r) return null;
    out.push(r.action);
  }
  return out;
}

/** 選んだ牌の組とちょうど同じ選択肢（なければ null） */
export function matched(routes: readonly Route[], hand: readonly HandTile[], picked: readonly string[]): string | null {
  if (picked.length === 0) return null;
  const tiles = tilesOf(hand, picked);
  return routes.find((r) => rest(r, tiles)?.length === 0)?.action ?? null;
}

/** 選んだ牌が合ったらすぐ送るモード（抜きだけは「抜き」を押すまで送らない。§9.4） */
export const sendsAtOnce = (mode: PickMode): boolean => mode !== "nuki";

/** 抜きの選ぶモードの案内（フィーバー） */
export const HINT_NUKI_FEVER = "抜く牌を選んでください（何枚でも。ツモった牌も、手牌の牌も）";

export const HINT: Record<PickMode, string> = {
  reach: "立直して切る牌を選んでください",
  feverReach: "フィーバーリーチで切る牌を選んでください",
  doubleReach: "ダブルフィーバーリーチで切る牌を選んでください",
  kan: "カンする牌を選んでください",
  pon: "ポンに使う 2 枚を選んでください",
  chi: "チーに使う 2 枚を選んでください",
  nuki: "抜く北を選んでください（何枚でも。ツモった北も、手牌の北も）",
};

/**
 * 人が応答を聞かれている牌（切られた牌・抜かれた北・加槓の牌）のキー（§9.3）。pai はその出来事の牌（牌譜の行のまま）。
 * 加槓は加えた牌と同じ種類のもの（同じ種類の加槓は 1 つしかない。赤 5 は普通の 5 と同じ種類）
 */
export function calledKey(v: Pick<TableView, "event_type" | "actor" | "seats">, human: number, pai: string): string | null {
  if (v.actor === null || v.actor === human) return null;
  const s = v.seats[v.actor]!;
  switch (v.event_type) {
    case "dahai":
      return placeKey({ kind: "river", seat: s.seat, index: s.river.length - 1 });
    case "kita":
      return placeKey({ kind: "kita", seat: s.seat, index: s.kita.length - 1 });
    case "kakan": {
      const i = s.melds.findIndex((m) => m.type === "kakan" && m.consumed.some((c) => plain(c) === plain(pai)));
      return i < 0 ? null : placeKey({ kind: "kakan", seat: s.seat, index: i });
    }
    default:
      return null;
  }
}
