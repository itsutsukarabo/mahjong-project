// 落ちたときの記録から全情報版の牌譜を作り直す道具（GAME_UI §9.23 の案 A）。局を進める側（@mj/engine の Worker、mj-wasm）の rebuild を使う。
// 対戦の画面とは別のページで、対戦の画面はこの頼みを送らない
import type { RebuildResult } from "@mj/engine/game-protocol";
import { GameClient } from "@mj/engine/game";
import { parseCrashRecord } from "./crash-record";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const MODEL_BASE = new URL("models/", location.href).href;
let last: { id: string; log: string; seat: number } | null = null;

async function run(text: string): Promise<RebuildResult> {
  const record = parseCrashRecord(text);
  const client = new GameClient();
  try {
    return await client.rebuild(record, MODEL_BASE);
  } finally {
    client.terminate();
  }
}

async function show(text: string): Promise<void> {
  $("error").hidden = true;
  $("result").hidden = true;
  try {
    const record = parseCrashRecord(text);
    const r = await run(text);
    last = { id: record.config.game_id, log: r.log, seat: record.config.human_seat };
    const ok = r.check.ok && r.lines_match;
    $("result").dataset.ok = String(ok);
    $("summary").textContent = !r.check.ok ? "作り直した牌譜が検査を通りませんでした。" : !r.lines_match ? "作り直した局が、画面が受け取っていた行と合いません（同じ版の画面・エンジン・モデルで作り直してください）。" : r.complete ? "記録の答えで最後まで作り直しました。" : "記録の終わりから後は、代わりの打ち手が打って作り直しました。";
    $("game").textContent = `${record.config.game_id}（種 ${record.config.seed}、${record.cause}：${record.message}）`;
    $("used").textContent = `${r.used}（飛ばした答え ${r.skipped}）`;
    $("standin").textContent = r.standin_from ? `局 ${r.standin_from[0]}・イベント ${r.standin_from[1]} の後` : "なし（最後まで記録の答え）";
    $("lines").textContent = r.lines_match ? `${record.lines.length} 行とも同じ` : `${r.lines_mismatch_at} 行目から違う`;
    $("check").textContent = r.check.ok ? `通った（validate_full・replay_strict。${r.check.events} 行・${r.check.kyoku} 局・判断 ${r.check.decisions}）` : r.check.error;
    $("result").hidden = false;
  } catch (e) {
    $("error").textContent = `作り直せませんでした：${e instanceof Error ? e.message : String(e)}`;
    $("error").hidden = false;
  }
}

$<HTMLInputElement>("file").onchange = async (ev) => {
  const f = (ev.target as HTMLInputElement).files?.[0];
  if (f) await show(await f.text());
};
$("stored").onclick = () => {
  const t = localStorage.getItem("game.crash");
  if (t) void show(t);
  else {
    $("error").textContent = "この PC に覚えている記録はありません（覚えているのは最後に落ちた 1 つだけです）。";
    $("error").hidden = false;
  }
};
$("save").onclick = () => {
  if (!last) return;
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([last.log], { type: "application/x-ndjson" }));
  a.download = `${last.id}.rebuilt.mjlog.jsonl`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
};
$("open").onclick = () => {
  if (!last) return;
  const url = URL.createObjectURL(new Blob([last.log], { type: "application/x-ndjson" }));
  window.open(`index.html?log=${encodeURIComponent(url)}&seat=${last.seat}`, "_blank");
};

declare global {
  interface Window {
    __rebuild: { run(text: string): Promise<RebuildResult>; show(text: string): Promise<void> };
  }
}
declare const __TEST_HOOKS__: boolean;
// テスト用の入口（対戦の画面の __game と同じ決まり：作るときに外せる・自動の操作の下だけ）
if (__TEST_HOOKS__ && navigator.webdriver) window.__rebuild = { run, show };
