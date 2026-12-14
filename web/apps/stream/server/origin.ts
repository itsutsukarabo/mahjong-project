// 実験の始まりのモデル（init_from）が、どの実験のどの更新から来たかをたどる（STREAM_UI §3.3、2026-12-15 オーナー）。
// pool@u0 は「その実験の更新 0」＝始まりのモデルで、別の実験から始めた run では中身が元の実験のモデル（例 s3d1 の u0 は s3 の u560）。
// たどり方：events.jsonl の init_from の path → モデルの横の .json の init か source → … → runs/<実験>/ckpt/u<更新>.pt の形の道。
// 学習のフォルダは読むだけ。読めない・回数の上限を超える・同じファイルに戻る（輪）なら null（画面は「AI（u0）」のまま）
import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import type { ModelOrigin } from "../shared/protocol.ts";

/** たどる回数の上限（記録がおかしくて回り続けないように） */
export const ORIGIN_MAX_HOPS = 5;

const CKPT = /(?:^|\/)runs\/([^/]+)\/ckpt\/u(\d+)\.pt$/;

/** events.jsonl の最初の init_from の path（なければ null） */
export function initFromPath(runDir: string): string | null {
  const f = join(runDir, "events.jsonl");
  if (!existsSync(f)) return null;
  for (const line of readFileSync(f, "utf8").split("\n")) {
    if (!line.includes("init_from")) continue;
    try {
      const r = JSON.parse(line) as { event?: unknown; path?: unknown };
      if (r.event === "init_from" && typeof r.path === "string") return r.path;
    } catch {
      // 書きかけの行
    }
  }
  return null;
}

/**
 * 実験のフォルダ（<学習のフォルダ>/runs/<実験>）から、始まりのモデルの元をたどる。
 * 記録の中の相対の道は学習のフォルダ（runs の 1 つ上）から
 */
export function resolveOrigin(runDir: string, maxHops = ORIGIN_MAX_HOPS): ModelOrigin | null {
  const first = initFromPath(runDir);
  if (first === null) return null;
  const root = dirname(dirname(resolve(runDir)));
  const seen = new Set<string>();
  let p = first;
  // 横の .json を読むのは maxHops 回まで
  for (let hop = 0; ; hop++) {
    const norm = p.replace(/\\/g, "/");
    const m = CKPT.exec(norm);
    if (m) return { run: m[1]!, update: Number(m[2]) };
    if (hop >= maxHops) return null;
    const abs = isAbsolute(p) ? resolve(norm) : resolve(root, norm);
    if (seen.has(abs)) return null; // 輪
    seen.add(abs);
    try {
      const side = JSON.parse(readFileSync(abs.replace(/\.pt$/, ".json"), "utf8")) as { init?: unknown; source?: unknown };
      const next = typeof side.init === "string" ? side.init : typeof side.source === "string" ? side.source : null;
      if (next === null) return null;
      p = next;
    } catch {
      return null;
    }
  }
}
