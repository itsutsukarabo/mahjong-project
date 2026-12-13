// 対戦モードでも手牌・晒した牌・北の置き場が動かないこと（GAME_UI §2.1、REPLAY_UI §3.1 の layout-stable の決まり）。
// 2026-12-12 オーナーの決定で、対戦モードも副露の形を配信・牌譜再生と同じ既定（案 B：meldFit "pon"、面子どうしをくっつける）にした。
// 案 B ではツモ・打牌・北抜き・ポン・加槓で動かず、暗槓・大明槓をした席だけ動いてよい。
// 固定レイアウト（S1-1b、2026-12-13）になってからは案 B だけ（?meldfit=kan は対戦の画面からなくなった）。重ねる表示（札・ドラ表示・本場と供託・自動の設定・
// 設定・退出）は、どの場面でも 1px も動かない（GAME_UI §9.19）。
// 決まった局面（tests/game-scenarios.json：pon・ankan・kakan・kita_drawn の東風戦の 1 局と、hanchan_west の半荘）を画面の操作で打ち、
// 画面が時点を 1 つ描き終えるたび（window.__game.onDraw）に位置を測って、同じ局の続いた 2 つの時点を比べる。
// 比べ方は tests/layout-stable.spec.ts と同じ（data-key の要素の中心。手牌は前と後で同じ牌が続く所だけ。伏せた手牌は全部 "?" なので全部）。
// 相手は RuleBot。PC の横画面だけ
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Page, expect, test } from "@playwright/test";

interface Scenario {
  name: string;
  seed: string;
  seat: number;
  actions: string[];
}
const here = dirname(fileURLToPath(import.meta.url));
const SCENARIOS = JSON.parse(readFileSync(join(here, "game-scenarios.json"), "utf8")) as Scenario[];
const scenario = (name: string): Scenario => {
  const s = SCENARIOS.find((x) => x.name === name);
  if (!s) throw new Error(`no scenario ${name}`);
  return s;
};

interface Snap {
  kyoku: number;
  event: number;
  type: string;
  actor: number | null;
  hands: string[][];
  melds: string[][];
  at: Record<string, [number, number]>;
  kita: Record<string, [number, number]>;
  /** 面子どうし・面子と北の間で、決まった隙間（--meld-gap）＋1px より広い所 */
  off: string[];
  maxGap: number;
  /** 重ねる表示の矩形（画面の px） */
  over: string;
}

test.beforeEach(({}, info) => {
  test.skip(info.project.name !== "pc", "PC の横画面で確かめる");
});

/** 画面を開く前に、描くたびに位置を測る仕掛けを置く（window.__game が置かれたときに onDraw をつなぐ） */
async function hook(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const snaps: unknown[] = [];
    (window as unknown as { __snaps: unknown[] }).__snaps = snaps;
    const take = (v: import("@mj/log-types").TableView) => {
      const r2 = (x: number) => Math.round(x * 2) / 2;
      const at: Record<string, [number, number]> = {};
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
      const off: string[] = [];
      let maxGap = 0;
      for (const ms of document.querySelectorAll<HTMLElement>("#table .strip .melds, #table .fx-self .melds")) {
        const box = ms.parentElement!;
        const g = parseFloat(getComputedStyle(box).getPropertyValue("--meld-gap")) || 0;
        const bb = box.getBoundingClientRect();
        const vertical = bb.height > bb.width;
        const span = (e: Element): [number, number] => {
          const ts = [...e.querySelectorAll(".tile")].map((t) => t.getBoundingClientRect());
          const bs = ts.length ? ts : [e.getBoundingClientRect()];
          return vertical ? [Math.min(...bs.map((x) => x.top)), Math.max(...bs.map((x) => x.bottom))] : [Math.min(...bs.map((x) => x.left)), Math.max(...bs.map((x) => x.right))];
        };
        const sorted = [...ms.querySelectorAll(":scope > .meld"), ...box.querySelectorAll(":scope > .kita:not(.kita-empty)")].map(span).sort((a, b) => a[0] - b[0]);
        for (let i = 1; i < sorted.length; i++) {
          const gap = sorted[i]![0] - sorted[i - 1]![1];
          maxGap = Math.max(maxGap, gap);
          if (gap > g + 1) off.push(`${box.className}: melds ${Math.round(gap)}px apart (gap ${g}px)`);
        }
      }
      const over = JSON.stringify(
        [...document.querySelectorAll<HTMLElement>("#table .fx-overlay > .fx-box, .auto, #settings, #exit")].map((e) => {
          const b = e.getBoundingClientRect();
          return [e.id || `${e.dataset.part ?? e.className.split(" ")[0]} ${e.dataset.seat ?? e.dataset.shout ?? ""}`, b.x, b.y, b.width, b.height];
        }),
      );
      snaps.push({
        over,
        kyoku: v.kyoku_idx,
        event: v.event_idx,
        type: v.event_type,
        actor: v.actor,
        hands: v.seats.map((s) => s.hand),
        melds: v.seats.map((s) => s.melds.map((m) => m.type)),
        at,
        kita,
        off,
        maxGap,
      });
    };
    let g: Window["__game"] | undefined;
    Object.defineProperty(window, "__game", {
      configurable: true,
      get: () => g,
      set: (x: Window["__game"]) => {
        g = x;
        x.onDraw = take;
      },
    });
  });
}

async function perform(page: Page, action: string): Promise<void> {
  const before = await page.evaluate(() => window.__game.sent().length);
  const slot = (a: string) => page.locator(`#table .slot[data-action="${a}"][data-enabled="1"]`).first();
  if (action.startsWith("dahai:")) await slot(action).click();
  else if (action.startsWith("reach:")) {
    await page.locator('#controls button[data-mode="reach"]').click();
    await slot(`dahai:${action.slice("reach:".length)}`).click();
  } else if (action === "kita" || action === "kita:tsumogiri") {
    const both = page.locator('#controls button[data-mode="kita"]');
    if ((await both.count()) > 0) {
      await both.click();
      await slot(action === "kita" ? "dahai:N" : "dahai:N:tsumogiri").click();
    } else await page.locator(`#controls button[data-action="${action}"]`).click();
  } else await page.locator(`#controls button[data-action="${action}"]`).click();
  await expect.poll(() => page.evaluate(() => window.__game.sent().length)).toBe(before + 1);
}

/** 人の行動の列を最後まで送る（局の間は「次の局へ」） */
async function play(page: Page, s: Scenario): Promise<void> {
  let i = 0;
  for (;;) {
    let r: string | null = null;
    await expect
      .poll(
        async () => {
          r = await page.evaluate(() => (window.__game.over() ? "over" : window.__game.waitingNext() !== null ? "between" : window.__game.choices() ? "choices" : null));
          return r;
        },
        { timeout: 30_000 },
      )
      .not.toBeNull();
    if (r === "over") break;
    if (r === "between") {
      await page.locator("#nextKyoku").click();
      await expect.poll(() => page.evaluate(() => window.__game.waitingNext())).toBeNull();
      continue;
    }
    const a = s.actions[i++];
    expect(a, `${s.name}: more actions than the scenario has`).toBeDefined();
    expect(await page.evaluate(() => window.__game.choices()), `${s.name}: ${a}`).toContain(a);
    await perform(page, a!);
  }
  expect(i, `${s.name}: all actions were sent`).toBe(s.actions.length);
}

const same = (a: [number, number] | undefined, b: [number, number] | undefined) => !!a && !!b && Math.abs(a[0] - b[0]) <= 1 && Math.abs(a[1] - b[1]) <= 1;

/** 続いた 2 つの時点の比べ（tests/layout-stable.spec.ts の moved と同じ） */
function moved(before: Snap, after: Snap, freeSeat: number | null): string[] {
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
    // 加槓：牌を足したその副露（ポンから加槓に変わったもの）は比べない
    const kakan = after.type === "kakan" && after.actor === seat ? after.melds[seat]!.findIndex((t, i) => t === "kakan" && before.melds[seat]![i] !== "kakan") : -1;
    for (const key of Object.keys(before.at).filter((x) => x.startsWith(`m:${seat}:`))) {
      if (key === `m:${seat}:${kakan}`) continue;
      if (!same(before.at[key], after.at[key])) out.push(`${where}: meld ${key} moved ${before.at[key]} -> ${after.at[key]}`);
    }
    if (before.kita[seat] && !same(before.kita[seat], after.kita[seat])) out.push(`${where}: kita of seat ${seat} moved ${before.kita[seat]} -> ${after.kita[seat]}`);
  }
  return out;
}

for (const [w, h] of [[0, 0], [1920, 1080], [1280, 720]] as const) {
  test(`game: hands, melds and the north slot do not move on draw, discard, kita, pon and kakan (${w ? `${w}×${h}` : "the project's size"})`, async ({ page }) => {
    test.setTimeout(400_000);
    if (w) await page.setViewportSize({ width: w, height: h });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await hook(page);
    const problems: string[] = [];
    const seen = new Set<string>();
    let maxGap = 0;
    let pairs = 0;
    for (const name of ["pon", "ankan", "kakan", "kita_drawn", "hanchan_west"]) {
      const s = scenario(name);
      const length = name === "hanchan_west" ? "&length=hanchan" : "";
      await page.goto(`/game.html?seed=${s.seed}&seat=${s.seat}&botdelay=0&anim=0&hideseed=1&autostart=1${length}`);
      await page.evaluate(() => window.__game.ready);
      await play(page, s);
      const snaps = (await page.evaluate(() => (window as unknown as { __snaps: Snap[] }).__snaps)) as Snap[];
      expect(snaps.length, name).toBeGreaterThan(20);
      for (let i = 1; i < snaps.length; i++) {
        const [before, after] = [snaps[i - 1]!, snaps[i]!];
        if (after.over !== before.over) problems.push(`${name} ${after.kyoku}:${after.event} an overlay moved: ${before.over} -> ${after.over}`);
        problems.push(...after.off.map((x) => `${name} ${after.kyoku}:${after.event} ${x}`));
        maxGap = Math.max(maxGap, after.maxGap);
        // 局が替わったとき・同じ時点を描き直したとき（結果の窓を閉じた等）は比べない
        if (after.kyoku !== before.kyoku || after.event === before.event) continue;
        seen.add(after.type);
        pairs++;
        // 案 B（既定）：暗槓・大明槓は枠からはみ出すので、その席のかたまりは中央に寄せ直す（動いてよい）
        const freeSeat = (after.type === "ankan" || after.type === "daiminkan") ? after.actor : null;
        problems.push(...moved(before, after, freeSeat).map((x) => `${name} ${x}`));
      }
    }
    for (const t of ["tsumo", "dahai", "kita", "pon", "ankan", "kakan"]) expect([...seen], t).toContain(t);
    expect(problems.slice(0, 20)).toEqual([]);
    expect(maxGap).toBeGreaterThan(0);
    // 自分の副露の間は 9px（固定レイアウトの寸法：render-2d の SELF_MELD_GAP）。窓の倍率がかかる
    const { width, height } = page.viewportSize()!;
    expect(maxGap).toBeLessThanOrEqual(9 * Math.min(width / 1920, height / 1080) + 0.5);
    expect(errors).toEqual([]);
    console.log(`game layout-stable ${w || "project"}: ${pairs} pairs, max meld gap ${maxGap}px`);
  });
}
