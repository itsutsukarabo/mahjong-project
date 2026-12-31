// 動いているサーバーに、人の代わりの受け口をつないで卓を同時に回し、AI の判断が待ちに収まるか（場面ごと）とメモリを読む（GAME_UI §10.2.19）。
// 待ち・通信は本物と同じ（bench.mjs は待ちを入れない上限の見積もり）。サーバーと同じ機械で、別の窓から回す。人はすぐツモ切り・見送りで答える
// 使い方（web/apps/game-server で）：node bench/online.mjs --port 8800 --model s3@u560 --length hanchan --tables 5 --seconds 180
//   フィーバー三麻：--rules fever-sanma --length single --model fever2b@u800（持ち時間はルールのまま。2026-12-31）
// 合言葉は MJ_GS_HOST_PASSWORD から。サーバーは起動し直してから測る（数は起動してからの合計）
import { WebSocket } from "ws";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";

const arg = (k, d) => {
  const i = process.argv.indexOf(`--${k}`);
  return i < 0 ? d : process.argv[i + 1];
};
const [port, tables, seconds, length, model, rules] = [arg("port", "8800"), Number(arg("tables", 5)), Number(arg("seconds", 180)), arg("length", "hanchan"), arg("model", ""), arg("rules", "tenhou-sanma")];
// ルール：古い形（名前・長さ・持ち時間）。持ち時間は古い形では必ず要る（送らないと missing time で断られる。2026-12-31 の測りで見つけた）。
// 天鳳三麻は今までの測りの値、フィーバー三麻はルールの値（tests/player.ts の FEVER_TIME と同じ。フィーバー三麻には詳細設定がなく {base, edits} では送れない）
const TIMES = { "tenhou-sanma": { per_action: 5, reserve: 10 }, "fever-sanma": { per_action: 3, reserve: 20 } };
if (!TIMES[rules]) throw new Error(`--rules ${rules}: the bench knows only ${Object.keys(TIMES).join(", ")}`);
const setRules = { rules, length, time: { enabled: true, ...TIMES[rules] } };
const status = async () => (await fetch(`http://127.0.0.1:${port}/status`)).json();
// 版は画面と同じ ONLINE_PROTOCOL を読む（前は 17 の決め打ちで、版が上がると「reload the page」で始まらなかった。2026-12-31）
const current = readFileSync(new URL("../../../packages/engine/src/online.ts", import.meta.url), "utf8").match(/export const ONLINE_PROTOCOL = (\d+);/)?.[1];
const protocol = Number(arg("protocol", current));
// テスト用：使う版だけを出して終わる（tests/bench.test.ts）
if (process.env.MJ_BENCH_SHOW_PROTOCOL) (console.log(`protocol ${protocol}`), process.exit(0));
const end = Date.now() + seconds * 1000;
let games = 0;
let peak = 0;
const errors = [];

/** 人 1 人 ＋ AI 2 席の卓を、時間まで続けて打つ */
async function table() {
  while (Date.now() < end) {
    await new Promise((done) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { origin: arg("origin", `http://127.0.0.1:${port}`) } });
      let key = "";
      let member = "";
      const say = (m) => ws.readyState === 1 && ws.send(JSON.stringify({ ...m, ...(key ? { seat_key: key } : {}) }));
      const stop = setTimeout(() => ws.close(), Math.max(1, end - Date.now()));
      ws.on("close", () => (clearTimeout(stop), done()));
      ws.on("error", (e) => (errors.push(String(e)), done()));
      ws.on("open", () => say({ type: "hello", protocol, screen: "bench" }));
      ws.on("message", (raw) => {
        const m = JSON.parse(String(raw));
        const ai = { kind: "ai", model: model || null };
        // 部屋を作り、② で形を決めて席 0 に座り、ほかの席に AI を置いて始める。③-1 の窓には OK（GAME_PROTOCOL §5.9）
        if (m.type === "hello") say({ type: "create", name: "bench", player: randomBytes(16).toString("hex"), password: process.env.MJ_GS_HOST_PASSWORD || undefined });
        if (m.type === "rejected" || m.type === "error") (errors.push(m.message), ws.close());
        if (m.type === "entered") member = m.member_key;
        if (m.type === "entered")
          for (const x of [{ type: "set_rules", ...setRules }, { type: "sit", seat: 0 }, { type: "set_seat", seat: 1, spec: ai }, { type: "set_seat", seat: 2, spec: ai }, { type: "start" }]) say({ ...x, member_key: m.member_key });
        if (m.type === "seated") key = m.seat_key;
        if (m.type === "start_check") say({ type: "start_ok" });
        // 結果の窓（F2）：数えが始まったら OK（画面が押すのと同じ）
        if (m.type === "win_wait" && m.ok && m.left !== null) say({ type: "win_ok", kyoku_idx: m.kyoku_idx, event_idx: m.event_idx });
        if (m.type !== "update") return;
        // 終わったら同じ部屋で「もう一度」（毎回部屋を作ると、終わった部屋が残って 50 の上限に届く：2026-12-31、1 局戦のフィーバーで 905 秒目に too_many_rooms。again は部屋の操作なので seat_key を付けない）
        if (m.over) return (games++, Date.now() < end ? ws.send(JSON.stringify({ type: "again", member_key: member })) : ws.close());
        if (!m.choices) return;
        say({ type: "shown", decision: m.decision });
        say({ type: "act", action: m.choices.find((c) => c.startsWith("dahai:") && c.endsWith(":tsumogiri")) ?? m.choices.find((c) => c === "pass") ?? m.choices[0], decision: m.decision });
      });
    });
    if (errors.length) return;
  }
}
const watch = setInterval(() => void status().then((s) => (peak = Math.max(peak, s.rss_mb ?? 0)), () => {}), 500);
const before = await status();
await Promise.all(Array.from({ length: tables }, (_, i) => new Promise((r) => setTimeout(r, i * 137)).then(table)));
clearInterval(watch);
const s = await status();
const rate = (x) => (x ? `${x.n} 回のうち ${x.over} 回超えた（${((100 * x.over) / Math.max(1, x.n)).toFixed(2)} %、最大 ${x.over_max_ms} ms）。判断 平均 ${x.mean_ms}・95% 点 ${x.p95_ms}・最大 ${x.max_ms} ms` : "なし");
console.log(`${model || "RuleBot"} ${length} ${tables} 卓 ${seconds} 秒、終わった対局 ${games}`);
console.log(`AI の番：${rate(s.ai_waits?.turn)}\n鳴きの判断：${rate(s.ai_waits?.call)}`);
console.log(`メモリ：始め ${before.rss_mb} MB、最大 ${peak} MB${errors.length ? `\n失敗：${[...new Set(errors)].join(" / ")}` : ""}`);
process.exit(errors.length ? 1 : 0);
