// 手牌がずれないこと（2026-12-10 オーナー：REPLAY_UI §3、GAME_UI §2.1）。2026-12-12 から手牌と晒した牌を 1 つのかたまりで中央に（副露 1 つに手牌 3 枚分の枠。
// 既定は案 B〔ポン・加槓が枠に入る〕で、暗槓・大明槓をした席だけは動いてよい。?meldfit=kan〔案 A〕はどの場面でも動かない）。
// 他家のかたまりが帯の中央にあること、晒した面子どうし・面子と北の間が決まった隙間（--meld-gap）でくっついていることも確かめる（2026-12-12 オーナー）。
// 牌譜（③ の自己対戦の半荘 rl-s3-hanchan：ポン 18・北抜き 19・暗槓 3・加槓 3）の全部の局の全部のイベントを 1 手ずつ進め、
// 進める前と後の画面の位置（data-key の要素の中心）を比べる。3 人とも（下の席と左右の帯）、PC の大きさと 1920×1080 で：
// - 手牌：前と後で同じ牌が続く所（左から、最初に違う牌の手前まで）は動かない。ツモ・ツモ切り・ツモった北の北抜きでは全部動かない
//   （手出しで抜けた所を詰めるのは GAME_UI §2.1 のとおりで、抜けた所より後ろは動いてよい。ポン・槓で手から抜けたときも同じ）
// - 副露：今ある副露は動かない（加槓で牌を足したその副露は除く）
// - 抜いた北の置き場：動かない（三麻は北を抜く前から置き場を取っておく）
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Page, expect, test } from "@playwright/test";

const here = dirname(fileURLToPath(import.meta.url));

interface Snap {
  kyoku: number;
  event: number;
  type: string;
  actor: number | null;
  hands: string[][];
  /** data-key → 中心（px、0.5 に丸め） */
  at: Record<string, [number, number]>;
  /** 席 → 北の置き場の中心 */
  kita: Record<string, [number, number]>;
  /** 帯の中央からずれた他家のかたまり・離れた面子 */
  off: string[];
  /** 面子どうし・面子と北の間の一番広い隙間（px） */
  maxGap: number;
}

async function snap(page: Page): Promise<Snap> {
  return page.evaluate(() => {
    const v = window.__replay.view()!;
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
      if (seat !== undefined) kita[seat] = [r2(b.left + b.width), r2(b.top + b.height / 2)];
    }
    // 1 つのかたまり（REPLAY_UI §3.1、2026-12-12）：他家の帯の中で、手牌から北の置き場までが帯の中央にある（帯の長い向きで比べる）
    const off: string[] = [];
    for (const st of document.querySelectorAll<HTMLElement>("#table .strip")) {
      const sb = st.getBoundingClientRect();
      const kids = [...st.querySelectorAll<HTMLElement>(".hand-group > *")].map((e) => e.getBoundingClientRect());
      const vertical = sb.height > sb.width;
      const lo = Math.min(...kids.map((b) => (vertical ? b.top : b.left)));
      const hi = Math.max(...kids.map((b) => (vertical ? b.bottom : b.right)));
      const c = vertical ? sb.top + sb.height / 2 : sb.left + sb.width / 2;
      if (Math.abs((lo + hi) / 2 - c) > 2) off.push(`strip ${st.dataset.seat} off centre by ${Math.round((lo + hi) / 2 - c)}`);
      // 手牌（ツモ牌の置き場を含む）と晒した牌は隣り合う（間は牌 1 枚分より狭い。前の形のように反対の端に離れない）
      const h = st.querySelector(".hand-group > .hand")!.getBoundingClientRect();
      const x = st.querySelector(".hand-group > .exposed")!.getBoundingClientRect();
      const tile = st.querySelector(".hand .tile")?.getBoundingClientRect();
      const between = vertical ? Math.max(x.top - h.bottom, h.top - x.bottom) : Math.max(x.left - h.right, h.left - x.right);
      if (tile && between > Math.min(tile.width, tile.height)) off.push(`strip ${st.dataset.seat}: hand and melds ${Math.round(between)}px apart`);
    }
    // 面子どうし・面子と北の間（下の席と他家の帯）：隣り合う面子・北の置き場の間は、決まった隙間（--meld-gap）＋丸めの 1px 以下
    let maxGap = 0;
    for (const ms of document.querySelectorAll<HTMLElement>("#table .strip .melds, #table .self .melds")) {
      const box = ms.parentElement!;
      const g = parseFloat(getComputedStyle(box).getPropertyValue("--meld-gap")) || 0;
      const bb = box.getBoundingClientRect();
      const vertical = bb.height > bb.width;
      // 面子・北の置き場ごとに、中の牌の端から端まで（要素の箱でなく牌で測る：箱に余りがあっても見た目の隙間を数える）
      const span = (e: Element): [number, number] => {
        const ts = [...e.querySelectorAll(".tile")].map((t) => t.getBoundingClientRect());
        const bs = ts.length ? ts : [e.getBoundingClientRect()];
        return vertical ? [Math.min(...bs.map((x) => x.top)), Math.max(...bs.map((x) => x.bottom))] : [Math.min(...bs.map((x) => x.left)), Math.max(...bs.map((x) => x.right))];
      };
      const sorted = [...ms.querySelectorAll(":scope > .meld"), ...box.querySelectorAll(":scope > .kita:not(.kita-empty)")].map(span).sort((a, b) => a[0] - b[0]);
      if (sorted.length < 2) continue;
      for (let i = 1; i < sorted.length; i++) {
        const gap = sorted[i]![0] - sorted[i - 1]![1];
        maxGap = Math.max(maxGap, gap);
        if (gap > g + 1) off.push(`${box.className}: melds ${Math.round(gap)}px apart (gap ${g}px)`);
      }
    }
    return { kyoku: v.kyoku_idx, event: v.event_idx, type: v.event_type, actor: v.actor, hands: v.seats.map((s) => s.hand), at, kita, off, maxGap };
  });
}

const same = (a: [number, number] | undefined, b: [number, number] | undefined) => !!a && !!b && Math.abs(a[0] - b[0]) <= 1 && Math.abs(a[1] - b[1]) <= 1;

/** 前と後の比べ：問題の一覧 */
function moved(before: Snap, after: Snap, kakanMeld: string | null, freeSeat: number | null): string[] {
  const out: string[] = [];
  const where = `${after.kyoku}:${after.event} ${after.type}`;
  for (let seat = 0; seat < before.hands.length; seat++) {
    if (seat === freeSeat) continue;
    const h0 = before.hands[seat]!;
    const h1 = after.hands[seat]!;
    let k = 0;
    while (k < h0.length && k < h1.length && h0[k] === h1[k]) k++;
    for (let i = 0; i < k; i++) {
      const key = `h:${seat}:${i}`;
      if (before.at[key] && !same(before.at[key], after.at[key])) out.push(`${where}: hand ${key} moved ${before.at[key]} -> ${after.at[key]}`);
    }
    for (const key of Object.keys(before.at).filter((x) => x.startsWith(`m:${seat}:`))) {
      if (key === kakanMeld) continue;
      if (!same(before.at[key], after.at[key])) out.push(`${where}: meld ${key} moved ${before.at[key]} -> ${after.at[key]}`);
    }
    if (before.kita[seat] && !same(before.kita[seat], after.kita[seat])) out.push(`${where}: kita of seat ${seat} moved ${before.kita[seat]} -> ${after.kita[seat]}`);
  }
  return out;
}

for (const [w, h, fit] of [[0, 0, "pon"], [1920, 1080, "pon"], [1920, 1080, "kan"]] as const) {
  test(`hands, melds and the north slot do not move as tiles are drawn, discarded and called (${w ? `${w}×${h}` : "the project's size"}, meldfit=${fit})`, async ({ page }, info) => {
    test.skip(info.project.name !== "pc", "横画面で確かめる（縦画面は帯の作りが違う）");
    test.setTimeout(300_000);
    if (w) await page.setViewportSize({ width: w, height: h });
    await page.goto(`/?log=fixtures/rl-s3-hanchan.mjlog.jsonl&anim=0&seat=0${fit === "kan" ? "&meldfit=kan" : ""}`);
    await page.evaluate(() => window.__replay.ready);
    const kyokus = await page.locator("#kyoku option").count();
    expect(kyokus).toBeGreaterThan(1);
    const problems: string[] = [];
    const seen = new Set<string>();
    let maxGap = 0;
    for (let k = 0; k < kyokus; k++) {
      await page.evaluate((x) => window.__replay.goto(x, 0), k);
      let before = await snap(page);
      for (;;) {
        const movedOn = await page.evaluate(() => window.__replay.next());
        if (!movedOn) break;
        const after = await snap(page);
        if (after.kyoku !== before.kyoku) break;
        seen.add(after.type);
        // 加槓：牌を足した副露（その席の副露のうち、中身の数が増えたもの）は比べない
        let kakanMeld: string | null = null;
        if (after.type === "kakan" && after.actor !== null) {
          const v = await page.evaluate(() => window.__replay.view()!.seats.map((s) => s.melds.map((m) => m.type)));
          const i = v[after.actor]!.indexOf("kakan");
          kakanMeld = i >= 0 ? `m:${after.actor}:${i}` : null;
        }
        // 案 B（既定）：暗槓・大明槓は枠からはみ出すので、その席のかたまりは中央に寄せ直す（動いてよい）
        const freeSeat = fit === "pon" && (after.type === "ankan" || after.type === "daiminkan") ? after.actor : null;
        problems.push(...moved(before, after, kakanMeld, freeSeat));
        maxGap = Math.max(maxGap, after.maxGap);
        problems.push(...after.off.map((x) => `${after.kyoku}:${after.event} ${x}`));
        before = after;
      }
    }
    // ツモ・打牌・北抜き・ポン・暗槓・加槓を全部通った
    for (const t of ["tsumo", "dahai", "kita", "pon", "ankan", "kakan"]) expect([...seen], t).toContain(t);
    expect(problems.slice(0, 20)).toEqual([]);
    // 面子どうしの隙間は小さい（決まった隙間は牌の幅の 3 分の 1 より狭い：render-2d の strip.test）
    expect(maxGap).toBeGreaterThan(0);
    expect(maxGap).toBeLessThanOrEqual(8);
    info.annotations.push({ type: "max meld gap", description: `${maxGap}px` });
  });
}

// 縦画面（スマホ、2026-12-30 オーナー：17.5px の直し）：下の席の手牌の行は幅を決めて左端にそろえる（副露・北は上の段 .self-top の右端）。
// 前は行が中央にそろい、ツモ牌のある・ないで手牌が 17.5px、鳴いて 3 枚減ると 1.5 枚分動いた。三麻の半荘（ポン・北抜き・暗槓・加槓）と
// 四麻の北抜きの牌譜（stream の tests/logs/yonma-kita）を、スマホの大きさ（phone の 390×844）と狭いスマホ（360×740）で 1 手ずつ進める
for (const [log, w, h] of [["fixtures/rl-s3-hanchan.mjlog.jsonl", 0, 0], ["fixtures/rl-s3-hanchan.mjlog.jsonl", 360, 740], ["yonma", 0, 0]] as const) {
  test(`portrait: the bottom hand, the melds and the north slot do not move as tiles are drawn, discarded and called (${log === "yonma" ? "four players with the north pulled" : "sanma hanchan"}, ${w ? `${w}×${h}` : "the project's size"})`, async ({ page }, info) => {
    test.skip(info.project.name !== "phone", "縦画面（スマホ）で確かめる");
    test.setTimeout(600_000);
    if (w) await page.setViewportSize({ width: w, height: h });
    if (log === "yonma") {
      const text = readFileSync(join(here, "..", "..", "stream", "tests", "logs", "yonma-kita", "tenhou-yonma-kita-9.mjlog.jsonl"), "utf8");
      await page.route("**/fixtures/dump.mjlog.jsonl", (r) => r.fulfill({ body: text, contentType: "text/plain" }));
    }
    await page.goto(`/?log=${log === "yonma" ? "fixtures/dump.mjlog.jsonl" : log}&anim=0&seat=0`);
    await page.evaluate(() => window.__replay.ready);
    await expect(page.locator("body")).toHaveAttribute("data-layout", "portrait");
    const kyokus = await page.locator("#kyoku option").count();
    expect(kyokus).toBeGreaterThan(1);
    const problems: string[] = [];
    const seen = new Set<string>();
    const rows = new Set<string>();
    for (let k = 0; k < kyokus; k++) {
      await page.evaluate((x) => window.__replay.goto(x, 0), k);
      let before = await snap(page);
      for (;;) {
        const movedOn = await page.evaluate(() => window.__replay.next());
        if (!movedOn) break;
        const after = await snap(page);
        if (after.kyoku !== before.kyoku) break;
        seen.add(after.type);
        let kakanMeld: string | null = null;
        if (after.type === "kakan" && after.actor !== null) {
          const v = await page.evaluate(() => window.__replay.view()!.seats.map((s) => s.melds.map((m) => m.type)));
          const i = v[after.actor]!.indexOf("kakan");
          kakanMeld = i >= 0 ? `m:${after.actor}:${i}` : null;
        }
        // 下の席（席 0）だけを比べる：縦画面の他家の段は牌を見せない形（手牌の data-key がない席は比べない）
        problems.push(...moved(before, after, kakanMeld, null).filter((x) => / [hm]:0:|kita of seat 0 /.test(x)));
        rows.add(await page.evaluate(() => { const r = document.querySelector("#table .self-row")!.getBoundingClientRect(); return `${Math.round(r.left)}:${Math.round(r.width)}`; }));
        before = after;
      }
    }
    for (const t of ["tsumo", "dahai", "kita", "pon", "ankan", "kakan"]) expect([...seen], t).toContain(t);
    expect(problems.slice(0, 20)).toEqual([]);
    // 手牌の行は、どの手でも同じ場所・同じ幅（14 枚とツモ牌の前の隙間 0.4 枚）で、卓の中央
    expect([...rows]).toHaveLength(1);
    const c = await page.evaluate(() => {
      const r = document.querySelector("#table .self-row")!.getBoundingClientRect();
      const t = document.querySelector("#table")!.getBoundingClientRect();
      const tw = document.querySelector("#table .self-row .slot")!.getBoundingClientRect().width;
      return { gapL: r.left - t.left, gapR: t.right - r.right, width: r.width, tw };
    });
    expect(Math.abs(c.gapL - c.gapR)).toBeLessThanOrEqual(2);
    expect(Math.abs(c.width - 14.4 * c.tw)).toBeLessThanOrEqual(1);
  });
}

for (const [w, h] of [[0, 0], [1920, 1080]] as const) {
  test(`the bottom hand's reserved row sits in the middle of the table (${w ? `${w}×${h}` : "the project's size"})`, async ({ page }, info) => {
    test.skip(info.project.name !== "pc", "横画面で確かめる");
    if (w) await page.setViewportSize({ width: w, height: h });
    await page.goto("/?log=fixtures/rl-s3-hanchan.mjlog.jsonl&anim=0&seat=0");
    await page.evaluate(() => window.__replay.ready);
    const c = await page.evaluate(() => {
      const r = document.querySelector("#table .self-row")!.getBoundingClientRect();
      const b = document.querySelector("#table [data-part=board]")!.getBoundingClientRect();
      const t = document.querySelector("#table")!.getBoundingClientRect();
      return { row: r.left + r.width / 2, board: b.left + b.width / 2, gapL: r.left - t.left, gapR: t.right - r.right };
    });
    // 手牌と晒した牌のかたまりごと、卓の中央に（2026-12-10・12 オーナー）
    expect(Math.abs(c.row - c.board)).toBeLessThanOrEqual(2);
    // 取っておく幅が卓の幅いっぱいにならない（いっぱいだと中央でも手牌が左端に寄って見える。1ca936c の時の配信の画面）
    expect(Math.min(c.gapL, c.gapR)).toBeGreaterThan(20);
  });
}
