// 手牌がずれないこと（2026-12-10 オーナー：REPLAY_UI §3、GAME_UI §2.1）。手牌は帯の始まりの端に、副露・抜いた北は反対の端にそろえる。
// 牌譜（③ の自己対戦の半荘 rl-s3-hanchan：ポン 18・北抜き 19・暗槓 3・加槓 3）の全部の局の全部のイベントを 1 手ずつ進め、
// 進める前と後の画面の位置（data-key の要素の中心）を比べる。3 人とも（下の席と左右の帯）、PC の大きさと 1920×1080 で：
// - 手牌：前と後で同じ牌が続く所（左から、最初に違う牌の手前まで）は動かない。ツモ・ツモ切り・ツモった北の北抜きでは全部動かない
//   （手出しで抜けた所を詰めるのは GAME_UI §2.1 のとおりで、抜けた所より後ろは動いてよい。ポン・槓で手から抜けたときも同じ）
// - 副露：今ある副露は動かない（加槓で牌を足したその副露は除く）
// - 抜いた北の置き場：動かない（三麻は北を抜く前から置き場を取っておく）
import { type Page, expect, test } from "@playwright/test";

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
    return { kyoku: v.kyoku_idx, event: v.event_idx, type: v.event_type, actor: v.actor, hands: v.seats.map((s) => s.hand), at, kita };
  });
}

const same = (a: [number, number] | undefined, b: [number, number] | undefined) => !!a && !!b && Math.abs(a[0] - b[0]) <= 1 && Math.abs(a[1] - b[1]) <= 1;

/** 前と後の比べ：問題の一覧 */
function moved(before: Snap, after: Snap, kakanMeld: string | null): string[] {
  const out: string[] = [];
  const where = `${after.kyoku}:${after.event} ${after.type}`;
  for (let seat = 0; seat < before.hands.length; seat++) {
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

for (const [w, h] of [[0, 0], [1920, 1080]] as const) {
  test(`hands, melds and the north slot do not move as tiles are drawn, discarded and called (${w ? `${w}×${h}` : "the project's size"})`, async ({ page }, info) => {
    test.skip(info.project.name !== "pc", "横画面で確かめる（縦画面は帯の作りが違う）");
    test.setTimeout(300_000);
    if (w) await page.setViewportSize({ width: w, height: h });
    await page.goto("/?log=fixtures/rl-s3-hanchan.mjlog.jsonl&anim=0&seat=0");
    await page.evaluate(() => window.__replay.ready);
    const kyokus = await page.locator("#kyoku option").count();
    expect(kyokus).toBeGreaterThan(1);
    const problems: string[] = [];
    const seen = new Set<string>();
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
        problems.push(...moved(before, after, kakanMeld));
        before = after;
      }
    }
    // ツモ・打牌・北抜き・ポン・暗槓・加槓を全部通った
    for (const t of ["tsumo", "dahai", "kita", "pon", "ankan", "kakan"]) expect([...seen], t).toContain(t);
    expect(problems.slice(0, 20)).toEqual([]);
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
    // 取っておく幅（手牌 14 枚＋ツモ牌＋副露と北の置き場）ごと、卓の中央に（2026-12-10 オーナー）
    expect(Math.abs(c.row - c.board)).toBeLessThanOrEqual(2);
    // 取っておく幅が卓の幅いっぱいにならない（いっぱいだと中央でも手牌が左端に寄って見える。1ca936c の時の配信の画面）
    expect(Math.min(c.gapL, c.gapR)).toBeGreaterThan(20);
  });
}
