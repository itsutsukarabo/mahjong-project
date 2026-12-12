// 配信画面：WASM の知らないルールの項目がある牌譜（学習の側が新しい版のルールで書いた。STREAM_UI §3.7）。
// 一番新しい牌譜のルールに知らない項目を入れ、画面に「新しい版のルールで書かれています…pnpm build:wasm」と項目の名前が出ること、
// その牌譜を飛ばして読める牌譜を流すこと、学習の数字の表示は続くこと、新しく読める牌譜が来たら知らせが消えることを確かめる
import { type ChildProcess, execSync, spawn } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { testPort } from "./ports";

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, "..");
const fixtures = join(app, "..", "replay", "public", "fixtures");

let root = "";
let dist = "";
let server: ChildProcess | null = null;
let base = "";

/** samples/u<更新>/ に牌譜を置く。future なら、ルールの一発・裏ドラなどの欄（kan_dora_on_kita の隣）に知らない項目を足す */
function putSample(update: number, name: string, future: boolean): void {
  const d = join(root, "samples", `u${String(update).padStart(7, "0")}`);
  mkdirSync(d, { recursive: true });
  let log = readFileSync(join(fixtures, "rl-u157.mjlog.jsonl"), "utf8");
  if (future) {
    const key = '"kan_dora_on_kita":true';
    if (!log.includes(key)) throw new Error("fixture changed: no kan_dora_on_kita in rules");
    log = log.replace(key, `${key},"future_rule_x":true`);
  }
  writeFileSync(join(d, `${name}.greedy.mjlog.jsonl`), log);
  copyFileSync(join(fixtures, "rl-u157.annot.jsonl"), join(d, `${name}.greedy.annot.jsonl`));
}

test.beforeAll(async ({}, info) => {
  dist = join(app, `dist-test-rules-${info.workerIndex}`);
  execSync(`pnpm exec vite build --outDir ${dist} --emptyOutDir`, { cwd: app, stdio: "ignore" });
  root = mkdtempSync(join(tmpdir(), "mj-stream-rules-"));
  writeFileSync(join(root, "config.json"), JSON.stringify({ name: "s1a3" }));
  const stats = Array.from({ length: 5 }, (_, i) => JSON.stringify({ update: i + 1, time: 1795860000 + i * 10, elapsed: (i + 1) * 300, stage: "1a", play: { latest: { hora_rate: 0.2 } } }));
  writeFileSync(join(root, "stats.jsonl"), `${stats.join("\n")}\n`);
  putSample(10, "mjpy-777-1", false);
  putSample(20, "mjpy-777-2", true); // 一番新しい牌譜が、新しい版のルール
  const port = testPort(5490, info.workerIndex);
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, [join(app, "server", "main.ts"), "--gen", "none", "--run", root, "--port", String(port), "--poll", "150", "--dist", dist], { stdio: ["ignore", "pipe", "pipe"] });
  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("server did not start")), 20_000);
    server!.stdout!.on("data", (d: Buffer) => {
      if (String(d).includes("stream: http")) {
        clearTimeout(t);
        resolve();
      }
    });
    server!.on("exit", (c) => reject(new Error(`server exited ${c}`)));
  });
});

test.afterAll(() => {
  server?.kill();
  if (root) rmSync(root, { recursive: true, force: true });
  if (dist) rmSync(dist, { recursive: true, force: true });
});

test("skips a log written with newer rules, says how to fix it, and keeps showing the training numbers", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(`${base}/?anim=0&speed=100000`);
  const notice = page.locator("#notice");
  await expect(notice).toBeVisible();
  await expect(notice).toContainText("この牌譜は新しい版のルールで書かれています。最新を取り込み、WASM を作り直してください（pnpm build:wasm）");
  await expect(notice).toContainText("知らない項目：future_rule_x");
  // 生のエラー（Error: rules: unknown field …）は出さない
  await expect(notice).not.toContainText("unknown field");
  // その牌譜は飛ばし、読める牌譜を流す。学習の数字は出たまま
  await expect.poll(() => page.evaluate(() => window.__stream.current())).toBe("u0000010/mjpy-777-1.greedy");
  expect(await page.evaluate(() => window.__stream.bad())).toEqual(["u0000020/mjpy-777-2.greedy"]);
  await expect(page.locator("body")).toHaveAttribute("data-stats", "5");
  await expect.poll(() => page.evaluate(() => document.querySelector("#sUpdate")?.firstChild?.textContent)).toBe("5");
  // 読める新しい牌譜が来て、それを流し始めたら知らせは消える
  putSample(30, "mjpy-777-3", false);
  await expect.poll(() => page.evaluate(() => window.__stream.samples())).toContain("u0000030/mjpy-777-3.greedy");
  await page.evaluate(() => window.__stream.finish());
  await expect.poll(() => page.evaluate(() => window.__stream.current()), { timeout: 15_000 }).toBe("u0000030/mjpy-777-3.greedy");
  await expect(notice).toBeHidden();
  expect(errors).toEqual([]);
});
