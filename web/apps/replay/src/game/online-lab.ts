// オンライン対戦の骨組みのページ（テスト用、GAME_UI §10.2.12。tests/game-online.spec.ts が 2〜3 個の画面で同時に動かす）。
// サーバーにつなぎ、届いた席視点版の卓を対戦の画面と同じ描き方（renderFixed）で描き、選択肢をそのままボタンにする。
// 本番の入口（部屋を作る・待つ部屋）と game.html への組み込みは、次の段でこの OnlineClient を使って作る。
// ?port= サーバーの番号（この PC のサーバーだけにつなぐ）&name= 名前 &room= 招待の符号（なければ部屋を作る）&ai= AI の席（例 2、カンマ区切り）&length=
import type { GameLength, GameUpdate } from "@mj/engine/game-protocol";
import { OnlineClient, type OnlineSeat } from "@mj/engine/online";
import type { ReplayMeta } from "@mj/log-types";
import { css, ensureTileSprite, prepareTiles, renderFixed } from "@mj/render-2d";
import { screenFit } from "@mj/table-overlay";
import { ROWS } from "./layout";

declare const __SCREEN_COMMIT__: string | null;

const params = new URLSearchParams(location.search);
const $ = (id: string) => document.getElementById(id)!;
const style = document.createElement("style");
style.textContent = css;
document.head.append(style);
ensureTileSprite();
await prepareTiles(null);

const client = new OnlineClient(`ws://127.0.0.1:${Number(params.get("port"))}/ws`, __SCREEN_COMMIT__ ?? "dev");
let names = ["", "", ""];
let lines = 0;

function draw(u: GameUpdate): void {
  const view = u.states.at(-1);
  if (!view) return;
  const fit = screenFit(window.innerWidth, window.innerHeight);
  const screen = $("screen");
  screen.style.setProperty("zoom", String(fit.scale));
  screen.style.left = `${fit.left / fit.scale}px`;
  screen.style.top = `${fit.top / fit.scale}px`;
  const meta: ReplayMeta = { game_id: "online", visibility: `seat:${client.seat}`, num_players: 3, players: names, kyokus: [], game_end: null };
  renderFixed(screen, view, { devMode: false, viewSeat: client.seat!, meta, showResult: true, showGameEnd: false, scale: fit.scale, rankless: [] }, ROWS);
}

function choices(u: GameUpdate): void {
  const decision = u.decision;
  $("choices").replaceChildren(
    ...(u.choices ?? []).map((a) => {
      const b = document.createElement("button");
      b.textContent = b.dataset.action = a;
      b.onclick = () => {
        $("choices").replaceChildren();
        client.act(a, { decision: decision! });
      };
      return b;
    }),
  );
  if (decision !== null) client.shown(decision);
}

client.onMessage((m) => {
  switch (m.type) {
    case "created":
    case "joined":
      $("room").textContent = m.room;
      $("state").textContent = "待つ部屋";
      $("start").hidden = m.type !== "created";
      break;
    case "seats":
      names = m.seats.map((s) => s.name ?? (s.kind === "ai" ? "RuleBot" : "（空き）"));
      $("seats").textContent = m.seats.map((s, i) => `${names[i]}${s.kind === "human" && s.name !== null && !s.connected ? "〔切断中〕" : ""}`).join("・");
      break;
    case "started":
      $("state").textContent = "対局中";
      $("start").hidden = true;
      break;
    case "update":
      lines += m.events.length;
      document.body.dataset.lines = String(lines);
      draw(m);
      choices(m);
      if (!m.over && m.events.some((e) => e.type === "kyoku_end")) $("next").hidden = false;
      if (m.over) $("state").textContent = "終わり";
      break;
    case "rejected":
      $("note").textContent = m.message;
      break;
    case "error":
      $("state").textContent = "続けられません";
      break;
  }
});
client.onClose(() => ($("note").textContent = "サーバーから切れました"));
$("start").onclick = () => client.start();
$("next").onclick = () => {
  $("next").hidden = true;
  client.nextKyoku();
};

await client.ready;
const name = params.get("name") ?? "名無し";
const room = params.get("room");
if (room) client.join(room, name);
else {
  const ai = (params.get("ai") ?? "").split(",").filter(Boolean).map(Number);
  const seats: OnlineSeat[] = [0, 1, 2].map((i) => (ai.includes(i) ? { kind: "ai" } : { kind: "human" }));
  client.create({ length: (params.get("length") ?? "single") as GameLength, seats, name });
}
