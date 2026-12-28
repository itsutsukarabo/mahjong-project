// 副露の晒し方の見本（テスト用のページ。docs/spec/REPLAY_UI.md §2.4・§9）。手で作った卓の状態を、本物の 2D レンダラーで描く。
// どの席（下・右・左、四麻なら上）にも同じ形の副露を置き、卓の向きに合わせて同じ決まりで描けているかを見る。
// ?set=：
//   sanma-a … 三麻：ポン（上家）・ポン（下家）・大明槓（上家）・大明槓（下家）
//   sanma-b … 三麻：加槓（上家）・加槓（下家、加えた牌が赤5）・暗槓・暗槓（赤5を含む）
//   yonma-a … 四麻：ポン（対面）・チー・大明槓（対面）・ポン（上家）
//   yonma-b … 四麻：加槓（対面）・暗槓（赤5を含む）・ポン（下家）・大明槓（下家、赤5を含む）
// ?layout=portrait でスマホの縦画面の配置
import type { Meld, ReplayMeta, SeatView, TableView } from "@mj/log-types";
import { chooseLayout, computeMetrics, css, ensureTileSprite, prepareTiles, type LayoutKind, render, useTableRules } from "@mj/render-2d";

const params = new URLSearchParams(location.search);
const set = params.get("set") ?? "sanma-a";
const n = set.startsWith("yonma") ? 4 : 3;
/** 席 s から見た上家・下家・対面の席の番号 */
const kami = (s: number) => (s + n - 1) % n;
const shimo = (s: number) => (s + 1) % n;
const toi = (s: number) => (s + 2) % n;

const MELDS: Record<string, (s: number) => Meld[]> = {
  "sanma-a": (s) => [
    { type: "pon", pai: "5p", consumed: ["5p", "5pr"], target: kami(s) },
    { type: "pon", pai: "C", consumed: ["C", "C"], target: shimo(s) },
    { type: "daiminkan", pai: "W", consumed: ["W", "W", "W"], target: kami(s) },
    { type: "daiminkan", pai: "9s", consumed: ["9s", "9s", "9s"], target: shimo(s) },
  ],
  "sanma-b": (s) => [
    { type: "kakan", pai: "1m", consumed: ["1m", "1m", "1m"], target: kami(s) },
    { type: "kakan", pai: "5s", consumed: ["5s", "5s", "5sr"], target: shimo(s) },
    { type: "ankan", consumed: ["E", "E", "E", "E"] },
    { type: "ankan", consumed: ["5p", "5p", "5pr", "5p"] },
  ],
  "yonma-a": (s) => [
    { type: "pon", pai: "F", consumed: ["F", "F"], target: toi(s) },
    { type: "chi", pai: "3m", consumed: ["4m", "5mr"], target: kami(s) },
    { type: "daiminkan", pai: "8p", consumed: ["8p", "8p", "8p"], target: toi(s) },
    { type: "pon", pai: "S", consumed: ["S", "S"], target: kami(s) },
  ],
  "yonma-b": (s) => [
    { type: "kakan", pai: "2s", consumed: ["2s", "2s", "2s"], target: toi(s) },
    { type: "ankan", consumed: ["5m", "5mr", "5m", "5m"] },
    { type: "pon", pai: "P", consumed: ["P", "P"], target: shimo(s) },
    { type: "daiminkan", pai: "5p", consumed: ["5pr", "5p", "5p"], target: shimo(s) },
  ],
};

const WINDS = ["E", "S", "W", "N"];
const seats: SeatView[] = Array.from({ length: n }, (_, s) => ({
  seat: s,
  name: `席${s}`,
  wind: WINDS[s]!,
  score: 35000,
  hand: ["2m"],
  drawn: null,
  river: ["1m", "9m", "E", "S", "2p", "8s"].map((pai) => ({ pai, tsumogiri: false, riichi: false, called: false, ron: false })),
  melds: (MELDS[set] ?? MELDS["sanma-a"]!)(s),
  kita: n === 3 && s === 0 ? ["N"] : [],
  riichi: false,
}));
const view: TableView = {
  kyoku_idx: 0, event_idx: 0, event_type: "dahai", actor: 0, bakaze: "E", kyoku: 1, honba: 0, kyotaku: 0, oya: 0,
  dora_indicators: ["3s"], live_remaining: 20, junme: 10, seats, result: null,
};
const meta: ReplayMeta = { game_id: `melds-${set}`, visibility: "full", num_players: n, players: seats.map((x) => x.name), kyokus: [], game_end: null };

const style = document.createElement("style");
style.textContent = css;
document.head.append(style);
ensureTileSprite();
// 牌の描き方（REPLAY_UI §7）：既定は FluffyStuff の CC0 の素材の一枚絵。?tiles=own で自前の SVG、?tiles=svg で前の描き方
await prepareTiles(new URLSearchParams(location.search).get("tiles"));
// 四麻の見本は天鳳四麻と同じく北抜きのない卓（kita.mode = "none"）。北の置き場は北抜きのある卓だけが取る（render-2d の keepsNorth、オーナー 2026-12-28）
if (n === 4) await useTableRules({ kita: { mode: "none" } });
const host = document.getElementById("table")!;
const lay = params.get("layout");
const kind: LayoutKind = lay === "landscape" || lay === "portrait" ? lay : chooseLayout(window.innerWidth, window.innerHeight);
render(host, view, {
  devMode: true,
  viewSeat: 0,
  metrics: computeMetrics(host.clientWidth, host.clientHeight, n, kind),
  meta,
  ai: { show: false, loaded: false, annotation: null, mode: null, otherSeats: [] },
  showResult: false,
  showGameEnd: false,
});
document.getElementById("caption")!.textContent = `副露の見本 ${set}（${n}人）：${(MELDS[set] ?? MELDS["sanma-a"]!)(0)
  .map((m) => m.type)
  .join("・")}。最初の副露が一番右`;
document.body.dataset.ready = "1";
