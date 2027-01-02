// 3D の卓の測りの頁（第三段階の S8、オーナー 2027-01-02 18:25）：決まった卓を 30 秒描き、
// 1 コマの時間の中央・95% 点・落ちたコマ・GPU の名前・画面の大きさを 1 行で出す（@mj/render-3d の benchLine）。
// 推奨の端末の名前の表（RECOMMENDED_GPUS）を、オーナーが手元の端末で測って決めるための物。LAN の中だけで開く
// 引数：s=<秒>（既定 30。テストで短くする）、faces=0（牌の面の絵を張らない。S1 の画素の確かめで比べる）
import type { SeatView, TableView } from "@mj/log-types";
import { prepareTiles, tileFaceSource } from "@mj/render-2d";
import { benchLine, benchSummary, detectGpu, layoutTable, mountGL } from "@mj/render-3d";

const params = new URLSearchParams(location.search);
const seconds = Math.max(1, Number(params.get("s") ?? 30) || 30);
const out = document.getElementById("out")!;
const stage = document.getElementById("stage")!;

/** 決まった卓（天鳳三麻の形：河・伏せた暗槓・抜いた牌のある 3 席。いつも同じ） */
const seat = (i: number, o: Partial<SeatView>): SeatView =>
  ({ seat: i, name: `p${i}`, wind: "ESW"[i]!, score: 35000, hand: Array(13).fill("?"), drawn: null, river: [], melds: [], kita: [], riichi: false, ...o }) as SeatView;
const river = (n: number, riichiAt = -1) => Array.from({ length: n }, (_, k) => ({ pai: ["1p", "5s", "9m", "E", "P"][k % 5]!, tsumogiri: k % 3 === 0, riichi: k === riichiAt, called: false, ron: false }));
const view = {
  kyoku_idx: 0, event_idx: 0, event_type: "tsumo", actor: 0, bakaze: "E", kyoku: 1, honba: 0, kyotaku: 0, oya: 0, dora_indicators: ["1m"], live_remaining: 30, junme: 9,
  seats: [
    seat(0, { hand: ["1m", "1m", "2p", "3p", "4p", "5s", "6s", "7s", "N", "N", "P", "P", "C"], drawn: "9p", river: river(14, 5), kita: ["N"] }),
    seat(1, { river: river(12, 2), kita: ["N", "N"], melds: [{ type: "ankan", actor: 1, pai: "5p", consumed: ["5p", "5p", "5p", "5p"] } as unknown as SeatView["melds"][number]] }),
    seat(2, { river: river(16) }),
  ],
  result: null,
} as unknown as TableView;

const fit = () => {
  const k = Math.min(innerWidth / 1920, innerHeight / 1080);
  stage.style.transform = `scale(${k})`;
};
addEventListener("resize", fit);
fit();

const canvas = document.createElement("canvas");
canvas.width = 1920;
canvas.height = 1080;
stage.append(canvas);
const dpr = Math.min(2, devicePixelRatio || 1);
// 牌の面の絵（S1）：2D と同じ一枚絵
if (params.get("faces") !== "0") await prepareTiles();
const gl = mountGL(canvas, { pixelRatio: dpr, faces: params.get("faces") === "0" ? null : tileFaceSource() });
const gpu = detectGpu();
const screenSize = { w: screen.width, h: screen.height, dpr: devicePixelRatio || 1 };
const layout = layoutTable(view, 0);

const done = (line: string) => {
  out.textContent = line;
  document.body.dataset.bench = "done";
  console.log(line);
};

if (!gl) done(`bench3d v1 | gpu=${gpu ?? "unknown"} | screen=${screenSize.w}x${screenSize.h}@${screenSize.dpr} | webgl=none`);
else {
  const intervals: number[] = [];
  let start = -1;
  let last = -1;
  const frame = (t: number) => {
    gl.draw(layout);
    if (start < 0) start = t;
    else intervals.push(t - last);
    last = t;
    if (t - start < seconds * 1000) requestAnimationFrame(frame);
    else done(benchLine(benchSummary(intervals), { gpu, screen: screenSize, seconds }));
  };
  requestAnimationFrame(frame);
}
