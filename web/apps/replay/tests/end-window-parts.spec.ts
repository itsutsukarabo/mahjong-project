// 対局の終わりの窓（@mj/render-2d の gameEndEl）の口 gameEndParts・gameEndNote（対戦の ③-5、GAME_FRIEND_FLOW §4・§7.3。対戦の依頼 2026-12-20）。
// 渡さなければ、配信・牌譜再生の窓の DOM は口を足す前と 1 字も同じ（end-window-before.json は、足す前のコード〔c03c2fc〕で同じ 4 通りを撮った outerHTML）。
// 2026-12-28（オーナー）：祝儀の列はルール（chips.enabled）で出し、列の名前に単位を書く（「祝儀」→「祝儀（枚）」）。そのため祝儀のある 2 通り
// （Buttons）は祝儀のあるルールで描き、end-window-before.json のその 2 つの列の名前だけを替えた（ほかの字は c03c2fc で撮ったまま）。
// 渡せば、見出し → before → 順位の表 → after → 字とボタン の順に入り、窓が広くなる（高さは今の max-height と overflow: auto のまま）
import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { expect, test } from "./guard";

const BEFORE = JSON.parse(readFileSync(new URL("./end-window-before.json", import.meta.url), "utf8")) as Record<string, string>;

test.beforeEach(({}, info) => {
  test.skip(info.project.name !== "pc", "画面の大きさはテストの中で決める");
});

async function open(page: Page): Promise<string[]> {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto("/fixed.html");
  await page.waitForSelector("body[data-ready]");
  return errors;
}

/** 4 通り（固定の配置・今までの配置 × 閉じるだけ・ボタンと祝儀と飛び）を、more を足して描いた outerHTML */
const drawAll = (page: Page, more: "none" | "undefined" | "parts") =>
  page.evaluate(async (more) => {
    const meta = (chips: number[], tobi: boolean[]) => ({ game_id: "fixed", visibility: "full", num_players: 3, players: ["あなた", "AI（s3c u301）", "AI（s3c u302）"], kyokus: [], game_end: { scores: [60000, 46000, -1000], ranks: [1, 2, 3], settlement: [40, 6, -46], tobi, chips_total: chips } });
    const btns = [{ label: "牌譜を保存", onClick: () => {} }, { label: "もう 1 ゲーム！", id: "again", count: 10, disabled: true, onClick: () => {} }];
    const extra =
      more === "none"
        ? {}
        : more === "undefined"
          ? { gameEndParts: undefined, gameEndNote: undefined }
          : { gameEndParts: { before: [Object.assign(document.createElement("div"), { id: "b1" }), Object.assign(document.createElement("div"), { id: "b2" })], after: [Object.assign(document.createElement("div"), { id: "a1" })] }, gameEndNote: "ほかの人を待っています" };
    const out: Record<string, string> = {};
    const win = () => document.querySelector("[data-part=game-end]")!.outerHTML;
    window.__fixed.draw({ showGameEnd: true, meta: meta([0, 0, 0], [false, false, false]) as never, ...extra });
    out.fixedPlain = win();
    await window.__fixed.rules({ chips: { enabled: true } });
    window.__fixed.draw({ showGameEnd: true, meta: meta([5, 0, -5], [false, false, true]) as never, gameEndButtons: btns, ...extra });
    out.fixedButtons = win();
    await window.__fixed.rules({});
    window.__fixed.draw();
    const host = document.createElement("div");
    host.style.cssText = "position:fixed;left:0;top:0;width:1440px;height:900px";
    document.body.append(host);
    window.__fixed.classic(host, 1440, 900, { showGameEnd: true, meta: meta([0, 0, 0], [false, false, false]) as never, ...extra });
    out.classicPlain = host.querySelector("[data-part=game-end]")!.outerHTML;
    await window.__fixed.rules({ chips: { enabled: true } });
    window.__fixed.classic(host, 1440, 900, { showGameEnd: true, meta: meta([5, 0, -5], [false, false, true]) as never, gameEndButtons: btns, ...extra });
    out.classicButtons = host.querySelector("[data-part=game-end]")!.outerHTML;
    await window.__fixed.rules({});
    host.remove();
    return out;
  }, more);

test("without gameEndParts and gameEndNote, the game-end window is the same DOM as before, to the letter, in both layouts", async ({ page }) => {
  const errors = await open(page);
  expect(Object.keys(BEFORE)).toEqual(["fixedPlain", "fixedButtons", "classicPlain", "classicButtons"]);
  expect(await drawAll(page, "none")).toEqual(BEFORE);
  expect(await drawAll(page, "undefined")).toEqual(BEFORE);
  // 渡した時は違う DOM になる（比べ方が空振りしていない）
  const given = await drawAll(page, "parts");
  for (const k of Object.keys(BEFORE)) expect(given[k], k).not.toBe(BEFORE[k]);
  expect(errors).toEqual([]);
});

test("with gameEndParts and gameEndNote: heading, before, the rank table, after, then the note and the buttons; the window is wider, and as high as the screen allows", async ({ page }) => {
  const errors = await open(page);
  const got = await page.evaluate(() => {
    const meta = { game_id: "fixed", visibility: "full", num_players: 3, players: ["あなた", "AI（s3c u301）", "AI（s3c u302）"], kyokus: [], game_end: { scores: [60000, 46000, -1000], ranks: [1, 2, 3], settlement: [40, 6, -46], tobi: [false, false, false], chips_total: [0, 0, 0] } };
    // 中身で高さが決まる要素（窓は縦の flex なので、中身のない要素に height だけ付けると縮む）
    const mk = (id: string, h: number) => {
      const e = Object.assign(document.createElement("div"), { id });
      e.append(Object.assign(document.createElement("div"), { style: `height:${h}px` }));
      return e;
    };
    // 局のまとめが長いとき（高さ 1200px）：窓は画面の中に収まり、中が動く
    const b1 = mk("b1", 1200), b2 = mk("b2", 10), a1 = mk("a1", 20);
    const parts = { before: [b1, b2], after: [a1] };
    const btns = [{ label: "牌譜を保存", onClick: () => {} }, { label: "もう 1 ゲーム！", id: "again", count: 10, disabled: true, onClick: () => {} }];
    const shape = (box: Element) => {
      const r = box.getBoundingClientRect();
      return {
        order: [...box.children].map((c) => c.id || c.className),
        foot: [...box.querySelector(".result-buttons")!.children].map((c) => `${c.className}:${c.textContent}`),
        wide: box.classList.contains("result-final-parts"),
        width: Math.round(r.width),
        scrolls: box.scrollHeight > box.clientHeight && getComputedStyle(box).overflowY === "auto",
        inside: r.top >= 0 && r.bottom <= innerHeight,
        same: box.querySelector("#b1") === b1 && box.querySelectorAll("#b1").length === 1,
      };
    };
    const out: Record<string, unknown> = {};
    window.__fixed.draw({ showGameEnd: true, meta: meta as never, gameEndButtons: btns, gameEndParts: parts, gameEndNote: "ほかの人を待っています" });
    window.__fixed.draw({ showGameEnd: true, meta: meta as never, gameEndButtons: btns, gameEndParts: parts, gameEndNote: "ほかの人を待っています" }); // 描き直しても同じ要素が 1 つずつ
    out.fixed = shape(document.querySelector("[data-part=game-end]")!);
    // 字だけ（parts なし）：窓の幅は今までのまま
    window.__fixed.draw({ showGameEnd: true, meta: meta as never, gameEndNote: "あと 5 秒" });
    const n = document.querySelector("[data-part=game-end]")!;
    out.noteOnly = { wide: n.classList.contains("result-final-parts"), width: Math.round(n.getBoundingClientRect().width), foot: [...n.querySelector(".result-buttons")!.children].map((c) => `${c.className}:${c.textContent}`) };
    window.__fixed.draw();
    const host = document.createElement("div");
    host.style.cssText = "position:fixed;left:0;top:0;width:1440px;height:900px";
    document.body.append(host);
    window.__fixed.classic(host, 1440, 900, { showGameEnd: true, meta: meta as never, gameEndButtons: btns, gameEndParts: parts, gameEndNote: "ほかの人を待っています" });
    out.classic = shape(host.querySelector("[data-part=game-end]")!);
    host.remove();
    return out;
  });
  const shape = {
    order: ["result-head", "b1", "b2", "final-table", "a1", "result-buttons"],
    foot: ["result-note:ほかの人を待っています", "result-close:牌譜を保存", "result-close:もう 1 ゲーム！（10）"],
    wide: true,
    scrolls: true,
    inside: true,
    same: true,
  };
  expect(got.fixed).toEqual({ ...shape, width: 960 * (await page.evaluate(() => window.__fixed.scale())) });
  expect(got.classic).toEqual({ ...shape, width: 960 });
  expect(got.noteOnly).toEqual({ wide: false, width: Math.round(560 * (await page.evaluate(() => window.__fixed.scale()))), foot: ["result-note:あと 5 秒", "result-close:閉じる"] });
  expect(errors).toEqual([]);
});
