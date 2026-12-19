// 対戦の窓の口（GAME_FRIEND_FLOW §7.1・§7.2、オーナー 2026-12-19）：結果の窓の演出（裏ドラを 1 枚ずつ返す・アリスを 15 枚まで全部
// 1 枚ずつ・最後に点）、OK の中の数え・押せなくする・「ほかの人を待っています」、流局の聴牌賞の行。時間割は @mj/table-model の showSteps
// （対戦のサーバーが待ちを出す式と同じ）なので、ここでは式の値（showMs）の時に形が替わることを、止めた時計で確かめる。
// 口を渡さなければ今の DOM のまま（配信・牌譜再生）：比べは tests/result-dom.spec.ts（MJ_RESULT_DUMP）
import { readFileSync } from "node:fs";
import { type Page, expect, test } from "@playwright/test";

test.skip(({ isMobile }) => isMobile, "固定レイアウトの見本は PC だけ");

type Obj = Record<string, unknown>;
const FEVER_RULES = (JSON.parse(readFileSync(new URL("../../../../docs/spec/samples/fever_full.jsonl", import.meta.url), "utf8").split("\n")[0]!) as { rules: unknown }).rules;
const hora = (actor: number, target: number, more: Obj = {}): Obj => ({
  actor, target, pai: "5p", hand: { tehai: ["2p", "3p", "4p", "6s", "7s", "8s", "E", "E", "9p", "9p"], melds: [] },
  yaku: [{ id: "riichi", han: 1 }, { id: "ura", han: 2 }], han: 3, fu: 40, yakuman: 0, points: 5200, ura_indicators: ["3s", "E"],
  deltas: [0, 0, 0].map((_, i) => (i === actor ? 5200 : i === target ? -5200 : 0)), scores: [29800, 40200, 35000], ...more,
});
const TILES = ["7pr", "9p", "Fm", "E", "7sn", "1m", "P"];
const flips = (n: number): Obj => ({
  alice_flipped: Array.from({ length: n }, (_, i) => TILES[i % 7]),
  alice_steps: Array.from({ length: n }, (_, i) => ({ hits: i % 3, fall: i % 4 === 3 })),
  alice_hits: Array.from({ length: n }, (_, i) => i % 3).reduce((a, b) => a + b, 0),
  alice_mode: "tulip_alice",
});

async function open(page: Page, result: Obj, fever = false): Promise<void> {
  await page.clock.install({ time: new Date("2026-12-19T00:00:00Z") });
  await page.goto("/fixed.html");
  await page.waitForFunction(() => document.body.dataset.ready === "1");
  await page.clock.pauseAt(new Date("2026-12-19T00:01:00Z"));
  if (fever) await page.evaluate((r) => window.__fixed.rules(r), FEVER_RULES);
  await page.evaluate((result) => window.__fixed.set({ ...window.__fixed.view(), result } as never), result);
}
const win = (page: Page) => page.locator("[data-part=result]");
/** more.resultButtons の onClick は、ページの中で付ける（関数は渡せない） */
const show = (page: Page, hora?: number, play = true, more: Obj = {}) =>
  page.evaluate(
    ([hora, play, more]) => {
      const m = { ...(more as Record<string, unknown>) };
      if (Array.isArray(m.resultButtons)) m.resultButtons = (m.resultButtons as object[]).map((b) => ({ ...b, onClick: () => {} }));
      window.__fixed.resultShow((hora ?? undefined) as number | undefined, play as boolean, m as never);
    },
    [hora ?? null, play, more] as const,
  );
/** 今の形：表にした裏ドラの枚数・裏ドラの翻が明るいか・見せたアリスの枚数・点が見えるか */
const form = (page: Page) =>
  win(page).evaluate((w) => ({
    ura: w.querySelectorAll(".result-hora:last-of-type .ura-cell[data-shown='1']").length,
    lit: (w.querySelector(".result-hora:last-of-type .dora-ura") as HTMLElement | null)?.dataset.lit ?? null,
    alice: w.querySelectorAll(".result-hora:last-of-type .alice-cell[data-shown='1']").length,
    points: [...w.querySelectorAll(".result-hora:last-of-type .result-value, [data-part=deltas]")].every((e) => getComputedStyle(e).visibility === "visible"),
  }));

test("ura indicators turn one by one (300 ms open, 400 ms each), then the ura han lights and the points come at showMs − 300", async ({ page }) => {
  await open(page, { horas: [hora(1, 0)], ryukyoku: null });
  await show(page);
  // showMs({ ura: 2, alice: 0 }) ＝ 300 ＋ 800 ＋ 300 ＝ 1400：点は 1100 ms 目から
  expect(await form(page)).toEqual({ ura: 0, lit: "0", alice: 0, points: false });
  await expect(win(page).locator(".ura-cell .ura-back").first()).toBeVisible();
  await page.clock.runFor(300);
  expect(await form(page)).toEqual({ ura: 1, lit: "0", alice: 0, points: false });
  await page.clock.runFor(400);
  expect(await form(page)).toEqual({ ura: 2, lit: "1", alice: 0, points: false });
  await page.clock.runFor(399);
  expect((await form(page)).points).toBe(false);
  await page.clock.runFor(1);
  expect(await form(page)).toEqual({ ura: 2, lit: "1", alice: 0, points: true });
  await expect(page.locator("body")).toHaveAttribute("data-show-done", "1");
  // 表になった牌は牌譜の表示牌のとおり、裏は残らない
  expect(await win(page).locator(".ura-cell .ura-face").evaluateAll((e) => e.map((x) => (x as HTMLElement).dataset.tile))).toEqual(["3s", "E"]);
  await expect(win(page).locator(".ura-cell .ura-back:visible")).toHaveCount(0);
});

test("all 15 alice tiles in two rows (8 + 7) with the hit and fall marks, one every 160 ms, kept over a redraw", async ({ page }) => {
  await open(page, { horas: [hora(1, 0, { points: 30, ura_indicators: ["3s"], ...flips(15) })], ryukyoku: null }, true);
  await show(page);
  const rows = win(page).locator(".result-alice .alice-row-all");
  expect(await rows.evaluateAll((r) => r.map((x) => x.querySelectorAll(".alice-cell").length))).toEqual([8, 7]);
  await expect(win(page).locator(".alice-more")).toHaveCount(0);
  expect(await win(page).locator(".alice-cell").evaluateAll((e) => e.map((x) => [(x as HTMLElement).dataset.tile, x.textContent]))).toEqual(
    Array.from({ length: 15 }, (_, i) => [TILES[i % 7], `＋${i % 3}${i % 4 === 3 ? "転落" : ""}`]),
  );
  // 300（窓）＋ 400（裏 1 枚）の後に 1 枚目
  await page.clock.runFor(699);
  expect((await form(page)).alice).toBe(0);
  await page.clock.runFor(1 + 160 * 5);
  expect(await form(page)).toEqual({ ura: 1, lit: "1", alice: 6, points: false });
  // 描き直し（対戦の画面の嶺上のツモ）でも、形はそのまま続く
  await page.evaluate(() => window.__fixed.showRedraw());
  expect((await form(page)).alice).toBe(6);
  await page.clock.runFor(160 * 9);
  expect(await form(page)).toEqual({ ura: 1, lit: "1", alice: 15, points: false });
  // 15 枚目の 160 ms の後に点：showMs ＝ 300 ＋ 400 ＋ 15 × 160 ＋ 300 ＝ 3400 の、最後の 300 ms の始め
  await page.clock.runFor(160);
  expect(await form(page)).toEqual({ ura: 1, lit: "1", alice: 15, points: true });
  // 窓に収まる（はみ出し・横の巻き取りがない）
  const fit = await win(page).evaluate((w) => {
    const b = w.getBoundingClientRect();
    return [...w.querySelectorAll(".alice-cell")].every((c) => c.getBoundingClientRect().right <= b.right + 0.5) && w.scrollWidth <= w.clientWidth;
  });
  expect(fit).toBe(true);
});

test("with the show turned off, the last form at once; a draw has no show", async ({ page }) => {
  await open(page, { horas: [hora(1, 0, { points: 30, ...flips(4) })], ryukyoku: null }, true);
  await show(page, undefined, false);
  expect(await form(page)).toEqual({ ura: 2, lit: "1", alice: 4, points: true });
  await expect(page.locator("body")).toHaveAttribute("data-show-done", "1");
  await page.evaluate(() =>
    window.__fixed.set({ ...window.__fixed.view(), result: { horas: [], ryukyoku: { reason: "exhaustive", tenpai: [true, false, false], hands: [["1p"], null, null], deltas: [10, -5, -5], scores: [10, -5, -5] } } } as never),
  );
  await show(page);
  await expect(page.locator("body")).toHaveAttribute("data-show-done", "1");
  await expect(win(page)).toHaveAttribute("data-kind", "ryukyoku");
});

test("the OK button with the count from outside, a disabled button, the waiting note; no buttons for a window that is not the last", async ({ page }) => {
  await open(page, { horas: [hora(1, 0), hora(2, 0, { points: 2000 })], ryukyoku: null });
  await show(page, 1, false, { resultButtons: [{ label: "OK", count: 5, id: "ok" }] });
  await expect(page.locator("#ok")).toHaveText("OK（5）");
  await expect(page.locator("#ok")).toBeEnabled();
  await page.evaluate(() =>
    window.__fixed.draw({ showResult: true, resultHora: 1, resultStage: { ura: 2, alice: 0, done: true }, resultNote: "ほかの人を待っています", resultButtons: [{ label: "OK", id: "ok", disabled: true, onClick: () => {} }] }),
  );
  await expect(page.locator("#ok")).toBeDisabled();
  const note = win(page).locator("[data-part=result-note]");
  await expect(note).toHaveText("ほかの人を待っています");
  expect((await note.boundingBox())!.x).toBeLessThan((await page.locator("#ok").boundingBox())!.x);
  // 最後でない和了の窓（resultHora 0）は OK なし。前の和了を 1 行で残す今の形
  await show(page, 0, true, { resultButtons: [] });
  await expect(win(page).locator("button")).toHaveCount(0);
  await expect(win(page).locator(".result-hora")).toHaveCount(1);
});

test("the tenpai bonus line above the moves of points, only when the log has the field", async ({ page }) => {
  const ryu = (more: Obj) => ({ horas: [], ryukyoku: { reason: "exhaustive", tenpai: [true, false, false], hands: [["1p", "1p"], null, null], deltas: [20, -10, -10], scores: [20, -10, -10], ...more } });
  await open(page, ryu({ tenpai_bonus: [10, -5, -5] }), true);
  await page.evaluate(() => window.__fixed.draw({ showResult: true }));
  const tb = win(page).locator("[data-part=tenpai-bonus]");
  await expect(tb).toContainText("聴牌賞");
  expect(await tb.locator(".tb-item").allTextContents()).toEqual(["東 あなた +10", "南 AI（s3c u301） -5", "西 AI（s3c u302） -5"]);
  expect(await win(page).evaluate((w) => [...w.children].map((c) => (c as HTMLElement).dataset.part ?? c.className))).toEqual(["result-head", "ryukyoku-hands", "tenpai-bonus", "deltas", "result-close"]);
  await page.evaluate(() => {
    const v = window.__fixed.view();
    window.__fixed.set({ ...v, result: { ...v.result!, ryukyoku: { ...v.result!.ryukyoku!, tenpai_bonus: [0, 0, 0] } } } as never);
    window.__fixed.draw({ showResult: true });
  });
  await expect(tb).toContainText("動きなし");
  await page.evaluate(() => {
    const v = window.__fixed.view();
    const { tenpai_bonus: _, ...rest } = v.result!.ryukyoku! as unknown as Record<string, unknown>;
    window.__fixed.set({ ...v, result: { ...v.result!, ryukyoku: rest } } as never);
    window.__fixed.draw({ showResult: true });
  });
  await expect(tb).toHaveCount(0);
});

test("without the new options the window has none of the new parts (the stream and the replay viewer)", async ({ page }) => {
  await open(page, { horas: [hora(1, 0, { points: 30, ...flips(15) })], ryukyoku: null }, true);
  await page.evaluate(() => window.__fixed.draw({ showResult: true }));
  await expect(win(page)).not.toHaveAttribute("data-stage", /./);
  await expect(win(page).locator(".ura-cell, .dora-ura, .alice-row-all, .result-note")).toHaveCount(0);
  // 配信の 7 こま（3 ＋ …ほか 9 枚… ＋ 3）のまま
  await expect(win(page).locator(".alice-cell")).toHaveCount(7);
  await expect(win(page).locator(".alice-more")).toHaveText("…ほか 9 枚…");
  await expect(win(page).locator(".result-close")).toHaveText("閉じる");
});
