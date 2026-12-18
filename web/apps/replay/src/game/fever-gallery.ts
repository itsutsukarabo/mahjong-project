// フィーバーの部品の見本（テスト用のページ、GAME_UI §10.1.8 の段 A1。tests/game-fever.spec.ts）。手で作った卓の状態に、案の名前（@mj/render-2d の FEVER_FIELDS）で
// フィーバーの欄を入れ、対戦の画面と同じ固定レイアウト（renderFixed ＋ 対戦の表 ＋ フィーバーの表）で描く。対局（GameSession）はまだフィーバーを打てない（A2）。
// ?scene= band（フィーバー中・ツモ切りだけ・知らせ）・alice（めくりの並び）・summary（局のまとめ）・declared（「フィーバーリーチ」の宣言の知らせ）・none（欄のない卓：何も出ない）
// ?nuki= 抜いた牌の枚数（0〜8、既定 8：一番場所を取る形）
// ?view= 自分の席 0〜2 ?step= アリスの 1 枚の間（ミリ秒、既定 0 で 1 度に見せる）
import type { Hora, ReplayMeta, SeatView, TableView } from "@mj/log-types";
import { FEVER_FIELDS as F, FIXED_2D, type FixedScreen, css, ensureTileSprite, prepareTiles, readScoring, renderFixed, seatPosOf, useTableRules } from "@mj/render-2d";
import { screenFit } from "@mj/table-overlay";
import { readFever } from "./fever/fields";
import { FEVER_CSS, paintFever } from "./fever/paint";
import { FEVER_ROWS_2D } from "./fever/rows";
import { gameRows } from "./layout";

const params = new URLSearchParams(location.search);
const viewSeat = Number(params.get("view") ?? 0);
const N = 3;
const NAMES = ["あなた", "AI（s3c u150）", "RuleBot"].map((_, i, a) => a[(i - viewSeat + N) % N]!);
const START = [0, 0, 0];

/** フィーバーのルール（テストの値 common/fever.rs と同じ点：ロン 2・ツモ各 1・ヒット 2） */
const RULES = {
  kita: { tiles: ["1m", "Fm", "Bm"] }, tiles: { manzu: "ones_sevens_fi_ba" },
  points: { scoring: "han_linear", ron_per_han: 2, tsumo_each_per_han: 1, ron_per_hit: 2, tsumo_each_per_hit: 2 }, alice: { enabled: true },
};

const hora = (actor: number, target: number, han: number, points: number, deltas: number[], more: Record<string, unknown> = {}): Hora =>
  ({ actor, target, pai: "7mr", hand: { tehai: [], melds: [] }, yaku: [{ id: "riichi", han: 1 }, { id: "red_seven", han: 2 }], han, fu: 0, yakuman: 0, points, ura_indicators: [], deltas, scores: [], ...more }) as Hora;

/** 案の名前で書いた、フィーバーの欄の入った卓（名前は fields.ts の表から引くので、表を直せばここも追いかける） */
function scene(name: string): TableView {
  const seats: SeatView[] = Array.from({ length: N }, (_, s) => ({
    seat: s, name: NAMES[s]!, wind: ["E", "S", "W"][s]!, score: [62, -20, -42][s]!,
    hand: ["1m", "1m", "7mr", "1p", "2p", "3p", "7p", "7p", "Pp", "E", "E", "W", "W"], drawn: s === viewSeat ? "7mn" : null,
    river: Array.from({ length: 8 }, (_, i) => ({ pai: ["1p", "9s", "E", "Fm", "Bm", "7s", "C", "F"][i]!, tsumogiri: s !== 1, riichi: s === 1 && i === 2, called: false, ron: false })),
    melds: [], kita: name === "none" ? (s === 1 ? ["N"] : []) : ["1m", "Fm", "1m", "Bm", "1m", "Fm", "Bm", "1m"].slice(0, Number(params.get("nuki") ?? 8)), riichi: s === 1,
  }));
  const v: TableView = {
    kyoku_idx: 0, event_idx: 40, event_type: "tsumo", actor: 1, bakaze: "E", kyoku: 1, honba: 0, kyotaku: 0, oya: 0,
    dora_indicators: ["9p"], live_remaining: 20, junme: 9, seats, result: null,
  };
  if (name === "none") return v;
  const horas = [
    hora(1, 1, 3, 14, [-7, 14, -7], { [F.aliceFlipped]: ["1p", "7p", "Pp"], [F.aliceHits]: 2, [F.aliceMode]: "tulip_tulip", [F.aliceSteps]: [{ [F.stepHits]: 1, [F.stepFall]: false }, { [F.stepHits]: 1, [F.stepFall]: false }, { [F.stepHits]: 0, [F.stepFall]: true }] }),
    hora(1, 0, 2, 4, [-4, 4, 0]),
    hora(1, 2, 13, 34, [0, 34, -34], { [F.aliceFlipped]: ["Fm", "7mn", "E", "S"], [F.aliceHits]: 4, [F.aliceMode]: "tulip_tulip" }),
  ];
  const ext = v as unknown as Record<string, unknown>;
  (seats[1] as unknown as Record<string, unknown>)[F.seatFever] = { [F.double]: name !== "single", [F.wins]: 3, [F.points]: 52 };
  for (const s of [0, 2]) (seats[s] as unknown as Record<string, unknown>)[F.tsumogiriOnly] = true;
  ext[F.horasInKyoku] = horas;
  if (name === "win") {
    // 一番大きい窓：役が多く、アリス 15 枚（実測の最大。GAME_UI §10.1.11）、副露 2 つ
    const steps = Array.from({ length: 15 }, (_, i) => ({ [F.stepHits]: i % 3 === 2 ? 2 : 1, [F.stepFall]: i === 14 }));
    const big = hora(1, 2, 13, 64, [0, 64, -64], {
      hand: { tehai: ["1p", "2p", "3p", "7p", "7p", "E", "E"], melds: [{ type: "pon", pai: "W", consumed: ["W", "W"], target: 0 }, { type: "ankan", consumed: ["9s", "9s", "9s", "9s"] }] },
      yaku: [["riichi", 1], ["ippatsu", 1], ["houtei", 1], ["yakuhai_bakaze", 1], ["yakuhai_jikaze", 1], ["toitoi", 2], ["dora", 2], ["red_seven", 2], ["ura", 2]].map(([id, han]) => ({ id, han })),
      ura_indicators: ["1p"], scores: [62, 44, -106],
      [F.aliceFlipped]: ["Fm", "7mn", "E", "S", "1p", "2p", "3p", "4p", "5p", "6p", "7p", "8p", "9p", "W", "N"], [F.aliceHits]: 19, [F.aliceMode]: "tulip_tulip", [F.aliceSteps]: steps,
    });
    horas.push(big);
    v.event_type = "hora";
    v.result = { horas: [big], ryukyoku: null };
  }
  if (name === "summary") {
    ext[F.rake] = [0, 5, 0];
    v.event_type = "kyoku_end";
  }
  return v;
}

const sceneName = params.get("scene") ?? "band";
let view = scene(sceneName);
const meta: ReplayMeta = { game_id: "fever", visibility: "full", num_players: N, players: NAMES, kyokus: [], game_end: null };

const style = document.createElement("style");
style.textContent = css + FEVER_CSS;
document.head.append(style);
ensureTileSprite();
await prepareTiles(null, undefined, { fever: true });
if (sceneName !== "none") await useTableRules(RULES);
const rows = [...gameRows(), ...FEVER_ROWS_2D];

const screen = document.getElementById("screen")!;
let painted: FixedScreen | null = null;

function draw(): void {
  const fit = screenFit(window.innerWidth, window.innerHeight);
  screen.style.setProperty("zoom", String(fit.scale));
  screen.style.left = `${fit.left / fit.scale}px`;
  screen.style.top = `${fit.top / fit.scale}px`;
  painted = renderFixed(screen, view, { devMode: false, viewSeat, meta, showResult: sceneName === "win", resultButtons: [{ label: "確認（2）", id: "winOk", onClick: () => {} }], showGameEnd: false, scale: fit.scale, rankless: [0, 1, 2] }, rows);
  const table = readFever(view);
  screen.querySelector(":scope > .fv-layer")?.remove();
  if (!table) return;
  const scoring = readScoring(RULES);
  const end = view.seats.map((s) => s.score);
  paintFever(screen, painted.rects, {
    table, names: NAMES, scoring, posOf: (s) => seatPosOf(s, viewSeat, N), notices: sceneName === "band" || sceneName === "declared" ? 3 : 0, scale: fit.scale,
    reaches: sceneName === "declared" ? [{ seat: 1, double: true, after: 2, by: "reach" }, { seat: 2, double: false, after: 3, by: "reach" }] : [],
    summary: sceneName === "summary" ? { start: START, end } : null,
  });
}

declare global {
  interface Window {
    __fever: {
      view(): TableView;
      set(v: TableView): void;
      scale(): number;
      /** 置き場所の矩形・押し戻した行・卓の寸法の表（重ならないことのテスト） */
      layout(): { rects: FixedScreen["rects"]; pushed: string[]; fixed: typeof FIXED_2D };
    };
  }
}
window.__fever = {
  view: () => view,
  set: (v) => { view = v; draw(); },
  scale: () => screenFit(window.innerWidth, window.innerHeight).scale,
  layout: () => ({ rects: painted!.rects, pushed: painted!.pushed, fixed: FIXED_2D }),
};
draw();
window.addEventListener("resize", () => draw());
document.body.dataset.ready = "1";
