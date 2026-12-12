// ③（半荘）の配信の見せ方（2026-12-10 オーナーの見直し。STREAM_UI §3.2.1）：
// ① 全員の点数の移動の形（「点 +1,230」）は出さない（2026-12-11 オーナー。見立ての帯は outlook3.spec）
// ② 放銃の合計と相手ごとの内訳を 1 列に　③ 候補の行の確信度の数字を消す（棒は残す。カードの右上の数字は残す）
// 牌譜は runs/s3 の u100 の自己対戦の半荘 1 つ（rl-s3-hanchan。注釈は画面で使わない欄を削ったもの）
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
const SAMPLE = "u0000100/mjpy-777-1100000040.fresh.greedy";
const MOCKED = "u0000090/mjpy-777-1100000041.fresh.greedy";

export interface Cand {
  action: string;
  deal_in?: number;
  deal_in_by?: number[];
  delta?: number[];
}
export interface Row {
  kyoku_idx: number;
  event_idx: number;
  seat: number;
  decision: string;
  predict?: { candidates?: Cand[]; winner?: number[]; reads?: { seat_rel: number; tenpai?: number }[] };
}
const annot: Row[] = readFileSync(join(fixtures, "rl-s3-hanchan.annot.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as Row);

let run = "";
let dist = "";
let server: ChildProcess | null = null;
let base = "";

test.beforeAll(async ({}, info) => {
  dist = join(app, `dist-test-s3-${info.workerIndex}`);
  execSync(`pnpm exec vite build --outDir ${dist} --emptyOutDir`, { cwd: app, stdio: "ignore" });
  run = mkdtempSync(join(tmpdir(), "mj-stream-s3-"));
  writeFileSync(join(run, "config.json"), JSON.stringify({ name: "s3" }));
  const row = (u: number) => JSON.stringify({ update: u, time: T0 + u * 40, elapsed: u * 40, stage: "3", totals: { kyokus: u * 1700 }, play: { latest: { hora_rate: 0.27, deal_in_rate: 0.13, riichi_rate: 0.36, call_rate: 0.3, avg_hora_points: 8400 } } });
  writeFileSync(join(run, "stats.jsonl"), `${Array.from({ length: 100 }, (_, i) => row(i + 1)).join("\n")}\n`);
  const d = join(run, "samples", "u0000100");
  mkdirSync(d, { recursive: true });
  for (const x of ["mjlog", "annot"]) copyFileSync(join(fixtures, `rl-s3-hanchan.${x}.jsonl`), join(d, `mjpy-777-1100000040.fresh.greedy.${x}.jsonl`));
  // 着順の予測（学習のセッションが足す予定の欄）の見せ方の案の写しのためだけの、仮の値を入れた写し（更新 90。値は見本で、意味はない）
  const m = join(run, "samples", "u0000090");
  mkdirSync(m, { recursive: true });
  copyFileSync(join(fixtures, "rl-s3-hanchan.mjlog.jsonl"), join(m, "mjpy-777-1100000041.fresh.greedy.mjlog.jsonl"));
  const MOCK = [[0.45, 0.35, 0.2], [0.3, 0.4, 0.3], [0.25, 0.25, 0.5]];
  // 着順の予測は注釈の rank（LOG_FORMAT §6.1：{probs, expected}。画面は計算しない）。値は見本
  const MOCK_EXP = [1.75, 2.0, 2.25];
  writeFileSync(
    join(m, "mjpy-777-1100000041.fresh.greedy.annot.jsonl"),
    annot.map((a) => JSON.stringify({ ...a, predict: a.predict ? { ...a.predict, candidates: a.predict.candidates?.map((c) => ({ ...c, rank: { probs: MOCK, expected: MOCK_EXP } })) } : undefined })).join(String.fromCharCode(10)) + String.fromCharCode(10),
  );
  // 6697 番は Chrome が通さない（ERR_UNSAFE_PORT。CI の worker 7 で当たった）ので 6790 番台に
  const port = testPort(6790, info.workerIndex);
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

async function open(page: Page, query = "", sample = SAMPLE): Promise<string[]> {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  await page.goto(`${base}/?bgm=0&speed=100000&hold=100000&anim=0${query}`);
  await expect.poll(() => page.evaluate(() => window.__stream.current()), { timeout: 30_000 }).toBe(SAMPLE);
  if (sample !== SAMPLE) {
    await page.evaluate((id) => window.__stream.pick(id), sample);
    await expect.poll(() => page.evaluate(() => window.__stream.current())).toBe(sample);
  }
  return errors;
}

/** 放銃の確率の内訳が一番多い判断（局・イベント）：写しに使う */
function busiest(): { kyoku: number; event: number } {
  let best = { kyoku: 0, event: 0, n: -1 };
  for (const a of annot) {
    const n = (a.predict?.candidates ?? []).filter((c) => (c.deal_in ?? 0) >= 0.03).length;
    if (n > best.n) best = { kyoku: a.kyoku_idx, event: a.event_idx, n };
  }
  return best;
}

test("screenshots (1920×1080 and 2560×1440)", async ({ page }, info) => {
  test.skip(info.project.name !== "stream", "写しは 1 つの project で撮る（比べない）");
  const at = busiest();
  // 案：放銃の内訳（stack／inline）× 着順の予測（dist：確率の並び／exp：期待の着順。仮の値の写し MOCKED で）
  for (const [dealby, rankview] of [["stack", "-"], ["inline", "exp"]] as const) {
    for (const [w, h] of [[1920, 1080], [2560, 1440]] as const) {
      await page.setViewportSize({ width: w, height: h });
      await open(page, `&dealby=${dealby}&rankview=${rankview}`, MOCKED);
      await page.evaluate(([e, k]) => window.__stream.hold(e!, k), [at.event, at.kyoku]);
      await page.screenshot({ path: info.outputPath(`s3-${dealby}-${rankview}-${w}.png`) });
      await page.locator("#seatband").screenshot({ path: info.outputPath(`s3-band-${dealby}-${rankview}-${w}.png`) });
    }
  }
});

/** 画面の位置の記録（layout-stable.spec.ts と同じ見方） */
async function snap(page: Page) {
  return page.evaluate(() => {
    const v = window.__stream.view()!;
    const at: Record<string, [number, number]> = {};
    const r2 = (x: number) => Math.round(x * 2) / 2;
    for (const e of document.querySelectorAll<HTMLElement>("#table [data-key]")) {
      const b = e.getBoundingClientRect();
      at[e.dataset.key!] = [r2(b.left + b.width / 2), r2(b.top + b.height / 2)];
    }
    const kita: Record<string, [number, number]> = {};
    for (const e of document.querySelectorAll<HTMLElement>("#table .kita")) {
      const seat = e.closest<HTMLElement>("[data-seat]")?.dataset.seat;
      const b = e.getBoundingClientRect();
      if (seat !== undefined) kita[seat] = [r2(b.left + b.width / 2), r2(b.top + b.height / 2)];
    }
    // 他家の帯の牌の幅（帯に入りきらなくなると、render-2d が全員の帯の牌をそろえて縮める）
    const tw: Record<string, string> = {};
    for (const e of document.querySelectorAll<HTMLElement>("#table .strip[data-seat]")) tw[e.dataset.seat!] = e.style.getPropertyValue("--tw");
    // 下の席の手牌と晒した牌のかたまり（2026-12-12 オーナー：手牌・副露・北を 1 つのかたまりで卓の中央に。REPLAY_UI §3.1）
    const row = document.querySelector("#table .self-row")!.getBoundingClientRect();
    const board = document.querySelector("#table [data-part=board]")!.getBoundingClientRect();
    const stage = document.querySelector("#table .stage")!.getBoundingClientRect();
    const melds = document.querySelector("#table .self-row .self-melds")?.getBoundingClientRect();
    const geo = { row: (row.left + row.right) / 2, board: (board.left + board.right) / 2, inRow: !!melds && melds.left >= row.left - 0.5 && melds.right <= row.right + 0.5, stageL: stage.left, stageR: stage.right, rowL: row.left, rowR: row.right };
    return { kyoku: v.kyoku_idx, event: v.event_idx, type: v.event_type, actor: v.actor, hands: v.seats.map((s) => s.hand), melds: v.seats.map((s) => s.melds.map((m) => m.type)), at, kita, tw, geo };
  });
}

test("on the stream too, hands, melds and the north slot do not move as tiles are drawn, discarded and called", async ({ page }) => {
  test.setTimeout(300_000);
  const errors = await open(page);
  const kyokus = await page.evaluate(() => window.__stream.kyokus());
  const same = (a?: [number, number], b?: [number, number]) => !!a && !!b && Math.abs(a[0] - b[0]) <= 1 && Math.abs(a[1] - b[1]) <= 1;
  const problems: string[] = [];
  const seen = new Set<string>();
  /** 他家の帯の牌が縮んだ時点（そのときは帯の牌が全部動く。帯が伸びる鳴き・槓・北抜きのときだけのはず） */
  const resized: string[] = [];
  for (let k = 0; k < kyokus; k++) {
    await page.evaluate((x) => window.__stream.hold(0, x), k);
    let before = await snap(page);
    for (let e = 1; ; e++) {
      await page.evaluate(([ev, x]) => window.__stream.hold(ev!, x), [e, k]);
      const after = await snap(page);
      if (after.event !== e || after.kyoku !== before.kyoku) break;
      seen.add(after.type);
      const where = `${k}:${e} ${after.type}`;
      // 手牌と晒した牌のかたまりは卓の中央、副露・北の置き場は手牌と同じ行の中、画面の外に出ない
      const g = after.geo;
      if (Math.abs(g.row - g.board) > 2) problems.push(`${where}: the hand block is not centred (${g.row} vs ${g.board})`);
      if (!g.inRow || g.rowL < g.stageL - 0.5 || g.rowR > g.stageR + 0.5) problems.push(`${where}: the melds leave the hand row (${JSON.stringify(g)})`);
      const shrunk = Object.keys(after.tw).some((x) => after.tw[x] !== before.tw[x]);
      if (shrunk) resized.push(where);
      // 既定の案 B（REPLAY_UI §3.1、2026-12-12 オーナーの決定）：暗槓・大明槓は枠からはみ出すので、その席のかたまりは中央に寄せ直す（動いてよい）
      const kanSeat = after.type === "ankan" || after.type === "daiminkan" ? after.actor : null;
      for (let seat = 0; seat < before.hands.length; seat++) {
        if (shrunk && after.tw[String(seat)] !== undefined) continue;
        if (seat === kanSeat) continue;
        const h0 = before.hands[seat]!;
        const h1 = after.hands[seat]!;
        let i = 0;
        while (i < h0.length && i < h1.length && h0[i] === h1[i]) i++;
        for (let j = 0; j < i; j++) if (before.at[`h:${seat}:${j}`] && !same(before.at[`h:${seat}:${j}`], after.at[`h:${seat}:${j}`])) problems.push(`${where}: hand h:${seat}:${j}`);
        const kakan = after.type === "kakan" && after.actor === seat ? after.melds[seat]!.indexOf("kakan") : -1;
        for (const key of Object.keys(before.at).filter((x) => x.startsWith(`m:${seat}:`))) if (key !== `m:${seat}:${kakan}` && !same(before.at[key], after.at[key])) problems.push(`${where}: meld ${key}`);
        if (before.kita[seat] && !same(before.kita[seat], after.kita[seat])) problems.push(`${where}: kita ${seat}`);
      }
      before = after;
    }
  }
  for (const t of ["tsumo", "dahai", "kita", "pon", "ankan", "kakan"]) expect([...seen], t).toContain(t);
  expect(problems.slice(0, 20)).toEqual([]);
  console.log(`opponent strips shrank at: ${resized.join(", ") || "none"}`);
  for (const r of resized) expect(r).toMatch(/ (pon|chi|daiminkan|ankan|kakan|kita|kyoku_start)$/);
  expect(errors).toEqual([]);
});

test("① the everyone's-point-move form (「点 +1,230」) is never shown, even when the annotation has delta (2026-12-11 owner)", async ({ page }) => {
  const errors = await open(page);
  for (const k of [0, 3, 6]) {
    await page.evaluate((x) => window.__stream.hold(0, x), k);
    const decisions = await page.evaluate(() => window.__stream.decisions());
    const d = decisions[Math.floor(decisions.length / 2)]!;
    await page.evaluate(([e, x]) => window.__stream.hold(e!, x), [d.event, k]);
    await expect(page.locator("[data-part=decision-card]").first()).toBeVisible();
    // delta はあるが gap・rank はない注釈：見立ての帯も出さず、カードは放銃だけ
    await expect(page.locator("[data-part=outlook-delta], [data-part=outlook], [data-part=outlook-strip], [data-part=gap], [data-part=change-pt], [data-part=rank-exp]")).toHaveCount(0);
    await expect(page.locator(".seatp-head")).not.toContainText(["点"]);
  }
  expect(errors).toEqual([]);
});

test("① an annotation with rank but no gap shows everyone's rank probabilities inside the deciding seat's card, without gap wording (mocked rank values)", async ({ page }) => {
  const errors = await open(page, "", MOCKED);
  const at = busiest();
  await page.evaluate(([e, k]) => window.__stream.hold(e!, k), [at.event, at.kyoku]);
  // 見立ての帯は出さない（2026-12-11 オーナー）。今判断している席のカードの中に、全員の着順の確率
  await expect(page.locator("[data-part=outlook-strip], [data-part=viewer]")).toHaveCount(0);
  const ol = page.locator(`[data-part=decision-card][data-event="${at.event}"] [data-part=seat-outlook]`);
  await expect(ol).toHaveCount(1);
  await expect(ol.locator("[data-part=gap]")).toHaveCount(0);
  const rowsEl = ol.locator(".vw-row:not(.vw-head)");
  await expect(rowsEl).toHaveCount(3);
  const MOCK = [[0.45, 0.35, 0.2], [0.3, 0.4, 0.3], [0.25, 0.25, 0.5]];
  const texts = await rowsEl.evaluateAll((rs) => rs.map((r) => [...r.querySelectorAll("[data-part=rank-prob]")].map((c) => c.textContent).join(" ")));
  expect(texts.sort()).toEqual(MOCK.map((r) => r.map((p) => `${Math.round(p * 100)}%`).join(" ")).sort());
  expect(errors).toEqual([]);
});

test("② ③ the deal-in total and the per-opponent breakdown sit in one column without overlapping the bar; rows have no confidence numbers", async ({ page }) => {
  const errors = await open(page);
  const at = busiest();
  await page.evaluate(([e, k]) => window.__stream.hold(e!, k), [at.event, at.kyoku]);
  // ③ 候補の行の確信度の数字はない（棒は残る）。カードの右上の、選んだ行動の数字は残す
  await expect(page.locator(".drow-p")).toHaveCount(0);
  expect(await page.locator(".drow-reads .drow-bar").count()).toBeGreaterThan(0);
  // 見出しの右：価値（小さく）と選んだ行動の確率（2026-12-12 から全部のカードで同じ）
  await expect(page.locator("[data-part=decision-card] .dcard-p").first()).toHaveText(/^(価値 [+-]\d\.\d\d)?\d+%$/);
  // ② 合計と内訳が 1 行（同じ欄）で、棒と重ならず、カードからはみ出さない
  // カードに入りきらず隠した行（読みと見立ての表がカードに入ったので。fitCards）は除く
  const rows = await page.locator(".drow-withby:not([hidden])").evaluateAll((els) =>
    els.map((r) => {
      const bar = r.querySelector(".drow-bar")!.getBoundingClientRect();
      const deal = r.querySelector(".drow3-deal")!.getBoundingClientRect();
      const card = r.closest("[data-part=decision-card]")!.getBoundingClientRect();
      const by = r.querySelector("[data-part=deal-in-by]");
      const dealEl = r.querySelector(".drow3-deal") as HTMLElement;
      return { cut: dealEl.scrollWidth > dealEl.clientWidth + 1, barW: bar.width, overlap: deal.left < bar.right - 0.5, out: deal.right > card.right + 0.5, text: (r.querySelector(".drow3-deal") as HTMLElement).innerText.replace(/\s+/g, ""), by: !!by, oneLine: deal.height < 2 * parseFloat(getComputedStyle(r).fontSize) * 1.6 };
    }),
  );
  expect(rows.length).toBeGreaterThanOrEqual(4);
  for (const r of rows) {
    expect(r.overlap, r.text).toBe(false);
    expect(r.cut, `${r.text}: the deal-in column is cut`).toBe(false);
    // 2026-12-12 から、どのカードも ③ のカードと同じ列（棒は決まった幅 0.7rem：1080 で約 16px）
    expect(r.barW, `${r.text}: the bar keeps some width`).toBeGreaterThan(10);
    expect(r.out, r.text).toBe(false);
    // 2026-12-12 から：列の見出しが「放銃」、内訳は風と値（「2%西<1%・東2%」）
    if (r.by) expect(r.text).toMatch(/^(<1|\d+)%[東南西](<1|\d+)%・[東南西](<1|\d+)%$/);
  }
  expect(errors).toEqual([]);
});

test("the bottom hand's reserved row sits in the middle of the table on the stream", async ({ page }) => {
  await open(page);
  await page.evaluate(() => window.__stream.hold(10, 0));
  const c = await page.evaluate(() => {
    const r = document.querySelector("#table .self-row")!.getBoundingClientRect();
    const b = document.querySelector("#table [data-part=board]")!.getBoundingClientRect();
    const t = document.querySelector("#table")!.getBoundingClientRect();
    return { row: r.left + r.width / 2, board: b.left + b.width / 2, gapL: r.left - t.left, gapR: t.right - r.right };
  });
  expect(Math.abs(c.row - c.board)).toBeLessThanOrEqual(2);
  // 取っておく幅が卓の幅いっぱいにならない（いっぱいだと中央でも手牌が左端に寄って見える。1ca936c の時の配信の画面）
  expect(Math.min(c.gapL, c.gapR)).toBeGreaterThan(20);
});
