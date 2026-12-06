// 対戦モードの操作（GAME_UI §5・§7、GAME_PROTOCOL §4）：エンジンから受け取った人の選択肢（人の表記）を、
// 帯の区画（打牌）とボタンに割り当てるだけ。どれが合法かはエンジンが決め、ここでは選択肢にあるかを見るだけ（原則1）。

/** ボタン 1 つ。`action` があれば押すとその行動、`mode` なら押すと帯で牌を選ぶ形に切り替わる */
export interface GameButton {
  label: string;
  /** 押したら送る行動（人の表記） */
  action?: string;
  /** 押したら帯で牌を選ぶ：reach（立直して切る牌）／kita（抜く北：ツモった北と手牌の北） */
  mode?: "reach" | "kita";
}

/** 帯で牌を選ぶ形：通常（打牌）・立直・北抜き */
export type BandMode = "dahai" | "reach" | "kita";

const ORDER = ["tsumo", "ron", "reach", "ankan", "kakan", "kita", "daiminkan", "pon", "chi", "kyushu", "pass"];
const kindOf = (a: string) => a.split(":")[0]!;

/** 牌の表記を画面の言葉に（赤 5 は「赤」） */
export const tileLabel = (t: string): string => {
  const red = t.endsWith("r");
  const base = red ? t.slice(0, -1) : t;
  const honors: Record<string, string> = { E: "東", S: "南", W: "西", N: "北", P: "白", F: "發", C: "中" };
  if (honors[base]) return honors[base]!;
  const suit: Record<string, string> = { m: "萬", p: "筒", s: "索" };
  return `${red ? "赤" : ""}${base[0]}${suit[base[1]!] ?? base[1]}`;
};

/** 選択肢 → ボタンの並び（打牌はボタンにしない：帯の区画を押す） */
export function gameButtons(choices: string[]): GameButton[] {
  const out: GameButton[] = [];
  const has = (k: string) => choices.some((c) => kindOf(c) === k);
  for (const k of ORDER) {
    if (!has(k)) continue;
    const list = choices.filter((c) => kindOf(c) === k);
    switch (k) {
      case "tsumo":
        out.push({ label: "ツモ", action: "tsumo" });
        break;
      case "ron":
        out.push({ label: "ロン", action: "ron" });
        break;
      case "reach":
        out.push({ label: "立直", mode: "reach" });
        break;
      case "kita":
        // ツモった北と手牌の北の両方があるときだけ、帯で選ぶ（GAME_UI §5）。片方だけならそのまま
        out.push(list.length > 1 ? { label: "北抜き", mode: "kita" } : { label: "北抜き", action: list[0]! });
        break;
      case "ankan":
        for (const a of list) out.push({ label: `暗槓 ${tileLabel(a.split(":")[1]!)}`, action: a });
        break;
      case "kakan":
        for (const a of list) out.push({ label: `加槓 ${tileLabel(a.split(":")[1]!)}`, action: a });
        break;
      case "daiminkan":
        out.push({ label: "カン", action: "daiminkan" });
        break;
      case "pon":
      case "chi": {
        const verb = k === "pon" ? "ポン" : "チー";
        // 赤の有無で選択肢が 2 つ以上あれば、手から出す 2 枚を書き分ける
        for (const a of list) out.push({ label: list.length > 1 ? `${verb} ${a.split(":")[1]!.split(",").map(tileLabel).join("・")}` : verb, action: a });
        break;
      }
      case "kyushu":
        out.push({ label: "九種九牌", action: "kyushu" });
        break;
      case "pass":
        out.push({ label: "見送り", action: "pass" });
        break;
    }
  }
  return out;
}

/**
 * 帯の区画（打牌の表記 `dahai:<牌>`・`dahai:<牌>:tsumogiri`、bandSlots の action）を押したときに送る行動。
 * 押せない（選択肢にない）区画は null
 */
export function slotAction(choices: string[], slotDahai: string, mode: BandMode): string | null {
  const [, tile, flag] = slotDahai.split(":");
  const tg = flag === "tsumogiri";
  let a: string;
  if (mode === "dahai") a = slotDahai;
  else if (mode === "reach") a = `reach:${tile}${tg ? ":tsumogiri" : ""}`;
  else {
    if (tile !== "N") return null;
    a = tg ? "kita:tsumogiri" : "kita";
  }
  return choices.includes(a) ? a : null;
}

/** 自動の切り替え（GAME_UI §7）：自動和了・鳴きなし・ツモ切り */
export interface AutoSettings {
  autoWin: boolean;
  noCalls: boolean;
  autoDiscard: boolean;
}

/**
 * 切り替えで、聞かずに送る行動（聞くなら null）。選ぶのは選択肢の中からだけ。
 * - 自動和了：ツモ・ロンがあれば和了る
 * - 鳴きなし：ポン・チー・カン（大明槓）と見送りだけの応答は見送る（ロンがあれば聞く）
 * - ツモ切り：ツモった牌を切る打牌があれば切る（ツモ和了・ロンがあるときは聞く）
 */
export function autoAction(choices: string[], s: AutoSettings): string | null {
  if (s.autoWin) {
    if (choices.includes("tsumo")) return "tsumo";
    if (choices.includes("ron")) return "ron";
  }
  const kinds = new Set(choices.map(kindOf));
  if (s.noCalls && kinds.has("pass") && [...kinds].every((k) => k === "pass" || k === "pon" || k === "chi" || k === "daiminkan")) return "pass";
  if (s.autoDiscard && !kinds.has("tsumo") && !kinds.has("ron")) {
    const t = choices.find((c) => c.startsWith("dahai:") && c.endsWith(":tsumogiri"));
    if (t) return t;
  }
  return null;
}
