// 同梱の字体（@mj/fonts の Noto Sans JP。STREAM_UI §3.14）：配信の字（今の形・固定の形の両方）は、PC の字体ではなく同梱の字で描く。
// CI の Linux（Noto Sans CJK JP が入っている）と OBS の Windows（入っていない）とで字の幅が同じになるように。
// Chrome が実際にその字を描いた字体（CDP の CSS.getPlatformFontsForNode）を、カード・卓・学習の欄・状況の行で確かめる。
// 字の幅は、決まった文字列の幅を OS ごとに記録した値と比べる。同じ字体でも OS で幅が違う（Linux は字の送りが整数の px、太字は Windows より狭い。2026-12-14 の実測、STREAM_UI §3.14）
import { type ChildProcess, execSync, spawn } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Page, expect, test } from "./fixture";
import { testPort } from "./ports";

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, "..");
const fixtures = join(app, "..", "replay", "public", "fixtures");
const PT = "u0000560/mjpy-9090-5409.fresh.greedy";

let run = "";
let dist = "";
let server: ChildProcess | null = null;
let base = "";

test.beforeAll(async ({}, info) => {
  dist = join(app, `dist-test-font-${info.workerIndex}`);
  execSync(`pnpm exec vite build --outDir ${dist} --emptyOutDir`, { cwd: app, stdio: "ignore" });
  run = mkdtempSync(join(tmpdir(), "mj-stream-font-"));
  writeFileSync(join(run, "config.json"), JSON.stringify({ name: "s3" }));
  writeFileSync(join(run, "stats.jsonl"), `${JSON.stringify({ update: 560, time: 1795860000, elapsed: 168000, stage: "3", totals: { kyokus: 896000 }, play: { latest: { hora_rate: 0.27 } } })}\n`);
  const [u, name] = PT.split("/") as [string, string];
  mkdirSync(join(run, "samples", u), { recursive: true });
  copyFileSync(join(fixtures, "rl-s3-pt.mjlog.jsonl"), join(run, "samples", u, `${name}.mjlog.jsonl`));
  copyFileSync(join(fixtures, "rl-s3-pt.annot.jsonl"), join(run, "samples", u, `${name}.annot.jsonl`));
  const port = testPort(7460, info.workerIndex);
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

test.beforeEach(({}, info) => {
  test.skip(info.project.name !== "stream", "1920×1080 の project でだけ");
});

async function open(page: Page, query: string): Promise<{ fontRequests: string[] }> {
  const fontRequests: string[] = [];
  page.on("request", (r) => {
    if (r.resourceType() === "font" || /\.woff2?($|\?)/.test(r.url())) fontRequests.push(r.url());
  });
  await page.goto(`${base}/?bgm=0&se=0&speed=100000&hold=100000&anim=0${query}`);
  await expect.poll(() => page.evaluate(() => window.__stream.current()), { timeout: 30_000 }).toBe(PT);
  // 東 1 局で、3 席とも判断があり、席 0 が打牌を選ぶ時点（手牌ごとの確率が出る）
  await page.evaluate(() => window.__stream.hold(11, 0));
  return { fontRequests };
}

/** 選んだ要素の字を Chrome が実際に描いた字体（名前と、web の字体か） */
async function usedFonts(page: Page, selectors: string[]): Promise<Record<string, string[]>> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("DOM.enable");
  await cdp.send("CSS.enable");
  const { root } = await cdp.send("DOM.getDocument", { depth: -1 });
  const out: Record<string, string[]> = {};
  for (const [i, sel] of selectors.entries()) {
    // 字を直に持つ一番初めの要素（札・中央の板は、字が子の要素にある）
    await page.evaluate(([s, k]) => {
      const top = document.querySelector(s!);
      const has = (e: Element) => [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim() !== "");
      const hit = top && (has(top) ? top : [...top.querySelectorAll("*")].find(has));
      hit?.setAttribute("data-font-probe", k!);
    }, [sel, String(i)]);
    const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector: `[data-font-probe="${i}"]` });
    expect(nodeId, `${sel} exists`).toBeGreaterThan(0);
    const { fonts } = await cdp.send("CSS.getPlatformFontsForNode", { nodeId });
    // 可変の字体の既定の名前は「Noto Sans JP Thin」と出る（同じ web の字体）
    out[sel] = [...new Set(fonts.map((f) => `${f.familyName.replace(/ Thin$/, "")}${f.isCustomFont ? " (web)" : ""}`))];
  }
  return out;
}

const WEB = ["Noto Sans JP (web)"];

for (const [label, query, selectors] of [
  ["the current form", "", ["#seatband .dcard-head .dcard-label", "#seatband .drow3 .act-verb", "#seatband .drow3-rank", "#table .plate", "#table .center", "#status .stat .v", "#head"]],
  ["?layout=fixed", "&layout=fixed", ["#fx .fxb .dcard-head .dcard-label", "#fx .fxb .drow3 .act-verb", "#fx .fxb .drow3-rank", "#fxScreen .plate", "#fxScreen .center", "#status .stat .v", "#fxStatus .fxs-mode", "#fxProbs .fxp"]],
] as const) {
  test(`${label}: every text is drawn with the bundled Noto Sans JP, loaded from the stream itself`, async ({ page }) => {
    const { fontRequests } = await open(page, query);
    await expect(page.locator("body")).toHaveAttribute("data-font", "true");
    const used = await usedFonts(page, [...selectors]);
    expect(used).toEqual(Object.fromEntries(selectors.map((s) => [s, WEB])));
    // 外から読まない：配信のサーバーの woff2 を 1 つだけ
    expect(fontRequests.length).toBe(1);
    expect(fontRequests[0]!.startsWith(base)).toBe(true);
  });
}

test("?font=system keeps the PC's fonts (to compare)", async ({ page }) => {
  const { fontRequests } = await open(page, "&font=system");
  expect(await page.evaluate(() => document.body.dataset.font ?? null)).toBeNull();
  expect(fontRequests).toEqual([]);
});

/** 字の幅（px、16px の字。0.1 に丸める。0.5px までの差は許す）。OS ごと：win32 は 2026-12-14 に手元の Windows で記録 */
const WIDTHS: Record<string, Record<string, number>> = {
  win32: {"400 ツモ切り":64,"400 八段・想定 −11.4pt":139.2,"400 七段・想定 1.6pt":121.4,"400 最新の AI（u560）":134.4,"400 46:40:00":62.2,"400 896,000":57.7,"400 西 +2,584 東 +3,183":140.5,"400 麻雀 AI 学習中":101.6,"700 ツモ切り":64,"700 八段・想定 −11.4pt":143.1,"700 七段・想定 1.6pt":124.2,"700 最新の AI（u560）":137.7,"700 46:40:00":67,"700 896,000":61.8,"700 西 +2,584 東 +3,183":147.7,"700 麻雀 AI 学習中":102.8},
  // 2026-12-14 に CI（ubuntu-24.04）で記録（写しのワークフローの一時の枝 probe-font、run 49279687178）
  linux: {"400 ツモ切り":64,"400 八段・想定 −11.4pt":140,"400 七段・想定 1.6pt":122,"400 最新の AI（u560）":136,"400 46:40:00":62,"400 896,000":58,"400 西 +2,584 東 +3,183":142,"400 麻雀 AI 学習中":103,"700 ツモ切り":64,"700 八段・想定 −11.4pt":141,"700 七段・想定 1.6pt":123,"700 最新の AI（u560）":136,"700 46:40:00":64,"700 896,000":59,"700 西 +2,584 東 +3,183":144,"700 麻雀 AI 学習中":103},
};

test("text widths match the values recorded for this OS", async ({ page }) => {
  test.skip(!WIDTHS[process.platform] && !process.env.MJ_FONT_RECORD, "記録した OS（win32・linux）でだけ");
  await open(page, "&layout=fixed");
  const texts = ["ツモ切り", "八段・想定 −11.4pt", "七段・想定 1.6pt", "最新の AI（u560）", "46:40:00", "896,000", "西 +2,584 東 +3,183", "麻雀 AI 学習中"];
  const got = await page.evaluate((ts) => {
    const out: Record<string, number> = {};
    for (const w of [400, 700]) {
      for (const t of ts) {
        const s = document.createElement("span");
        s.style.cssText = `position:absolute;white-space:nowrap;font-size:16px;font-weight:${w};font-family:"Noto Sans JP";font-variant-numeric:tabular-nums`;
        s.textContent = t;
        document.body.append(s);
        out[`${w} ${t}`] = Math.round(s.getBoundingClientRect().width * 10) / 10;
        s.remove();
      }
    }
    return out;
  }, texts);
  if (process.env.MJ_FONT_RECORD) console.log(JSON.stringify(got));
  else for (const [k, v] of Object.entries(WIDTHS[process.platform]!)) expect(Math.abs(got[k]! - v), `${k}: ${got[k]} vs ${v}`).toBeLessThanOrEqual(0.5);
  expect(Object.keys(WIDTHS[process.platform]!).length || process.env.MJ_FONT_RECORD).toBeTruthy();
});

/** カードの見出し・候補の行の部品の幅（固定の形、東 1 局の event 11、1920×1080 の座標の px。0.5 に丸める）。OS ごと（WIDTHS と同じ） */
const CARD_WIDTHS: Record<string, Record<string, number>> = {
  win32: {"seat 2 head .dcard-label":13.5,"seat 2 head .act":41.5,"seat 2 head .dcard-pt":67,"seat 2 head .dcard-p":106.5,"seat 2 row .drow-rank":16.5,"seat 2 row .act":83.5,"seat 2 row .drow-bar":70.5,"seat 2 row .drow3-deal":0,"seat 2 row .drow3-gap":113,"seat 2 row .drow3-rank":61,"seat 2 head .dcard-pt cut":0,"seat 0 head .dcard-label":27,"seat 0 head .act":41.5,"seat 0 head .dcard-pt":75.5,"seat 0 head .dcard-p":106.5,"seat 0 row .drow-rank":16.5,"seat 0 row .act":83.5,"seat 0 row .drow-bar":70.5,"seat 0 row .drow3-deal":0,"seat 0 row .drow3-gap":87.5,"seat 0 row .drow3-rank":61,"seat 0 head .dcard-pt cut":0,"seat 1 head .dcard-label":13.5,"seat 1 head .act":41.5,"seat 1 head .dcard-pt":83.5,"seat 1 head .dcard-p":106.5,"seat 1 row .drow-rank":16.5,"seat 1 row .act":83.5,"seat 1 row .drow-bar":70.5,"seat 1 row .drow3-deal":0,"seat 1 row .drow3-gap":124,"seat 1 row .drow3-rank":61,"seat 1 head .dcard-pt cut":0},
  // CI 49715538872 のログの値。点差の欄（drow3-gap）だけは 2026-12-18 の「得・損」の形で、win32 で測った値（前の形は 2 つの OS で同じ値だった）
  linux: {"seat 2 head .dcard-label":14,"seat 2 head .act":41,"seat 2 head .dcard-pt":67,"seat 2 head .dcard-p":107.5,"seat 2 row .drow-rank":16.5,"seat 2 row .act":83,"seat 2 row .drow-bar":70.5,"seat 2 row .drow3-deal":0,"seat 2 row .drow3-gap":113,"seat 2 row .drow3-rank":61,"seat 2 head .dcard-pt cut":0,"seat 0 head .dcard-label":28,"seat 0 head .act":41,"seat 0 head .dcard-pt":75,"seat 0 head .dcard-p":107.5,"seat 0 row .drow-rank":16.5,"seat 0 row .act":83,"seat 0 row .drow-bar":70.5,"seat 0 row .drow3-deal":0,"seat 0 row .drow3-gap":87.5,"seat 0 row .drow3-rank":61,"seat 0 head .dcard-pt cut":0,"seat 1 head .dcard-label":14,"seat 1 head .act":41,"seat 1 head .dcard-pt":83,"seat 1 head .dcard-p":107.5,"seat 1 row .drow-rank":16.5,"seat 1 row .act":83,"seat 1 row .drow-bar":70.5,"seat 1 row .drow3-deal":0,"seat 1 row .drow3-gap":124,"seat 1 row .drow3-rank":61,"seat 1 head .dcard-pt cut":0},
};

test("the cards' headers and candidate rows match the widths recorded for this OS", async ({ page }) => {
  const want = CARD_WIDTHS[process.platform];
  await open(page, "&layout=fixed&seat=0");
  const got = await page.evaluate(() => {
    const out: Record<string, number> = {};
    const k = document.getElementById("fx")!.getBoundingClientRect().width / 1920;
    for (const card of document.querySelectorAll<HTMLElement>("#fx .fxb [data-part=decision-card]")) {
      const seat = card.dataset.seat;
      const put = (name: string, e: Element | null) => {
        if (e) out[`seat ${seat} ${name}`] = Math.round((e.getBoundingClientRect().width / k) * 2) / 2;
      };
      for (const part of [".dcard-label", ".act", ".dcard-pt", ".dcard-p"]) put(`head ${part}`, card.querySelector(`.dcard-head > ${part}`));
      const row = card.querySelector(".drow3:not(.drow3-cols)");
      for (const part of [".drow-rank", ".act", ".drow-bar", ".drow3-deal", ".drow3-gap", ".drow3-rank"]) put(`row ${part}`, row?.querySelector(`:scope > ${part}`) ?? null);
      // 想定pt の字が欄の幅より長いか（切れている：§3.2.3 の縮め方。案は STREAM_UI §3.14）
      const pt = card.querySelector<HTMLElement>(".dcard-head > .dcard-pt");
      if (pt) out[`seat ${seat} head .dcard-pt cut`] = pt.scrollWidth > pt.clientWidth + 1 ? 1 : 0;
    }
    return out;
  });
  if (process.env.MJ_FONT_RECORD || !want) console.log(`CARD_WIDTHS ${process.platform} ${JSON.stringify(got)}`); // 記録のない OS では値を出す（CI のログから写す）
  else {
    // 同じ OS の中で 1px を超えてずれたら、字体か詰め方が変わった
    expect(Object.keys(got).sort()).toEqual(Object.keys(want).sort());
    for (const [k, v] of Object.entries(want)) expect(Math.abs(got[k]! - v), `${k}: ${got[k]} vs ${v}`).toBeLessThanOrEqual(1);
  }
  expect(Object.keys(got).length).toBeGreaterThan(20);
});
