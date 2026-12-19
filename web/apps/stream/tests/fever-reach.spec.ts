// フィーバーリーチの掛け声（オーナー 2026-12-16、STREAM_UI §3.2.4）：宣言の印（牌譜の reach.fever ＝ 卓の fever_reach）があれば「フィーバーリーチ」、
// double なら「ダブルフィーバーリーチ」。今の形と固定レイアウトの両方で、どの席から見ても卓の枠（固定レイアウトは横のカードの内側）に収まる。
// 宣言牌にロンされた局でも掛け声は出て、フィーバーの帯・席の印は出ない。牌譜は本物のエンジンで作ったもの（web/apps/replay/tests/logs）
import { type ChildProcess, execSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { outside, watchShouts } from "../../replay/tests/shouts";
import { expect, test } from "./fixture";
import { testPort } from "./ports";

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, "..");
const NL = String.fromCharCode(10);
type Ev = { type: string; game_id: string; kyoku_idx: number; event_idx: number; actor: number; target?: number; pai: string; continues?: boolean; fever?: { double: boolean } };
const LOGS = { declared_ron: "fever-declared-ron", double: "fever-double" } as const;
// 牌譜 0.9（立直の後の抜きでフィーバーに入る・局が続くツモ和了）。本物のエンジンで作ったもの（tests/logs/make.mjs）
const V09 = { kita: "fever-kita", kita_double: "fever-kita-double", kita_ron: "fever-kita-ron" } as const;
const ALL = { ...LOGS, ...V09 };
type Name = keyof typeof ALL;
const text = (f: string) => readFileSync(Object.values(V09).includes(f as never) ? join(here, "logs", `${f}.mjlog.jsonl`) : join(app, "..", "replay", "tests", "logs", `${f}.mjlog.jsonl`), "utf8");
const events = (f: string) => text(f).trim().split(NL).map((l) => JSON.parse(l) as Ev);
const idOf = (name: Name) => `u0000010/mjpy-1-${Object.keys(ALL).indexOf(name) + 1}.fresh.sample`;

let run = "";
let dist = "";
let server: ChildProcess | null = null;
let base = "";

test.beforeAll(async ({}, info) => {
  dist = join(app, `dist-test-fr-${info.workerIndex}`);
  execSync(`pnpm exec vite build --outDir ${dist} --emptyOutDir`, { cwd: app, stdio: "ignore" });
  run = mkdtempSync(join(tmpdir(), "mj-stream-fr-"));
  writeFileSync(join(run, "config.json"), JSON.stringify({ name: "s3" }));
  writeFileSync(join(run, "stats.jsonl"), `${JSON.stringify({ update: 10, time: 1795860000, elapsed: 600, stage: "3", totals: { kyokus: 1000 }, play: { latest: { hora_rate: 0.2 } } })}${NL}`);
  for (const name of Object.keys(ALL) as Name[]) {
    const p = join(run, "samples", idOf(name));
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(`${p}.mjlog.jsonl`, text(ALL[name]));
    // 配信は注釈のある牌譜だけを流す。最初の打牌に 1 行付ける
    const cut = events(ALL[name]).find((e) => e.type === "dahai")!;
    const act = `dahai:${cut.pai}`;
    writeFileSync(`${p}.annot.jsonl`, JSON.stringify({ game_id: cut.game_id, kyoku_idx: cut.kyoku_idx, event_idx: cut.event_idx - 1, seat: cut.actor, decision: act, choices: [act], policy: [[act, 1]], model: "s3@u10" }) + NL);
  }
  const port = testPort(7340, info.workerIndex);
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

for (const layout of ["", "&layout=fixed"]) {
  test(`every reach is called as its mark says and the fever calls fit from any seat${layout ? " (fixed layout)" : ""}`, async ({ page }, info) => {
    test.setTimeout(180_000);
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    const shouts = await watchShouts(page);
    let seen = 0;
    for (const seat of [0, 1, 2]) {
      await page.goto(`${base}/?bgm=0&se=0&speed=2000&hold=100000&anim=1&seat=${seat}${layout}`);
      await expect.poll(() => page.evaluate(() => window.__stream.current()), { timeout: 30_000 }).not.toBeNull();
      for (const [name, file] of Object.entries(LOGS) as [keyof typeof LOGS, string][]) {
        await page.evaluate((id) => window.__stream.pick(id), idOf(name));
        await expect.poll(() => page.evaluate(() => window.__stream.current())).toBe(idOf(name));
        for (const e of events(file).filter((x) => x.type === "reach")) {
          const word = e.fever ? (e.fever.double ? "ダブルフィーバーリーチ" : "フィーバーリーチ") : "リーチ";
          await shouts(true);
          await page.evaluate(([n, k]) => window.__stream.stepTo(n!, k), [e.event_idx, e.kyoku_idx]);
          const got = (await shouts(true)).filter((s) => s.text.includes("リーチ"));
          expect(got.map((s) => [s.seat, s.text])).toEqual([[e.actor, word]]);
          if (!e.fever) continue;
          seen++;
          expect(outside(got), `${name} seat ${seat}`).toEqual([]);
          if (process.env.MJ_SHOTS) {
            await page.evaluate(() => document.getAnimations().forEach((a) => (a.pause(), (a.currentTime = 250))));
            await page.screenshot({ path: join(process.env.MJ_SHOTS, `stream-${name}-${info.project.name}-${seat}${layout ? "-fixed" : ""}.png`) });
          }
          if (name !== "declared_ron") continue;
          // 宣言牌にロンされた：宣言の印は残り、フィーバーには入っていない。帯・席の印も出ない
          await page.evaluate(([n, k]) => window.__stream.stepTo(n!, k), [e.event_idx + 2, e.kyoku_idx]);
          const v = await page.evaluate((a) => ({ type: window.__stream.view()!.event_type, reach: window.__stream.view()!.seats[a]!.fever_reach, on: window.__stream.view()!.seats.some((s) => !!s.fever) }), e.actor);
          expect(v).toEqual({ type: "hora", reach: { double: false }, on: false });
          await expect(page.locator(".fv-band, .fv-mark")).toHaveCount(0);
        }
      }
    }
    expect(seen).toBe(6);
    expect(errors).toEqual([]);
  });
}

// 牌譜 0.9 の表示（オーナー 2026-12-18・19、STREAM_UI §3.2.4）：
// ・抜きの行の kita.fever（卓では fever_reach がその行で入る・ダブルに変わる）で「抜き」→「（ダブル）フィーバーリーチ」を重ねずに順に
// ・局が続く和了の後、和了者の手は表のまま（配信はもともと全員の手が表。卓の状態の hand_open が立ち、手の部品は印も枠も付けない）
// ・局が続くツモ和了の後にツモ切りした和了牌（卓の状態の tsumo_hora）に、ロンの牌と同じ赤い枠。局の終わりまで残る
for (const layout of ["", "&layout=fixed"]) {
  test(`the kita that starts fever calls 抜き then the fever reach, and the tsumo win tile keeps the red frame${layout ? " (fixed layout)" : ""}`, async ({ page }) => {
    test.setTimeout(120_000);
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    const shouts = await watchShouts(page);
    await page.goto(`${base}/?bgm=0&se=0&speed=2000&hold=100000&anim=1&seat=0${layout}`);
    await expect.poll(() => page.evaluate(() => window.__stream.current()), { timeout: 30_000 }).not.toBeNull();
    let kitas = 0;
    for (const name of ["kita", "kita_double"] as const) {
      await page.evaluate((id) => window.__stream.pick(id), idOf(name));
      await expect.poll(() => page.evaluate(() => window.__stream.current())).toBe(idOf(name));
      const evs = events(V09[name]);
      for (const e of evs.filter((x) => x.type === "kita" && x.fever)) {
        await shouts(true);
        await page.evaluate(([n, k]) => window.__stream.stepTo(n!, k), [e.event_idx, e.kyoku_idx]);
        const word = e.fever!.double ? "ダブルフィーバーリーチ" : "フィーバーリーチ";
        // 2 つ目は 1 つ目が消えてから出る
        await expect.poll(async () => (await shouts()).map((s) => [s.seat, s.text]), { timeout: 10_000 }).toEqual([[e.actor, "抜き"], [e.actor, word]]);
        const got = await shouts(true);
        expect(outside(got)).toEqual([]);
        // 重ならない：2 つ目が出た瞬間に、同じ置き場に 1 つ目はもう無い。出た瞬間に控えた数で確かめる
        // （後から DOM を数えると、2 つ目も約 0.84 秒で消えるので、遅い機械では数える前に消えていた。CI 50446051847・50447255987）
        expect(got.map((s) => s.alongside)).toEqual([0, 0]);
        kitas++;
      }
      // 局が続くツモ和了：和了の行から手は表（hand_open）、次のツモ切りの牌に赤い枠、局の終わりまで残る
      const i = evs.findIndex((x) => x.type === "hora" && x.continues && x.actor === x.target);
      const h = evs[i]!;
      await page.evaluate(([n, k]) => window.__stream.stepTo(n!, k), [h.event_idx, h.kyoku_idx]);
      expect(await page.evaluate((a) => window.__stream.view()!.seats[a]!.hand_open, h.actor)).toBe(true);
      await expect(page.locator(`[data-key^="h:${h.actor}:"].tile-back, [data-key^="h:${h.actor}:"] .tile-back`)).toHaveCount(0);
      const cut = evs.slice(i + 1).find((x) => x.actor === h.actor && x.type === "dahai")!;
      await page.evaluate(([n, k]) => window.__stream.stepTo(n!, k), [cut.event_idx, cut.kyoku_idx]);
      const last = await page.evaluate((a) => window.__stream.view()!.seats[a]!.river.length - 1, h.actor);
      const tile = page.locator(`[data-key="r:${h.actor}:${last}"]`);
      await expect(tile).toHaveClass(/river-tsumo-hora/);
      expect(await page.evaluate((a) => window.__stream.view()!.seats[a]!.river.at(-1), h.actor)).toMatchObject({ pai: cut.pai, tsumo_hora: true });
      // 枠はロンの牌と同じ見た目
      const frame = await tile.evaluate((t) => {
        const r = document.createElement("span");
        r.className = "tile river-ron";
        t.parentElement!.append(r);
        const ron = getComputedStyle(r).outline;
        r.remove();
        return { own: getComputedStyle(t).outline, ron };
      });
      expect(frame.own).toBe(frame.ron);
      // 局の終わりの 1 つ前まで残り、ほかの河の牌に枠はない
      const endIdx = evs.slice(i).find((x) => x.type === "end_kyoku" || x.type === "ryukyoku" || (x.type === "hora" && !x.continues))!.event_idx - 1;
      await page.evaluate(([n, k]) => window.__stream.stepTo(n!, k), [endIdx, cut.kyoku_idx]);
      await expect(page.locator(".river-tsumo-hora")).toHaveCount(1);
      await expect(page.locator(`[data-key="r:${h.actor}:${last}"]`)).toHaveClass(/river-tsumo-hora/);
    }
    expect(kitas).toBe(2);
    expect(errors).toEqual([]);
  });
}

test("the kita that would start fever is ronned: both calls still come, the call mark stays to the end, and the fever never starts", async ({ page }) => {
  test.setTimeout(60_000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  const shouts = await watchShouts(page);
  await page.goto(`${base}/?bgm=0&se=0&speed=2000&hold=100000&anim=1&seat=0`);
  await expect.poll(() => page.evaluate(() => window.__stream.current()), { timeout: 30_000 }).not.toBeNull();
  await page.evaluate((id) => window.__stream.pick(id), idOf("kita_ron"));
  await expect.poll(() => page.evaluate(() => window.__stream.current())).toBe(idOf("kita_ron"));
  const evs = events(V09.kita_ron);
  const i = evs.findIndex((x) => x.type === "kita" && x.fever);
  const k = evs[i]!;
  expect(evs[i + 1]).toMatchObject({ type: "hora", target: k.actor, pai: k.pai });
  await shouts(true);
  await page.evaluate(([n, q]) => window.__stream.stepTo(n!, q), [k.event_idx, k.kyoku_idx]);
  // 立直の宣言の後のロンと同じく、掛け声は 2 つとも出る（オーナー 2026-12-19）
  await expect.poll(async () => (await shouts()).map((s) => s.text), { timeout: 10_000 }).toEqual(["抜き", "フィーバーリーチ"]);
  await page.evaluate(([n, q]) => window.__stream.stepTo(n!, q), [evs[i + 1]!.event_idx, k.kyoku_idx]);
  const look = () => page.evaluate((a) => {
    const v = window.__stream.view()!;
    return { type: v.event_type, reach: v.seats[a]!.fever_reach, on: v.seats.some((s) => !!s.fever), only: v.seats.some((s) => !!s.tsumogiri_only), open: v.seats.some((s) => s.hand_open) };
  }, k.actor);
  // 掛け声の印（fever_reach）はロンされても局の終わりまで残り、席の fever とほかの席の tsumogiri_only は入らない（LOG_FORMAT §4.7 の 211・212 行）
  expect(await look()).toEqual({ type: "hora", reach: { double: false }, on: false, only: false, open: false });
  const end = evs.find((x) => x.event_idx > k.event_idx && x.type === "kyoku_end")!;
  await page.evaluate(([n, q]) => window.__stream.stepTo(n!, q), [end.event_idx, k.kyoku_idx]);
  expect(await look()).toEqual({ type: "kyoku_end", reach: { double: false }, on: false, only: false, open: false });
  // フィーバー中の表示（fever から出す帯・席の印）は出ない
  await expect(page.locator(".fv-band, .fv-mark, .river-tsumo-hora")).toHaveCount(0);
  expect(errors).toEqual([]);
});
