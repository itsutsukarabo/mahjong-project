// 配信の e2e で落ちたテストの記録（エラーの文・trace.zip・画面の写し・boxes.json）を web/apps/stream/e2e-failures/<始めた時刻>/<テスト>/ に残す。
// Playwright の test-results/ は次に回すと消えるので、回し直しても 1 回だけの失敗を追えるようにする（2026-12-16 オーナー）。
// 落ちなければ何も作らない。CI は test-results/ が成果物に入るので、写さない（残す・消すは手で）
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Reporter, TestCase, TestResult } from "@playwright/test/reporter";

const out = join(dirname(fileURLToPath(import.meta.url)), "..", "e2e-failures");
const plain = (s: string): string => s.replace(/\u001b\[[0-9;]*m/g, "");

export default class KeepFailures implements Reporter {
  private readonly stamp = new Date().toISOString().replace(/[:.]/g, "-");
  private n = 0;

  onTestEnd(test: TestCase, result: TestResult): void {
    const project = test.parent.project()?.name ?? "";
    if (process.env.CI || !project.startsWith("stream") || result.status === "skipped" || result.status === test.expectedStatus) return;
    const name = `${++this.n}-${project}-${basename(test.location.file, ".spec.ts")}-${test.location.line}`;
    const dir = join(out, this.stamp, name);
    mkdirSync(dir, { recursive: true });
    const errors = result.errors.map((e) => plain(e.stack ?? e.message ?? String(e.value))).join("\n\n");
    writeFileSync(join(dir, "error.txt"), `${test.titlePath().filter(Boolean).join(" › ")}\n${result.startTime.toISOString()} ${result.status} ${result.duration}ms worker ${result.workerIndex} retry ${result.retry} repeat ${test.repeatEachIndex}\n\n${errors}\n`);
    for (const a of result.attachments) {
      const to = join(dir, a.path ? basename(a.path) : basename(a.name));
      if (a.body) writeFileSync(to, a.body);
      else if (a.path && existsSync(a.path)) copyFileSync(a.path, to);
    }
    console.log(`  落ちたテストの記録：${dir}`);
  }
}
