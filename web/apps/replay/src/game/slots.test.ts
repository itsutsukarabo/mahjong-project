// 同時に出るボタンの数（GAME_UI §10.2.18）：フィーバー三麻をエンジンで打ち、どの判断でも、出るボタンが枠（MAX_ACTIONS）に入るかを見る。
// 「フィーバーリーチ」「ダブルフィーバーリーチ」は、エンジンの印（update.fever_reaches）で数える。
// ふだんは打ち方ごとに 60 局。報告のための数え直しは MJ_SLOT_GAMES=2000（打ち方ごとの局の数）で、内訳を出す
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { GameUpdate } from "@mj/engine/game-protocol";
import { initSync, TableSession } from "@mj/engine/wasm";
import { expect, it } from "vitest";
import { MAX_ACTIONS } from "./layout";
import { actionButtons } from "./pick";

const GAMES = Number(process.env.MJ_SLOT_GAMES ?? 60);
type Way = (c: string[], bot: string) => string;
const first = (c: string[], ...ps: string[]) => ps.map((p) => c.find((a) => a.startsWith(p))).find((a) => a !== undefined);
const cut = (c: string[]) => c.find((a) => a.startsWith("dahai:") && a.endsWith(":tsumogiri")) ?? first(c, "dahai:");
const WAYS: Record<string, Way> = {
  // すぐ和了・抜き・立直
  eager: (c, bot) => first(c, "tsumo", "ron", "kita", "reach") ?? bot,
  RuleBot: (_, bot) => bot,
  // 抜き・槓・立直・和了をどれもしないでためる（同時に出る数が一番多くなる打ち方）。聴牌したらツモ切り
  hold: (c, bot) => (first(c, "reach", "tsumo") ? cut(c)! : /^(dahai|pass)/.test(bot) ? bot : (first(c, "pass") ?? cut(c) ?? bot)),
};

// 局と局の間で event loop に手を戻す。戻さずに長く回すと、vitest の worker が連絡（onTaskUpdate）の答えを読めず、
// 60 秒（birpc の既定）を越えた時に答えが届いていても時間切れになる（PC が重い時。2026-12-26 フィーバーの push の検査で起きた）
const yieldToLoop = () => new Promise<void>((r) => setImmediate(r));

it("in fever games the buttons of every decision fit in the slots, with the engine's marks", async () => {
  initSync({ module: readFileSync(createRequire(import.meta.url).resolve("@mj/engine/wasm-file")) });
  const sets = new Map<string, number>();
  const marks = { decisions: 0, fever: 0, double: 0, plainToo: 0 };
  for (const [name, way] of Object.entries(WAYS)) {
    for (let n = 0; n < GAMES; n++) {
      const s = new TableSession(JSON.stringify({ rules: "fever-sanma", seed: `0x${n.toString(16)}`, salt: "0".repeat(32), game_id: name, players: ["a", "b", "c"], engine_git: "test", length: "single", time: null }), new Uint8Array([0, 1, 2]));
      const from = [0, 0, 0];
      while (!s.is_over()) {
        const acts = (JSON.parse(s.humans()) as [number, string[]][]).map(([x]) => {
          const u = JSON.parse(s.update(x, from[x]!)) as GameUpdate;
          from[x] = u.from + u.events.length;
          const c = u.choices!;
          // 印は選択肢のあるどの update にも付き、選択肢の立直だけを指す
          expect(Object.keys(u.fever_reaches!).filter((a) => !a.startsWith("reach:") || !c.includes(a))).toEqual([]);
          const kinds = actionButtons(c, u.fever_reaches).map((b) => b.kind);
          if (u.nuki_all >= 2) kinds.push("nukiAll");
          const key = kinds.join("+") || "（なし）";
          sets.set(key, (sets.get(key) ?? 0) + 1);
          marks.decisions++;
          if (kinds.includes("feverReach")) marks.fever++;
          if (kinds.includes("doubleReach")) marks.double++;
          if (kinds.includes("reach") && kinds.some((k) => k === "feverReach" || k === "doubleReach")) marks.plainToo++;
          // RuleBot の抜きの表記は、ツモった牌かを分けない
          const bot = s.rulebot(x);
          return [x, way(c, c.includes(bot) ? bot : `${bot}:tsumogiri`)];
        });
        s.act(JSON.stringify(acts));
      }
      s.free();
      await yieldToLoop();
    }
  }
  const size = (k: string) => (k === "（なし）" ? 0 : k.split("+").length);
  const max = Math.max(...[...sets.keys()].map(size));
  if (process.env.MJ_SLOT_GAMES) {
    const top = [...sets].filter(([k]) => size(k) >= max - 1 || /fever|double/i.test(k)).sort((a, b) => size(b[0]) - size(a[0]) || b[1] - a[1]);
    console.log(JSON.stringify({ games: GAMES * Object.keys(WAYS).length, marks, max }), `\n${top.map(([k, v]) => `${size(k)} ${k} ${v}`).join("\n")}`);
  }
  expect(marks.fever).toBeGreaterThan(0);
  expect(max).toBeGreaterThanOrEqual(3);
  expect(max).toBeLessThanOrEqual(MAX_ACTIONS);
}, 1_200_000);
