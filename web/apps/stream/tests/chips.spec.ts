// 祝儀のあるルールの牌譜を配信の画面で流す（CUSTOM_RULES_PLAN §7「祝儀を見せる」、オーナー 2026-12-28）。
// 牌譜は tests/logs/chips/ の 2 つ（天鳳三麻・天鳳四麻のプリセットの chips.enabled だけを true にして、RuleBot の自己対戦で打った半荘。
// crates/mj-log/tests/f19_chips_view.rs が作る）。
// ・局の結果の窓：祝儀の枚数が動いた局だけ、点の増減の下に祝儀の欄（席ごとの枚数の増減と内訳）が出る。動かない局（流局など）は出ない（案 B）。
//   値は牌譜の kyoku_end の chips と同じで、点には直さない。窓の卓（和了・流局の行）には chips がないので、table-model の endChips で渡す
// ・対局の終わりの窓：祝儀の列「祝儀（枚）」が、ルールで出る
// ・祝儀のないルール（天鳳三麻・天鳳四麻・フィーバー三麻）では、欄も列も出ない
import { type ChildProcess, execSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixture";
import { testPort } from "./ports";

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, "..");
const repo = join(app, "..", "..", "..");
const NL = String.fromCharCode(10);
type Chips = { deltas: number[]; items: { seat: number; kind: string; count: number }[] };
type Ev = Record<string, unknown> & { type: string; game_id: string; kyoku_idx: number; event_idx: number; actor: number; pai: string; chips?: Chips; chips_total?: number[] };
const CHIPS = ["tenhou-sanma-chips-1", "tenhou-yonma-chips-1"];
const LOGS: Record<string, string> = {
  ...Object.fromEntries(CHIPS.map((n) => [n, join(here, "logs", "chips", `${n}.mjlog.jsonl`)])),
  // 祝儀のないルール
  sanma: join(repo, "web", "apps", "replay", "public", "fixtures", "rulebot.mjlog.jsonl"),
  yonma: join(here, "logs", "tenhou-yonma", "rulebot-hanchan-2.mjlog.jsonl"),
  fever: join(repo, "docs", "spec", "samples", "fever_full.jsonl"),
};
const NAMES = Object.keys(LOGS);
const idOf = (name: string) => `u0000010/mjpy-1-${NAMES.indexOf(name) + 1}.fresh.sample`;
const events = (name: string) => readFileSync(LOGS[name]!, "utf8").trim().split(NL).map((l) => JSON.parse(l) as Ev);
const JA: Record<string, string> = { ippatsu: "一発", aka: "赤", ura: "裏", yakuman: "役満" };

let run = "";
let dist = "";
let server: ChildProcess | null = null;
let base = "";

test.beforeAll(async ({}, info) => {
  dist = join(app, `dist-test-chips-${info.workerIndex}`);
  execSync(`pnpm exec vite build --outDir ${dist} --emptyOutDir`, { cwd: app, stdio: "ignore" });
  run = mkdtempSync(join(tmpdir(), "mj-stream-chips-"));
  writeFileSync(join(run, "config.json"), JSON.stringify({ name: "s3" }));
  writeFileSync(join(run, "stats.jsonl"), `${JSON.stringify({ update: 10, time: 1795860000, elapsed: 600, stage: "3", totals: { kyokus: 1000 }, play: { latest: { hora_rate: 0.2 } } })}${NL}`);
  for (const name of NAMES) {
    const p = join(run, "samples", idOf(name));
    mkdirSync(dirname(p), { recursive: true });
    const evs = events(name);
    writeFileSync(`${p}.mjlog.jsonl`, `${evs.map((e) => JSON.stringify(e)).join(NL)}${NL}`);
    // 配信は注釈のある牌譜だけを流す。最初の打牌に 1 行付ける
    const cut = evs.find((e) => e.type === "dahai")!;
    const act = `dahai:${cut.pai}`;
    writeFileSync(`${p}.annot.jsonl`, JSON.stringify({ game_id: cut.game_id, kyoku_idx: cut.kyoku_idx, event_idx: cut.event_idx - 1, seat: cut.actor, decision: act, choices: [act], policy: [[act, 1]], model: "s3@u10" }) + NL);
  }
  const port = testPort(7620, info.workerIndex);
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, [join(app, "server", "main.ts"), "--gen", "none", "--run", run, "--port", String(port), "--poll", "150", "--dist", dist], { stdio: ["ignore", "pipe", "pipe"] });
  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("server did not start")), 20_000);
    server!.stdout!.on("data", (b: Buffer) => {
      if (String(b).includes("stream: http")) {
        clearTimeout(t);
        resolve();
      }
    });
    server!.on("exit", (c) => reject(new Error(`server exited ${c}`)));
  });
});

test.afterAll(() => {
  server?.kill();
  if (run) rmSync(run, { recursive: true, force: true });
  if (dist) rmSync(dist, { recursive: true, force: true });
});

const open = async (page: Page, layout = "") => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(`${base}/?bgm=0&se=0&speed=2000&hold=100000&anim=0&credits=0${layout}`);
  await expect.poll(() => page.evaluate(() => window.__stream.current()), { timeout: 30_000 }).not.toBeNull();
};
const pick = async (page: Page, name: string) => {
  await page.evaluate((id) => window.__stream.pick(id), idOf(name));
  await expect.poll(() => page.evaluate(() => window.__stream.current())).toBe(idOf(name));
};

/** 局ごとの、結果の窓を出す行（局の最後の和了か流局）と、その局の kyoku_end の chips */
const windows = (name: string) => {
  const evs = events(name);
  return evs
    .filter((e) => e.type === "kyoku_end")
    .map((end) => {
      const k = evs.filter((e) => e.kyoku_idx === end.kyoku_idx && (e.type === "hora" || e.type === "ryukyoku"));
      return { kyoku: end.kyoku_idx, at: k[k.length - 1]!, chips: end.chips! };
    });
};

/** 窓の祝儀の欄（なければ null）：席ごとの行の字・色と、内訳の行 */
const readChips = (page: Page) =>
  page.evaluate(() => {
    const box = document.querySelector("[data-part=result] [data-part=chips]");
    if (!box) return null;
    const deltas = document.querySelector("[data-part=result] [data-part=deltas]")!;
    return {
      afterDeltas: deltas.nextElementSibling === box,
      head: box.querySelector(".chips-head")?.textContent,
      rows: [...box.querySelectorAll(".chips-row")].map((r) => ({ seat: Number((r as HTMLElement).dataset.seat), text: r.querySelector(".delta")!.textContent, cls: r.querySelector(".delta")!.className })),
      items: [...box.querySelectorAll(".chips-items")].map((r) => ({ seat: Number((r as HTMLElement).dataset.seat), text: r.textContent })),
    };
  });

for (const layout of ["", "&layout=fixed"])
  test(`the result window shows the chips only in the kyokus where they moved, as in the log's kyoku_end${layout ? " (fixed layout)" : ""}`, async ({ page }, info) => {
    test.skip(info.project.name !== "stream", "大きさはこのテストの中で決める");
    test.setTimeout(240_000);
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await open(page, layout);
    for (const name of CHIPS) {
      await pick(page, name);
      let shown = 0;
      let hidden = 0;
      for (const w of windows(name)) {
        const label = `${name} kyoku ${w.kyoku} ${w.at.type} ${w.at.event_idx}`;
        await page.evaluate(({ n, k }) => window.__stream.hold(n, k), { n: w.at.event_idx, k: w.kyoku });
        await expect(page.locator("[data-part=result]"), label).toBeVisible();
        // 窓の卓（和了・流局の行）には chips がない（kyoku_end の卓にだけある）
        expect(await page.evaluate(() => "chips" in (window.__stream.view() ?? {})), label).toBe(false);
        const got = await readChips(page);
        if (!w.chips.deltas.some((d) => d !== 0)) {
          expect(got, label).toBeNull();
          hidden++;
          continue;
        }
        shown++;
        expect(got, label).not.toBeNull();
        expect(got!.afterDeltas, label).toBe(true);
        expect(got!.head, label).toBe("祝儀");
        expect(got!.rows.map((r) => r.seat), label).toEqual(w.chips.deltas.map((_, i) => i));
        expect(got!.rows.map((r) => r.text), label).toEqual(w.chips.deltas.map((d) => (d > 0 ? `+${d}枚` : d < 0 ? `${d}枚` : "±0枚")));
        expect(got!.rows.map((r) => r.cls), label).toEqual(w.chips.deltas.map((d) => (d > 0 ? "delta delta-plus" : d < 0 ? "delta delta-minus" : "delta")));
        // 内訳は和了した人ごとに、牌譜の items の順で「一発 1・赤 2」の形
        const seats = [...new Set(w.chips.items.map((x) => x.seat))];
        expect(got!.items.map((r) => r.seat), label).toEqual(seats);
        for (const r of got!.items) {
          const list = w.chips.items.filter((x) => x.seat === r.seat).map((x) => `${JA[x.kind]} ${x.count}`).join("・");
          expect(r.text, label).toContain(`：${list}（1 人あたりの枚数）`);
        }
        // 点には直さない・点の増減の表には混ぜない
        expect(await page.locator("[data-part=result] [data-part=chips]").textContent(), label).not.toContain("点");
        expect(await page.locator("[data-part=result] [data-part=deltas]").textContent(), label).not.toContain("枚");
      }
      expect(shown, name).toBeGreaterThan(3);
      expect(hidden, name).toBeGreaterThan(3);
      // 対局の終わりの窓：「祝儀（枚）」の列に chips_total
      await page.evaluate(() => window.__stream.finish());
      const end = page.locator("[data-part=game-end]");
      await expect(end).toBeVisible();
      await expect(end.locator(".final-headrow span").last()).toHaveText("祝儀（枚）");
      const total = events(name).find((e) => e.type === "game_end")!.chips_total!;
      const cells = await end.locator(".final-row:not(.final-headrow)").evaluateAll((rows) => rows.map((r) => [Number((r as HTMLElement).dataset.seat), r.querySelector(".final-chips")!.textContent]));
      expect(cells.sort((a, b) => Number(a[0]) - Number(b[0])).map((c) => c[1]), name).toEqual(total.map((c) => (c > 0 ? `+${c}` : String(c))));
    }
    expect(errors).toEqual([]);
  });

test("logs of the rules without chips (tenhou sanma, tenhou yonma, fever sanma) show no chips box and no chips column", async ({ page }, info) => {
  test.skip(info.project.name !== "stream", "大きさはこのテストの中で決める");
  test.setTimeout(240_000);
  await open(page);
  for (const name of ["sanma", "yonma", "fever"]) {
    await pick(page, name);
    for (const w of windows(name).slice(0, 6)) {
      await page.evaluate(({ n, k }) => window.__stream.hold(n, k), { n: w.at.event_idx, k: w.kyoku });
      await expect(page.locator("[data-part=result]"), name).toBeVisible();
      await expect(page.locator("[data-part=chips]"), name).toHaveCount(0);
    }
    await page.evaluate(() => window.__stream.finish());
    await expect(page.locator("[data-part=game-end]"), name).toBeVisible();
    await expect(page.locator("[data-part=game-end] .final-chips"), name).toHaveCount(0);
    expect(await page.locator("[data-part=game-end]").textContent(), name).not.toContain("祝儀");
  }
});
