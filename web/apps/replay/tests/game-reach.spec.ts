// 対戦の画面のすべての窓で、すべてのボタン・押せる要素に届くか（オーナー 2026-12-26、GAME_UI §9.25）。
// 窓の一覧は game.html から作る（#screen の中の .window・role="dialog"・role="alertdialog" と #title）。下の OPEN に開き方のない窓があれば落ちる
// （新しい窓を足したら、ここに中身が一番多い形での開き方を足す）。対局中の卓の窓（和了・流局の結果、対局の終わり）は、四麻の半荘を打って見る。
// 届くか：要素ごとに、送れる所（overflow が auto・scroll）だけを送って見えるようにし、画面の中にあって、その点の一番上がその要素であること。
// 送れない所（#screen の overflow: hidden など）が送られたら、人は届かないので落とす。
// 中身が一番多い形：友人戦の窓はテストがサーバーの役をして（routeWebSocket）、席 4・メンバー 12（サーバーに上限がない）・一覧 20 局（ROOM_GAMES_MAX）・
// 成績のタブ 4 つ（GAME_FORMS の全部）・覚えた部屋 20（ROOM_KEEP_MAX）・名前 16 字（NAME_MAX）を送る。
// 友人戦の対局の終わりの窓（成績の場所つき）は、エンジンで最後まで打った四麻の半荘を、サーバーの役が 1 つの update で送って開く
import type { Page } from "@playwright/test";
import { fakeServer, finishedYonma, LONG } from "./fake-room";
import { expect, hang, test } from "./guard";
import { onFailure, perform } from "./game-actions";

test.use(onFailure);
test.beforeEach(({}, info) => {
  test.skip(info.project.name !== "pc", "PC の横画面で確かめる（大きさは下の 3 つ）");
});

const SIZES = [
  [1280, 720],
  [1280, 600],
  [1920, 1080],
] as const;
/** root の中の押せる要素が、すべて人に届くか。届かないものの説明を返す（空なら全部届く） */
async function unreachable(page: Page, root: string): Promise<string[]> {
  return page.evaluate((sel) => {
    const top = document.querySelector<HTMLElement>(sel);
    if (!top) return [`${sel} がない`];
    const pick = "button, select, input, textarea, a[href], [role=tab], [tabindex]:not([tabindex='-1'])";
    const els = [...top.querySelectorAll<HTMLElement>(pick)].filter((e) => e.checkVisibility({ checkVisibilityCSS: true }));
    const bad: string[] = [];
    const scrollables = (e: HTMLElement) => {
      const out: HTMLElement[] = [];
      for (let p = e.parentElement; p; p = p.parentElement) out.push(p);
      out.push(document.scrollingElement as HTMLElement);
      return out;
    };
    for (const e of els) {
      const name = `${e.tagName.toLowerCase()}${e.id ? `#${e.id}` : ""}「${(e.textContent ?? (e as HTMLInputElement).value ?? "").trim().slice(0, 20)}」`;
      const ups = scrollables(e);
      const before = ups.map((p) => [p.scrollTop, p.scrollLeft] as const);
      e.scrollIntoView({ block: "nearest", inline: "nearest" });
      // 人が送れない所（overflow が auto・scroll でない所）が送られたら、届かない
      const forced = ups.filter((p, i) => {
        const moved = p.scrollTop !== before[i]![0] || p.scrollLeft !== before[i]![1];
        if (!moved || p === document.scrollingElement) return moved && p === document.scrollingElement && getComputedStyle(document.body).overflow === "hidden";
        const s = getComputedStyle(p);
        return !/(auto|scroll)/.test(s.overflowY + s.overflowX);
      });
      const r = e.getBoundingClientRect();
      const [cx, cy] = [r.left + r.width / 2, r.top + r.height / 2];
      const hit = document.elementFromPoint(cx, cy);
      if (forced.length) bad.push(`${name}：送れない所が送られた（${forced.map((p) => p.id || p.tagName).join("・")}）`);
      else if (r.width === 0 || r.height === 0) bad.push(`${name}：大きさが 0`);
      else if (cx < 0 || cy < 0 || cx > innerWidth || cy > innerHeight) bad.push(`${name}：画面の外（${Math.round(cx)}, ${Math.round(cy)}）`);
      else if (!hit || !(hit === e || e.contains(hit))) bad.push(`${name}：その点の一番上が ${hit ? `${hit.tagName.toLowerCase()}${hit.id ? `#${hit.id}` : ""}` : "なし"}`);
      // 送れない所は元に戻す（次の要素の確かめを汚さない）
      ups.forEach((p, i) => {
        p.scrollTop = before[i]![0];
        p.scrollLeft = before[i]![1];
      });
    }
    return bad;
  }, root);
}

/** 覚えた部屋を 20（ROOM_KEEP_MAX） */
async function manyRooms(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const now = Date.now();
    const rooms = Array.from({ length: 20 }, (_, i) => ({ room: `ROOM${String(i).padStart(12, "0")}`, member_key: "m".repeat(43), at: now - i * 60_000, rules: ["tenhou-sanma", "fever-sanma", "tenhou-yonma"][i % 3] }));
    localStorage.setItem("game.rooms", JSON.stringify(rooms));
    localStorage.setItem("game.onName", "とても長い名前ですよ");
  });
}

async function title(page: Page, query = ""): Promise<void> {
  await page.goto(`/game.html?hideseed=1&anim=0${query}`);
  await page.evaluate(() => window.__game.ready);
  await expect(page.locator("#title")).toBeVisible();
}
/** 1 人の対局（四麻の半荘：相手の行・キーの一覧が一番多い） */
async function inGame(page: Page): Promise<void> {
  await page.goto("/game.html?seed=0x7&seat=1&botdelay=0&anim=0&winanim=0&hideseed=1&rules=tenhou-yonma&length=hanchan&autostart=1");
  await expect.poll(() => page.evaluate(() => window.__game.choices() !== null), { timeout: hang(30_000) }).toBe(true);
}

/** 窓ごとの、中身が一番多い形での開き方（開いた窓の選び方を返す） */
const OPEN: Record<string, (page: Page) => Promise<string>> = {
  title: async (page) => (await title(page, "&online=1"), "#title"),
  boot: async (page) => {
    // 起動の窓は中身が決まっている（読み込みの間だけ）。そのまま出して見る
    await title(page);
    await page.evaluate(() => ((document.getElementById("title")!.hidden = true), (document.getElementById("boot")!.hidden = false)));
    return "#boot";
  },
  crash: async (page) => {
    await inGame(page);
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
  menu: async (page) => (await inGame(page), await page.keyboard.press("Escape"), await expect(page.locator("#menu")).toBeVisible(), "#menu"),
  leave: async (page) => {
    await inGame(page);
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
  prefs: async (page) => (await inGame(page), await page.keyboard.press("Escape"), await page.locator("#openPrefs").click(), await expect(page.locator("#prefs")).toBeVisible(), "#prefs"),
};

test("every window of game.html has a way to open it here (a new window must be added to OPEN)", async ({ page }) => {
  await title(page);
  const ids = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>("#screen .window, #screen [role=dialog], #screen [role=alertdialog], #title")].map((e) => e.id));
  expect(ids.every((id) => id !== "")).toBe(true);
  expect([...new Set(ids)].sort()).toEqual(Object.keys(OPEN).sort());
});

for (const [w, h] of SIZES) {
  for (const id of Object.keys(OPEN)) {
    test(`${w}×${h}: every button of ${id} can be reached and pressed`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h });
      const root = await OPEN[id]!(page);
      await expect(page.locator(root)).toBeVisible();
      expect(await unreachable(page, root)).toEqual([]);
    });
  }

  test(`${w}×${h}: the end of a game in a room (its stats with the most rows and the longest names) can be reached and pressed`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    const s = await fakeServer(page);
    await title(page, "&online=1");
    await page.locator("#titleOnline").click();
    await page.locator("#onName").fill("あなた");
    await page.locator("#onCreate").click();
    await expect(page.locator("#lobbyStats [role=tab]")).toHaveCount(4);
    s.ws().send(JSON.stringify({ type: "started", seat: 0, rules: "tenhou-yonma", length: "hanchan", time: null }));
    s.ws().send(JSON.stringify({ type: "update", ...finishedYonma() }));
    await expect(page.locator("#table [data-part=game-end] #endStats")).toBeVisible();
    // 対局の終わりの成績は、今の対局のルールと形のタブだけ（main.ts の paintStats の only）。行は 12 人、名前は 16 字
    await expect(page.locator("#endStats [role=tab]")).toHaveText(["天鳳四麻・半荘"]);
    await expect(page.locator("#endStats .stats-table tbody tr")).toHaveCount(12);
    expect(await unreachable(page, "#screen")).toEqual([]);
  });

  test(`${w}×${h}: the windows on the table (results of wins and draws, the end of the game) of a tenhou-yonma hanchan`, async ({ page }) => {
    test.setTimeout(hang(300_000));
    await page.setViewportSize({ width: w, height: h });
    await page.goto("/game.html?seed=0x7&seat=1&botdelay=0&anim=0&winwait=2000&winanim=0&hideseed=1&rules=tenhou-yonma&length=hanchan&autostart=1");
    const seen = new Set<string>();
    for (let i = 0; i < 4000; i++) {
      const state = await page.evaluate(() => (window.__game.over() ? "over" : window.__game.resultWindow()?.open && document.querySelector("#winOk:not([disabled])") ? "between" : window.__game.choices() ? "choices" : "wait"));
      if (state === "over") break;
      if (state === "between") {
        const part = await page.evaluate(() => document.querySelector("#table .result")?.getAttribute("data-part") ?? "result");
        if (!seen.has(part)) {
          seen.add(part);
          expect(await unreachable(page, "#screen"), part).toEqual([]);
        }
        await page.locator("#winOk").click();
      } else if (state === "choices") {
        const c = (await page.evaluate(() => window.__game.choices()))!;
        await perform(page, c.find((a) => a.endsWith(":tsumogiri")) ?? c.find((a) => a.startsWith("dahai:")) ?? c.find((a) => a === "pass") ?? c[0]!);
      }
      else await page.waitForTimeout(50);
    }
    await expect(page.locator("#table [data-part=game-end]")).toBeVisible();
    expect(await unreachable(page, "#screen")).toEqual([]);
    expect(seen.size).toBeGreaterThan(0);
  });
}
