// ③ の判断カードを想定ポイントで（2026-12-11 オーナー。STREAM_UI §3.2.1）。本物の配信の牌譜（rl-s3-pt：s3@u560 の半荘 9 局、
// 七段と八段の席がある。注釈の value_outlook に preset・expected_pt・change_pt〔LOG_FORMAT §6.1〕）で確かめる。
// 第23版（2026-12-12 オーナー：カードを単純に）：
// ・候補の行の最後の欄は想定pt差（value_outlook.vs_chosen_pt：選んだ手との差、選んだ行は 0.0。正は緑・負は赤）。
//   指を合わせると局の始まりとの差（change_pt）と期待の着順。値は本物の欄（2026-12-13。前は仮の値の写し）
// ・カードの見出しに、その席の想定ポイント（expected_pt）を 1 つ。段位（preset から言い換え）は名前の行に 1 回だけ（2026-12-16）
// ・pt の欄がない注釈（rl-s3-u560）は想定pt差も段位も空欄（指を合わせると期待の着順）
import { type ChildProcess, execSync, spawn } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Page, expect, test } from "@playwright/test";
import { testPort } from "./ports";

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, "..");
const fixtures = join(app, "..", "replay", "public", "fixtures");
const T0 = 1795860000;
const NL = String.fromCharCode(10);
const PT = "u0000560/mjpy-9090-5409.fresh.greedy";
const NOPT = "u0000560/mjpy-9090-5268.fresh.greedy";

interface VO {
  expected: number;
  change: number;
  preset?: string;
  expected_pt?: number;
  change_pt?: number;
  vs_chosen_pt?: number;
}
interface Cand {
  action: string;
  rank?: { probs: number[][]; expected: number[] };
  value_outlook?: VO;
}
interface Row {
  kyoku_idx: number;
  event_idx: number;
  seat: number;
  decision: string;
  policy?: [string, number][];
  predict?: { candidates?: Cand[] };
}
const rows: Row[] = readFileSync(join(fixtures, "rl-s3-pt.annot.jsonl"), "utf8").trim().split(NL).map((l) => JSON.parse(l) as Row);
const LAST_KYOKU = Math.max(...rows.map((r) => r.kyoku_idx));

let run = "";
let dist = "";
let server: ChildProcess | null = null;
let base = "";

test.beforeAll(async ({}, info) => {
  dist = join(app, `dist-test-pt-${info.workerIndex}`);
  execSync(`pnpm exec vite build --outDir ${dist} --emptyOutDir`, { cwd: app, stdio: "ignore" });
  run = mkdtempSync(join(tmpdir(), "mj-stream-pt-"));
  writeFileSync(join(run, "config.json"), JSON.stringify({ name: "s3" }));
  writeFileSync(join(run, "stats.jsonl"), JSON.stringify({ update: 560, time: T0, elapsed: 100, stage: "3", totals: { kyokus: 1000 }, play: { latest: { hora_rate: 0.27 } } }) + NL);
  for (const [id, fx] of [[PT, "rl-s3-pt"], [NOPT, "rl-s3-u560"]] as const) {
    const [u, name] = id.split("/") as [string, string];
    mkdirSync(join(run, "samples", u), { recursive: true });
    copyFileSync(join(fixtures, `${fx}.mjlog.jsonl`), join(run, "samples", u, `${name}.mjlog.jsonl`));
    copyFileSync(join(fixtures, `${fx}.annot.jsonl`), join(run, "samples", u, `${name}.annot.jsonl`));
  }
  // 7490 番台（Chrome が通さない番号・配信の 5180・8790 を避ける）
  const port = testPort(7490, info.workerIndex);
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

async function open(page: Page, sample: string): Promise<string[]> {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(`${base}/?bgm=0&speed=100000&hold=100000&anim=0`);
  await expect.poll(() => page.evaluate(() => window.__stream.current()), { timeout: 30_000 }).not.toBeNull();
  await page.evaluate((id) => window.__stream.pick(id), sample);
  await expect.poll(() => page.evaluate(() => window.__stream.current())).toBe(sample);
  return errors;
}

/** その局で、3 席とも候補のある判断がそろい、一番新しい判断に候補が 3 つ以上ある時点（局の後ろの方） */
function moment(all: Row[], kyoku: number): { kyoku: number; event: number; last: Row } {
  for (const a of [...all].reverse()) {
    if (a.kyoku_idx !== kyoku || !a.predict?.candidates || (a.policy?.length ?? 0) < 3) continue;
    const before = all.filter((b) => b.kyoku_idx === kyoku && b.event_idx <= a.event_idx && b.predict?.candidates);
    if (new Set(before.map((b) => b.seat)).size === 3) return { kyoku, event: a.event_idx, last: a };
  }
  throw new Error(`no moment in kyoku ${kyoku}`);
}
async function hold(page: Page, m: { kyoku: number; event: number }) {
  await page.evaluate(([e, k]) => window.__stream.hold(e!, k), [m.event, m.kyoku]);
}
const ptText = (v: number) => (Math.abs(v) < 0.05 ? "±0.0pt" : `${v > 0 ? "+" : "−"}${Math.abs(v).toFixed(1)}pt`);
const vsText = (v: number) => (Math.abs(v) < 0.05 ? "0.0" : `${v > 0 ? "+" : "−"}${Math.abs(v).toFixed(1)}`);
const DAN: Record<string, string> = { "tenhou-sanma-7dan-tonnan": "七段", "tenhou-sanma-8dan-tonnan": "八段", "tenhou-sanma-9dan-tonnan": "九段" };

for (const which of ["first kyoku", "oorasu"] as const) {
  test(`cards show each candidate's points against the chosen action (vs_chosen_pt), each card head the rank and expected points of its own seat (${which})`, async ({ page }) => {
    const errors = await open(page, PT);
    const m = moment(rows, which === "oorasu" ? LAST_KYOKU : 0);
    await hold(page, m);
    // 判断した席の段位と想定ポイント（選んだ候補の expected_pt）は、そのカードの見出しに 1 つだけ（第23版。読みの表には置かない）
    const chosen = m.last.predict!.candidates!.find((c) => c.action === m.last.decision)!;
    const vo = chosen.value_outlook!;
    const mine = page.locator(`.dcard[data-seat="${m.last.seat}"] [data-part=expected-pt]`);
    await expect(mine).toHaveCount(1);
    await expect(page.locator(`.dcard[data-seat="${m.last.seat}"] .dcard-head [data-part=expected-pt]`)).toHaveText(`想定 ${ptText(vo.expected_pt!).replace("+", "")}`);
    await expect(page.locator("[data-part=seat-outlook] [data-part=expected-pt], [data-part=outlook-strip]")).toHaveCount(0);
    // どのカードも、その席の注釈の想定ポイント（自分の分）
    for (const card of await page.locator("[data-part=decision-card]").all()) {
      const seat = Number(await card.getAttribute("data-seat"));
      const a = [...rows].reverse().find((r) => r.seat === seat && r.predict?.candidates && r.kyoku_idx === m.kyoku && r.event_idx <= m.event)!;
      const c = a.predict!.candidates!.find((x) => x.action === a.decision)!;
      await expect(card.locator("[data-part=expected-pt]")).toHaveText(`想定 ${ptText(c.value_outlook!.expected_pt!).replace("+", "")}`);
      // 段位は見出しではなく、名前の行に 1 回だけ（2026-12-14 オーナー）
      await expect(card).not.toContainText("段");
      await expect(page.locator(`.seatp[data-seat="${seat}"] .seatp-head [data-part=seat-rank]`)).toHaveText(DAN[c.value_outlook!.preset!]!);
    }
    // カード：どの候補の行も想定pt差（vs_chosen_pt のまま。選んだ行は 0.0）。指を合わせると局の始まりとの差（change_pt）と期待の着順
    let checked = 0;
    for (const card of await page.locator("[data-part=decision-card]").all()) {
      const seat = Number(await card.getAttribute("data-seat"));
      const a = [...rows].reverse().find((r) => r.seat === seat && r.predict?.candidates && r.kyoku_idx === m.kyoku && r.event_idx <= m.event)!;
      await expect(card.locator(".drow3-cols span").last()).toHaveText("想定pt差");
      for (const r of await card.locator(".drow3:not(.drow3-cols)").filter({ visible: true }).all()) {
        const c = a.predict!.candidates!.find((x) => x.action === (r.getAttribute("data-action") as unknown as string));
        const act = (await r.getAttribute("data-action"))!;
        const cand = a.predict!.candidates!.find((x) => x.action === act) ?? c;
        const vs = cand?.value_outlook?.vs_chosen_pt;
        if (typeof vs !== "number") continue;
        const el = r.locator("[data-part=vs-chosen-pt]");
        await expect(el).toHaveText(vsText(vs));
        if (act === a.decision) await expect(el).toHaveText("0.0");
        await expect(el).toHaveAttribute("data-sign", vs > 0.05 ? "plus" : vs < -0.05 ? "minus" : "zero");
        expect(await el.getAttribute("title")).toContain(`局の始まりとの差 ${ptText(cand!.value_outlook!.change_pt!)}`);
        expect(await el.getAttribute("title")).toContain(`期待の着順 ${cand!.rank!.expected[0]!.toFixed(2)}`);
        checked++;
        // 1 行でカードに収まる（セルの中身が左右にはみ出さない）
        const fits = await r.evaluate((e) => {
          const rb = e.getBoundingClientRect();
          return rb.right <= e.closest(".dcard")!.getBoundingClientRect().right + 0.5 && [...e.children].every((c) => {
            const cb = c.getBoundingClientRect();
            return c.scrollWidth <= c.clientWidth + 1 && cb.right <= rb.right + 0.5 && [...c.querySelectorAll("*")].every((d) => d.getBoundingClientRect().left >= cb.left - 0.5);
          });
        });
        if (!fits) console.log("NOFIT", act, JSON.stringify(await r.evaluate((e) => [Math.round(e.getBoundingClientRect().width), getComputedStyle(e).gridTemplateColumns, [...e.children].map((c) => [c.className, Math.round(c.getBoundingClientRect().left), Math.round(c.clientWidth), c.scrollWidth, Math.round(Math.min(...[...c.querySelectorAll("*")].map((d) => d.getBoundingClientRect().left), 1e9))])])));
        expect(fits, act).toBe(true);
      }
    }
    // 1280×720 は候補が 2 つ（3 枚で 6 行ほど）
    expect(checked).toBeGreaterThanOrEqual(4);
    expect(errors).toEqual([]);
  });
}

test("the rank of each seat's preset is shown in Japanese (七段・八段); both appear in this hanchan", async ({ page }) => {
  const errors = await open(page, PT);
  await hold(page, moment(rows, 0));
  const ranks = page.locator(".seatp-head [data-part=seat-rank]");
  await expect(ranks).toHaveCount(3);
  const seen = new Set(await ranks.allTextContents());
  // 席の設定なので、まだ判断のない配牌の時点から出ていて、局が進んでも変わらない
  const at = async () => page.evaluate(() => [...document.querySelectorAll<HTMLElement>(".seatp")].map((e) => `${e.dataset.seat}${e.querySelector("[data-part=seat-rank]")?.textContent}`).sort());
  const first = await at();
  await hold(page, { kyoku: LAST_KYOKU, event: 1 });
  expect(await at()).toEqual(first);
  expect([...seen].sort()).toEqual(["七段", "八段"]);
  expect(errors).toEqual([]);
});

test("annotations without the pt fields leave the vs-chosen points and the rank/points of the head blank (the same columns; expected rank on hover)", async ({ page }) => {
  const errors = await open(page, NOPT);
  await hold(page, { kyoku: 0, event: 60 });
  await expect(page.locator("[data-part=vs-chosen-pt], [data-part=expected-pt], [data-part=change-pt], [data-part=rank-exp], [data-part=seat-rank]")).toHaveCount(0);
  await expect(page.locator(".drow3-cols span").last()).toHaveText("想定pt差");
  const titles = await page.locator(".drow3:not(.drow3-cols) .drow3-rank").evaluateAll((es) => es.map((e) => [e.textContent, e.getAttribute("title") ?? ""]));
  expect(titles.length).toBeGreaterThan(3);
  expect(titles.every(([t]) => t === "")).toBe(true);
  expect(titles.some(([, t]) => /期待の着順 [0-9.]+/.test(t!))).toBe(true);
  expect(errors).toEqual([]);
});

test("the longest gaps (overtaking both ways, 5 digits) and the head's rank and expected points stay inside the deciding seat's card at 1920, 2560 and 1280 (smaller head font if needed, never cut)", async ({ page }) => {
  const errors = await open(page, PT);
  const m = moment(rows, LAST_KYOKU);
  await hold(page, m);
  const v = await page.evaluate(() => window.__stream.view()!);
  const me = v.seats[m.last.seat]!.score;
  // 下の相手は今の差 + 15,000 点で逆転、上の相手には今の差 + 15,000 点で逆転される（5 桁の言い方）
  const gap = [1, 2].map((r) => {
    const d = me - v.seats[(m.last.seat + r) % 3]!.score;
    return d < 0 ? -d + 15000 : -(d + 15000);
  });
  const u = "u0000570";
  const name = "mjpy-9090-5409-long.fresh.greedy";
  mkdirSync(join(run, "samples", u), { recursive: true });
  copyFileSync(join(fixtures, "rl-s3-pt.mjlog.jsonl"), join(run, "samples", u, `${name}.mjlog.jsonl`));
  const changed = rows.map((r) => (r === m.last ? { ...r, predict: { ...r.predict, candidates: r.predict!.candidates!.map((c) => (c.action === r.decision ? { ...c, gap } : c)) } } : r));
  writeFileSync(join(run, "samples", u, `${name}.annot.jsonl`), changed.map((r) => JSON.stringify(r)).join(NL) + NL);
  await expect.poll(async () => {
    await page.evaluate((x) => window.__stream.pick(x), `${u}/${name}`);
    return page.evaluate(() => window.__stream.current());
  }, { timeout: 15_000 }).toBe(`${u}/${name}`);
  await hold(page, m);
  const ol = page.locator(`.dcard[data-seat="${m.last.seat}"] [data-part=seat-outlook]`);
  // 言い方は選んだ行の点差に指を合わせたときの文（第23版）
  const titles = (await page.locator(`.dcard[data-seat="${m.last.seat}"] .drow-chosen [data-part=gap] .gp-opp`).evaluateAll((es) => es.map((e) => e.getAttribute("title")))).join(" ");
  expect(titles).toContain("逆転される");
  expect(titles).toContain("を逆転");
  await expect(page.locator(`.dcard[data-seat="${m.last.seat}"] .dcard-head [data-part=expected-pt]`)).toBeVisible();
  for (const [w, h] of [[1920, 1080], [2560, 1440], [1280, 720]] as const) {
    await page.setViewportSize({ width: w, height: h });
    for (const widen of process.platform === "linux" ? [false] : [false, true]) {
      // Linux の字の幅（約 7% 広い）を Windows で確かめる：字を広げて描き直す（描くときに 1 回測って字の段・折り返しを決める）
      if (widen) await page.addStyleTag({ content: ".vw, .drow3, .dcard-head { letter-spacing: 0.05em !important; }" });
      await hold(page, m);
      const fit = await ol.evaluate((e) => {
        const c = e.closest(".dcard")!;
        const card = c.getBoundingClientRect();
        // 放銃は 2 段（合計・相手ごと）：scrollHeight は字の箱の余白（行の高さの外）まで数えるので、段の高さの合計で見る（字そのものは no-cut.spec）
        const tall = (g: HTMLElement) => (g.classList.contains("drow3-deal") ? [...g.children].reduce((h, x) => h + (x as HTMLElement).offsetHeight, 0) : g.scrollHeight);
        const cells = [...c.querySelectorAll<HTMLElement>(".vw-row > *, .drow3:not(.drow3-cols) > *, .dcard-head > *")];
        return {
          cut: cells.filter((g) => g.scrollWidth > g.clientWidth || tall(g) > g.clientHeight + 1).map((g) => `${g.textContent} ${g.scrollWidth}x${g.scrollHeight}/${g.clientWidth}x${g.clientHeight}`),
          inside: Math.max(e.getBoundingClientRect().bottom, ...[...c.querySelectorAll(".drow3")].map((r) => r.getBoundingClientRect().bottom)) <= card.bottom + 0.5,
          tight: c.querySelector<HTMLElement>(".dcard-head")!.dataset.tight ?? "0",
        };
      });
      console.log(`long gaps ${w}${widen ? " widened" : ""}: head tight ${fit.tight}`);
      expect(fit.cut, `${w}${widen ? " widened" : ""}`).toEqual([]);
      expect(fit.inside).toBe(true);
    }
    await page.reload();
    await page.evaluate((x) => window.__stream.pick(x), `${u}/${name}`);
    await expect.poll(() => page.evaluate(() => window.__stream.current())).toBe(`${u}/${name}`);
  }
  expect(errors).toEqual([]);
});

test("screenshots of the points view on the real stream log (1920×1080 and 2560×1440, first kyoku and oorasu)", async ({ page }, info) => {
  test.skip(info.project.name !== "stream", "写しは 1 つの project で撮る（比べない）");
  for (const [w, h] of [[1920, 1080], [2560, 1440]] as const) {
    for (const [tag, k] of [["k0", 0], ["oorasu", LAST_KYOKU]] as const) {
      await page.setViewportSize({ width: w, height: h });
      await open(page, PT);
      await hold(page, moment(rows, k));
      await page.screenshot({ path: info.outputPath(`pt-${tag}-${w}.png`) });
      await page.locator("#seatband").screenshot({ path: info.outputPath(`pt-band-${tag}-${w}.png`) });
    }
  }
});
