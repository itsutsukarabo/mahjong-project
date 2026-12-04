// FluffyStuff の riichi-mahjong-tiles（CC0、パブリックドメイン）の SVG の場所。出典は assets/tiles/fluffy/SOURCE.md。
// new URL(…, import.meta.url) は Vite がそのまま束ねる（ファイルを dist に写して URL にする）。文字列は書き換えずに並べる
export const FLUFFY_URLS: Record<string, string> = {
  "Front": new URL("../assets/tiles/fluffy/Front.svg", import.meta.url).href,
  "Back": new URL("../assets/tiles/fluffy/Back.svg", import.meta.url).href,
  "Haku": new URL("../assets/tiles/fluffy/Haku.svg", import.meta.url).href,
  "Hatsu": new URL("../assets/tiles/fluffy/Hatsu.svg", import.meta.url).href,
  "Chun": new URL("../assets/tiles/fluffy/Chun.svg", import.meta.url).href,
  "Ton": new URL("../assets/tiles/fluffy/Ton.svg", import.meta.url).href,
  "Nan": new URL("../assets/tiles/fluffy/Nan.svg", import.meta.url).href,
  "Shaa": new URL("../assets/tiles/fluffy/Shaa.svg", import.meta.url).href,
  "Pei": new URL("../assets/tiles/fluffy/Pei.svg", import.meta.url).href,
  "Man1": new URL("../assets/tiles/fluffy/Man1.svg", import.meta.url).href,
  "Man2": new URL("../assets/tiles/fluffy/Man2.svg", import.meta.url).href,
  "Man3": new URL("../assets/tiles/fluffy/Man3.svg", import.meta.url).href,
  "Man4": new URL("../assets/tiles/fluffy/Man4.svg", import.meta.url).href,
  "Man5": new URL("../assets/tiles/fluffy/Man5.svg", import.meta.url).href,
  "Man6": new URL("../assets/tiles/fluffy/Man6.svg", import.meta.url).href,
  "Man7": new URL("../assets/tiles/fluffy/Man7.svg", import.meta.url).href,
  "Man8": new URL("../assets/tiles/fluffy/Man8.svg", import.meta.url).href,
  "Man9": new URL("../assets/tiles/fluffy/Man9.svg", import.meta.url).href,
  "Pin1": new URL("../assets/tiles/fluffy/Pin1.svg", import.meta.url).href,
  "Pin2": new URL("../assets/tiles/fluffy/Pin2.svg", import.meta.url).href,
  "Pin3": new URL("../assets/tiles/fluffy/Pin3.svg", import.meta.url).href,
  "Pin4": new URL("../assets/tiles/fluffy/Pin4.svg", import.meta.url).href,
  "Pin5": new URL("../assets/tiles/fluffy/Pin5.svg", import.meta.url).href,
  "Pin6": new URL("../assets/tiles/fluffy/Pin6.svg", import.meta.url).href,
  "Pin7": new URL("../assets/tiles/fluffy/Pin7.svg", import.meta.url).href,
  "Pin8": new URL("../assets/tiles/fluffy/Pin8.svg", import.meta.url).href,
  "Pin9": new URL("../assets/tiles/fluffy/Pin9.svg", import.meta.url).href,
  "Sou1": new URL("../assets/tiles/fluffy/Sou1.svg", import.meta.url).href,
  "Sou2": new URL("../assets/tiles/fluffy/Sou2.svg", import.meta.url).href,
  "Sou3": new URL("../assets/tiles/fluffy/Sou3.svg", import.meta.url).href,
  "Sou4": new URL("../assets/tiles/fluffy/Sou4.svg", import.meta.url).href,
  "Sou5": new URL("../assets/tiles/fluffy/Sou5.svg", import.meta.url).href,
  "Sou6": new URL("../assets/tiles/fluffy/Sou6.svg", import.meta.url).href,
  "Sou7": new URL("../assets/tiles/fluffy/Sou7.svg", import.meta.url).href,
  "Sou8": new URL("../assets/tiles/fluffy/Sou8.svg", import.meta.url).href,
  "Sou9": new URL("../assets/tiles/fluffy/Sou9.svg", import.meta.url).href,
  "Man5-Dora": new URL("../assets/tiles/fluffy/Man5-Dora.svg", import.meta.url).href,
  "Pin5-Dora": new URL("../assets/tiles/fluffy/Pin5-Dora.svg", import.meta.url).href,
  "Sou5-Dora": new URL("../assets/tiles/fluffy/Sou5-Dora.svg", import.meta.url).href,
};

/** 牌の表記 → ファイルの名前（`5pr` → Pin5-Dora、`E` → Ton、`?` → Back） */
export function fluffyName(tile: string): string | null {
  if (tile === "?") return "Back";
  const honor: Record<string, string> = { E: "Ton", S: "Nan", W: "Shaa", N: "Pei", P: "Haku", F: "Hatsu", C: "Chun" };
  if (honor[tile]) return honor[tile]!;
  const m = /^([1-9])([mps])(r?)$/.exec(tile);
  if (!m) return null;
  const suit = { m: "Man", p: "Pin", s: "Sou" }[m[2] as "m" | "p" | "s"];
  return `${suit}${m[1]}${m[3] ? "-Dora" : ""}`;
}
