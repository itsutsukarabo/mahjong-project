// 表示用の文字列の表（役の id → 日本語名など）。ルールの処理ではない（どの役が付くか・何点かは牌譜に書かれている）。
import type { ChipItem, FeverStart, Hora } from "@mj/log-types";
import { type ShoutKind, tileLabelOf } from "@mj/table-model";
import { tableKindNow } from "./table-kind";

export const WIND_JA: Record<string, string> = { E: "東", S: "南", W: "西", N: "北" };

export const REASON_JA: Record<string, string> = {
  exhaustive: "荒牌流局",
  kyushu_kyuhai: "九種九牌",
  suukaikan: "四槓散了",
  all_riichi: "全員立直",
  same_wind_discards: "四風連打",
  all_ron: "全員のロン",
  nagashi_mangan: "流し満貫",
  // draws.nagashi_value = "yakuman"（フィーバー。RULES_CATALOG）
  nagashi_yakuman: "流し役満",
};

/** 役の id（crates/mj-core/src/yaku.rs の Yaku::id）→ 名前 */
export const YAKU_JA: Record<string, string> = {
  riichi: "立直",
  double_riichi: "両立直",
  ippatsu: "一発",
  menzen_tsumo: "門前清自摸和",
  pinfu: "平和",
  tanyao: "断幺九",
  iipeikou: "一盃口",
  yakuhai_haku: "役牌 白",
  yakuhai_hatsu: "役牌 發",
  yakuhai_chun: "役牌 中",
  yakuhai_bakaze: "役牌 場風",
  yakuhai_jikaze: "役牌 自風",
  yakuhai_north: "役牌 北",
  haitei: "海底摸月",
  houtei: "河底撈魚",
  rinshan: "嶺上開花",
  chankan: "槍槓",
  chiitoitsu: "七対子",
  chanta: "混全帯幺九",
  ittsu: "一気通貫",
  sanshoku: "三色同順",
  sanshoku_doukou: "三色同刻",
  toitoi: "対々和",
  sanankou: "三暗刻",
  sankantsu: "三槓子",
  shousangen: "小三元",
  honroutou: "混老頭",
  honitsu: "混一色",
  junchan: "純全帯幺九",
  ryanpeikou: "二盃口",
  chinitsu: "清一色",
  tenhou: "天和",
  chiihou: "地和",
  kokushi: "国士無双",
  kokushi_13: "国士無双十三面",
  suuankou: "四暗刻",
  suuankou_tanki: "四暗刻単騎",
  daisangen: "大三元",
  shousuushii: "小四喜",
  daisuushii: "大四喜",
  tsuuiisou: "字一色",
  ryuuiisou: "緑一色",
  chinroutou: "清老頭",
  chuuren: "九蓮宝燈",
  junsei_chuuren: "純正九蓮宝燈",
  suukantsu: "四槓子",
  dora: "ドラ",
  aka: "赤ドラ",
  ura: "裏ドラ",
  kita: "抜きドラ",
  // フィーバーのルールの役（2026-12-14、フィーバーのセッションの依頼。フィーバーのルールの牌譜の hora.yaku[].id にだけ出る）
  chiitoi_quads: "七対子 4 枚使い",
  red_seven: "赤 7",
  rainbow_seven: "虹 7",
  chiitoi_three_quads: "4 枚使い 3 種の七対子",
  sevens_doukou: "7 の三色同刻",
  daisharin: "大車輪",
  manzu_honitsu: "萬子のホンイツ",
  riichi_only: "リーチのみ",
  // 牌の設定の卓の牌の効果 1 の翻（段 2 の T4、Yaku::TileDora。名前は配信が決めた、2027-01-01）
  tile_dora: "牌のドラ",
};

/**
 * ドラの類の一覧（オーナー 2026-12-31）：役の id → 結果の窓のどちらの欄に足すか。窓は「ドラ」（裏ドラのほかのドラの類の翻の合計）と「裏ドラ」の 2 つだけ（全部のルール）。
 * ドラの類かどうかはここだけで決める。エンジンの `Yaku::is_dora`（crates/mj-core/src/yaku.rs）と同じ id の組（テストで突き合わせる）。
 * 牌の効果でドラの類が増えたら、ここに 1 行足す
 */
export const DORA_KINDS: Readonly<Record<string, "dora" | "ura">> = {
  dora: "dora",
  aka: "dora",
  kita: "dora",
  red_seven: "dora",
  rainbow_seven: "dora",
  tile_dora: "dora",
  ura: "ura",
};
/** 窓の 2 つの欄（この順で出す）。名前は YAKU_JA の dora・ura */
export const DORA_COLUMNS = ["dora", "ura"] as const;

/** 和了の役から、窓の 2 つの欄の翻（ドラの類の合計。表にない id は数えない） */
export function doraHan(yaku: readonly { id: string; han?: number }[]): Record<(typeof DORA_COLUMNS)[number], number> {
  const out = { dora: 0, ura: 0 };
  for (const y of yaku) {
    const k = DORA_KINDS[y.id];
    if (k) out[k] += y.han ?? 0;
  }
  return out;
}

/**
 * 牌を抜くことの言葉（発声・行動の名前）。北だけを抜く三麻は「キタ」「北抜き」、北以外も抜く卓（フィーバーは 1 萬・フィ萬・バ萬）は
 * どちらも「抜き」（オーナー 2026-12-16）。言葉を変えるときはここだけを直す
 */
const NUKI_JA = { north: { shout: "キタ", act: "北抜き" }, many: { shout: "抜き", act: "抜き" } } as const;
const nukiJa = () => NUKI_JA[tableKindNow().nukiMany ? "many" : "north"];

const SHOUT_JA: Record<Exclude<ShoutKind, "kita">, string> = {
  chi: "チー",
  pon: "ポン",
  kan: "カン",
  reach: "リーチ",
  ron: "ロン",
  tsumo: "ツモ",
};

/**
 * フィーバーに入る立直の言葉（オーナー 2026-12-16）：卓の上の掛け声は「フィーバーリーチ」、AI の候補の一覧は漢字の書き方にそろえて「フィーバー立直」。
 * 印（卓の fever_reach・注釈の fever_reaches）を見るだけで、ここでルールは数えない
 */
const feverPrefix = (f: FeverStart | null | undefined): string => (f ? (f.double ? "ダブルフィーバー" : "フィーバー") : "");

/** 発声の吹き出しの言葉 */
export const shoutLabel = (k: ShoutKind, fever?: FeverStart | null): string =>
  k === "kita" ? nukiJa().shout : `${k === "reach" ? feverPrefix(fever) : ""}${SHOUT_JA[k]}`;

const LIMIT_JA: Record<string, string> = {
  mangan: "満貫",
  haneman: "跳満",
  baiman: "倍満",
  sanbaiman: "三倍満",
  kazoe_yakuman: "数え役満",
};

/**
 * 点数の名前。牌譜の `hora.limit`（エンジンが決めた区分、LOG_FORMAT v0.5）があればそれを出す（3・4翻の満貫を含む）。
 * 欄のない古い牌譜では、翻数（と役満の倍数）だけで決まるもの（5翻以上・役満）だけを出す。3・4翻の満貫は符と
 * 切り上げ満貫のルールで変わるので出さない（画面側で点数計算をしないため。REPLAY_UI §5.3）
 */
export function limitName(h: Hora): string | null {
  if (h.limit !== undefined) {
    if (h.limit === "none") return null;
    if (h.limit === "yakuman") return h.yakuman > 1 ? `${h.yakuman}倍役満` : "役満";
    return LIMIT_JA[h.limit] ?? h.limit;
  }
  if (h.yakuman > 0) {
    if (h.yaku.some((y) => y.yakuman)) return h.yakuman === 1 ? "役満" : `${h.yakuman}倍役満`;
    return "数え役満";
  }
  if (h.han >= 13) return "三倍満";
  if (h.han >= 11) return "三倍満";
  if (h.han >= 8) return "倍満";
  if (h.han >= 6) return "跳満";
  if (h.han === 5) return "満貫";
  return null;
}

const ACT_JA: Record<string, string> = {
  tsumo: "ツモ",
  ron: "ロン",
  kyushu: "九種九牌",
  ankan: "暗槓",
  kakan: "加槓",
  daiminkan: "大明槓",
  pon: "ポン",
  chi: "チー",
  reach: "立直",
  dahai: "打",
  declare: "宣言",
  pass: "見送り",
};

/** 行動の表記（DECISION_POINTS §5）→ 短い日本語。牌の部分は牌の表記のまま返す。fever：その立直の候補の印（注釈の fever_reaches） */
export function actionLabel(action: string, fever?: FeverStart | null): { verb: string; tiles: string[]; tsumogiri: boolean; extra: string } {
  const [kind = "", arg = "", flag = ""] = action.split(":");
  const verb = kind === "kita" ? nukiJa().act : `${kind === "reach" ? feverPrefix(fever) : ""}${ACT_JA[kind] ?? kind}`;
  const tiles = arg && kind !== "declare" && kind !== "pass" ? arg.split(",") : [];
  let extra = "";
  if (kind === "declare") extra = arg === "tenpai" ? "聴牌" : "ノーテン";
  if (kind === "pass" && arg === "noten") extra = "ノーテン";
  return { verb, tiles, tsumogiri: flag === "tsumogiri" || arg === "tsumogiri", extra };
}

export const pct = (p: number | null): string => (p === null ? "—" : p >= 0.995 ? "100" : p < 0.005 ? "0" : (p * 100).toFixed(0));

export const signed = (v: number): string => (v > 0 ? `+${v.toLocaleString("ja-JP")}` : v.toLocaleString("ja-JP"));

/** 祝儀の内訳の名前（LOG_FORMAT §4.5 の `kind`。今の 4 つと、新しいアリスのヒット `alice_hit`〔T5、版 1.0。count ＝ ヒット × hit_chips〕） */
export const CHIP_JA: Readonly<Record<string, string>> = { ippatsu: "一発", aka: "赤", ura: "裏", yakuman: "役満", alice_hit: "アリス" };

/**
 * 祝儀の内訳の 1 つの言葉（結果の窓の「〇〇：赤 1・裏 2（1 人あたりの枚数）」の 1 つ。REPLAY_TILES_UI §4.4・§8 の R-3）。
 * 牌の設定の卓（版 1.0）の内訳は欄を添える：`tile` は効いた牌の名前（色つき。「金5筒 2」）、`tile_mul` は倍率と増えた分（「掛け ×2 ＋3」）、
 * `score_digit` は持ち点の一番大きい数字と枚数（「点の数字 8 → 4」）。言葉は配信が決めた（2027-01-01）。知らない `kind` はそのまま
 */
export function chipItemText(it: ChipItem): string {
  if (it.kind === "tile") return `${it.pai ? tileLabelOf(it.pai, { colors: true }) : "牌"} ${it.count}`;
  if (it.kind === "tile_mul") return `掛け${it.mul === undefined ? "" : ` ×${it.mul}`} ＋${it.count}`;
  if (it.kind === "score_digit") return `点の数字${it.digit === undefined ? "" : ` ${it.digit}`} → ${it.count}`;
  return `${CHIP_JA[it.kind] ?? it.kind} ${it.count}`;
}
