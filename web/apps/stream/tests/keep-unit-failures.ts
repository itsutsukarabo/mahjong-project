// 配信の単体テストで落ちたテストの記録（テストの名前・エラーの文）を web/apps/stream/unit-failures/<始めた時刻>.txt に残す（2026-12-17 オーナー）。
// e2e の tests/keep-failures.ts と同じ考え：回し直しても消えないので、1 回だけの失敗も後から名前が分かる。落ちなければ何も作らない。
// 落ちたその場で書き足すので、途中で止めても残る。CI はログに全部残るので書かない（消すのは手で）
import { appendFileSync, mkdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Reporter, TestCase, TestModule } from "vitest/node";

type Failure = { message: string; stack?: string };
const plain = (s: string): string => s.replace(/\u001b\[[0-9;]*m/g, "");
const text = (errors: readonly Failure[]): string => errors.map((e) => plain(e.stack?.includes(e.message) ? e.stack : `${e.message}\n${e.stack ?? ""}`)).join("\n\n");

export default class KeepUnitFailures implements Reporter {
  private readonly started = new Date();
  private readonly dir = process.env.MJ_UNIT_FAILURES_DIR ?? join(dirname(fileURLToPath(import.meta.url)), "..", "unit-failures");
  private said = false;

  private keep(name: string, errors: readonly Failure[], took = ""): void {
    if (process.env.CI && !process.env.MJ_UNIT_FAILURES_DIR) return;
    const file = join(this.dir, `${this.started.toISOString().replace(/[:.]/g, "-")}-${process.pid}.txt`);
    mkdirSync(this.dir, { recursive: true });
    appendFileSync(file, `■ ${name}\n${new Date().toISOString()}${took}\n\n${text(errors)}\n\n`);
    if (!this.said) console.log(`  落ちた単体テストの記録：${file}`);
    this.said = true;
  }

  onTestCaseResult(test: TestCase): void {
    const r = test.result();
    if (r.state !== "failed") return;
    const d = test.diagnostic();
    this.keep(`${basename(test.module.moduleId)} › ${test.fullName}`, r.errors, d ? ` ${Math.round(d.duration)}ms` : "");
  }

  /** テストの外で落ちたもの：読み込めないファイル・beforeAll など、受け止められなかったエラー */
  onTestRunEnd(modules: readonly TestModule[], unhandled: readonly Failure[]): void {
    for (const m of modules) {
      if (m.errors().length > 0) this.keep(`${basename(m.moduleId)}（ファイル）`, m.errors());
      for (const s of m.children.allSuites()) if (s.errors().length > 0) this.keep(`${basename(m.moduleId)} › ${s.fullName}（まとまり）`, s.errors());
    }
    if (unhandled.length > 0) this.keep("テストの外のエラー", unhandled);
  }
}
