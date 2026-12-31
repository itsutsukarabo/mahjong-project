// タイトル・設定の窓・キーの割り当て・一時停止・音（GAME_UI §9.21、段 S1-5・S1-4）
import { BGM_TRACKS, BGM_TRACK_NAMES, availableTracks } from "@mj/audio";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { expect, test, hang } from "./guard";
import { screenCommit } from "../screen-commit";
import { versionText } from "../src/game/version";
import { onFailure, perform } from "./game-actions";

test.use(onFailure);

test.beforeEach(({}, info) => {
  test.skip(info.project.name !== "pc", "PC の横画面で確かめる");
});

interface Scenario {
  name: string;
  seed: string;
  seat: number;
  actions: string[];
}
const ALL = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "game-scenarios.json"), "utf8")) as Scenario[];
const scenario = (name: string) => ALL.find((s) => s.name === name)!;

async function open(page: Page, query: string): Promise<string[]> {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(`/game.html?${query}`);
  await page.evaluate(() => window.__game.ready);
  return errors;
}
const ready = (page: Page) => page.waitForFunction(() => window.__game.over() || window.__game.choices() !== null);

/**
 * 局を進める側（Worker）に届いたかを、時間ではなく**返事**で確かめる道具。Worker は頼まれた順に返すので、`__reached()` の返事が来れば、
 * その前に送った一時停止・続けるはもう効いていて、それまでに Worker が出したものは全部ページに届いている（対局を変えない依頼 check_models を使う）。
 * 来た持ち時間（clock）も、届いた順に時刻（ページの時計）つきで残す。`__pauseOnAct = true` なら、次に人の行動を送った直後に、同じ処理の中で「設定」を押す
 */
type Seen = { decision: number | null; move: number | null; t: number };
type Spy = { __seen: Seen[]; __reached(): Promise<number>; __pauseOnAct: boolean };
const spyWorker = (page: Page) =>
  page.addInitScript(() => {
    const w = window as unknown as Spy;
    w.__seen = [];
    w.__pauseOnAct = false;
    const W = window.Worker;
    window.Worker = class extends W {
      constructor(url: string | URL, opts?: WorkerOptions) {
        super(url, opts);
        this.addEventListener("message", (ev) => {
          const m = ev.data as { type: string; decision: number | null; move: number | null };
          if (m.type === "clock") w.__seen.push({ decision: m.decision, move: m.move, t: performance.now() });
        });
        w.__reached = () =>
          new Promise((r) => {
            const on = (ev: MessageEvent) => {
              if ((ev.data as { type: string }).type !== "models") return;
              this.removeEventListener("message", on);
              r(performance.now());
            };
            this.addEventListener("message", on);
            super.postMessage({ op: "check_models", manifests: {}, length: "single" });
          });
      }
      override postMessage(m: unknown, o?: unknown): void {
        super.postMessage(m, o as StructuredSerializeOptions);
        if (!w.__pauseOnAct || (m as { op: string }).op !== "act") return;
        w.__pauseOnAct = false;
        // 画面が送り終えてから（同じ処理の続きで）止める：止める依頼は、行動のすぐ後に Worker に届く
        queueMicrotask(() => document.getElementById("settings")!.click());
      }
    };
  });
const reached = (page: Page) => page.evaluate(() => (window as unknown as Spy).__reached());
const seen = (page: Page) => page.evaluate(() => (window as unknown as Spy).__seen);
const pageNow = (page: Page) => page.evaluate(() => performance.now());
const focused = (page: Page) => page.evaluate(() => document.activeElement?.id ?? "");

test("the title: start, settings (and quit only in the app); up and down move, Enter opens; start goes to choosing the opponents and back", async ({ page }) => {
  const errors = await open(page, "botdelay=0");
  await expect(page.locator("#title")).toBeVisible();
  await expect(page.locator("#title .menu button:visible")).toHaveText(["対局を始める", "設定"]);
  await expect(page.locator("#titleQuit")).toBeHidden();
  // 版（GAME_UI §9.23）：「画面 <画面のソースのコミット>・エンジン <WASM のソースのコミット>」。どちらも作ったときの値で、ここで同じやり方で出した値と同じ
  const engine = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../../../packages/engine/pkg/build-info.json"), "utf8"));
  await expect(page.locator("#version")).toHaveText(/^画面 [0-9a-f]{7}\+?・エンジン [0-9a-f]{7}\+?$/);
  await expect(page.locator("#version")).toHaveText(versionText(screenCommit(), engine));
  expect(await focused(page)).toBe("titleStart");
  await page.keyboard.press("ArrowDown");
  expect(await focused(page)).toBe("titlePrefs");
  await page.keyboard.press("ArrowDown");
  expect(await focused(page)).toBe("titleStart");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  await expect(page.locator("#prefs")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("#prefs")).toBeHidden();
  expect(await focused(page)).toBe("titlePrefs");
  // Esc はタイトルでは何もしない（止める対局がない）
  await page.keyboard.press("Escape");
  await expect(page.locator("#title")).toBeVisible();
  await page.locator("#titleStart").click();
  await expect(page.locator("#setup")).toBeVisible();
  await page.locator("#setupBack").click();
  await expect(page.locator("#setup")).toBeHidden();
  await expect(page.locator("#title")).toBeVisible();
  expect(await page.evaluate(() => window.__game.config())).toBeNull();
  expect(errors).toEqual([]);
});

test("the settings window: sound, display and the automatic settings take effect at once and are kept; chi is not listed for three players", async ({ page }) => {
  // sound=1：自動の操作の下でも、音は設定どおり（何も書かないと消す）
  const errors = await open(page, "botdelay=0&sound=1");
  await page.locator("#titlePrefs").click();
  // 自動の設定：卓の左の 4 つと同じ値
  const p = page.locator('#prefsAutos button[data-auto="noCalls"]');
  await expect(page.locator("#prefsAutos button")).toHaveText(["自動和了", "鳴きなし", "ツモ切り", "自動北抜き"]);
  await p.click();
  await expect(p).toHaveAttribute("aria-checked", "true");
  await expect(page.locator("#noCalls")).toHaveAttribute("aria-checked", "true");
  // 牌の動き
  await page.locator("#animNo").click();
  await expect(page.locator("#animNo")).toHaveAttribute("aria-pressed", "true");
  // 音：既定は効果音 80・BGM 30。消す・音量
  await expect(page.locator("#seVal")).toHaveText("80");
  await expect(page.locator("#bgmVal")).toHaveText("30");
  await page.locator("#bgmOn").click();
  await expect(page.locator("#bgmOn")).toHaveAttribute("aria-checked", "false");
  await page.locator("#seVol").fill("55");
  await expect(page.locator("#seVal")).toHaveText("55");
  // キーの一覧：三麻なのでチーはない。変えられないキーは見せるだけ
  const names = await page.locator("#keyList .krow > span:first-child").allTextContents();
  expect(names).not.toContain("チー");
  expect(names).toContain("立直");
  expect(names).toEqual(expect.arrayContaining(["フィーバーリーチ", "ダブルフィーバーリーチ"]));
  await expect(page.locator('#keyList button[data-key-action="feverReach"]')).toHaveText("F");
  await expect(page.locator('#keyList button[data-key-action="doubleReach"]')).toHaveText("Shift+F");
  // 長い名前も、隣のキーのボタンに当たらない
  expect(await page.locator("#keyList .krow:not(.fixed)").evaluateAll((rs) => rs.filter((r) => r.children[0]!.getBoundingClientRect().right > r.children[1]!.getBoundingClientRect().left).map((r) => r.textContent))).toEqual([]);
  await expect(page.locator("#keyList .krow.fixed")).toHaveText([/Esc（変えられません）/, /F11・Alt\+Enter（変えられません）/, /^窓・タイトルの中で選ぶ・押す↑↓・Enter（変えられません）$/]);
  // 窓の中に収まる（はみ出さない）
  const win = (await page.locator("#prefs").boundingBox())!;
  for (const id of ["#keyReset", "#prefsClose", "#keyList .krow.fixed >> nth=-1"]) {
    const r = (await page.locator(id).boundingBox())!;
    expect(r.y + r.height, id).toBeLessThanOrEqual(win.y + win.height);
  }
  const reset = (await page.locator("#keyReset").boundingBox())!;
  const close = (await page.locator("#prefsClose").boundingBox())!;
  expect(reset.y + reset.height).toBeLessThanOrEqual(close.y);
  // 覚える（この PC の localStorage）
  const saved = await page.evaluate(() => [localStorage.getItem("game.noCalls"), localStorage.getItem("game.anim"), JSON.parse(localStorage.getItem("mj-audio:game") ?? "{}")]);
  expect(saved).toEqual(["1", "0", { bgm: { on: false }, se: { volume: 55 } }]);
  await page.goto("/game.html?botdelay=0&sound=1");
  await page.evaluate(() => window.__game.ready);
  await page.locator("#titlePrefs").click();
  await expect(page.locator("#seVal")).toHaveText("55");
  await expect(page.locator("#bgmOn")).toHaveAttribute("aria-checked", "false");
  await expect(page.locator("#animNo")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator('#prefsAutos button[data-auto="noCalls"]')).toHaveAttribute("aria-checked", "true");
  expect(errors).toEqual([]);
});

test("the BGM piece (GAME_UI 8.6-2): auto and the pieces that are in; the choice is kept and still chosen next time, its source is in the credits, and under automation nothing is loaded", async ({ page }) => {
  // 出す鍵は @mj/audio の availableTracks から読む（打ち込みの入った曲が増えても、このテストは直さない。配信の 2027-01-01 06:05 の知らせ）
  const tracks = availableTracks();
  const piece = tracks.find((t) => t !== "auto")!;
  const missing = BGM_TRACKS.find((t) => !tracks.includes(t));
  expect(piece).toBeDefined();
  // 自動の操作の下で sound=1 を書かない：曲を選んでも録音を読まない（音を消すのは前のまま）
  const errors = await open(page, "botdelay=0");
  const creditIds = async () => {
    await page.locator("#titleCredits").click();
    const ids = await page.locator("#creditList li").evaluateAll((ls) => ls.map((l) => (l as HTMLElement).dataset.id ?? ""));
    await page.locator("#creditsClose").click();
    return ids;
  };
  expect((await creditIds()).filter((id) => id.startsWith("bgm-piece-"))).toEqual([]);
  await page.locator("#titlePrefs").click();
  const sel = page.locator("#bgmTrack");
  // 出すのは自動（先頭）と、打ち込みの入った曲だけ
  expect(tracks[0]).toBe("auto");
  expect(await sel.locator("option").evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value))).toEqual(tracks);
  await expect(sel.locator("option")).toHaveText(tracks.map((t) => BGM_TRACK_NAMES[t]));
  await expect(sel).toHaveValue("auto");
  await sel.selectOption(piece);
  await expect(sel).toHaveAttribute("title", BGM_TRACK_NAMES[piece]);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("mj-audio:game") ?? "{}").track)).toBe(piece);
  expect(await page.evaluate(() => window.__game.sound())).toMatchObject({ se: null, bgm: null });
  // 次に開いた時も選んだまま
  const reopen = async () => {
    await page.goto("/game.html?botdelay=0");
    await page.evaluate(() => window.__game.ready);
    await page.locator("#titlePrefs").click();
  };
  await reopen();
  await expect(sel).toHaveValue(piece);
  await page.locator("#prefsClose").click();
  expect(await creditIds()).toContain(`bgm-piece-${piece}`);
  expect(await page.evaluate(() => window.__game.sound())).toMatchObject({ se: null, bgm: null });
  // 覚えた値が知らない値・まだ打ち込みのない曲なら（自動で鳴るので）自動を選んだ形で出し、曲の出どころも出さない
  for (const saved of ["nope", ...(missing ? [missing] : [])]) {
    await page.evaluate((t) => localStorage.setItem("mj-audio:game", JSON.stringify({ track: t })), saved);
    await reopen();
    await expect(sel, saved).toHaveValue("auto");
    await page.locator("#prefsClose").click();
    expect((await creditIds()).filter((id) => id.startsWith("bgm-piece-")), saved).toEqual([]);
  }
  expect(errors).toEqual([]);
});

test("keys: choose an action, press a key; a key in use swaps; Esc, F11 and Ctrl are refused; the buttons show the new key; reset brings the table back", async ({ page }) => {
  const s = scenario("kita_drawn");
  const errors = await open(page, `autostart=1&seed=${s.seed}&seat=${s.seat}&botdelay=0&anim=0&hideseed=1`);
  await ready(page);
  await page.keyboard.press("Escape");
  await page.locator("#openPrefs").click();
  const keyBtn = (a: string) => page.locator(`#keyList button[data-key-action="${a}"]`);
  // 抜き ← A（和了のキー）：入れ替わる
  await keyBtn("nuki").click();
  await expect(keyBtn("nuki")).toHaveText("キーを押してください");
  // 断るキー：Esc はやめる、F11・Ctrl は理由を出して待ち続ける
  await page.keyboard.press("F11");
  await expect(page.locator("#keyNote")).toContainText("F11 はフルスクリーンに使うので変えられません");
  await page.keyboard.press("Control+KeyB");
  await expect(page.locator("#keyNote")).toContainText("Ctrl・Alt と一緒に押すキーは割り当てられません");
  await page.keyboard.press("KeyA");
  await expect(page.locator("#keyNote")).toHaveText("「抜き」を A にしました。「和了（ツモ・ロン）」は N と入れ替えました");
  await expect(keyBtn("nuki")).toHaveText("A");
  await expect(keyBtn("win")).toHaveText("N");
  // Esc で割り当てをやめる（キーは変わらない）
  await keyBtn("reach").click();
  await page.keyboard.press("Escape");
  await expect(keyBtn("reach")).toHaveText("R");
  await expect(page.locator("#prefs")).toBeVisible();
  expect(JSON.parse((await page.evaluate(() => localStorage.getItem("game.keys")))!)).toEqual({ win: "KeyN", nuki: "KeyA" });
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(page.locator("#menu")).toBeHidden();
  // 卓のボタンの隅も新しいキー。A で抜きのモード、N では何も起きない
  await expect(page.locator('#controls button[data-kind="nuki"]')).toHaveAttribute("data-key", "A");
  await page.keyboard.press("KeyN");
  expect(await page.evaluate(() => window.__game.mode())).toBeNull();
  await page.keyboard.press("KeyA");
  expect(await page.evaluate(() => window.__game.mode())).toBe("nuki");
  await page.keyboard.press("Escape");
  // 開き直しても残る。既定に戻す
  await page.reload();
  await page.evaluate(() => window.__game.ready);
  expect((await page.evaluate(() => window.__game.keys())).nuki).toBe("KeyA");
  await ready(page);
  await page.keyboard.press("Escape");
  await page.locator("#openPrefs").click();
  await page.locator("#keyReset").click();
  await expect(keyBtn("nuki")).toHaveText("N");
  expect(await page.evaluate(() => localStorage.getItem("game.keys"))).toBe("{}");
  expect(errors).toEqual([]);
});

test("pause: Esc cancels a mode first, then pauses; the table is covered and nothing moves; the clock stands still; back to the same mode", async ({ page }) => {
  const s = scenario("kita_drawn");
  await spyWorker(page);
  const errors = await open(page, `autostart=1&seed=${s.seed}&seat=${s.seat}&botdelay=800&anim=0&hideseed=1&time=30.0,20.0`);
  await ready(page);
  await page.locator('#controls button[data-kind="nuki"]').click();
  expect(await page.evaluate(() => window.__game.mode())).toBe("nuki");
  // 1 回目の Esc はキャンセル、2 回目で止まる
  await page.keyboard.press("Escape");
  expect(await page.evaluate(() => [window.__game.mode(), window.__game.paused()])).toEqual([null, false]);
  await page.locator('#controls button[data-kind="nuki"]').click();
  // 基準：ここより後に Worker が出した、最初の持ち時間
  const from = await pageNow(page);
  await reached(page);
  const k = (await seen(page)).length;
  await expect.poll(async () => (await seen(page)).length).toBeGreaterThan(k);
  const before = (await seen(page))[k]!;
  // 右上の「設定」でも止まる（モードのまま）
  await page.locator("#settings").click();
  expect(await page.evaluate(() => [window.__game.mode(), window.__game.paused()])).toEqual(["nuki", true]);
  // 幕：画面いっぱい・不透明。手牌の上を押しても幕に当たる
  const cover = page.locator("#pauseCover");
  await expect(cover).toBeVisible();
  expect((await cover.boundingBox())!).toMatchObject({ x: 0, y: 0, width: 1920, height: 1080 });
  expect(await cover.evaluate((e) => getComputedStyle(e).backgroundColor)).toBe("rgb(11, 18, 26)");
  const slot = (await page.locator("#table .slot").first().boundingBox())!;
  expect(await page.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.id, [slot.x + slot.width / 2, slot.y + slot.height / 2])).toBe("pauseCover");
  await expect(page.locator("#pauseRound")).toContainText("東1局");
  await expect(page.locator("#pauseClock")).toHaveText(/^1 手 \d+\.\d ＋ 予備 20\.0$/);
  // 止めている間は、時計も何も来ない。卓のキーも効かない
  const stopped = await reached(page);
  const n = (await seen(page)).length;
  await page.keyboard.press("KeyN");
  await page.waitForTimeout(1500);
  const until = await reached(page);
  expect((await seen(page)).length).toBe(n);
  // 戻る：モードのまま、時計は止めた所から
  await page.keyboard.press("Escape");
  await expect(cover).toBeHidden();
  expect(await page.evaluate(() => [window.__game.mode(), window.__game.paused()])).toEqual(["nuki", false]);
  await page.waitForFunction((n) => (window as unknown as Spy).__seen.length > n, n);
  const after = (await seen(page))[n]!;
  expect(after.decision).toBe(before.decision);
  // 止めていた間（stopped 〜 until は、必ず止まっていた）は減らない。刻みの数では比べない：Worker のタイマーが遅れると、0.1 秒ごとの知らせは
  // 正しく飛ぶ。減った分は、実際に過ぎた時間から止めていた時間を引いたものより多くない（0.1 秒の切り捨てで、1 つまで多くなる）
  expect((before.move! - after.move!) * 100).toBeLessThanOrEqual(after.t - from - (until - stopped) + 100);
  expect(errors).toEqual([]);
});

// 測る値は PC の混み具合で変わるので、決まった上限（「1100 ms より短い」など）とは比べない。比べるのは、同じページの時計で測った値の差だけ：
// 止めずに押すまでの時間（描いた時 → 押した後）から、止めていた長さ（必ず 1200 ms 以上：止めてから戻すまでにテストが 1200 ms 待つ）を引いたものより、記録の screen_ms が長くないこと。
// 局を進める側の時間（side_ms・pause_ms）の引き算は、偽の時計で game-loop.test.ts の「pause」で確かめる（ここでは、止めた判断にだけ pause_ms が付くことを見る）
// 相手の番で止める操作は、人の打牌を送った直後に、同じ処理の中で押す：テストの側から押すと、押すまでに相手の番が終わって、自分の番で止めていることがある
// （自分の番では、戻しても局は進まない）
test("pause in the opponents' turn: the game does not go on until going back; the time paused is taken out of the record (pause_ms)", async ({ page }) => {
  const s = scenario("kita_drawn");
  // 描くたびの時刻（ページの時計）を覚える：選択肢を描いた時刻（記録の数え始め）は、最後に描いた時より後
  await page.addInitScript(() => {
    const w = window as unknown as { __g?: unknown; __drawAt?: number };
    Object.defineProperty(window, "__game", {
      configurable: true,
      get: () => w.__g,
      set: (v: { onDraw?: () => void }) => {
        v.onDraw = () => (w.__drawAt = performance.now());
        w.__g = v;
      },
    });
  });
  await spyWorker(page);
  const errors = await open(page, `autostart=1&seed=${s.seed}&seat=${s.seat}&botdelay=600&anim=0&hideseed=1`);
  const PAUSE = 1200;
  // 判断を描いてから 0.3 秒で止め、1.2 秒止めて、戻ってから答える
  await ready(page);
  const drawnAt = await page.evaluate(() => (window as unknown as { __drawAt: number }).__drawAt);
  await page.waitForTimeout(300);
  await page.locator("#settings").click();
  await page.waitForTimeout(PAUSE);
  await page.locator("#menuClose").click();
  await perform(page, s.actions[0]!);
  const sentBy = await page.evaluate(() => performance.now());
  // 相手の番で止める：局は進まない
  await ready(page);
  await perform(page, s.actions[1]!);
  await ready(page);
  expect(s.actions[2]).toMatch(/^dahai:/);
  await page.evaluate(() => void ((window as unknown as Spy).__pauseOnAct = true));
  await perform(page, s.actions[2]!);
  await reached(page);
  const lines = await page.evaluate(() => window.__game.lines().length);
  expect(await page.evaluate(() => [window.__game.paused(), window.__game.choices()])).toEqual([true, null]);
  await page.waitForTimeout(1500);
  await reached(page);
  expect(await page.evaluate(() => window.__game.lines().length)).toBe(lines);
  await page.locator("#menuClose").click();
  await page.waitForFunction((n) => window.__game.lines().length > n, lines);
  for (const a of s.actions.slice(3)) {
    await ready(page);
    await perform(page, a);
  }
  await page.waitForFunction(() => window.__game.over());
  const rows = (await page.evaluate(() => window.__game.timingLog())).trim().split("\n").map((l) => JSON.parse(l) as Record<string, number | string | null>);
  const mine = rows.filter((r) => r.by === "human");
  // 画面の時間は止めた分を引いてある：押すまでの時間の上限から、止めた長さ（1200 ms 以上）を引いたものより長くない（引かなければ 1200 ms ほど長くなる）
  expect(mine[0]!.screen_ms as number).toBeLessThanOrEqual(sentBy - drawnAt - PAUSE);
  expect(mine[0]!.screen_ms as number).toBeGreaterThan(0);
  // 局を進める側の記録：止めた判断にだけ止めた長さが付き、ほかの判断は 0（相手の番で止めた分は、人の判断に入らない）
  expect(mine[0]!.pause_ms as number).toBeGreaterThan(0);
  for (const r of mine.slice(1)) expect(r.pause_ms).toBe(0);
  expect(errors).toEqual([]);
});

test("quit from the pause asks first; the game-end window has 'to the title'", async ({ page }) => {
  const s = scenario("kyushu");
  const errors = await open(page, `autostart=1&seed=${s.seed}&seat=${s.seat}&botdelay=0&anim=0&hideseed=1`);
  await ready(page);
  await page.keyboard.press("Escape");
  await page.locator("#quit").click();
  await expect(page.locator("#leave")).toBeVisible();
  // 「続ける」は一時停止のメニューへ戻る
  await page.locator("#stay").click();
  await expect(page.locator("#menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await perform(page, s.actions[0]!);
  await page.waitForFunction(() => window.__game.over());
  await page.locator("#table .result-close").click();
  await page.locator("#endTitle").click();
  await expect(page.locator("#title")).toBeVisible();
  expect(await page.evaluate(() => window.__game.config())).toBeNull();
  expect(errors).toEqual([]);
});

test("sound (S1-4): with sound on, sound effects play at the set volume and the volume moves at once; under automation nothing is loaded unless asked", async ({ page }) => {
  // 自動の操作の下で何も書かなければ、録音を読まない
  await open(page, "autostart=1&seed=0x5&seat=0&botdelay=0&anim=0");
  expect(await page.evaluate(() => window.__game.sound())).toMatchObject({ se: null, bgm: null });
  const s = scenario("reach_and_win");
  // 音の土台（AudioContext）を控える：効果音は土台が動いている間だけ鳴る（数える）ので、動いてから打つ
  await page.addInitScript(() => {
    const Native = window.AudioContext;
    const made: AudioContext[] = [];
    (window as unknown as { __ctx: AudioContext[] }).__ctx = made;
    window.AudioContext = class extends Native {
      constructor(o?: AudioContextOptions) {
        super(o);
        // BGM・効果音が使うもの（@mj/audio の tone.ts）だけ。Tone.js が読み込みのときに作る既定のものは、使わないので動かない
        if (o?.latencyHint === "playback") made.push(this);
      }
    };
  });
  const errors = await open(page, `autostart=1&seed=${s.seed}&seat=${s.seat}&botdelay=0&anim=0&hideseed=1&sound=1&bgm=0`);
  await expect.poll(() => page.evaluate(() => window.__game.sound().se?.state), { timeout: hang(20_000) }).toBe("ready");
  // 読み終わってから押す（読み終わる前に押しても、土台がまだないことがある）。土台が動くまでの時間は PC の混み方しだいなので、動いたのを見てから進む
  await page.mouse.click(5, 1070);
  await expect.poll(() => page.evaluate(() => (window as unknown as { __ctx: AudioContext[] }).__ctx.map((c) => c.state)), { timeout: hang(20_000) }).toEqual(["running"]);
  expect(await page.evaluate(() => window.__game.sound().se!.volume)).toBe(0.8);
  for (const a of s.actions.slice(0, 3)) {
    await ready(page);
    await perform(page, a);
  }
  await expect.poll(() => page.evaluate(() => window.__game.sound().se!.played.dahai)).toBeGreaterThanOrEqual(3);
  await page.keyboard.press("Escape");
  await page.locator("#openPrefs").click();
  await page.locator("#seVol").fill("20");
  expect(await page.evaluate(() => window.__game.sound().se!.volume)).toBe(0.2);
  expect(await page.evaluate(() => window.__game.sound().bgm)).toBeNull();
  expect(errors).toEqual([]);
});

test("the game form is shown on the table in the left column, under the automatic settings (S1 rest 3)", async ({ page }) => {
  for (const [q, text] of [["", "天鳳三麻・1 局戦"], ["&length=hanchan", "天鳳三麻・半荘"]] as const) {
    const errors = await open(page, `autostart=1&botdelay=0&seed=0x5${q}`);
    await ready(page);
    await expect(page.locator("#formTag")).toHaveText(text);
    const tag = (await page.locator("#formTag").boundingBox())!;
    const last = (await page.locator("#autoNuki").boundingBox())!;
    // 自動の設定の 4 つ目の真下で、左の列の幅の中（左の手牌・河に当たらない）
    expect(tag.y).toBeGreaterThanOrEqual(last.y + last.height);
    expect(tag.x).toBeCloseTo(last.x, 0);
    expect(tag.x + tag.width).toBeLessThanOrEqual(last.x + last.width + 0.5);
    expect(await page.locator("#formTag").evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBe(true);
    expect(errors).toEqual([]);
  }
});
