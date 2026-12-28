// 対戦の画面の窓の開き方（中身が一番多い形）と、確かめる画面の大きさ。届くかのテスト（game-reach.spec.ts）と写しの比べ（game-shots.spec.ts）が使う
// （GAME_UI §9.25。新しい窓を足したら OPEN に開き方を足す：game-reach.spec の「every window … has a way to open it here」が落ちる）
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { fakeServer, LONG } from "./fake-room";
import { expect, hang } from "./guard";

export const SIZES = [
  [1280, 720],
  [1280, 600],
  [1920, 1080],
] as const;
/** 覚えた部屋を 20（ROOM_KEEP_MAX） */
export async function manyRooms(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const now = Date.now();
    const rooms = Array.from({ length: 20 }, (_, i) => ({ room: `ROOM${String(i).padStart(12, "0")}`, member_key: "m".repeat(43), at: now - i * 60_000, rules: ["tenhou-sanma", "fever-sanma", "tenhou-yonma"][i % 3] }));
    localStorage.setItem("game.rooms", JSON.stringify(rooms));
    localStorage.setItem("game.onName", "とても長い名前ですよ");
  });
}

export async function title(page: Page, query = ""): Promise<void> {
  await page.goto(`/game.html?hideseed=1&anim=0${query}`);
  await page.evaluate(() => window.__game.ready);
  await expect(page.locator("#title")).toBeVisible();
}
/** 1 人の対局（四麻の半荘：相手の行・キーの一覧が一番多い） */
export async function inGame(page: Page, query = ""): Promise<void> {
  await page.goto(`/game.html?seed=0x7&seat=1&botdelay=0&anim=0&winanim=0&hideseed=1&rules=tenhou-yonma&length=hanchan&autostart=1${query}`);
  await expect.poll(() => page.evaluate(() => window.__game.choices() !== null), { timeout: hang(30_000) }).toBe(true);
}

/**
 * 窓ごとの、中身が一番多い形での開き方（開いた窓の選び方を返す）。q：対局の URL に足す（写しは time=none で時計を止める）
 */
export const OPEN: Record<string, (page: Page, q?: string) => Promise<string>> = {
  title: async (page) => (await title(page, "&online=1"), "#title"),
  boot: async (page) => {
    // 起動の窓は中身が決まっている（読み込みの間だけ）。そのまま出して見る
    await title(page);
    await page.evaluate(() => ((document.getElementById("title")!.hidden = true), (document.getElementById("boot")!.hidden = false)));
    return "#boot";
  },
  crash: async (page, q) => {
    await inGame(page, q);
    await page.evaluate(() => window.__game.crashNow(`止まった理由の長い文 ${"x".repeat(4000)}`));
    return "#crash";
  },
  credits: async (page) => (await title(page), await page.locator("#titleCredits").click(), "#credits"),
  setup: async (page) => {
    await title(page);
    await page.locator("#titleStart").click();
    await page.locator("#rules").selectOption("tenhou-yonma");
    await expect(page.locator("#oppRow3")).toBeVisible();
    return "#setup";
  },
  // ルールの詳細設定（GAME_RULES_EDIT §1）：項目の一番多い天鳳三麻
  rulesEdit: async (page) => {
    await title(page);
    await page.locator("#titleStart").click();
    await page.locator("#rulesOpen").click();
    await expect(page.locator("#rulesGroups h3").first()).toBeVisible();
    return "#rulesEdit";
  },
  // ルールの知らせ：直した項目と、外した AI の席 2 つ（モデルは決まったもの 1 つ。写しのある PC でも同じ中身）
  rulesNotice: async (page) => {
    const ok = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "model-manifest-ok.json"), "utf8"));
    await page.route("**/models/index.json", (r) => r.fulfill({ json: { models: [{ id: "fit@u1", name: "fit@u1", role: "合う" }] } }));
    await page.route("**/models/fit@u1/manifest.json", (r) => r.fulfill({ json: ok }));
    await title(page, "&length=single");
    await page.locator("#titleStart").click();
    for (const o of ["#opp1", "#opp2"]) await page.locator(o).selectOption("fit@u1");
    await page.locator("#rulesOpen").click();
    await page.locator('#rulesGroups .row[data-key="wall.layout"] select').selectOption("fixed_rinshan");
    await expect(page.locator("#rulesNoticeList li")).toHaveCount(3);
    return "#rulesNotice";
  },
  online: async (page) => {
    await manyRooms(page);
    await title(page, "&online=1");
    await page.locator("#titleOnline").click();
    await expect(page.locator("#onRooms li")).toHaveCount(20);
    return "#online";
  },
  lobby: async (page) => {
    await fakeServer(page);
    await title(page, "&online=1");
    await page.locator("#titleOnline").click();
    await page.locator("#onName").fill("あなた");
    await page.locator("#onCreate").click();
    await expect(page.locator("#lobbyGames li")).toHaveCount(20);
    await expect(page.locator("#lobbyStats [role=tab]")).toHaveCount(4);
    return "#lobby";
  },
  startCheck: async (page) => {
    const s = await fakeServer(page);
    await title(page, "&online=1");
    await page.locator("#titleOnline").click();
    await page.locator("#onName").fill("あなた");
    await page.locator("#onCreate").click();
    await expect(page.locator("#lobby")).toBeVisible();
    s.ws().send(JSON.stringify({ type: "start_check", ok: true, seats: [0, 1, 2, 3].map((seat) => ({ seat, member: seat === 2 ? null : seat, name: seat === 2 ? null : seat === 0 ? "あなた" : LONG, kind: seat === 2 ? "ai" : "human" })) }));
    await expect(page.locator("#startCheck")).toBeVisible();
    return "#startCheck";
  },
  relink: async (page) => {
    // つなぎ直しの窓は中身が決まっている（字と 1 つのボタン）。そのまま出して見る
    await title(page);
    await page.evaluate(() => ((document.getElementById("title")!.hidden = true), (document.getElementById("relink")!.hidden = false)));
    return "#relink";
  },
  menu: async (page, q) => (await inGame(page, q), await page.keyboard.press("Escape"), await expect(page.locator("#menu")).toBeVisible(), "#menu"),
  leave: async (page, q) => {
    await inGame(page, q);
    await page.keyboard.press("Escape");
    await page.locator("#quit").click();
    await expect(page.locator("#leave")).toBeVisible();
    return "#leave";
  },
  closeAsk: async (page) => {
    // デスクトップの版だけの窓（中身が決まっている）。そのまま出して見る
    await title(page);
    await page.evaluate(() => ((document.getElementById("title")!.hidden = true), (document.getElementById("closeAsk")!.hidden = false)));
    return "#closeAsk";
  },
  prefs: async (page, q) => (await inGame(page, q), await page.keyboard.press("Escape"), await page.locator("#openPrefs").click(), await expect(page.locator("#prefs")).toBeVisible(), "#prefs"),
};

