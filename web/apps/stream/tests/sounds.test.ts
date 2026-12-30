// 鳴らす音の決まりを @mj/audio の soundsBetween にまとめても（GAME_UI §8.4-4）、配信の音は変わらない：
// 試験用の牌譜を全部、頭から終わりまで 1 手ずつ進め、移す前の決まり（bgmCue・seCue）と同じ音が同じ時点で鳴ることを確かめる
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { soundsBetween } from "@mj/audio";
import type { ReplayMeta, TableView } from "@mj/log-types";
import { cuesBetween } from "@mj/table-model";
import { describe, expect, it } from "vitest";
import { Replay, initSync } from "../../../packages/engine/pkg/mj_wasm.js";

const here = dirname(fileURLToPath(import.meta.url));
const web = join(here, "..", "..", "..");
const fixtures = join(web, "apps", "replay", "public", "fixtures");

/** 移す前の main.ts の bgmCue・seCue（2026-12-13 まで） */
function before(prev: TableView, v: TableView): { se: string | null; bgm: string | null } {
  const shout = cuesBetween(prev, v).shout;
  let bgm: string | null = null;
  if (shout?.kind === "reach") bgm = "riichi";
  else if (shout?.kind === "ron" || shout?.kind === "tsumo") bgm = "hora";
  else if (v.result?.ryukyoku && !prev.result) bgm = "ryukyoku";
  let se: string | null = null;
  if (shout) {
    const k = shout.kind;
    se = k === "reach" ? "riichi" : k === "ron" || k === "tsumo" ? "hora" : k === "kita" ? "kita" : "naki";
  } else if (v.kyoku_idx === prev.kyoku_idx && v.event_idx === prev.event_idx + 1 && v.event_type === "dahai") se = "dahai";
  else if (v.result?.ryukyoku && !prev.result) se = "ryukyoku";
  return { se, bgm };
}

// WASM を読み、見本の牌譜を全部（11 本）1 歩ずつ回すテストの上限。止まった時の打ち切りだけ。速さは確かめない（オーナー 2026-12-30。GAME_UI の「経過時間で良し悪しを決めない。長さの上限は、止まったときの打ち切りだけに使う」と同じ）
const STOP_MS = 60_000;

describe("sounds of the table", () => {
  it("every step of every fixture log sounds the same as before", { timeout: STOP_MS }, () => {
    initSync({ module: readFileSync(join(web, "packages", "engine", "pkg", "mj_wasm_bg.wasm")) });
    const count: Record<string, number> = {};
    // 1 手ごとに expect を呼ぶと約 2.2 万回になり、混んだ PC で 5 秒の上限を超えた（2026-12-25）。
    // 確かめる中身は同じまま、違った所を集めて最後に 1 回だけ確かめる（上限は変えない。D-169）
    const diff: string[] = [];
    for (const f of readdirSync(fixtures).filter((x) => x.endsWith(".mjlog.jsonl"))) {
      const r = new Replay(readFileSync(join(fixtures, f), "utf8"));
      const meta = JSON.parse(r.meta()) as ReplayMeta;
      for (const k of meta.kyokus) {
        const states = JSON.parse(r.kyoku_states(k.kyoku_idx)) as TableView[];
        for (let i = 1; i < states.length; i++) {
          const s = soundsBetween(states[i - 1]!, states[i]!);
          const b = before(states[i - 1]!, states[i]!);
          if (Object.keys(s).sort().join() !== "bgm,se" || s.se !== b.se || s.bgm !== b.bgm)
            diff.push(`${f} kyoku ${k.kyoku_idx} event ${i}: ${JSON.stringify(s)} != ${JSON.stringify(b)}`);
          for (const x of [`se:${s.se}`, `bgm:${s.bgm}`]) count[x] = (count[x] ?? 0) + 1;
        }
        // 2 手以上飛んだときは打牌の音を出さない
        for (let i = 2; i < states.length; i++)
          if (soundsBetween(states[i - 2]!, states[i]!).se === "dahai") diff.push(`${f} kyoku ${k.kyoku_idx} event ${i}: dahai after a jump of 2`);
      }
      r.free();
    }
    expect(diff).toEqual([]);
    // どの音も一度は出ている（確かめが空振りでない）
    for (const x of ["se:dahai", "se:naki", "se:riichi", "se:kita", "se:hora", "se:ryukyoku", "bgm:riichi", "bgm:hora", "bgm:ryukyoku"]) expect(count[x] ?? 0, x).toBeGreaterThan(0);
  });
});
