// ③ の点の予測の見せ方（2026-12-10・11 オーナー。STREAM_UI §3.2.1）。本物の配信の牌譜（s3@u560 の半荘、rl-s3-u560：
// 配信の牌譜を作るサーバーが作った局。注釈は画面で使う欄だけに削ったもの。gap・rank・value_outlook は LOG_FORMAT §6.1 のまま）で確かめる。
// ・各相手と何点詰まる・開くか（gap と今の持ち点の上下で言い方を決める）は、候補の行の点差に指を合わせたときの文（第23版で読みの表の
//   「見立て」の列をやめた：点差は候補の表の選んだ行と同じ値で重複していた）。全員の 1〜3 位の確率はその席のカードの読みの表
// ・どのカードも同じ表。候補ごとに放銃・点差・想定pt差（この牌譜には vs_chosen_pt がないので空欄、指を合わせると期待の着順）を 1 行で
// ・全員の点数の移動をそのまま並べる形（「点 +16,758」）は、どの注釈でも出さない。欄のない注釈では放銃だけ
import { type ChildProcess, execSync, spawn } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Page, expect, test } from "./fixture";
import { testPort } from "./ports";

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, "..");
const fixtures = join(app, "..", "replay", "public", "fixtures");
const T0 = 1795860000;
const NL = String.fromCharCode(10);
const REAL = "u0000560/mjpy-9090-5268.fresh.greedy";
const OLD = "u0000100/mjpy-777-1100000060.fresh.greedy";
const WIND: Record<string, string> = { E: "東", S: "南", W: "西", N: "北" };
const ARROW: Record<number, string> = { 0: "↓", 1: "→", 2: "↑", 3: "←" };

interface Cand {
  action: string;
  deal_in?: number;
  gap?: number[];
  rank?: { probs: number[][]; expected: number[] };
  value_outlook?: { expected: number; change: number };
}
interface Row {
  kyoku_idx: number;
  event_idx: number;
  seat: number;
  decision: string;
  policy?: [string, number][];
  value?: number;
  predict?: { candidates?: Cand[] };
}
const real: Row[] = readFileSync(join(fixtures, "rl-s3-u560.annot.jsonl"), "utf8").trim().split(NL).map((l) => JSON.parse(l) as Row);

let run = "";
let dist = "";
let server: ChildProcess | null = null;
let base = "";

test.beforeAll(async ({}, info) => {
  dist = join(app, `dist-test-outlook3-${info.workerIndex}`);
  execSync(`pnpm exec vite build --outDir ${dist} --emptyOutDir`, { cwd: app, stdio: "ignore" });
  run = mkdtempSync(join(tmpdir(), "mj-stream-outlook3-"));
  writeFileSync(join(run, "config.json"), JSON.stringify({ name: "s3" }));
  writeFileSync(join(run, "stats.jsonl"), JSON.stringify({ update: 560, time: T0, elapsed: 100, stage: "3", totals: { kyokus: 1000 }, play: { latest: { hora_rate: 0.27 } } }) + NL);
  for (const [id, fx] of [[REAL, "rl-s3-u560"], [OLD, "rl-s3-hanchan"]] as const) {
    const [u, name] = id.split("/") as [string, string];
    mkdirSync(join(run, "samples", u), { recursive: true });
    for (const x of ["mjlog", "annot"]) copyFileSync(join(fixtures, `${fx}.${x}.jsonl`), join(run, "samples", u, `${name}.${x}.jsonl`));
  }
  // 7390 番台（Chrome が通さない番号・配信の 5180・8790 を避ける）
  const port = testPort(7390, info.workerIndex);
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

/** その局で、3 席とも候補のある判断がすでにあり、一番新しい判断に候補が 3 つ以上ある時点（局の後ろの方） */
function moment(rows: Row[], kyoku: number): { kyoku: number; event: number; last: Row } {
  for (const a of [...rows].reverse()) {
    if (a.kyoku_idx !== kyoku || !a.predict?.candidates || (a.policy?.length ?? 0) < 3) continue;
    const before = rows.filter((b) => b.kyoku_idx === kyoku && b.event_idx <= a.event_idx && b.predict?.candidates);
    if (new Set(before.map((b) => b.seat)).size === 3) return { kyoku, event: a.event_idx, last: a };
  }
  throw new Error(`no moment in kyoku ${kyoku}`);
}
const LAST_KYOKU = Math.max(...real.map((r) => r.kyoku_idx));
const num = (v: number) => Math.round(Math.abs(v)).toLocaleString("ja-JP");

async function hold(page: Page, rows: Row[], kyoku: number) {
  const m = moment(rows, kyoku);
  await page.evaluate(([e, k]) => window.__stream.hold(e!, k), [m.event, m.kyoku]);
  const view = await page.evaluate(() => window.__stream.view()!);
  const viewSeat = (await page.evaluate(() => window.__stream.seat()))!;
  const tag = (s: number) => `${ARROW[(s - viewSeat + 3) % 3 === 0 ? 0 : (s - viewSeat + 3) % 3 === 1 ? 1 : 3]}${WIND[view.seats[s]!.wind]}`;
  const score = (s: number) => view.seats[s]!.score;
  return { ...m, view, tag, score, chosen: m.last.predict!.candidates!.find((c) => c.action === m.last.decision)! };
}

/** 言い方（2026-12-11 オーナーの決定：4 つ、同じ持ち点、0、逆転する・される） */
function phrase(opp: string, gap: number, me: number, them: number): string {
  if (Math.round(gap) === 0) return `${opp}との差は変わらない`;
  const n = `${num(gap)} 点`;
  const diff = me - them;
  if (diff === 0) return gap > 0 ? `${opp}から ${n}抜け出す` : `${opp}に ${n}抜け出される`;
  if (gap > 0) return diff < 0 ? (gap > -diff ? `${opp}を逆転（${n}詰める）` : `${opp}に ${n}詰める`) : `${opp}を ${n}引き離す`;
  return diff > 0 ? (-gap > diff ? `${opp}に逆転される（${n}詰められる）` : `${opp}に ${n}詰められる`) : `${opp}に ${n}離される`;
}

for (const which of ["first kyoku", "oorasu"] as const) {
  test(`the deciding seat's card (${which}) holds its own forecast: how many points each gap closes or opens (on the chosen row), everyone's rank probabilities; nothing outside the cards`, async ({ page }) => {
    const errors = await open(page, REAL);
    const { last, tag, score, chosen } = await hold(page, real, which === "oorasu" ? LAST_KYOKU : 0);
    // 2026-12-11 オーナー：推測の値はすべてその席のカードの中に。見立ての帯・名前の行の読みは出さない
    await expect(page.locator("[data-part=outlook-strip], [data-part=viewer], [data-part=reads]")).toHaveCount(0);
    const ol = page.locator(`.dcard[data-seat="${last.seat}"] [data-part=seat-outlook]`);
    await expect(ol).toHaveCount(1);
    // 第23版：読みの表に「見立て」の列はない。点差の言い方は、候補の表の選んだ行の点差に指を合わせたときの文
    await expect(ol.locator("[data-part=gap], .vw-g")).toHaveCount(0);
    const chosenGap = page.locator(`.dcard[data-seat="${last.seat}"] .drow-chosen [data-part=gap] .gp-opp`);
    for (let i = 0; i < 2; i++) {
      const t = (last.seat + i + 1) % 3;
      await expect(chosenGap.nth(i)).toHaveAttribute("title", phrase(tag(t), chosen.gap![i]!, score(last.seat), score(t)));
      await expect(ol.locator(`.vw-row[data-seat="${t}"] .vw-tag`)).toHaveText(tag(t));
    }
    for (let s = 0; s < 3; s++) {
      const rel = (s - last.seat + 3) % 3;
      const row = ol.locator(`.vw-row[data-seat="${s}"]`);
      await expect(row.locator("[data-part=rank-prob]")).toHaveText(chosen.rank!.probs[rel]!.map((p) => (p >= 0.995 ? "100%" : p < 0.005 ? "<1%" : `${Math.round(p * 100)}%`)));
      expect(await row.getAttribute("title")).toContain(`期待の着順 ${chosen.rank!.expected[rel]!.toFixed(2)}`);
    }
    // 自分の行が先頭
    await expect(ol.locator(".vw-row:not(.vw-head)").first()).toHaveAttribute("data-seat", String(last.seat));
    // 全員の点数の移動の形（「点 +16,758」）は出さない。名前の行には推測の値（%・点）を置かない
    await expect(page.locator("[data-part=outlook-delta], [data-part=outlook]")).toHaveCount(0);
    await expect(page.locator(".seatp-head")).not.toContainText(["点"]);
    await expect(page.locator(".seatp-head")).not.toContainText(["%"]);
    expect(errors).toEqual([]);
  });
}

test("cards: every card is the same table (no full/simple switch); each candidate shows deal-in, the gap per opponent (得 good for that seat in green, 損 bad in red) and the vs-chosen points cell (blank here, expected rank on hover) on one line", async ({ page }) => {
  const errors = await open(page, REAL);
  // CI（Linux）の字は Windows より幅がある（2026-12-11 にここで落ちた）。手元でも同じ所を確かめるため、カードの字を 6% 広げて確かめる
  // Linux では字そのものが広いので広げない（広げると二重に数える。pt.spec と同じ）
  if (process.platform !== "linux") await page.addStyleTag({ content: ".dcard { letter-spacing: 0.06em; }" });
  const { last, kyoku, tag, score } = await hold(page, real, LAST_KYOKU);
  // 2026-12-12 オーナー：詳しい形・簡易の形の切り替えはしない。どのカードも同じ列（見出しの行の並びが同じ）、候補の数も同じ
  const heads = await page.locator("[data-part=decision-card] .drow3-cols").evaluateAll((es) => es.map((e) => [...e.children].map((c) => c.textContent).join("|")));
  expect(heads).toHaveLength(3);
  expect(new Set(heads).size).toBe(1);
  const per = page.viewportSize()!.height > 800 ? 3 : 2;
  for (const card of await page.locator("[data-part=decision-card]").all()) {
    const seat = Number(await card.getAttribute("data-seat"));
    const a = [...real].reverse().find((r) => r.seat === seat && r.predict?.candidates && r.event_idx <= last.event_idx && r.kyoku_idx === kyoku)!;
    const rows = card.locator(".drow3:not(.drow3-cols)");
    await expect(rows).toHaveCount(Math.min(per, a.policy!.length));
    // どの行も 6 つの欄（データがない所は空欄）、どの行にも確信度の棒
    expect(await rows.evaluateAll((es) => es.map((e) => e.children.length))).toEqual(Array(await rows.count()).fill(6));
    await expect(card.locator(".drow-bar i")).toHaveCount(await rows.count());
    await expect(card.locator(".dcard-value")).toHaveCount(typeof a.value === "number" ? 1 : 0);
    const inCard = await card.evaluate((c) => [...c.querySelectorAll(".drow3")].every((r) => r.getBoundingClientRect().bottom <= c.getBoundingClientRect().bottom + 0.5));
    expect(inCard).toBe(true);
    // 隠した行はない（候補の数で調整する。全部のカードで同じ数）
    await expect(card.locator(".drow3[hidden]")).toHaveCount(0);
    for (const r of await rows.filter({ visible: true }).all()) {
      const act = (await r.getAttribute("data-action"))!;
      const c = a.predict!.candidates!.find((x) => x.action === act);
      if (!c) continue;
      // 想定pt差：この牌譜には vs_chosen_pt がないので空欄（画面で引き算はしない）。指を合わせると期待の着順（rank.expected[0]）
      const rk = r.locator(".drow3-rank");
      await expect(rk).toHaveText("");
      expect(await rk.getAttribute("title")).toContain(`期待の着順 ${c.rank!.expected[0]!.toFixed(2)}`);
      // 点差：相手ごと、「東 得1,200」「南 損800」（自分にとっての得・損。2026-12-18）と色、指を合わせると言い方の文（詰まるか開くか）
      const g = r.locator("[data-part=gap] .gp-opp");
      for (let i = 0; i < 2; i++) {
        const t = (seat + i + 1) % 3;
        const v = c.gap![i]!;
        await expect(g.nth(i)).toHaveText(`${tag(t).slice(1)} ${Math.round(v) === 0 ? "±0" : `${v > 0 ? "得" : "損"}${num(v)}`}`);
        await expect(g.nth(i)).toHaveCSS("color", Math.round(v) === 0 ? "rgb(195, 194, 183)" : v > 0 ? "rgb(127, 217, 154)" : "rgb(255, 138, 128)");
        expect(await g.nth(i).getAttribute("title")).toBe(phrase(tag(t), v, score(seat), score(t)));
      }
      // 候補 1 つの行に並び（放銃だけ合計と相手ごとの 2 段、2026-12-16。縦の真ん中はそろう）、カードの中に収まる
      // 中身のあるセルだけ（ツモ・北抜きなどの候補は放銃が空）
      const boxes = await r.locator(".drow3-deal, .drow3-gap, .drow3-rank").evaluateAll((es) => es.filter((e) => e.textContent).map((e) => e.getBoundingClientRect()).map((b) => [b.top + b.height / 2, b.height]));
      expect(Math.max(...boxes.map((b) => b[0]!)) - Math.min(...boxes.map((b) => b[0]!))).toBeLessThan(4);
      expect(Math.max(...boxes.map((b) => b[1]!))).toBeLessThan(34);
      const fits = await r.evaluate((e) => {
        const rb = e.getBoundingClientRect();
        return rb.right <= e.closest(".dcard")!.getBoundingClientRect().right + 0.5 && [...e.children].every((c) => {
          const cb = c.getBoundingClientRect();
          return c.scrollWidth <= c.clientWidth + 1 && cb.right <= rb.right + 0.5 && [...c.querySelectorAll("*")].every((d) => d.getBoundingClientRect().left >= cb.left - 0.5);
        });
      });
      expect(fits).toBe(true);
    }
  }
  expect(errors).toEqual([]);
});

test("annotations without gap/rank show only the deal-in, never the everyone's-point-move form", async ({ page }) => {
  const errors = await open(page, OLD);
  await page.evaluate(() => window.__stream.hold(60, 0));
  await expect(page.locator("[data-part=decision-card]").first()).toBeVisible();
  await expect(page.locator("[data-part=gap], [data-part=change-pt], [data-part=rank-exp], [data-part=viewer], [data-part=outlook-strip], [data-part=outlook-delta], [data-part=outlook]")).toHaveCount(0);
  await expect(page.locator(".seatp-head")).not.toContainText(["点"]);
  expect(errors).toEqual([]);
});

/** その局で 3 席とも候補のある判断がそろった最初の時点（東 1 局のはじめは全員 35,000 点） */
function firstMoment(rows: Row[], kyoku: number): { kyoku: number; event: number; last: Row } {
  for (const a of rows) {
    if (a.kyoku_idx !== kyoku || !a.predict?.candidates || (a.policy?.length ?? 0) < 3) continue;
    const before = rows.filter((b) => b.kyoku_idx === kyoku && b.event_idx <= a.event_idx && b.predict?.candidates);
    if (new Set(before.map((b) => b.seat)).size === 3) return { kyoku, event: a.event_idx, last: a };
  }
  throw new Error("no first moment");
}

/** 本物の牌譜の写しで、ある判断の選んだ候補の gap だけを替えた牌譜を足す（サーバーは動いたまま新しい牌譜を読む）。返すのは牌譜の id */
let sceneNo = 0;
function sceneSample(at: Row, gap: [number, number]): string {
  const u = `u${String(561 + sceneNo++).padStart(7, "0")}`;
  const name = `mjpy-9090-5268-scene${sceneNo}.fresh.greedy`;
  mkdirSync(join(run, "samples", u), { recursive: true });
  copyFileSync(join(fixtures, "rl-s3-u560.mjlog.jsonl"), join(run, "samples", u, `${name}.mjlog.jsonl`));
  const rows = real.map((r) =>
    r === at ? { ...r, predict: { ...r.predict, candidates: r.predict!.candidates!.map((c) => (c.action === r.decision ? { ...c, gap } : c)) } } : r,
  );
  writeFileSync(join(run, "samples", u, `${name}.annot.jsonl`), rows.map((r) => JSON.stringify(r)).join(NL) + NL);
  return `${u}/${name}`;
}

async function pickScene(page: Page, id: string, m: { kyoku: number; event: number }) {
  await expect.poll(async () => {
    await page.evaluate((x) => window.__stream.pick(x), id);
    return page.evaluate(() => window.__stream.current());
  }, { timeout: 15_000 }).toBe(id);
  await page.evaluate(([e, k]) => window.__stream.hold(e!, k), [m.event, m.kyoku]);
}

test("the four scenes of the gap wording on the real log: same points, zero gap, overtaking, being overtaken (screenshots at 1920 and 2560)", async ({ page }, info) => {
  test.setTimeout(180_000);
  const errors = await open(page, REAL);
  const shots = info.project.name === "stream";
  const scoresAt = async (m: { kyoku: number; event: number }) => {
    await page.evaluate(([e, k]) => window.__stream.hold(e!, k), [m.event, m.kyoku]);
    const v = await page.evaluate(() => window.__stream.view()!);
    return v.seats.map((x) => x.score);
  };
  const viewSeat = (await page.evaluate(() => window.__stream.seat()))!;
  const tagOf = async () => {
    const v = await page.evaluate(() => window.__stream.view()!);
    return (s: number) => `${ARROW[(s - viewSeat + 3) % 3 === 0 ? 0 : (s - viewSeat + 3) % 3 === 1 ? 1 : 3]}${WIND[v.seats[s]!.wind]}`;
  };
  // 場面を探す：同じ持ち点は東 1 局のはじめ。0・逆転する・される は、判断した席が誰かより下で、誰かより上の時点（局の終わりの方から探す）
  const even = firstMoment(real, 0);
  const evenScores = await scoresAt(even);
  const o = [(even.last.seat + 1) % 3, (even.last.seat + 2) % 3];
  expect(evenScores[o[0]!]).toBe(evenScores[even.last.seat]);
  let mixed: { m: ReturnType<typeof moment>; sc: number[] } | null = null;
  for (let k = LAST_KYOKU; k >= 0 && !mixed; k--) {
    const m = moment(real, k);
    const sc = await scoresAt(m);
    const me = sc[m.last.seat]!;
    const a = sc[(m.last.seat + 1) % 3]!;
    const b = sc[(m.last.seat + 2) % 3]!;
    if ((a > me && b < me) || (a < me && b > me)) mixed = { m, sc };
  }
  expect(mixed, "a moment where the deciding seat is between the other two").not.toBeNull();
  const { m, sc } = mixed!;
  const me = sc[m.last.seat]!;
  const rel = [1, 2].map((r) => (m.last.seat + r) % 3);
  const diffs = rel.map((t) => me - sc[t]!);
  // 下の相手には今の差より 1,500 点多く詰め（逆転）、上の相手には今の差より 1,500 点多く詰められる（逆転される）
  const over = diffs.map((d) => (d < 0 ? -d + 1500 : -(d + 1500))) as [number, number];
  const scenes: [string, Row, { kyoku: number; event: number }, [number, number]][] = [
    ["even", even.last, even, [800, -500]],
    ["zero", m.last, m, [0, 0]],
    ["overtake", m.last, m, over],
  ];
  for (const [name, at, mm, gap] of scenes) {
    const id = sceneSample(at, gap);
    await pickScene(page, id, mm);
    const tag = await tagOf();
    const v = await page.evaluate(() => window.__stream.view()!);
    const ol = page.locator(`.dcard[data-seat="${at.seat}"] [data-part=seat-outlook]`);
    // 言い方は選んだ行の点差に指を合わせたときの文（第23版：読みの表の見立ての列はやめた）
    const want = [0, 1].map((i) => {
      const t = (at.seat + i + 1) % 3;
      return phrase(tag(t), gap[i]!, v.seats[at.seat]!.score, v.seats[t]!.score);
    });
    const chosenGap = page.locator(`.dcard[data-seat="${at.seat}"] .drow-chosen [data-part=gap] .gp-opp`);
    for (const i of [0, 1]) await expect(chosenGap.nth(i)).toHaveAttribute("title", want[i]!);
    console.log(`${name}: ${want.join(" / ")}`);
    // 表と候補の行の欄は切れず（点差は短い形「東 得1,200」）、カードの中に収まる。CI（Linux）の字は Windows より約 7% 幅があるので、
    // Linux 以外では字を 5% 広げて描き直しても収まることを確かめる
    for (const [w, h] of [[1920, 1080], [2560, 1440], [1280, 720]] as const) {
      await page.setViewportSize({ width: w, height: h });
      for (const widen of process.platform === "linux" ? [false] : [false, true]) {
        if (widen) await page.addStyleTag({ content: ".vw, .drow3, .dcard-head { letter-spacing: 0.05em !important; }" });
        await page.evaluate(([e, k]) => window.__stream.hold(e!, k), [mm.event, mm.kyoku]);
        const fit = await ol.evaluate((e) => {
          const card = e.closest(".dcard")!;
          const cb = card.getBoundingClientRect();
          const cells = [...card.querySelectorAll<HTMLElement>(".vw-row > *, .drow3:not(.drow3-cols) > *, .dcard-head > *")];
          const shown = [...card.querySelectorAll<HTMLElement>(".drow3:not(.drow3-cols)")].filter((r) => !r.hidden);
          return {
            cut: cells.filter((g) => g.scrollWidth > g.clientWidth || g.scrollHeight > g.clientHeight + 1).map((g) => `${g.textContent} ${g.scrollWidth}/${g.clientWidth} ${g.scrollHeight}/${g.clientHeight}`),
            inside: Math.max(e.getBoundingClientRect().bottom, ...shown.map((r) => r.getBoundingClientRect().bottom)) <= cb.bottom + 0.5,
            rows: shown.length,
            tight: card.querySelector<HTMLElement>(".dcard-head")!.dataset.tight ?? "0",
            wrap: "0",
          };
        });
        console.log(`card ${name} ${w}${widen ? " widened" : ""}: rows ${fit.rows}, tight ${fit.tight}, wrap ${fit.wrap}`);
        expect(fit.cut, `${name} ${w}${widen ? " widened" : ""}`).toEqual([]);
        expect(fit.inside).toBe(true);
        expect(fit.rows).toBeGreaterThanOrEqual(1);
      }
      await page.reload();
      await pickScene(page, id, mm);
    }
    await page.setViewportSize({ width: 1920, height: 1080 });
    if (name === "even") expect(want.join()).toMatch(/抜け出す.*抜け出される/s);
    if (name === "zero") expect(want.every((x) => x.endsWith("との差は変わらない"))).toBe(true);
    if (name === "overtake") {
      expect(want.some((x) => /を逆転（[0-9,]+ 点詰める）$/.test(x))).toBe(true);
      expect(want.some((x) => /に逆転される（[0-9,]+ 点詰められる）$/.test(x))).toBe(true);
    }
    if (shots) {
      for (const [w, h] of [[1920, 1080], [2560, 1440]] as const) {
        await page.setViewportSize({ width: w, height: h });
        await page.locator("#seatband").screenshot({ path: info.outputPath(`scene-${name}-${w}.png`) });
      }
      await page.setViewportSize({ width: 1920, height: 1080 });
    }
  }
  expect(errors).toEqual([]);
});

test("screenshots on the real stream log (1920×1080 and 2560×1440, first kyoku and oorasu)", async ({ page }, info) => {
  test.skip(info.project.name !== "stream", "写しは 1 つの project で撮る（比べない）");
  for (const [w, h] of [[1920, 1080], [2560, 1440]] as const) {
    for (const [tag, k] of [["k0", 0], ["oorasu", LAST_KYOKU]] as const) {
      await page.setViewportSize({ width: w, height: h });
      await open(page, REAL);
      await hold(page, real, k);
      await page.screenshot({ path: info.outputPath(`real-${tag}-${w}.png`) });
      await page.locator("#seatband").screenshot({ path: info.outputPath(`real-band-${tag}-${w}.png`) });
    }
  }
});
