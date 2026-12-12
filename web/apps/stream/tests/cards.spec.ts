// 判断カードの表（STREAM_UI §3.2.3。2026-12-12 オーナー：どのカードも同じ列・空欄・次の判断まで同じ中身）。本物の配信の牌譜 rl-s3-pt・rl-s3-u560 で確かめる。
// 第23版（2026-12-12 オーナー：カードを単純に）：読みの表に「見立て」の列がない、見出しに段位と想定ポイント、候補の表の最後の欄は想定pt差
// （value_outlook.vs_chosen_pt。rl-s3-pt は本物の欄のある配信の牌譜：2026-12-13）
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
  dist = join(app, `dist-test-cards-${info.workerIndex}`);
  execSync(`pnpm exec vite build --outDir ${dist} --emptyOutDir`, { cwd: app, stdio: "ignore" });
  run = mkdtempSync(join(tmpdir(), "mj-stream-cards-"));
  writeFileSync(join(run, "config.json"), JSON.stringify({ name: "s3" }));
  writeFileSync(join(run, "stats.jsonl"), JSON.stringify({ update: 560, time: T0, elapsed: 100, stage: "3", totals: { kyokus: 1000 }, play: { latest: { hora_rate: 0.27 } } }) + NL);
  for (const [id, fx] of [[PT, "rl-s3-pt"], [NOPT, "rl-s3-u560"]] as const) {
    const [u, name] = id.split("/") as [string, string];
    mkdirSync(join(run, "samples", u), { recursive: true });
    copyFileSync(join(fixtures, `${fx}.mjlog.jsonl`), join(run, "samples", u, `${name}.mjlog.jsonl`));
    copyFileSync(join(fixtures, `${fx}.annot.jsonl`), join(run, "samples", u, `${name}.annot.jsonl`));
  }
  // 7490 番台（Chrome が通さない番号・配信の 5180・8790 を避ける）
  const port = testPort(7470, info.workerIndex);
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
  await page.goto(`${base}/?bgm=0&se=0&speed=100000&hold=100000&anim=0`);
  await expect.poll(() => page.evaluate(() => window.__stream.current()), { timeout: 30_000 }).not.toBeNull();
  await page.evaluate((id) => window.__stream.pick(id), sample);
  await expect.poll(() => page.evaluate(() => window.__stream.current())).toBe(sample);
  return errors;
}

/** カードの中身（見出しの「いまの判断／前の判断」と、その色を除く）。席の帯の 3 枚 */
const cards = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("[data-part=decision-card]")].map((c) => ({
      seat: c.dataset.seat!,
      event: c.dataset.event ?? "",
      text: [...c.children].filter((x) => !x.classList.contains("dcard-head")).map((x) => (x as HTMLElement).innerText).join("\n") + "|" + [...c.querySelectorAll(".dcard-head > :not(.dcard-label)")].map((x) => (x as HTMLElement).innerText).join(" "),
      scores: "",
    })),
  );

// 2026-12-12 オーナー（STREAM_UI §3.2.3）：
// 1. どのカードも同じ列の表（読みの表・候補の表）。データがない所は行・列ごと省かずに空欄
// 2. 詳しい形・簡易の形の切り替えをやめる。カードの中身はその席の次の判断まで変わらない（ほかの席の判断では変わらない）
for (const k of ["first", "oorasu"] as const) {
  test(`2. a card keeps the same content until that seat's next decision, at every moment of the kyoku (${k})`, async ({ page }) => {
    test.setTimeout(240_000);
    const errors = await open(page, PT);
    const kyoku = k === "first" ? 0 : LAST_KYOKU;
    const seen = new Map<string, { text: string; at: number; score: string }>();
    const problems: string[] = [];
    let compared = 0;
    for (let e = 0; ; e++) {
      await page.evaluate(([ev, kk]) => window.__stream.hold(ev!, kk), [e, kyoku]);
      const v = await page.evaluate(() => window.__stream.view()!);
      if (v.event_idx < e || v.kyoku_idx !== kyoku) break;
      // 点差の言い方は今の持ち点の差で決まる（2026-12-11 オーナー）ので、持ち点が変わった（立直の供託）ときは別に数える
      const score = v.seats.map((s) => s.score).join(",");
      for (const c of await cards(page)) {
        const key = `${c.seat}:${c.event}`;
        const before = seen.get(key);
        if (!before) seen.set(key, { text: c.text, at: e, score });
        else if (before.score === score) {
          compared++;
          if (before.text !== c.text) problems.push(`seat ${c.seat} decision ${c.event}: changed between ${before.at} and ${e}`);
        }
      }
    }
    console.log(`${k}: ${seen.size} decisions, ${compared} comparisons`);
    expect(compared).toBeGreaterThan(100);
    expect(problems.slice(0, 10)).toEqual([]);
    expect(errors).toEqual([]);
  });
}

test("1. every card has the same columns; cells without data are left blank, never dropped (kita/call/skip rows, my own tenpai)", async ({ page }) => {
  test.setTimeout(240_000);
  const errors = await open(page, PT);
  const n = 3;
  let blankDeal = 0;
  let checked = 0;
  for (const kyoku of [0, 1, 2, LAST_KYOKU]) {
    const ds = await page.evaluate(async (kk) => {
      await window.__stream.hold(0, kk);
      return window.__stream.decisions();
    }, kyoku);
    for (const d of ds.filter((_, i) => i % 3 === 0)) {
      await page.evaluate(([ev, kk]) => window.__stream.hold(ev!, kk), [d.event, kyoku]);
      const r = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>("[data-part=decision-card]")].map((c) => ({
          head: [...c.querySelectorAll(".drow3-cols > *")].map((x) => x.textContent).join("|"),
          rowCells: [...c.querySelectorAll(".drow3:not(.drow3-cols)")].map((x) => x.children.length),
          vwCells: [...c.querySelectorAll(".vw-row")].map((x) => x.children.length),
          vwRows: c.querySelectorAll(".vw-row:not(.vw-head)").length,
          selfTenpai: c.querySelector<HTMLElement>(".vw-self .vw-t")?.innerText ?? null,
          blankDeals: [...c.querySelectorAll<HTMLElement>(".drow3:not(.drow3-cols)")].filter((x) => !/^(打|立直)/.test((x as HTMLElement).dataset.action ?? "") || x.querySelector(".drow3-deal")!.textContent === "").filter((x) => x.querySelector(".drow3-deal") && x.querySelector(".drow3-deal")!.textContent === "").length,
          actions: [...c.querySelectorAll<HTMLElement>(".drow3:not(.drow3-cols)")].map((x) => x.dataset.action ?? ""),
        })),
      );
      // どのカードも同じ見出し（列の並び）。候補の行は 6 つの欄、読みの表は 3 + 人数の欄（札・聴牌・和了・1位〜n位。第23版で見立ての列をやめた）、行は全員
      expect(new Set(r.map((x) => x.head)).size).toBe(1);
      expect(r[0]!.head).toBe("|||放銃|点差|想定pt差");
      for (const c of r) {
        expect(c.rowCells.every((x) => x === 6)).toBe(true);
        expect(c.vwCells.every((x) => x === 3 + n)).toBe(true);
        expect(c.vwRows).toBe(n);
        // 自分の行の聴牌は読まないので空欄（欄はある）
        expect(c.selfTenpai).toBe("");
        blankDeal += c.blankDeals;
        checked++;
      }
    }
  }
  console.log(`cards checked ${checked}, blank deal-in cells ${blankDeal}`);
  expect(checked).toBeGreaterThan(30);
  // 北抜き・鳴き・見送りなどの候補の行の放銃は空欄で残る
  expect(blankDeal).toBeGreaterThan(0);
  expect(errors).toEqual([]);
});

test("1. annotations without the points fields keep the same columns, with the gap and points cells blank", async ({ page }) => {
  const errors = await open(page, NOPT);
  await page.evaluate(() => window.__stream.hold(60, 0));
  const r = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("[data-part=decision-card]")].map((c) => ({
      head: [...c.querySelectorAll(".drow3-cols > *")].map((x) => x.textContent).join("|"),
      cells: [...c.querySelectorAll(".drow3:not(.drow3-cols)")].map((x) => x.children.length),
      vw: [...c.querySelectorAll(".vw-row")].map((x) => x.children.length),
    })),
  );
  expect(r).toHaveLength(3);
  expect(new Set(r.map((x) => x.head)).size).toBe(1);
  for (const c of r) {
    expect(c.cells.every((x) => x === 6)).toBe(true);
    expect(c.vw.every((x) => x === 6)).toBe(true);
  }
  // 段位と想定ポイント・想定pt差の欄はあるが空（vs_chosen_pt・expected_pt のない注釈。画面で引き算はしない）
  await expect(page.locator(".dcard-pt")).toHaveCount(3);
  await expect(page.locator("[data-part=expected-pt], [data-part=vs-chosen-pt]")).toHaveCount(0);
  expect(await page.locator(".dcard-pt").allInnerTexts()).toEqual(["", "", ""]);
  expect((await page.locator(".drow3:not(.drow3-cols) .drow3-rank").allInnerTexts()).every((t) => t === "")).toBe(true);
  expect(errors).toEqual([]);
});

const DAN: Record<string, string> = { "tenhou-sanma-7dan-tonnan": "七段", "tenhou-sanma-8dan-tonnan": "八段" };
const ptText = (v: number) => (Math.abs(v) < 0.05 ? "0.0pt" : `${v > 0 ? "" : "−"}${Math.abs(v).toFixed(1)}pt`);
const vsText = (v: number) => (Math.abs(v) < 0.05 ? "0.0" : `${v > 0 ? "+" : "−"}${Math.abs(v).toFixed(1)}`);

test("3. (v23) no outlook column; the head shows the seat's rank and expected points once; the last column is vs_chosen_pt as written (chosen 0.0)", async ({ page }) => {
  test.setTimeout(240_000);
  const errors = await open(page, PT);
  let checked = 0;
  let others = 0;
  for (const kyoku of [0, LAST_KYOKU]) {
    const ds = await page.evaluate(async (kk) => {
      await window.__stream.hold(0, kk);
      return window.__stream.decisions();
    }, kyoku);
    for (const d of ds.filter((_, i) => i % 4 === 0)) {
      await page.evaluate(([ev, kk]) => window.__stream.hold(ev!, kk), [d.event, kyoku]);
      const row = rows.find((r) => r.kyoku_idx === kyoku && r.event_idx === d.event && r.seat === d.seat);
      if (!row) continue;
      const card = page.locator(`.dcard[data-seat="${d.seat}"][data-event="${d.event}"]`);
      // 見立ての列はない
      await expect(card.locator(".vw-g")).toHaveCount(0);
      expect(await card.locator(".vw-head").innerText()).not.toContain("見立て");
      // 見出しに段位と想定ポイント（選んだ行動の value_outlook）が 1 つ
      const vo = row.predict!.candidates!.find((c) => c.action === row.decision)!.value_outlook!;
      await expect(card.locator("[data-part=expected-pt]")).toHaveCount(1);
      await expect(card.locator(".dcard-head [data-part=expected-pt]")).toHaveText(`${DAN[vo.preset!]}・想定 ${ptText(vo.expected_pt!)}`);
      // 候補の行の想定pt差：注釈の値のまま（選んだ行は 0.0）。指を合わせると局の始まりとの差と期待の着順
      for (const r of await card.locator(".drow3:not(.drow3-cols)").all()) {
        const act = (await r.getAttribute("data-action"))!;
        const c = row.predict!.candidates!.find((x) => x.action === act);
        const cell = r.locator(".drow3-rank");
        if (typeof c?.value_outlook?.vs_chosen_pt !== "number") {
          await expect(cell).toHaveText("");
          continue;
        }
        const v = c.value_outlook.vs_chosen_pt;
        await expect(cell).toHaveText(vsText(v));
        if (act === row.decision) expect(await cell.innerText()).toBe("0.0");
        else others++;
        await expect(cell).toHaveAttribute("data-sign", v > 0.05 ? "plus" : v < -0.05 ? "minus" : "zero");
        expect(await cell.getAttribute("title")).toContain(`局の始まりとの差 ${c.value_outlook.change_pt! > 0 ? "+" : ""}`);
        checked++;
      }
    }
  }
  console.log(`vs_chosen_pt cells checked ${checked} (${others} not chosen)`);
  expect(checked).toBeGreaterThan(20);
  expect(others).toBeGreaterThan(10);
  expect(errors).toEqual([]);
});

for (const [w, h] of [[1920, 1080], [2560, 1440], [1280, 720]] as const) {
  test(`3. (v23) nothing in the cards is cut at ${w}×${h}, at every decision of the first and last kyoku`, async ({ page }, info) => {
    test.skip(info.project.name !== "stream", "画面の大きさはこのテストの中で変える");
    test.setTimeout(240_000);
    await page.setViewportSize({ width: w, height: h });
    const errors = await open(page, PT);
    const cut: string[] = [];
    let n = 0;
    for (const kyoku of [0, LAST_KYOKU]) {
      const ds = await page.evaluate(async (kk) => {
        await window.__stream.hold(0, kk);
        return window.__stream.decisions();
      }, kyoku);
      for (const d of ds) {
        await page.evaluate(([ev, kk]) => window.__stream.hold(ev!, kk), [d.event, kyoku]);
        await page.evaluate(() => document.fonts.ready);
        cut.push(
          ...(await page.evaluate(() =>
            [...document.querySelectorAll<HTMLElement>("#seatband .dcard-head, #seatband .dcard-head > *, #seatband .drow3 > *, #seatband .vw-row > *")]
              .filter((e) => e.scrollWidth > e.clientWidth)
              .map((e) => `${e.className}「${e.textContent}」 ${e.scrollWidth}/${e.clientWidth}`),
          )),
        );
        n++;
      }
    }
    console.log(`${w}: ${n} moments`);
    expect(cut.slice(0, 10)).toEqual([]);
    expect(errors).toEqual([]);
  });
}

test("screenshots of the cards (1920×1080 and 2560×1440; the deciding seat and the others; blank cells)", async ({ page }, info) => {
  test.skip(info.project.name !== "stream", "写しは 1 つの project で撮る（比べない）");
  for (const [w, h] of [[1920, 1080], [2560, 1440]] as const) {
    await page.setViewportSize({ width: w, height: h });
    await open(page, PT);
    for (const [tag, k] of [["k0", 0], ["oorasu", LAST_KYOKU]] as const) {
      const ds = await page.evaluate(async (kk) => {
        await window.__stream.hold(0, kk);
        return window.__stream.decisions();
      }, k);
      // 3 席とも判断がそろった後の、後ろの方の判断 2 つ（今判断している席が替わる前と後）
      const i = Math.floor(ds.length * 0.7);
      for (const j of [i, i + 1]) {
        await page.evaluate(([ev, kk]) => window.__stream.hold(ev!, kk), [ds[j]!.event, k]);
        await page.locator("#seatband").screenshot({ path: info.outputPath(`cards-${tag}-${w}-${j - i}.png`) });
      }
    }
  }
});

// 重さ（STREAM_UI §3.10、2026-12-13 オーナー：案 A）：中身の変わらない席のカードは描き直さない。描き直し漏れがないこと
interface BandStep {
  /** 札とカードの要素をそのまま残した席 */
  kept: number[];
  /** 残したまま・替えたままの帯と、全部を描き直した帯が違う所 */
  stale: string | null;
  redrawn: number;
}
/** 今の帯の席に印を付けてから move をし、印の残った席と、全部を描き直した帯との違い（中身・位置・大きさ）を返す */
const bandStep = (page: Page, move: { event: number; kyoku: number } | null): Promise<BandStep> =>
  page.evaluate(async (m) => {
    const band = document.getElementById("seatband")!;
    const look = () => [band.innerHTML, [...band.querySelectorAll("*")].map((e) => { const b = e.getBoundingClientRect(); return `${e.className} ${b.x},${b.y},${b.width},${b.height}`; })] as const;
    if (m) {
      for (const e of band.children) (e as HTMLElement & { mark?: boolean }).mark = true;
      await window.__stream.hold(m.event, m.kyoku);
    }
    const kept = [...band.children].filter((e) => (e as HTMLElement & { mark?: boolean }).mark).map((e) => Number((e as HTMLElement).dataset.seat));
    const redrawn = window.__stream.bandRedrawn();
    const [html, rects] = look();
    window.__stream.redrawBand();
    const [html2, rects2] = look();
    const i = rects.findIndex((r, k) => r !== rects2[k]);
    const stale = html !== html2 ? "the content differs" : rects.length !== rects2.length || i >= 0 ? `${rects[i]} / ${rects2[i]}` : null;
    return { kept, stale, redrawn };
  }, move);

test("cards are reused while nothing in them changed and redrawn when it did: at every moment the band equals a full redraw", async ({ page }) => {
  test.setTimeout(240_000);
  const errors = await open(page, PT);
  const problems: string[] = [];
  let keptAll = 0;
  let moments = 0;
  let decisions = 0;
  for (const kyoku of [0, LAST_KYOKU]) {
    await page.evaluate((k) => window.__stream.hold(0, k), kyoku);
    for (let e = 1; ; e++) {
      const s = await bandStep(page, { event: e, kyoku });
      const v = await page.evaluate(() => window.__stream.view()!);
      if (v.event_idx < e || v.kyoku_idx !== kyoku) break;
      moments++;
      if (s.stale) problems.push(`${kyoku}:${e} stale: ${s.stale}`);
      if (s.kept.length + s.redrawn !== 3) problems.push(`${kyoku}:${e} kept ${s.kept} but redrew ${s.redrawn}`);
      keptAll += s.kept.length;
      for (const seat of [0, 1, 2]) {
        // 変わったら変わる：今の判断の席は必ず替わり、その判断を出す。前の手で「いまの判断」だった席も替わる（「前の判断」に）
        const now = rows.some((r) => r.kyoku_idx === kyoku && r.event_idx === e && r.seat === seat);
        const was = rows.some((r) => r.kyoku_idx === kyoku && r.event_idx === e - 1 && r.seat === seat);
        if (now) {
          decisions++;
          const shown = await page.locator(`.seatp[data-seat="${seat}"] .dcard`).getAttribute("data-event");
          if (shown !== String(e)) problems.push(`${kyoku}:${e} seat ${seat} shows ${shown}`);
        }
        if ((now || was) && s.kept.includes(seat)) problems.push(`${kyoku}:${e} seat ${seat} was kept though its decision changed`);
        // 次の判断まで同じ：持ち点・立直が変わりうるイベントのほかは、ほかの席の手では替わらない
        if (!now && !was && !s.kept.includes(seat) && !["reach", "reach_accepted", "hora", "ryukyoku"].includes(v.event_type)) problems.push(`${kyoku}:${e} ${v.event_type} seat ${seat} was redrawn for nothing`);
      }
    }
  }
  console.log(`reuse: ${moments} moments, ${decisions} decisions, kept ${keptAll} of ${moments * 3} seats`);
  expect(problems.slice(0, 10)).toEqual([]);
  expect(decisions).toBeGreaterThan(30);
  expect(keptAll / (moments * 3)).toBeGreaterThan(0.4);
  expect(errors).toEqual([]);
});

test("a kept card is never stale after a jump, another log, or another window size", async ({ page }, info) => {
  const errors = await open(page, PT);
  for (const [event, kyoku] of [[30, 0], [10, 0], [10, LAST_KYOKU], [40, LAST_KYOKU], [0, 1], [30, 0]] as const) expect((await bandStep(page, { event, kyoku })).stale, `${kyoku}:${event}`).toBeNull();
  await page.evaluate((id) => window.__stream.pick(id), NOPT);
  await expect.poll(() => page.evaluate(() => window.__stream.current())).toBe(NOPT);
  expect((await bandStep(page, { event: 30, kyoku: 0 })).stale).toBeNull();
  await page.evaluate((id) => window.__stream.pick(id), PT);
  await expect.poll(() => page.evaluate(() => window.__stream.current())).toBe(PT);
  expect((await bandStep(page, { event: 30, kyoku: 0 })).stale).toBeNull();
  // 大きさが変わると、中身が同じでも字の大きさを測り直す（画面は resize で描き直す）
  const own = info.project.use.viewport!;
  const fits = new Set<string>();
  for (const [width, height] of [[900, 900], [1280, 720], [1100, 900], [1920, 1080], [own.width, own.height]] as const) {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    expect((await bandStep(page, null)).stale, `${width}×${height}`).toBeNull();
    fits.add(await page.evaluate(() => [...document.querySelectorAll<HTMLElement>("#seatband .dcard-head, #seatband .dcard")].map((e) => `${e.dataset.tight ?? ""}${e.dataset.squeeze ?? ""}`).join(",")));
  }
  expect(fits.size, "the window sizes of this test need different font steps").toBeGreaterThan(1);
  expect(errors).toEqual([]);
});
