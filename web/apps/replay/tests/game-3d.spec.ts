// 3D の卓（GAME_UI §10.3.7 の D1b の c）：game.html?view=3d。卓は Three.js の箱と単色、自分の手牌と重ねる表示は 2D と同じ DOM。
// 見ること：WebGL が使える所では 3D で描き、1 局を画面の操作で最後まで打てる・3D の牌の一覧（__game.screen3d）で他家の手牌の名前が出ない・
// 描いた画素（卓の外は背景の色、卓の中央は違う色）。WebGL が使えない所（getContext が null）では 2D に戻し、同じ 1 局を打てる。
// CI の ubuntu でも WebGL が描ける（game-3d-webgl.spec.ts、CI run 50466269875）ので、画素のテストも飛ばさない
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { expect, hang, test } from "./guard";
import { onFailure, perform } from "./game-actions";

test.use(onFailure);

test.beforeEach(({}, info) => {
  test.skip(info.project.name !== "pc", "PC の横画面で確かめる");
});

const here = dirname(fileURLToPath(import.meta.url));
interface Scenario {
  name: string;
  seed: string;
  seat: number;
  actions: string[];
}
const scenario = (name: string) => (JSON.parse(readFileSync(join(here, "game-scenarios.json"), "utf8")) as Scenario[]).find((s) => s.name === name)!;

/** 種と人の行動を決めた 1 局を、画面の操作で最後まで打つ。each は人の手番ごとに呼ぶ */
async function play(page: Page, s: Scenario, each: () => Promise<void> = async () => {}): Promise<void> {
  for (const a of s.actions) {
    await page.waitForFunction(() => window.__game.choices() !== null, null, { timeout: hang(30_000) });
    await each();
    await perform(page, a);
  }
  await page.waitForFunction(() => window.__game.over(), null, { timeout: hang(30_000) });
  expect(await page.evaluate(() => window.__game.sent())).toEqual(s.actions);
}

const open = async (page: Page, s: Scenario) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  await page.goto(`/game.html?autostart=1&seed=${s.seed}&seat=${s.seat}&botdelay=0&anim=0&hideseed=1&view=3d`);
  await page.evaluate(() => window.__game.ready);
  return errors;
};

test("view=3d: the table is drawn with WebGL boxes under the same DOM hand; the 3D list never names a hidden tile; one kyoku is played to the end", async ({ page }, info) => {
  test.setTimeout(hang(120_000));
  const s = scenario("reach_and_win");
  const errors = await open(page, s);
  let checked = 0;
  await play(page, s, async () => {
    const r = await page.evaluate(() => {
      const g = window.__game;
      const v = g.view()!;
      const me = g.config()!.human_seat;
      return { mode: g.view3d(), tiles: g.screen3d(), rivers: v.seats.map((x) => x.river.length), hands: v.seats.map((x) => (x.seat === me ? 0 : x.hand.length + (x.drawn !== null ? 1 : 0))), board: document.querySelectorAll("#table .fx-table[data-part=board]").length, canvas: document.querySelectorAll("#table canvas.fx-gl").length, mine: document.querySelectorAll("#table .fx-front [data-key]").length };
    });
    expect(r.mode).toEqual({ asked: true, mode: "3d", reason: null });
    // 2D の卓の層はなく、canvas が 1 つ。自分の手牌は DOM の層
    expect([r.board, r.canvas]).toEqual([0, 1]);
    expect(r.mine).toBeGreaterThanOrEqual(13);
    const tiles = r.tiles!;
    // 河は全員、他家の手牌は立てた箱で名前なし
    expect(tiles.filter((t) => t.id.startsWith("r:")).length).toBe(r.rivers.reduce((a, b) => a + b, 0));
    const stand = tiles.filter((t) => t.stand);
    expect(stand.length).toBe(r.hands.reduce((a, b) => a + b, 0));
    expect(stand.every((t) => t.pai === null)).toBe(true);
    expect(tiles.filter((t) => t.faceDown).every((t) => t.pai === null)).toBe(true);
    expect(tiles.filter((t) => !t.stand && !t.faceDown).every((t) => t.pai !== null)).toBe(true);
    checked++;
  });
  expect(checked).toBe(s.actions.length);
  // 描いた画素：左上の隅（卓の外）は背景の色、卓の中央は背景と違う
  const px = await page.evaluate(() => {
    const c = document.querySelector<HTMLCanvasElement>("#table canvas.fx-gl")!;
    const k = c.width / 1920;
    const t = document.createElement("canvas");
    t.width = c.width;
    t.height = c.height;
    const x = t.getContext("2d")!;
    x.drawImage(c, 0, 0);
    const at = (px: number, py: number) => [...x.getImageData(Math.round(px * k), Math.round(py * k), 1, 1).data];
    return { corner: at(8, 8), center: at(960, 456) };
  });
  expect(px.corner).toEqual([0x1d, 0x23, 0x27, 255]);
  expect(px.center).not.toEqual(px.corner);
  await page.screenshot({ path: info.outputPath("game-3d.png") });
  expect(errors).toEqual([]);
});

test("view=3d without WebGL: back to the 2D table, and the same kyoku is played to the end", async ({ page }) => {
  test.setTimeout(hang(120_000));
  // WebGL の文脈だけを作れなくする（2D の canvas はそのまま）
  await page.addInitScript(() => {
    const get = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, kind: string, ...rest: unknown[]) {
      if (kind === "webgl" || kind === "webgl2" || kind === "experimental-webgl") return null;
      return (get as (...a: unknown[]) => unknown).call(this, kind, ...rest);
    } as typeof get;
  });
  const s = scenario("reach_and_win");
  const warn: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "warning") warn.push(m.text());
  });
  const errors = await open(page, s);
  await play(page, s);
  expect(await page.evaluate(() => [window.__game.view3d(), window.__game.screen3d(), document.querySelectorAll("#table canvas.fx-gl").length, document.querySelectorAll("#table .fx-table[data-part=board]").length])).toEqual([{ asked: true, mode: "2d", reason: "webgl" }, null, 0, 1]);
  expect(warn.some((w) => w.includes("WebGL が使えないので 2D"))).toBe(true);
  expect(errors).toEqual([]);
});
