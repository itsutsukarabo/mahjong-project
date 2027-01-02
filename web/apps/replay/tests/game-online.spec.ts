// オンライン対戦（GAME_UI §10.2.12・§10.2.13）：本物のサーバー（web/apps/game-server）を起動し、別々のブラウザの文脈で 2〜3 人の本物の対戦の画面（game.html）を同時に動かす。
// 見るのは、つながって最後まで打てること、各画面が受けた WebSocket の中身そのものに、ほかの人の牌・鍵・種・待ちの範囲がないこと、切れた席。
// サーバーは空いている番号で待ち受ける（ほかのセッションの番号を使わない）。番号は起動の行から読む
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { initSync, TableSession, tiles_edit } from "@mj/engine/wasm";
import type { Browser, BrowserContext, Page } from "@playwright/test";
import { expect, hang, test } from "./guard";
import { writeFakeModel } from "../../game-server/tests/fake-model";
import { checkMarks, type Drawn, watchFever } from "./fever-watch";
import { onFailure } from "./game-actions";

test.use(onFailure);

const server = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "game-server");
let port = 0;
/** 起動したサーバー（終わりに、この子だけを止める） */
const children: ChildProcess[] = [];
/** このテストの組が作って消す、まとめたサーバー（並べて回しても、ほかの組・手元の dist とぶつからない） */
const out = join(server, "dist-pw", String(process.pid));

test.describe.configure({ mode: "serial" });

test.beforeEach(({}, info) => {
  test.skip(info.project.name !== "pc", "PC の横画面で確かめる");
});

test.beforeAll(async ({}, info) => {
  if (info.project.name !== "pc") return;
  execFileSync(process.execPath, [join(server, "node_modules", "vite", "bin", "vite.js"), "build", "--logLevel", "error", "--outDir", out], { cwd: server, stdio: "pipe" });
  port = await serve();
});

/** サーバーを 1 つ起動して、番号を返す */
async function serve(env: Record<string, string> = {}): Promise<number> {
  // 待ちなし（サーバーの側の設定。この PC だけで待ち受けるときにだけ効く）
  const child = spawn(process.execPath, [join(out, "main.js")], { env: { ...process.env, MJ_GS_HOST: "127.0.0.1", MJ_GS_PORT: "0", MJ_GS_HOST_PASSWORD: "", MJ_GS_ORIGIN: "", MJ_GS_PAGES: join(server, "..", "replay", "dist"), MJ_GS_LOGS: join(out, "games"), MJ_GS_ROOMS: join(out, "rooms"), MJ_GS_TEST_NO_WAIT: "1", MJ_GS_PARENT_PID: String(process.pid), ...env }, stdio: ["ignore", "pipe", "pipe"] });
  children.push(child);
  return new Promise<number>((resolve, reject) => {
    let err = "";
    child.stderr!.on("data", (d) => (err += String(d)));
    child.stdout!.on("data", (d) => {
      const m = String(d).match(/127\.0\.0\.1:(\d+)\/health/);
      if (m) resolve(Number(m[1]));
    });
    child.on("exit", (c) => reject(new Error(`the server stopped (${c}): ${err}`)));
  });
}

// 自分が起動した子だけを止める
test.afterAll(async () => {
  for (const child of children) {
    const closed = new Promise((r) => child.once("close", r));
    if (child.exitCode === null && child.kill()) await closed;
  }
  rmSync(out, { recursive: true, force: true });
});

interface Screen {
  ctx: BrowserContext;
  page: Page;
  frames: string[];
  errors: string[];
}

async function openPage(browser: Browser, url: string, before: (p: Page) => Promise<void> = async () => {}): Promise<Screen> {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await ctx.newPage();
  const frames: string[] = [];
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("websocket", (ws) => ws.on("framereceived", (f) => void frames.push(String(f.payload))));
  await before(page);
  await page.goto(url);
  await page.evaluate(() => window.__game.ready);
  return { ctx, page, frames, errors };
}

/** ② の席（data-seat はサーバーの席の番号。始める時のくじの前） */
const seatRow = (s: Screen, seat: number) => s.page.locator(`#lobbySeats li[data-seat="${seat}"]`);
/** 空いた席の「座る」（席を決めなければ、空いた最初の席） */
async function sit(s: Screen, seat?: number): Promise<void> {
  const b = seat === undefined ? s.page.locator('#lobbySeats li[data-kind="open"] button.sit').first() : seatRow(s, seat).locator("button.sit");
  await b.click();
  await expect(s.page.locator("#lobbySeats li", { hasText: "（あなた）" })).toHaveCount(1);
}
/** ホストが空いた席に AI を置く（model を決めなければ RuleBot） */
async function putAi(s: Screen, seat: number, model = ""): Promise<void> {
  await seatRow(s, seat).locator("select.seatSpec").selectOption(`ai:${model}`);
  await expect(seatRow(s, seat)).toHaveAttribute("data-kind", "ai");
}
/** 読み直した画面から部屋に戻る：招待の URL なら窓の「入る」（同じプレイヤーの番号なので同じメンバー）、そうでなければ「入った部屋」の一覧から */
async function comeBack(s: Screen): Promise<void> {
  await s.page.reload();
  await s.page.evaluate(() => window.__game.ready);
  if (new URL(s.page.url()).hash) {
    await expect(s.page.locator("#online")).toBeVisible();
    await expect(s.page.locator("#onRoomsBox")).toBeHidden();
    await s.page.locator("#onJoin").click({ timeout: hang(5_000) });
  } else {
    await s.page.locator("#titleOnline").click();
    await s.page.locator("#onRooms button").first().click({ timeout: hang(5_000) });
  }
}
/** ホストが「開始」を押し、③-1 の窓で全員が OK を押す */
async function begin(a: Screen, ...others: Screen[]): Promise<void> {
  await a.page.locator("#lobbyStart").click();
  for (const s of [a, ...others]) await s.page.locator("#startOk").click();
}

/** タイトルの「友人と打つ」から部屋を作り、② でルールを選び、席 0 に座る。人 2 人なら席 2 に AI を置く */
async function host(browser: Browser, name: string, o: { people?: "2" | "3"; length?: "single" | "hanchan"; rules?: "tenhou-sanma" | "fever-sanma"; at?: number; time?: string; ai?: string; before?: (p: Page) => Promise<void> } = {}): Promise<Screen & { url: string }> {
  const s = await openPage(browser, `/game.html?port=${o.at ?? port}&anim=0${o.time ? `&time=${o.time}` : ""}`, o.before);
  await s.page.locator("#titleOnline").click();
  await s.page.locator("#onName").fill(name);
  // 記録を残すことの知らせは、「部屋を作る」の上に
  await expect(s.page.locator("#onCreateBox .recordNote")).toBeInViewport({ ratio: 1 });
  await s.page.locator("#onCreate").click();
  await expect(s.page.locator("#lobby")).toBeVisible();
  await expect(s.page.locator("#lobbySeats li")).toHaveCount(3);
  if (o.rules) await s.page.locator("#lobbyRules").selectOption(o.rules);
  if (o.length) await s.page.locator("#lobbyLength").selectOption(o.length);
  await expect(s.page.locator("#lobbyForm")).toContainText(`${o.rules === "fever-sanma" ? "フィーバー三麻" : "天鳳三麻"}・${o.length === "hanchan" ? "半荘" : "1 局戦"}`);
  await sit(s, 0);
  if (o.people !== "3") await putAi(s, 2, o.ai);
  return { ...s, url: await s.page.locator("#lobbyUrl").inputValue() };
}

/** 招待の URL を開いて入り、空いた席に座る */
async function guest(browser: Browser, url: string, name: string, o: { sit?: boolean } = {}): Promise<Screen> {
  const s = await openPage(browser, url.replace("#", "&anim=0#"));
  await expect(s.page.locator("#online")).toBeVisible();
  await expect(s.page.locator("#onCreateBox")).toBeHidden();
  await s.page.locator("#onName").fill(name);
  await expect(s.page.locator("#onJoinBox .recordNote")).toHaveText("対局はサーバーに記録され、不具合を調べるのに使い、30 日で消えます。");
  await expect(s.page.locator("#onJoinBox .recordNote")).toBeInViewport({ ratio: 1 });
  await s.page.locator("#onJoin").click();
  await expect(s.page.locator("#lobby")).toBeVisible();
  if (o.sit !== false) await sit(s);
  return s;
}

const started = (s: Screen) => s.page.waitForFunction(() => window.__game.config() !== null && window.__game.view() !== null);

/** 最後まで打つ（ツモ切り・見送り・最初の選択肢。局の間に押すものはない：結果の窓はサーバーが閉じる・画面が自分で OK を押す）。打った数 */
async function playOn(s: Screen): Promise<number> {
  let n = 0;
  for (;;) {
    const h = await s.page.waitForFunction(
      () => {
        const g = window.__game;
        if (!document.getElementById("crash")!.hidden) return "crash";
        if (g.over()) return "over";
        // 「次の局へ」はなくした（友人戦の F2）
        if (document.querySelector("#nextKyoku")) return "next";
        return g.choices() ? "play" : null;
      },
      null,
      { timeout: hang(60_000) },
    );
    const what = await h.jsonValue();
    if (what === "over") return n;
    if (what === "crash") throw new Error(await s.page.locator("#crash").innerText());
    if (what === "next") throw new Error("the next-kyoku button is shown on the online table");
    {
      await s.page.evaluate(() => {
        const g = window.__game;
        const c = g.choices();
        if (c) g.act(c.find((a) => a.startsWith("dahai:") && a.endsWith(":tsumogiri")) ?? c.find((a) => a === "pass") ?? c[0]!);
      });
      n++;
    }
  }
}

const parse = (s: Screen) => s.frames.map((f) => JSON.parse(f) as Record<string, unknown>);
const lines = (s: Screen) => parse(s).flatMap((m) => (m.type === "update" ? (m.events as Record<string, unknown>[]) : []));
/** 自分の部屋・入室の鍵（入った時）・席の鍵（最後に座った時）・席（始まった時のくじの後） */
const mine = (s: Screen) => {
  const ms = parse(s);
  const e = ms.find((m) => m.type === "entered") as { room: string; member_key: string };
  return { room: e.room, member_key: e.member_key, seat_key: (ms.filter((m) => m.type === "seated").at(-1) as { seat_key: string } | undefined)?.seat_key ?? "", seat: ms.find((m) => m.type === "started" || m.type === "resumed")?.seat as number };
};
/** 対局の間の席の知らせ（部屋の様子の、打っている間のもの） */
const playingSeats = (s: Screen) => parse(s).flatMap((m) => (m.type === "room" && m.state === "playing" ? [m.seats as { seat: number; connected: boolean; standin: boolean }[]] : []));

function checkFrames(all: Screen[]): void {
  for (const s of all) {
    const me = mine(s);
    // 全情報版（log）は、対局の終わりの update より後にだけ届く。それより前の中身を全部見る
    const ms = parse(s);
    const end = ms.findIndex((m) => m.type === "update" && m.over);
    const log = ms.findIndex((m) => m.type === "log");
    if (log >= 0) expect(end >= 0 && log > end).toBe(true);
    const raw = s.frames.filter((_, i) => ms[i]!.type !== "log").join("\n");
    for (const bad of ['"pile"', "wall_salt", "game_seed", '"pacing"', "afterDiscard"]) expect(raw).not.toContain(bad);
    for (const o of all) if (o !== s) for (const key of [mine(o).seat_key, mine(o).member_key]) expect(raw).not.toContain(key);
    // 対局ごとに、その時のくじの後の席で見る（③-5 の「もう 1 ゲーム！」で 2 局目があれば席が替わる）
    const seats = ms.flatMap((m) => (m.type === "started" || m.type === "resumed" ? [m.seat as number] : []));
    let game = -1;
    for (const e of lines(s)) {
      if (e.type === "game_start") game++;
      const seat = seats[game] ?? me.seat;
      if (e.type === "game_start") expect(e.visibility).toBe(`seat:${seat}`);
      expect(e).not.toHaveProperty("wall");
      if (e.type === "kyoku_start") (e.tehais as string[][]).forEach((h, x) => expect(h.every((t) => t === "?")).toBe(x !== seat));
      if (e.type === "tsumo") expect(e.pai === "?").toBe(e.actor !== seat);
    }
    expect(s.errors).toEqual([]);
  }
}

test("2 people and RuleBot on the real game screen: make a room, open the invite URL, play one kyoku to the end, and save the log", async ({ browser }) => {
  // 種を決める：乱数の配牌だと、RuleBot の始めのツモの九種九牌で、人が 1 度も打たずに終わることがある（1 局の終わりまで打つ確かめにならない）
  const a = await host(browser, "主", { at: await serve({ MJ_GS_TEST_SEED: calmSeed("single") }) });
  // 招待の符号は # の後だけ（配る側の記録に残らない）
  expect(new URL(a.url).hash).toBe(`#room=${mine(a).room}`);
  expect(new URL(a.url).search).not.toContain(mine(a).room);
  await expect(a.page.locator("#lobbyStart")).toBeDisabled();
  // ほかの人の名前は字としてだけ出す。入っただけでは席は埋まらない（座ってから）
  const b = await guest(browser, a.url, "<b>友</b>", { sit: false });
  await expect(a.page.locator("#lobbyMembers")).toContainText("<b>友</b>");
  await expect(a.page.locator("#lobbyStart")).toBeDisabled();
  await sit(b);
  await expect(a.page.locator("#lobbySeats li")).toHaveCount(3);
  await expect(a.page.locator("#lobbySeats")).toContainText("<b>友</b>");
  await expect(a.page.locator("#lobbySeats b, #lobbyMembers b")).toHaveCount(0);
  await expect(b.page.locator("#lobbyStart")).toBeHidden();
  // ほかの人の席・ルールは、ホストでなければ変えられない
  await expect(b.page.locator("#lobbyRules")).toBeDisabled();
  await expect(b.page.locator("#lobbySeats select, #lobbySeats button.kick")).toHaveCount(0);
  await a.page.locator("#lobbyStart").click();
  // ③-1 の窓：くじの後の席と名前。OK を押した人は、ほかの人を待つ
  for (const s of [a, b]) await expect(s.page.locator("#startSeats li")).toHaveCount(3);
  await expect(a.page.locator("#startSeats")).toContainText("主（あなた）");
  await expect(a.page.locator("#startSeats")).toContainText("<b>友</b>");
  await expect(a.page.locator("#startOk")).toHaveText(/^OK（\d+）$/);
  await a.page.locator("#startOk").click();
  await expect(a.page.locator("#startNote")).toHaveText("ほかの人を待っています");
  await expect(a.page.locator("#startOk")).toBeDisabled();
  await b.page.locator("#startOk").click();
  await Promise.all([started(a), started(b)]);
  await expect(b.page.locator("#table")).toContainText("主");
  await expect(a.page.locator("#table b", { hasText: "友" })).toHaveCount(0);
  // 画面は種も塩も持たない。一時停止はない（「設定」は設定の窓を開くだけで、幕は出ない）
  expect(await a.page.evaluate(() => [window.__game.config()!.seed, window.__game.config()!.salt])).toEqual(["", ""]);
  await a.page.locator("#settings").click();
  await expect(a.page.locator("#prefs")).toBeVisible();
  await expect(a.page.locator("#pauseCover")).toBeHidden();
  expect(await a.page.evaluate(() => window.__game.paused())).toBe(false);
  await a.page.locator("#prefsClose").click();
  // 種はサーバーの設定（MJ_GS_TEST_SEED）だけが持つ。牌の中身によらず成り立つことだけを見る
  await Promise.all([playOn(a), playOn(b)]);
  expect(lines(a).length).toBe(lines(b).length);
  expect(lines(a).at(-1)!.type).toBe("game_end");
  expect(mine(a).seat).not.toBe(mine(b).seat);
  checkFrames([a, b]);
  // サーバーにも同じ牌譜が残る（書くのは終わりを知らせた後。書き切ってからこの名前になるので、あれば全部ある）
  const id = String((lines(a)[0] as { game_id: string }).game_id);
  const kept = join(out, "games", id, `${id}.mjlog.jsonl`);
  await expect.poll(() => existsSync(kept)).toBe(true);
  expect(readFileSync(kept, "utf8")).toBe(await a.page.evaluate(() => window.__game.fullLog()));
  // 終わった後だけ、全情報版を保存できる（サーバーから切れても、受け取ってあるので保存できる）
  for (const s of [a, b]) {
    const full = await s.page.evaluate(() => window.__game.fullLog());
    expect(full.trim().split("\n")).toHaveLength(lines(s).length);
    expect(JSON.parse(full.split("\n")[0]!).seed.game_seed).toMatch(/^0x/);
  }
  await expect(a.page.locator("#again")).toHaveCount(0);
  await Promise.all([a, b].map((s) => s.ctx.close()));
});

test("the end screen (③-5): both press もう 1 ゲーム！ and the next game starts with the quiet window; then one goes back to the room, the other is told, and the room lists both games with their logs", async ({ browser }) => {
  test.setTimeout(hang(150_000));
  // 種を決める：乱数の配牌だと、2 局目の始めのツモで RuleBot が九種九牌を宣言し、1 局戦がすぐ終わって over() が true になることがある
  // （CI 52742842089。手元でも種 0x38 で 3 回に 1 回、同じ所で落ちた）。どの席の組でも、人が 5 回は聞かれる種（calmSeed）。2 局目も同じ種
  const a = await host(browser, "主", { at: await serve({ MJ_GS_TEST_SEED: calmSeed("single") }) });
  const b = await guest(browser, a.url, "友");
  await begin(a, b);
  await Promise.all([started(a), started(b)]);
  await Promise.all([playOn(a), playOn(b)]);
  // 終わりの画面に「もう 1 ゲーム！」（サーバーの数え）と「待機場所に戻る」。1 人用の「もう 1 局」はない
  for (const s of [a, b]) {
    await expect(s.page.locator("#onAgain")).toHaveText(/^もう 1 ゲーム！（\d+）$/);
    await expect(s.page.locator("#toLobby")).toBeEnabled();
    await expect(s.page.locator("#again")).toHaveCount(0);
  }
  const first = await a.page.evaluate(() => window.__game.fullLog());
  // 通算成績（今の対局のルールと形のタブだけ）：2 人の行。ボタンの横の字はまだない
  await expect(a.page.locator("#table [data-part=game-end] #endStats [role=tab]")).toHaveText(["天鳳三麻・1 局戦"]);
  await expect(a.page.locator("#endStats .stats-table tbody tr")).toHaveCount(2);
  await expect(a.page.locator("#table [data-part=result-note]")).toHaveCount(0);
  await a.page.locator("#onAgain").click();
  // 押した後は押せず、数えは 0 まで続く。ボタンの列の左に「ほかの人を待っています」
  await expect(a.page.locator("#onAgain")).toBeDisabled();
  await expect(a.page.locator("#onAgain")).toHaveText(/^もう 1 ゲーム！（\d+）$/);
  await expect(a.page.locator("#table [data-part=result-note]")).toHaveText("ほかの人を待っています");
  await b.page.locator("#onAgain").click();
  // 2 回目の ③-1：OK のない窓で、2 秒で始まる
  for (const s of [a, b]) {
    await expect(s.page.locator("#startNote")).toHaveText("まもなく始まります");
    await expect(s.page.locator("#startOk")).toBeHidden();
  }
  const starts = (s: Screen) => parse(s).filter((m) => m.type === "started").length;
  await expect.poll(() => starts(a), { timeout: hang(10_000) }).toBe(2);
  await expect.poll(() => starts(b), { timeout: hang(10_000) }).toBe(2);
  await Promise.all([started(a), started(b)]);
  expect(await a.page.evaluate(() => window.__game.over())).toBe(false);
  // 天鳳三麻（順位点がある）の真ん中は、2 局目も持ち点のまま（通算にしない。GAME_UI §10.2.22）
  const plain = await center(a);
  expect(plain.mark).toBe(0);
  for (const [seat, text] of plain.shown) expect(text).toBe(plain.seats.find((x) => x.seat === seat)!.score.toLocaleString("ja-JP"));
  await Promise.all([playOn(a), playOn(b)]);
  const second = await a.page.evaluate(() => window.__game.fullLog());
  expect(JSON.parse(second.split("\n")[0]!).game_id).not.toBe(JSON.parse(first.split("\n")[0]!).game_id);
  // 片方が待機場所に戻る：その人は ② に、もう片方は待たずに「そろいませんでした」（そこから ② に戻れる）
  await expect(b.page.locator("#onAgain")).toHaveText(/^もう 1 ゲーム！（\d+）$/);
  await b.page.locator("#toLobby").click();
  await expect(b.page.locator("#lobby")).toBeVisible();
  await expect(a.page.locator("#table [data-part=result-note]")).toHaveText("そろいませんでした");
  await expect(a.page.locator("#onAgain")).toHaveText("もう 1 ゲーム！");
  await expect(a.page.locator("#onAgain")).toBeDisabled();
  await a.page.locator("#toLobby").click();
  await expect(a.page.locator("#lobby")).toBeVisible();
  expect(await a.page.evaluate(() => window.__game.config())).toBeNull();
  // 「この部屋で打った対局」：新しいものが上。牌譜は終わった時に受け取ったものと同じ
  for (const s of [a, b]) await expect(s.page.locator("#lobbyGames li")).toHaveCount(2);
  const ids = [first, second].map((t) => String(JSON.parse(t.split("\n")[0]!).game_id));
  expect(await b.page.locator("#lobbyGames li").evaluateAll((li) => li.map((x) => (x as HTMLElement).dataset.game))).toEqual([ids[1], ids[0]]);
  const [download] = await Promise.all([b.page.waitForEvent("download"), b.page.locator("#lobbyGames li").nth(1).locator("button.gameLog").click()]);
  expect(download.suggestedFilename()).toBe(`${ids[0]}.mjlog.jsonl`);
  expect(readFileSync(await download.path(), "utf8")).toBe(first);
  // ② からまた始められる（席は座ったまま）
  await expect(a.page.locator("#lobbyStart")).toBeEnabled();
  checkFrames([a, b]);
  await Promise.all([a, b].map((s) => s.ctx.close()));
});

/** 知らせの欄（#error）に出た字を、出た順に window.__notices に書き留める（8 秒で消える知らせを、消えた後でも見られるように。画面のコードは変えない） */
const keepNotices = async (p: Page): Promise<void> => {
  await p.addInitScript(() => {
    const w = window as unknown as { __notices: string[] };
    w.__notices = [];
    document.addEventListener("DOMContentLoaded", () => {
      const e = document.getElementById("error")!;
      new MutationObserver(() => {
        const t = e.textContent ?? "";
        if (t !== "" && w.__notices.at(-1) !== t) w.__notices.push(t);
      }).observe(e, { childList: true, characterData: true, subtree: true });
    });
  });
};
const noticesOf = (s: Screen) => s.page.evaluate(() => (window as unknown as { __notices: string[] }).__notices);

/** 卓の真ん中の各辺の点（字）と、今の卓の状態の点・名前（同じ時点）、「点は通算」の字の数 */
const center = (s: Screen) =>
  s.page.evaluate(() => {
    const v = window.__game.view()!;
    return {
      seats: v.seats.map((x) => ({ seat: x.seat, name: x.name, score: x.score })),
      shown: [...document.querySelectorAll<HTMLElement>("#table .edge")].map((e) => [Number(e.dataset.seat), e.querySelector(".edge-score")!.textContent] as [number, string]),
      mark: document.querySelectorAll("#table .center-total").length,
    };
  });

test("fever in a room (all uma 0): the center of the table shows the room's finished games of the form plus the points now, marked 通算; the end window keeps the game's own points (GAME_UI §10.2.22)", async ({ browser }) => {
  test.setTimeout(hang(240_000));
  // 種を決める：2 局目の始めに RuleBot が九種九牌を宣言すると、真ん中の点を見る前に over() になりうる。2 局目も同じ種
  const a = await host(browser, "主", { rules: "fever-sanma", at: await serve({ MJ_GS_TEST_SEED: calmSeed("single", "fever-sanma") }) });
  const b = await guest(browser, a.url, "友");
  await begin(a, b);
  await Promise.all([started(a), started(b)]);
  // 1 局目：前の対局はないので、通算 ＝ 今の点。「点は通算」の字が出る
  const one = await center(a);
  expect(one.mark).toBe(1);
  expect(one.shown).toHaveLength(3);
  for (const [seat, text] of one.shown) expect(text).toBe(one.seats.find((x) => x.seat === seat)!.score.toLocaleString("ja-JP"));
  await Promise.all([playOn(a), playOn(b)]);
  // 1 局目の点（人の席のメンバーごと。名前は牌譜の game_start、点は game_end）
  const log = (await a.page.evaluate(() => window.__game.fullLog())).trim().split("\n").map((l) => JSON.parse(l) as { type: string; players?: { seat: number; name: string }[]; scores?: number[] });
  const gs = log.find((l) => l.type === "game_start")!;
  const ge = log.find((l) => l.type === "game_end")!;
  const before: Record<string, number> = {};
  for (const p of gs.players!) if (p.name === "主" || p.name === "友") before[p.name] = ge.scores![p.seat]!;
  // 対局の終わりの窓の点数は、その対局の点（通算でない）
  for (const p of gs.players!) await expect(a.page.locator(`#table [data-part=game-end] .final-row[data-seat="${p.seat}"] .final-score`)).toHaveText(ge.scores![p.seat]!.toLocaleString("ja-JP"));
  await a.page.locator("#onAgain").click();
  await b.page.locator("#onAgain").click();
  const starts = (s: Screen) => parse(s).filter((m) => m.type === "started").length;
  await expect.poll(() => starts(a), { timeout: hang(10_000) }).toBe(2);
  await Promise.all([started(a), started(b)]);
  // 2 局目：人の席は 1 局目の点 ＋ 今の点。AI の席（表に行がない）は今の点だけ。席はくじで替わるので、名前で合わせる
  await expect
    .poll(async () => {
      const two = await center(a);
      return two.mark === 1 && two.shown.length === 3 && two.shown.every(([seat, text]) => {
        const x = two.seats.find((y) => y.seat === seat)!;
        return text === ((before[x.name] ?? 0) + x.score).toLocaleString("ja-JP");
      });
    })
    .toBe(true);
  expect(Object.keys(before).sort()).toEqual(["主", "友"]);
  await a.page.screenshot({ path: test.info().outputPath("fever-center-total.png") });
  checkFrames([a, b]);
  await Promise.all([a, b].map((s) => s.ctx.close()));
});

/**
 * 人 1 人 ＋ RuleBot 2 つのフィーバーの 1 局戦の種：人がどの席でも（席はくじ）、ツモ切り・見送りで打って、1 局目の人の点が 0 で終わらず、
 * 人が 5 回は聞かれる（始めの九種九牌などですぐ終わらない）。0 で終わると、真ん中の通算が正しくても 0 に見えて確かめにならない（オーナー 2026-12-31）
 */
function soloSeed(): string {
  initSync({ module: readFileSync(createRequire(import.meta.url).resolve("@mj/engine/wasm-file")) });
  const good = (seed: string, me: number) => {
    const s = new TableSession(JSON.stringify({ rules: "fever-sanma", seed, salt: "0".repeat(32), game_id: "find", players: ["a", "b", "c"], engine_git: "test", length: "single", time: null }), new Uint8Array([me]));
    let asked = 0;
    while (!s.is_over()) {
      const humans = JSON.parse(s.humans()) as [number, string[]][];
      asked += humans.length;
      const bots = (JSON.parse(s.opponents()) as [number, string[]][]).map(([x]): [number, string] => [x, s.rulebot(x)]);
      s.act(JSON.stringify([...humans.map(([x, c]): [number, string] => [x, c.find((a) => a.startsWith("dahai:") && a.endsWith(":tsumogiri")) ?? c.find((a) => a === "pass") ?? c[0]!]), ...bots]));
    }
    const end = s.finished_log().trim().split("\n").map((l) => JSON.parse(l) as { type: string; scores?: number[] }).find((l) => l.type === "game_end");
    s.free();
    return asked >= 5 && !!end?.scores && end.scores[me] !== 0;
  };
  for (let n = 1; n < 1000; n++) if ([0, 1, 2].every((me) => good(`0x${n.toString(16)}`, me))) return `0x${n.toString(16)}`;
  throw new Error("no such game");
}

test("fever in a room of 1 person and 2 RuleBots: in the 2nd game the center of the table shows the person's points of the 1st game plus the points now; the RuleBots show the points now (GAME_UI §10.2.22)", async ({ browser }) => {
  // オーナーが 2026-12-31 20:10 に手元で見た形（友人戦・フィーバー三麻・人 1 人 ＋ RuleBot 2 つ・「もう 1 ゲーム！」の後の 2 局目で、真ん中の点が 0 のまま）。
  // 人 2 人 ＋ RuleBot 1 つの形は上のテスト
  test.setTimeout(hang(240_000));
  const a = await host(browser, "主", { rules: "fever-sanma", at: await serve({ MJ_GS_TEST_SEED: soloSeed() }) });
  await putAi(a, 1);
  await begin(a);
  await started(a);
  const one = await center(a);
  expect(one.mark).toBe(1);
  await playOn(a);
  const log = (await a.page.evaluate(() => window.__game.fullLog())).trim().split("\n").map((l) => JSON.parse(l) as { type: string; players?: { seat: number; name: string }[]; scores?: number[] });
  const gs = log.find((l) => l.type === "game_start")!;
  const ge = log.find((l) => l.type === "game_end")!;
  const me = gs.players!.find((p) => p.name === "主")!;
  const before = ge.scores![me.seat]!;
  expect(before).not.toBe(0);
  await a.page.locator("#onAgain").click();
  await expect.poll(() => parse(a).filter((m) => m.type === "started").length, { timeout: hang(10_000) }).toBe(2);
  await started(a);
  // 2 局目：人の席は 1 局目の点 ＋ 今の点。RuleBot の席（成績の表に行がない）は今の点だけ。席はくじで替わるので、名前で合わせる
  const want = (s: Awaited<ReturnType<typeof center>>) => s.shown.map(([seat]) => { const x = s.seats.find((y) => y.seat === seat)!; return [seat, ((x.name === "主" ? before : 0) + x.score).toLocaleString("ja-JP")]; });
  let two = await center(a);
  await expect.poll(async () => { two = await center(a); return two.mark === 1 && two.shown.length === 3 && JSON.stringify(two.shown) === JSON.stringify(want(two)); }, { timeout: hang(10_000) }).toBe(true).catch(() => undefined);
  expect(two.shown).toEqual(want(two));
  await a.page.screenshot({ path: test.info().outputPath("fever-solo-center-total.png") });
  checkFrames([a]);
  await a.ctx.close();
});

/** LAN の http（lan.mjs の http://192.168.x.x:8800。安全でない場所）で開いた画面と同じく、crypto.subtle がない形にする（2026-12-31 オーナーの件） */
const noSubtle = async (p: Page): Promise<void> => {
  await p.addInitScript(() => Object.defineProperty(globalThis.crypto, "subtle", { value: undefined, configurable: true }));
};

test("the owner's room (2026-12-31): pages without crypto.subtle (the LAN over http); the host sits only after another member played 2 games; in the host's 2nd game its own seat shows the 1st game's points plus the points now, from the start, marked 通算 (GAME_UI §10.2.22)", async ({ browser }) => {
  // 前は：画面の鍵（stats-key.ts の tabKey）が crypto.subtle で sha256 を取っていて、ない画面では投げて plainTabKey に落ち、サーバーの鍵と食い違って、
  // 前の合計を ?? 0 で黙って 0 にし、「点は通算」の字を出したまま、真ん中が対局の点だけになった（オーナーが lan.mjs の部屋で見た形。CI は 127.0.0.1 で安全な場所なので起きなかった）
  test.setTimeout(hang(420_000));
  const a = await openPage(browser, `/game.html?port=${await serve({ MJ_GS_TEST_SEED: soloSeed() })}&anim=0`, noSubtle);
  expect(await a.page.evaluate(() => globalThis.crypto.subtle)).toBeUndefined();
  const warns: string[] = [];
  a.page.on("console", (m) => void (m.type() === "warning" && warns.push(m.text())));
  await a.page.locator("#titleOnline").click();
  await a.page.locator("#onName").fill("主");
  await a.page.locator("#onCreate").click();
  await expect(a.page.locator("#lobby")).toBeVisible();
  await a.page.locator("#lobbyRules").selectOption("fever-sanma");
  const url = await a.page.locator("#lobbyUrl").inputValue();
  // ほかのメンバーが先に座って 2 局打つ（ホストは座らない）
  const b = await openPage(browser, url.replace("#", "&anim=0#"), noSubtle);
  await b.page.locator("#onName").fill("友");
  await b.page.locator("#onJoin").click();
  await expect(b.page.locator("#lobby")).toBeVisible();
  await sit(b, 0);
  await putAi(a, 1);
  await putAi(a, 2);
  const starts = (s: Screen) => parse(s).filter((m) => m.type === "started").length;
  await a.page.locator("#lobbyStart").click();
  await b.page.locator("#startOk").click();
  await started(b);
  await playOn(b);
  await b.page.locator("#onAgain").click();
  await expect.poll(() => starts(b), { timeout: hang(20_000) }).toBe(2);
  await started(b);
  await playOn(b);
  await b.page.locator("#toLobby").click();
  await expect(b.page.locator("#lobby")).toBeVisible();
  // ホストが友を席から外して座る。ホストの 1 局目（前の対局はない：通算 ＝ 今の点）
  await expect(a.page.locator("#lobby")).toBeVisible();
  await seatRow(a, (await a.page.evaluate(() => [...document.querySelectorAll<HTMLElement>("#lobbySeats li")].findIndex((li) => li.dataset.kind === "human")))).locator("button.kick").click();
  await sit(a);
  await a.page.locator("#lobbyStart").click();
  await a.page.locator("#startOk").click();
  await started(a);
  await expect.poll(async () => (await center(a)).mark, { timeout: hang(10_000) }).toBe(1);
  const one = await center(a);
  for (const [seat, text] of one.shown) expect(text).toBe(one.seats.find((x) => x.seat === seat)!.score.toLocaleString("ja-JP"));
  await playOn(a);
  const log = (await a.page.evaluate(() => window.__game.fullLog())).trim().split("\n").map((l) => JSON.parse(l) as { type: string; players?: { seat: number; name: string }[]; scores?: number[] });
  const before = log.find((l) => l.type === "game_end")!.scores![log.find((l) => l.type === "game_start")!.players!.find((p) => p.name === "主")!.seat]!;
  expect(before).not.toBe(0);
  await a.page.locator("#onAgain").click();
  await expect.poll(() => starts(a), { timeout: hang(20_000) }).toBe(2);
  await started(a);
  // ホストの 2 局目：字が出た時から、自分の席は 1 局目の点 ＋ 今の点（始めも 0 でない）。RuleBot の席は今の点だけ。字と中身が合わない形を一度も出さない
  const want = (x: Awaited<ReturnType<typeof center>>) => x.shown.map(([seat]) => { const y = x.seats.find((z) => z.seat === seat)!; return [seat, ((y.name === "主" ? before : 0) + y.score).toLocaleString("ja-JP")]; });
  await expect.poll(async () => (await center(a)).mark, { timeout: hang(10_000) }).toBe(1);
  const two = await center(a);
  expect(two.shown).toEqual(want(two));
  const me = two.seats.find((x) => x.name === "主")!;
  expect(two.shown.find(([seat]) => seat === me.seat)![1]).not.toBe("0");
  expect(warns.filter((w) => w.includes("真ん中の通算"))).toEqual([]);
  await a.page.screenshot({ path: test.info().outputPath("owner-room-center-total.png") });
  checkFrames([a, b]);
  await Promise.all([a, b].map((s) => s.ctx.close()));
});

test("a hanchan on two screens: a window after every win and draw, pressed by the screens themselves at 0; no next-kyoku button; both screens end with the same lines", async ({ browser }) => {
  test.setTimeout(hang(240_000));
  // OK のある窓で、画面が自分から押すまで 1 秒（本当は 5 秒。演出と余り 7 秒は本当の長さ）
  const at = await serve({ MJ_GS_TEST_WIN: "1000" });
  const a = await host(browser, "A", { at, length: "hanchan" });
  const b = await guest(browser, a.url, "B");
  await begin(a, b);
  await Promise.all([playOn(a), playOn(b)]);
  expect(lines(a).filter((e) => e.type === "kyoku_end").length).toBeGreaterThan(1);
  expect(lines(a).length).toBe(lines(b).length);
  // 和了と流局の行ごとに窓が 1 つ（天鳳三麻は同時のロンでなければ OK あり）。どちらにも同じ残りが届く
  const ends = lines(a).filter((e) => e.type === "hora" || e.type === "ryukyoku");
  const waits = (s: Screen) => parse(s).filter((m) => m.type === "win_wait") as { kyoku_idx: number; event_idx: number; ok: boolean; left: number | null }[];
  expect(waits(a).filter((w) => w.left === null).map((w) => [w.kyoku_idx, w.event_idx])).toEqual(ends.map((e) => [e.kyoku_idx, e.event_idx]));
  expect(waits(b)).toEqual(waits(a));
  // 画面が 0 で自分から押したので、だれも RuleBot にならない（12 秒まで押さなければ替わる）
  for (const s of [a, b]) expect(playingSeats(s).flat().some((x) => x.standin)).toBe(false);
  checkFrames([a, b]);
  await Promise.all([a, b].map((s) => s.ctx.close()));
});

test("3 people: one leaves in the middle; the others are told and play to the end", async ({ browser }) => {
  // 持ち時間は 1 手 600 秒 ＋ 予備 3600 秒：やめた人の番を待つなら、このテストの上限の中では終わらない
  // 種を決める：3 人とも人の席。親だけが始めに聞かれ、どの席も 5 回は聞かれる種（親の判断で止まっている間にやめる、の形がいつも作れる）
  const a = await host(browser, "A", { people: "3", time: "600,3600", at: await serve({ MJ_GS_TEST_SEED: calmSeed("single", "tenhou-sanma", [[0, 1, 2]]) }) });
  const b = await guest(browser, a.url, "B");
  const c = await guest(browser, a.url, "C");
  await begin(a, b, c);
  await Promise.all([a, b, c].map(started));
  // 親の判断で止まっている間に、親でない 1 人が「退出」でやめる
  const all = [a, b, c];
  const quit = all.find((s) => mine(s).seat === 1)!;
  const stay = all.filter((s) => s !== quit);
  const name = ["A", "B", "C"][all.indexOf(quit)]!;
  await quit.page.locator("#exit").click();
  await expect(quit.page.locator("#leaveNote")).toContainText("すぐ RuleBot が打ちます");
  await quit.page.locator("#leaveOk").click();
  await expect(quit.page.locator("#title")).toBeVisible();
  for (const s of stay) await expect(s.page.locator("#error")).toContainText(`${name} さんの代わりに RuleBot が打ちます`);
  // やめた人の番の持ち時間は待たない：終わりまで打てることが、その確かめ
  await Promise.all(stay.map(playOn));
  // 対局が始まってからの知らせだけ（待つ部屋の、まだ空いている席は数えない）
  const all0 = parse(stay[0]!);
  const told = all0.slice(all0.findIndex((m) => m.type === "started")).flatMap((m) => (m.type === "room" && m.state === "playing" ? [(m.seats as { connected: boolean; standin: boolean }[])[1]!] : []));
  expect(told.filter((x) => !x.connected).map((x) => x.standin)).toEqual([true]);
  expect(lines(stay[0]!).length).toBe(lines(stay[1]!).length);
  checkFrames(all);
  await Promise.all(all.map((s) => s.ctx.close()));
});

/**
 * 東 1 局がすぐには終わらない半荘の種。乱数の配牌だと、RuleBot が始めのツモで九種九牌を宣言して、人が 1 度も聞かれずに局が終わることがある
 * （CI 49794358177）。RuleBot がどの席でも、始めに聞かれる人は 1 人で、ツモ切り・見送りで打つ東 1 局の中で、人はどちらも 5 回は聞かれる
 */
function calmSeed(length: "single" | "hanchan" = "hanchan", rules: "tenhou-sanma" | "fever-sanma" = "tenhou-sanma", sets: number[][] = [[1, 2], [0, 2], [0, 1]]): string {
  initSync({ module: readFileSync(createRequire(import.meta.url).resolve("@mj/engine/wasm-file")) });
  const calm = (seed: string, people: number[]) => {
    const s = new TableSession(JSON.stringify({ rules, seed, salt: "0".repeat(32), game_id: "find", players: ["a", "b", "c"], engine_git: "test", length, time: null }), new Uint8Array(people));
    const asked = new Map(people.map((x) => [x, 0]));
    let first = 0;
    while (!s.is_over() && ((JSON.parse(s.position()) as [number, number] | null)?.[0] ?? 0) === 0) {
      const humans = JSON.parse(s.humans()) as [number, string[]][];
      first ||= humans.length;
      for (const [x] of humans) asked.set(x, asked.get(x)! + 1);
      const bots = (JSON.parse(s.opponents()) as [number, string[]][]).map(([x]): [number, string] => [x, s.rulebot(x)]);
      s.act(JSON.stringify([...humans.map(([x, c]): [number, string] => [x, c.find((a) => a.startsWith("dahai:") && a.endsWith(":tsumogiri")) ?? c.find((a) => a === "pass") ?? c[0]!]), ...bots]));
    }
    s.free();
    return first === 1 && [...asked.values()].every((n) => n >= 5);
  };
  for (let n = 1; n < 1000; n++) if (sets.every((p) => calm(`0x${n.toString(16)}`, p))) return `0x${n.toString(16)}`;
  throw new Error("no such game");
}

test("the rules and the length the host picks in the room are sent as picked, even if a room message draws the pickers again before the edit runs (CI 53151895298)", async ({ browser }) => {
  // CI の遅い時：選んだ変更は順番待ち（queued）で動き、その前に届いた部屋の知らせ（前の変更の返事）が選び口を部屋の値で描き直すと、
  // 描き直した後の値（前の値）を送って、選んだものが消えた（F4 のテストの host の「天鳳三麻・半荘」が 15 秒出なかった）。
  // 描き直しを、選んだ直後の同じ同期の処理の中で値を戻すことで作る（順番待ちの変更は then の後に動く）
  const a = await host(browser, "主");
  const pick = (id: string, value: string, back: string) =>
    a.page.evaluate(
      ([id, value, back]) => {
        const e = document.getElementById(id!) as HTMLSelectElement;
        e.value = value!;
        e.dispatchEvent(new Event("change"));
        e.value = back!;
      },
      [id, value, back],
    );
  await pick("lobbyRules", "fever-sanma", "tenhou-sanma");
  await expect(a.page.locator("#lobbyForm")).toContainText("フィーバー三麻・1 局戦");
  await pick("lobbyRules", "tenhou-sanma", "fever-sanma");
  await expect(a.page.locator("#lobbyForm")).toContainText("天鳳三麻・1 局戦");
  await pick("lobbyLength", "hanchan", "single");
  await expect(a.page.locator("#lobbyForm")).toContainText("天鳳三麻・半荘");
  // 部屋の値で描き直した選び口
  await expect(a.page.locator("#lobbyLength")).toHaveValue("hanchan");
  expect(a.errors).toEqual([]);
  await a.ctx.close();
});

test("the server stops and starts again on the same folders: both come back to the room with the same rules and host, the game in the list with its log, and the stats; the next game starts (F4)", async ({ browser }) => {
  test.setTimeout(hang(180_000));
  // このテストが作って消すフォルダ（部屋と記録）
  const kept = mkdtempSync(join(tmpdir(), "mj-pw-rooms-"));
  const env = { MJ_GS_ROOMS: join(kept, "rooms"), MJ_GS_LOGS: join(kept, "games") };
  /** このテストが起動した子（終わりに止めてからフォルダを消す） */
  const ours: ChildProcess[] = [];
  try {
    const at = await serve(env);
    const child = children.at(-1)!;
    ours.push(child);
    const a = await host(browser, "主", { at, length: "hanchan", rules: "tenhou-sanma" });
    await a.page.locator("#lobbyLength").selectOption("single");
    await expect(a.page.locator("#lobbyForm")).toContainText("天鳳三麻・1 局戦");
    const b = await guest(browser, a.url, "友");
    await begin(a, b);
    await Promise.all([started(a), started(b)]);
    await Promise.all([playOn(a), playOn(b)]);
    const first = await a.page.evaluate(() => window.__game.fullLog());
    const id = String(JSON.parse(first.split("\n")[0]!).game_id);
    for (const s of [a, b]) await expect(s.page.locator("#endStats .stats-table tbody tr")).toHaveCount(2);
    for (const s of [a, b]) {
      await s.page.locator("#toLobby").click();
      await expect(s.page.locator("#lobby")).toBeVisible();
    }
    const stats = await a.page.locator("#lobbyStats").innerText();
    // 部屋のファイルに一覧と成績が書かれるまで待ってから止める（止め方は、落ちた時と同じ：知らせずに）
    const file = join(kept, "rooms", mine(a).room);
    await expect.poll(() => (existsSync(join(file, "stats.jsonl")) ? (JSON.parse(readFileSync(join(file, "room.json"), "utf8")) as { games: unknown[] }).games.length : 0)).toBe(1);
    const closed = new Promise((r) => child.once("close", r));
    child.kill();
    await closed;
    expect(await serve({ ...env, MJ_GS_PORT: String(at) })).toBe(at);
    ours.push(children.at(-1)!);
    // 読み直して戻る：ホストは「入った部屋」の一覧から、友人は招待の URL の窓から（同じプレイヤーの番号なので同じメンバー）
    for (const s of [a, b]) {
      await comeBack(s);
      await expect(s.page.locator("#lobby")).toBeVisible();
    }
    for (const s of [a, b]) {
      await expect(s.page.locator("#lobbyForm")).toContainText("天鳳三麻・1 局戦");
      await expect(s.page.locator("#lobbyMembers li").first()).toContainText("（ホスト");
      await expect(s.page.locator("#lobbySeats li", { hasText: "（あなた）" })).toHaveCount(1);
      await expect(s.page.locator("#lobbyGames li")).toHaveCount(1);
      await expect(s.page.locator("#lobbyStats .stats-table tbody tr")).toHaveCount(2);
    }
    expect(await a.page.locator("#lobbyStats").innerText()).toBe(stats);
    await a.page.screenshot({ path: test.info().outputPath("lobby-after-restart.png"), fullPage: true });
    // 一覧の牌譜は、前の起動の記録から
    const [download] = await Promise.all([b.page.waitForEvent("download"), b.page.locator(`#lobbyGames li[data-game="${id}"] button.gameLog`).click()]);
    expect(readFileSync(await download.path(), "utf8")).toBe(first);
    // そのまま次の対局を始められる（席は座ったまま。新しい席の鍵で）
    await expect(a.page.locator("#lobbyStart")).toBeEnabled();
    await begin(a, b);
    await Promise.all([started(a), started(b)]);
    await Promise.all([playOn(a), playOn(b)]);
    for (const s of [a, b]) await expect(s.page.locator("#endStats .stats-table tbody tr td:nth-child(2)")).toHaveText(["2", "2"]);
    await a.page.screenshot({ path: test.info().outputPath("end-2.png") });
    expect([...a.errors, ...b.errors]).toEqual([]);
    await Promise.all([a, b].map((s) => s.ctx.close()));
  } finally {
    // このテストが起動した子を止めてから、このテストが作ったフォルダを消す
    for (const c of ours) {
      const closed = new Promise((r) => c.once("close", r));
      if (c.exitCode === null && c.kill()) await closed;
    }
    rmSync(kept, { recursive: true, force: true });
  }
});

test("a lost line comes back by itself with the same lines; after a reload the title leads back to the seat", async ({ browser }) => {
  test.setTimeout(hang(120_000));
  const a = await host(browser, "A", { length: "hanchan", at: await serve({ MJ_GS_TEST_SEED: calmSeed() }) });
  const b = await guest(browser, a.url, "B");
  await begin(a, b);
  await Promise.all([a, b].map(started));
  // 始めの判断で止まっている間（聞かれているのが B なら、戻ったときに同じ選択肢がまた来る）
  await expect.poll(async () => (await Promise.all([a, b].map((s) => s.page.evaluate(() => window.__game.choices() !== null)))).some(Boolean)).toBe(true);
  const asked = await b.page.evaluate(() => window.__game.choices());
  // B の受け口だけを切る（サーバーの側から見れば、線が切れたのと同じ）
  // つなぎ直しの窓はすぐ消えることがあるので、出たことは画面の中で覚える
  await b.page.evaluate(() => {
    const w = document.getElementById("relink")!;
    new MutationObserver(() => void (w.hidden || (w.dataset.seen = "1"))).observe(w, { attributeFilter: ["hidden"] });
    window.__game.dropLine();
  });
  await expect(b.page.locator("#relink")).toHaveAttribute("data-seen", "1");
  await expect.poll(() => parse(b).some((m) => m.type === "resumed"), { timeout: hang(10_000) }).toBe(true);
  await expect(b.page.locator("#relink")).toBeHidden();
  const kinds = parse(b).map((m) => m.type);
  const back = kinds.indexOf("resumed");
  await expect.poll(() => parse(b).length).toBeGreaterThan(back + 1);
  const again = parse(b)[back + 1]!;
  expect([again.type, again.from, again.choices]).toEqual(["update", 0, asked]);
  const go = playOn(a);
  const before = parse(b).slice(0, back).flatMap((m) => (m.type === "update" ? (m.events as object[]) : []));
  expect((again.events as object[]).slice(0, before.length)).toEqual(before);
  await expect(a.page.locator("#crash")).toBeHidden();
  // 読み直しても、招待の URL の窓で「入る」と、同じ人（プレイヤーの番号）として同じ席に戻る
  await comeBack(b);
  await expect(b.page.locator("#onName")).toHaveValue("B");
  await started(b);
  await Promise.all([go, playOn(b)]);
  const tell = playingSeats(a).map((seats) => seats.find((x) => x.seat === mine(b).seat)!.standin);
  // どちらも持ち時間の中で戻ったので、代わりは一度も打っていない
  expect(tell.length).toBeGreaterThan(3);
  expect(tell).not.toContain(true);
  expect(await b.page.evaluate(() => window.__game.lines().length)).toBe(await a.page.evaluate(() => window.__game.lines().length));
  // 部屋は「入った部屋」の一覧に残る（対局の後も待機部屋に戻れる）。席の鍵は覚えない
  const kept = await b.page.evaluate(() => localStorage.getItem("game.rooms") ?? "");
  expect(kept).toContain(mine(b).room);
  expect(kept).not.toContain(mine(b).seat_key);
  expect([...a.errors, ...b.errors]).toEqual([]);
  await Promise.all([a, b].map((s) => s.ctx.close()));
});

test("a line that dies without a word (a phone that slept, Wi-Fi off): the screen notices by itself, and comes back to the seat", async ({ browser }) => {
  test.setTimeout(hang(120_000));
  // 半荘で：1 局戦だと、始まってすぐの九種九牌（RuleBot）で、戻る前に終わることがある。そのうえ種も決める（東 1 局で人が 5 回は聞かれる）
  const at = await serve({ MJ_GS_TEST_SEED: calmSeed() });
  const a = await host(browser, "A", { length: "hanchan", at });
  const b = await openPage(browser, `/game.html?port=${at}&anim=0`);
  // 初めの線だけを、途中から何も通さないようにする（どちらの側にも、切れた知らせは行かない）。asks・answers は画面の確かめ（hello）とその返事
  let dead = false;
  let n = 0;
  let asks = 0;
  let answers = 0;
  const hello = (m: string | Buffer) => (JSON.parse(String(m)) as { type: string }).type === "hello";
  await b.page.routeWebSocket(/\/ws$/, (ws) => {
    const first = n++ === 0;
    const server = ws.connectToServer();
    ws.onMessage((m) => {
      if (first && hello(m)) asks++;
      if (!first || !dead) server.send(m);
    });
    server.onMessage((m) => {
      if (first && dead) return;
      if (first && hello(m)) answers++;
      ws.send(m);
    });
    ws.onClose(() => {});
    server.onClose(() => {});
  });
  // B の画面の時計は、切ってからはテストが進める（実時間の幅では見ない。GAME_UI §8.5）
  const T0 = new Date("2026-12-18T00:00:00Z");
  await b.page.clock.install({ time: T0 });
  await b.page.goto(a.url.replace("#", "&anim=0#"));
  await b.page.reload();
  await b.page.evaluate(() => window.__game.ready);
  await b.page.locator("#onName").fill("B");
  await b.page.locator("#onJoin").click();
  await expect(b.page.locator("#lobby")).toBeVisible();
  await sit(b);
  await begin(a, b);
  await Promise.all([a, b].map(started));
  // 時計を止める。止める時に 10 秒ごとの確かめが 1 度動くので、その返事まで届いてから線を殺す
  await b.page.clock.pauseAt(new Date(T0.getTime() + 3_600_000));
  await expect.poll(() => asks > 0 && asks === answers).toBe(true);
  const before = asks;
  dead = true;
  // 画面に戻った知らせで、すぐ確かめる（時計は止まっているので、10 秒ごとの確かめではない）
  await b.page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect.poll(() => asks).toBe(before + 1);
  // 返事を 4 秒待って、切れたと気づく
  await b.page.clock.runFor(3_999);
  await expect(b.page.locator("#relink")).toBeHidden();
  expect(n).toBe(1);
  await b.page.clock.runFor(1);
  await expect(b.page.locator("#relink")).toBeVisible();
  // 0.3 秒後に、つなぎ直す
  await b.page.clock.runFor(300);
  await expect.poll(() => n).toBe(2);
  await b.page.clock.resume();
  await expect.poll(() => parse(b).filter((m) => m.type === "resumed").length).toBe(1);
  await expect(b.page.locator("#relink")).toBeHidden();
  await Promise.all([a, b].map(playOn));
  expect(await b.page.evaluate(() => window.__game.lines().length)).toBe(await a.page.evaluate(() => window.__game.lines().length));
  expect([...a.errors, ...b.errors]).toEqual([]);
  await Promise.all([a, b].map((s) => s.ctx.close()));
});

test("three timeouts in a row: the person sees that RuleBot plays and takes the seat back; the others are told in words", async ({ browser }) => {
  test.setTimeout(hang(120_000));
  // 持ち時間はホストの設定（ここでは URL）から
  // A の画面の知らせ（#error）は 8 秒で消えるので、出た字を全部ページの中に書き留める（重い時に、消えた後で見て落ちない）
  const a = await host(browser, "A", { length: "hanchan", at: await serve({ MJ_GS_TEST_SEED: calmSeed() }), time: "0.3,0", before: keepNotices });
  await expect(a.page.locator("#lobbyForm")).toContainText("1 手 0.3 秒");
  // 飛びなし：B の席を RuleBot に替えた後、知らせ・戻るまでの間に対局が終わらないように。重い時は A も 3 回続けて時間切れになって RuleBot が打ち、
  // 種を選んでも打ち方が変わる（2026-12-31：東 1 局 1 本場で A が飛んで終わり、B の画面の #standin が終局で消えて、5 回に 2 回落ちた。配信の知らせも 2 回）
  await a.page.locator("#lobbyDetail").click();
  await ruleRow(a.page, "table.tobi").locator("select").selectOption("none");
  await a.page.locator("#rulesClose").click();
  await expect(a.page.locator("#lobbyForm")).toContainText("項目を変えています");
  const b = await guest(browser, a.url, "B");
  await begin(a, b);
  await Promise.all([a, b].map(started));
  const bSeat = mine(b).seat;
  /** A に届いた、対局中の部屋の様子のうち、B の席の最後のもの */
  const bNow = () => playingSeats(a).at(-1)?.find((x) => x.seat === bSeat)?.standin;
  const go = playOn(a).catch(() => 0);
  // 届いた状態で待つ：サーバーが B の席を RuleBot にした（部屋の様子）と、B の画面の印
  await expect.poll(bNow, { timeout: hang(30_000) }).toBe(true);
  await expect(b.page.locator("#standin")).toBeVisible({ timeout: hang(30_000) });
  await b.page.screenshot({ path: test.info().outputPath("standin.png") });
  await b.page.locator("#standinBack").click();
  await expect(b.page.locator("#standin")).toBeHidden();
  await expect.poll(bNow, { timeout: hang(30_000) }).toBe(false);
  // 知らせの文は、書き留めた記録で見る（この順に出た）
  await expect.poll(() => noticesOf(a), { timeout: hang(10_000) }).toEqual(expect.arrayContaining(["B さんの代わりに RuleBot が打ちます", "B さんが戻りました"]));
  const told = await noticesOf(a);
  expect(told.indexOf("B さんの代わりに RuleBot が打ちます")).toBeLessThan(told.lastIndexOf("B さんが戻りました"));
  expect([...a.errors, ...b.errors]).toEqual([]);
  await Promise.all([a, b].map((s) => s.ctx.close()));
  await go;
});

test("the host changes the rules again before the server answers: the earlier change (the time of the URL) is kept", async ({ browser }) => {
  // 部屋の最初の room の後のサーバー → 画面の中身を遅らせ、作った直後に送る持ち時間の返事より先に長さを替える
  // （CI の遅い時に起きた競合を、いつも起こす。前は返事の前の古いルールから長さの変更を作り、持ち時間を消していた）
  const slow = async (p: Page) => {
    await p.routeWebSocket(/\/ws/, (ws) => {
      const server = ws.connectToServer();
      let rooms = 0;
      server.onMessage((m) => {
        if (String(m).includes('"type":"room"') && rooms++ === 0) ws.send(m);
        else if (rooms === 0) ws.send(m);
        else void new Promise((r) => setTimeout(r, 1500)).then(() => ws.send(m));
      });
    });
  };
  const a = await host(browser, "A", { length: "hanchan", time: "0.3,0", before: slow });
  await expect(a.page.locator("#lobbyForm")).toHaveText("天鳳三麻・半荘・持ち時間 1 手 0.3 秒 ＋ 予備 0.0 秒");
  // 遅れて届く room が全部来た後も同じ
  await a.page.waitForTimeout(3000);
  await expect(a.page.locator("#lobbyForm")).toHaveText("天鳳三麻・半荘・持ち時間 1 手 0.3 秒 ＋ 予備 0.0 秒");
  expect(a.errors).toEqual([]);
  await a.ctx.close();
});

/** だれが打っても同じ局になる（全部の席が RuleBot の手）、フィーバーで 2 回以上和了する局の種と、席ごとの行動。抜きの牌も出る */
function feverGame(): { seed: string; script: string[][] } {
  initSync({ module: readFileSync(createRequire(import.meta.url).resolve("@mj/engine/wasm-file")) });
  for (let n = 0; n < 1000; n++) {
    const seed = `0x${n.toString(16)}`;
    const s = new TableSession(JSON.stringify({ rules: "fever-sanma", seed, salt: "0".repeat(32), game_id: "find", players: ["a", "b", "c"], engine_git: "test", length: "single", time: null }), new Uint8Array([0, 1, 2]));
    const script: string[][] = [[], [], []];
    while (!s.is_over()) {
      const acts = (JSON.parse(s.humans()) as [number, string[]][]).map(([x, c]): [number, string] => {
        const a = s.rulebot(x);
        return [x, c.includes(`${a}:tsumogiri`) && a.startsWith("kita") ? `${a}:tsumogiri` : a];
      });
      for (const [x, a] of acts) script[x]!.push(a);
      s.act(JSON.stringify(acts));
    }
    const last = (JSON.parse(s.update(0, 0)) as { states: { seats: { fever?: unknown; kita: string[] }[]; horas_in_kyoku: unknown[] }[] }).states.at(-1)!;
    s.free();
    if (last.seats.some((x) => x.fever) && last.horas_in_kyoku.length >= 2 && last.seats.every((x) => x.kita.length > 0)) return { seed, script };
  }
  throw new Error("no such game");
}

test("fever for 2 people and RuleBot: the rules are chosen when the room is made and shown to both; the band, the marks and the summary on both screens", async ({ browser }) => {
  test.setTimeout(hang(120_000));
  const { seed, script } = feverGame();
  const at = await serve({ MJ_GS_TEST_SEED: seed });
  const drawn: (() => Promise<Drawn[]>)[] = [];
  const before = async (p: Page) => void drawn.push(await watchFever(p));
  // ② でルールを選ぶ。半荘を選んであっても、フィーバーにすると 1 局戦だけ。天鳳三麻に戻せば、また選べる
  const a = await host(browser, "主", { at, length: "hanchan", before });
  await a.page.locator("#lobbyRules").selectOption("fever-sanma");
  await expect(a.page.locator("#lobbyLength")).toBeDisabled();
  await expect(a.page.locator("#lobbyForm")).toContainText("フィーバー三麻・1 局戦");
  await a.page.locator("#lobbyRules").selectOption("tenhou-sanma");
  await expect(a.page.locator("#lobbyLength")).toBeEnabled();
  await a.page.locator("#lobbyRules").selectOption("fever-sanma");
  const b = await openPage(browser, a.url.replace("#", "&anim=0#"), before);
  await b.page.locator("#onName").fill("友");
  await b.page.locator("#onJoin").click();
  await sit(b);
  for (const s of [a, b]) await expect(s.page.locator("#lobbyForm")).toHaveText("フィーバー三麻・1 局戦・持ち時間 1 手 3.0 秒 ＋ 予備 20.0 秒");
  await b.page.screenshot({ path: test.info().outputPath("lobby.png") });
  await begin(a, b);
  await Promise.all([a, b].map(started));
  await Promise.all(
    [a, b].map(async ({ page }) => {
      const mineNow = script[await page.evaluate(() => window.__game.config()!.human_seat)]!;
      for (const action of mineNow) {
        await page.waitForFunction(() => window.__game.choices() !== null, null, { timeout: hang(30_000) });
        await page.evaluate((x) => window.__game.act(x), action);
      }
      await page.waitForFunction(() => window.__game.over(), null, { timeout: hang(60_000) });
    }),
  );
  checkFrames([a, b]);
  const seats: (string | null)[][] = [];
  for (const [i, s] of [a, b].entries()) {
    const on = checkMarks(await drawn[i]!());
    expect(on.length).toBeGreaterThan(3);
    seats.push(on.at(-1)!.seats);
    await expect(s.page.locator("#formTag")).toHaveText("フィーバー三麻・1 局戦");
    await expect(s.page.locator("#autoNuki")).toHaveText("自動抜き");
    await expect(s.page.locator("#table [data-part=nuki]")).toHaveCount(3);
    await expect(s.page.locator("#fever-summary li[data-kind=hora]")).toHaveCount(lines(s).filter((e) => e.type === "hora").length);
    await s.page.screenshot({ path: test.info().outputPath(`end-${i}.png`) });
    expect(parse(s).filter((m) => m.type === "rejected")).toEqual([]);
  }
  // どちらの画面にも、同じ席に同じ印
  expect(seats[1]).toEqual(seats[0]);
  // ③-5 は 1 つの画面（GAME_FRIEND_FLOW §4 第5版）：局のまとめ・順位と精算・通算成績の場所・ボタンが 1 つの窓に。別の窓・「閉じる」はない
  for (const s of [a, b]) {
    const end = s.page.locator("#table [data-part=game-end]");
    await expect(end).toBeVisible();
    await expect(end.locator("#fever-summary")).toBeVisible();
    await expect(s.page.locator("#fever-summary-close, .fv-summary, #table .result:not([data-part=game-end])")).toHaveCount(0);
    expect(await end.evaluate((e) => [...e.children].map((c) => (c as HTMLElement).dataset.part ?? c.className))).toEqual(["result-head", "fever-summary", expect.stringMatching(/^final-table/), "end-stats", "result-buttons"]);
    await expect(end.locator("#endStats [role=tab]")).toHaveText(["フィーバー三麻・1 局戦"]);
    expect(await end.locator(".result-buttons button").evaluateAll((es) => es.map((e) => e.id))).toEqual(["onAgain", "toLobby", "save", "openReplay", "endTitle"]);
    // 窓は画面の中に収まり、まとめ・成績の場所は縮んでいない（縦の flex の中で flex-shrink: 0）
    const box = (await end.boundingBox())!;
    const vp = s.page.viewportSize()!;
    expect(box.y >= 0 && box.y + box.height <= vp.height).toBe(true);
    for (const id of ["#fever-summary", "#endStats"]) expect(await end.locator(id).evaluate((e) => e.scrollHeight <= e.clientHeight + 1)).toBe(true);
  }
  await Promise.all([a, b].map((s) => s.ctx.close()));
});

test("the windows of a fever game for 2 people: a win that goes on has no button and closes by itself; the last one has OK with the seconds; pressing changes only the presser's own button; it goes on when both have pressed", async ({ browser }) => {
  test.setTimeout(hang(150_000));
  const { seed, script } = feverGame();
  // OK のある窓は、画面が自分から押すまで 600 秒（テストが押す）。OK のない窓は本当の長さ（演出 ＋ 2 秒）
  const at = await serve({ MJ_GS_TEST_SEED: seed, MJ_GS_TEST_WIN: "600000" });
  const a = await host(browser, "主", { at, rules: "fever-sanma" });
  const b = await guest(browser, a.url, "友");
  await begin(a, b);
  await Promise.all([a, b].map(started));
  const left = await Promise.all([a, b].map(async ({ page }) => [...script[await page.evaluate(() => window.__game.config()!.human_seat)]!]));
  /** OK のない窓が出た所（画面ごと） */
  const bare = [0, 0];
  /** OK のある窓が出るまで打つ（OK のない窓は、ボタンがないことを見て、閉じるのを待つ）。終われば false */
  const toWin = async (): Promise<boolean> => {
    const got = await Promise.all(
      [a, b].map(async ({ page }, i) => {
        for (;;) {
          const h = await page.waitForFunction(
            () => {
              const g = window.__game;
              if (g.over()) return "over";
              if (document.querySelector("#winOk")) return "win";
              if (document.querySelector("#table [data-part=result]")) return "bare";
              return g.choices() ? "choose" : null;
            },
            null,
            { timeout: hang(60_000) },
          );
          const what = await h.jsonValue();
          if (what === "bare") {
            bare[i]!++;
            await page.waitForFunction(() => !document.querySelector("#table [data-part=result]") || !!document.querySelector("#winOk"), null, { timeout: hang(30_000) });
            continue;
          }
          if (what !== "choose") return what;
          await page.evaluate((x) => window.__game.act(x), left[i]!.shift()!);
        }
      }),
    );
    expect(got[1]).toBe(got[0]);
    return got[0] === "win";
  };
  let windows = 0;
  while (await toWin()) {
    const [one, two] = windows % 2 === 0 ? [a, b] : [b, a];
    // 演出の後に数えが届く（秒は見ている間に進んでよい。値は決めない）
    const open = /^OK（\d+）$/;
    for (const s of [a, b]) await expect(s.page.locator("#winOk")).toHaveText(open, { timeout: hang(15_000) });
    // hello は、つなぎを保つために画面が決まった間隔で聞くことへの返事（押したこととは関係がない）
    const others = () => [one, two].map((s) => parse(s).filter((m) => m.type !== "win_wait" && m.type !== "hello").map((m) => m.type));
    const before = others();
    await one.page.locator("#winOk").click();
    await expect(one.page.locator("#winOk")).toHaveText("待っています");
    await expect(one.page.locator("#winOk")).toBeDisabled();
    await expect(one.page.locator("#table [data-part=result-note]")).toHaveText("ほかの人を待っています");
    await expect(two.page.locator("#winOk")).toHaveText(open);
    await expect(two.page.locator("#table [data-part=result-note]")).toHaveCount(0);
    expect(others()).toEqual(before);
    if (windows === 0) for (const [i, s] of [one, two].entries()) await s.page.screenshot({ path: test.info().outputPath(`win-${i}.png`) });
    await two.page.locator("#winOk").click();
    windows++;
    // どちらの画面でも、この窓は閉じた（行が先へ進む）
    await Promise.all([a, b].map((s) => s.page.waitForFunction(() => window.__game.over() || !document.querySelector("#winOk"))));
  }
  expect(windows).toBeGreaterThanOrEqual(1);
  // 局が続く和了は OK のない窓（feverGame は和了が 2 回以上の局）
  const waits = (s: Screen) => parse(s).filter((m) => m.type === "win_wait") as { kyoku_idx: number; event_idx: number; ok: boolean; left: number | null; show_ms: number }[];
  const noOk = waits(a).filter((w) => !w.ok);
  expect(noOk.length).toBeGreaterThanOrEqual(1);
  for (const id of new Set(noOk.map((w) => `${w.kyoku_idx}:${w.event_idx}`))) expect(noOk.filter((w) => `${w.kyoku_idx}:${w.event_idx}` === id).map((w) => w.left)).toEqual([null, 2, 1, 0]);
  expect(bare[0]! + bare[1]!).toBeGreaterThanOrEqual(1);
  for (const s of [a, b]) {
    await expect(s.page.locator("#fever-summary")).toBeVisible();
    expect(parse(s).filter((m) => m.type === "rejected")).toEqual([]);
  }
  // 残りの知らせは、どちらにも同じものが同じ並びで届く（押したことは混ざらない）
  expect(waits(b)).toEqual(waits(a));
  checkFrames([a, b]);
  await Promise.all([a, b].map((s) => s.ctx.close()));
});

/**
 * だれが打っても同じ局になる（全部の席が RuleBot の手）、局が続くツモ和了の後に和了者がツモ切りし（牌譜 0.9 の hand_open・tsumo_hora）、
 * その後にもう 1 度和了の窓が出る局の種と、席ごとの行動と、和了者の席
 */
function openHandGame(): { seed: string; script: string[][]; winner: number } {
  initSync({ module: readFileSync(createRequire(import.meta.url).resolve("@mj/engine/wasm-file")) });
  for (let n = 0; n < 3000; n++) {
    const seed = `0x${n.toString(16)}`;
    const s = new TableSession(JSON.stringify({ rules: "fever-sanma", seed, salt: "0".repeat(32), game_id: "find", players: ["a", "b", "c"], engine_git: "test", length: "single", time: null }), new Uint8Array([0, 1, 2]));
    const script: string[][] = [[], [], []];
    while (!s.is_over()) {
      const acts = (JSON.parse(s.humans()) as [number, string[]][]).map(([x, c]): [number, string] => {
        const a = s.rulebot(x);
        return [x, c.includes(`${a}:tsumogiri`) && a.startsWith("kita") ? `${a}:tsumogiri` : a];
      });
      for (const [x, a] of acts) script[x]!.push(a);
      s.act(JSON.stringify(acts));
    }
    const ls = s.finished_log().trim().split("\n").map((l) => JSON.parse(l) as { type: string; actor?: number; target?: number; continues?: boolean });
    type V = { event_idx: number; seats: { hand_open?: boolean; river: { tsumo_hora?: boolean }[] }[] };
    const views = (JSON.parse(s.update(0, 0)) as { states: V[] }).states;
    s.free();
    // OK のある窓（友人戦の F2：局を終える和了か流局。1 局戦なので最後の 1 つ）の時点。窓の間は局が進まないので、その間に読み直す
    const end = ls.length - 1 - [...ls].reverse().findIndex((x) => x.type === "hora" || x.type === "ryukyoku");
    const at = views.find((v) => v.event_idx === (ls[end] as { event_idx?: number }).event_idx);
    for (const [i, e] of ls.entries()) {
      if (e.type !== "hora" || !e.continues || e.actor !== e.target) continue;
      const c = ls.findIndex((x, k) => k > i && x.actor === e.actor && x.type !== "dora");
      if (ls[c]?.type !== "dahai") continue;
      const w = at?.seats[e.actor!];
      if (w?.hand_open && w.river.some((r) => r.tsumo_hora)) return { seed, script, winner: e.actor! };
    }
  }
  throw new Error("no such game");
}

// 牌譜 0.9（GAME_UI §10.1.12、GAME_PROTOCOL §5.6）：読み直して戻った画面の卓は、牌譜の行から作り直した状態で描く。
// 局が続くツモ和了の後の表にした手（hand_open）とツモ切りした和了牌の赤い枠（tsumo_hora）が、戻る前と同じに見える
test("coming back after a continuing tsumo win: the open hand and the red frame look the same after a reload", async ({ browser }) => {
  test.setTimeout(hang(180_000));
  const { seed, script, winner } = openHandGame();
  const at = await serve({ MJ_GS_TEST_SEED: seed, MJ_GS_TEST_WIN: "600000" });
  const a = await host(browser, "主", { at, rules: "fever-sanma" });
  const b = await guest(browser, a.url, "友");
  await begin(a, b);
  await Promise.all([a, b].map(started));
  const seats = await Promise.all([a, b].map((s) => s.page.evaluate(() => window.__game.config()!.human_seat)));
  const left = seats.map((x) => [...script[x]!]);
  /** 両方の画面に和了の窓が出るまで打つ。終われば false */
  const toWin = async (): Promise<boolean> => {
    const got = await Promise.all(
      [a, b].map(async ({ page }, i) => {
        for (;;) {
          const h = await page.waitForFunction(() => (window.__game.over() ? "over" : document.querySelector("#winOk") ? "win" : window.__game.choices() ? "choose" : null), null, { timeout: hang(60_000) });
          const what = await h.jsonValue();
          if (what !== "choose") return what;
          await page.evaluate((x) => window.__game.act(x), left[i]!.shift()!);
        }
      }),
    );
    expect(got[1]).toBe(got[0]);
    return got[0] === "win";
  };
  /** 和了者の手の描いた牌と卓の状態、赤い枠の付いた河の牌と卓の状態の tsumo_hora */
  const look = (s: Screen) =>
    s.page.evaluate((w) => {
      const v = window.__game.view()!;
      const x = v.seats[w]!;
      return {
        at: [v.kyoku_idx, v.event_idx],
        open: x.hand_open ?? false,
        hand: [...document.querySelectorAll<HTMLElement>(`#table [data-key^="h:${w}:"]`)].map((e) => e.dataset.tile!),
        state: x.hand,
        frames: [...document.querySelectorAll<HTMLElement>("#table .river-tsumo-hora")].map((e) => e.dataset.key!),
        marked: x.river.flatMap((r, i) => (r.tsumo_hora ? [`r:${w}:${i}`] : [])),
      };
    }, winner);
  const press = async () => {
    for (const s of [a, b]) {
      await expect(s.page.locator("#winOk")).toHaveText(/^OK（\d+）$/, { timeout: hang(15_000) });
      await s.page.locator("#winOk").click();
    }
    await Promise.all([a, b].map((s) => s.page.waitForFunction(() => window.__game.over() || !document.querySelector("#winOk"))));
  };
  // 手を伏せて見ている画面（和了者でない人）。2 人とも和了者でなければ b
  const x = seats[1] !== winner ? b : a;
  let checked = false;
  while (await toWin()) {
    const before = await look(x);
    if (checked || before.marked.length === 0) {
      await press();
      continue;
    }
    // 表にした手は、卓の状態の手のとおりの牌（裏は 1 枚もない）。赤い枠は tsumo_hora の牌だけ
    expect(before.open).toBe(true);
    expect(before.hand).toEqual(before.state);
    expect(before.hand.length).toBeGreaterThan(0);
    expect(before.hand).not.toContain("?");
    expect(before.frames).toEqual(before.marked);
    // 読み直して、招待の URL の窓の「入る」で同じ席に戻る。結果の窓は待ちの知らせ（win_wait）でまた出る（OK のある窓。局を終える和了か流局）
    await comeBack(x);
    await started(x);
    await expect(x.page.locator("#winOk")).toBeVisible({ timeout: hang(10_000) });
    await expect.poll(() => look(x)).toEqual(before);
    checked = true;
    await press();
  }
  expect(checked).toBe(true);
  for (const s of [a, b]) {
    await expect(s.page.locator("#fever-summary")).toBeVisible();
    expect(parse(s).filter((m) => m.type === "rejected")).toEqual([]);
  }
  expect([...a.errors, ...b.errors]).toEqual([]);
  await Promise.all([a, b].map((s) => s.ctx.close()));
});

test("a learned model on the server: chosen when the room is made, only where it can play; its name on both screens; the game goes to the end", async ({ browser }) => {
  // 本物のモデルは CI にないので、小さな偽物（読み込みと推論の道は本物と同じ）
  initSync({ module: readFileSync(createRequire(import.meta.url).resolve("@mj/engine/wasm-file")) });
  const dir = mkdtempSync(join(tmpdir(), "mj-pw-models-"));
  try {
    writeFakeModel(dir, "single", 12);
    writeFakeModel(dir, "hanchan", 3);
    const at = await serve({ MJ_GS_MODELS: dir });
    const a = await host(browser, "主", { at });
    // 席に置くものは、ホストが ② で選ぶ。今の形（天鳳三麻・1 局戦）で使えないモデルは選べない
    const picker = a.page.locator('#lobbySeats li[data-seat="2"] select.seatSpec');
    const option = (id: string) => picker.locator(`option[value="ai:${id}"]`);
    await expect(picker.locator("option")).toHaveCount(4);
    await expect(option("fake-single@u12")).toBeEnabled();
    await expect(option("fake-hanchan@u3")).toBeDisabled();
    await putAi(a, 2, "fake-single@u12");
    await expect(a.page.locator('#lobbySeats li[data-seat="2"]')).toContainText("AI（fake-single u12）");
    // 半荘にすると使えないので、サーバーが席を空けて知らせる（GAME_RULES_EDIT §3）。フィーバーではどちらも使えない
    await a.page.locator("#lobbyLength").selectOption("hanchan");
    await expect(a.page.locator("#rulesNoticeList li")).toHaveText(["席 3 の AI（fake-single u12）は、このルールでは使えません。席を空けました（rules differ from the game: table.length）"]);
    await a.page.locator("#rulesNoticeOk").click();
    await expect(picker).toHaveValue("open");
    await expect(option("fake-hanchan@u3")).toBeEnabled();
    await a.page.locator("#lobbyRules").selectOption("fever-sanma");
    await expect(picker.locator("option:enabled")).toHaveCount(2);
    await a.page.locator("#lobbyRules").selectOption("tenhou-sanma");
    await a.page.locator("#lobbyLength").selectOption("single");
    await expect(a.page.locator("#lobbyForm")).toContainText("天鳳三麻・1 局戦");
    await putAi(a, 2, "fake-single@u12");
    await a.page.screenshot({ path: test.info().outputPath("window.png") });
    const b = await guest(browser, a.url, "友");
    for (const s of [a, b]) await expect(s.page.locator("#lobbySeats")).toContainText("AI（fake-single u12）");
    await begin(a, b);
    await Promise.all([a, b].map(started));
    for (const s of [a, b]) await expect(s.page.locator("#table")).toContainText("AI（fake-single u12）");
    await Promise.all([playOn(a), playOn(b)]);
    checkFrames([a, b]);
    for (const s of [a, b]) {
      expect((lines(s)[0]!.players as { name: string }[]).map((p) => p.name)).toContain("fake-single@u12");
      const raw = s.frames.join("\n");
      for (const bad of ["mj-pw-models-", "model.onnx", "infer", "over_ms", "waits"]) expect(raw).not.toContain(bad);
    }
    await a.page.screenshot({ path: test.info().outputPath("end.png") });
    await Promise.all([a, b].map((s) => s.ctx.close()));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a wrong invite, a full table and a lost server are told in words; the room stays without its host; the entrance is not shown without a server", async ({ browser }) => {
  const a = await host(browser, "主");
  const b = await guest(browser, a.url, "B");
  // 席が埋まった部屋にも入れる（メンバーになるだけ。座る所はない）
  const x = await openPage(browser, a.url);
  await x.page.locator("#onName").fill("x");
  await x.page.locator("#onJoin").click();
  await expect(x.page.locator("#lobby")).toBeVisible();
  await expect(x.page.locator("#lobbyMembers li")).toHaveCount(3);
  await expect(x.page.locator("#lobbySeats button.sit")).toHaveCount(0);
  await expect(x.page.locator("#lobbyNote")).toHaveText("打つなら、空いた席の「座る」を押してください");
  await x.page.locator("#lobbyLeave").click();
  await x.page.locator("#onRoom").fill("0000000000000000");
  await x.page.locator("#onJoin").click();
  await expect(x.page.locator("#onNote")).toContainText("その部屋はありません");
  // 待機部屋で読み直した人は、同じメンバーのまま、席も残っている
  await b.page.reload();
  await expect(a.page.locator("#lobbyMembers li", { hasText: "B" })).toContainText("いません・席 2");
  await b.page.locator("#onJoin").click();
  await expect(b.page.locator("#lobby")).toBeVisible();
  await expect(a.page.locator("#lobbyMembers li", { hasText: "B" })).toContainText("います・席 2");
  await expect(a.page.locator("#lobbyMembers li")).toHaveCount(3);
  await expect(b.page.locator("#lobbySeats")).toContainText("B（あなた）");
  // ホストが出ても部屋は残る。ほかの人は始められず、そのことを知らされる。ホストは「入った部屋」から戻れる
  await a.page.locator("#lobbyLeave").click();
  await expect(b.page.locator("#lobbyNote")).toHaveText("ホストがいません。ホストが戻るまで始められません");
  await expect(b.page.locator("#lobbyStart")).toBeHidden();
  await a.page.locator("#onBack").click();
  await a.page.locator("#titleOnline").click();
  await expect(a.page.locator("#onRooms li")).toHaveCount(1);
  await expect(a.page.locator("#onRooms li")).toContainText(`${mine(a).room.slice(0, 4)}…・天鳳三麻・`);
  await a.page.locator("#onRooms button").click();
  await expect(a.page.locator("#lobbyStart")).toBeEnabled();
  await expect(b.page.locator("#lobbyNote")).toHaveText("ホストが始めるのを待っています");
  // ホストを渡すと、渡された人が始められる
  await a.page.locator("#lobbyMembers li", { hasText: "B" }).locator("button.pass").click();
  await expect(b.page.locator("#lobbyStart")).toBeEnabled();
  await expect(a.page.locator("#lobbyStart")).toBeHidden();
  // だれも待っていない番号
  await x.page.goto("/game.html?port=1");
  await x.page.evaluate(() => window.__game.ready);
  await x.page.locator("#titleOnline").click();
  await x.page.locator("#onName").fill("x");
  await x.page.locator("#onCreate").click();
  await expect(x.page.locator("#onNote")).toContainText("サーバーにつながりません", { timeout: hang(15_000) });
  await x.page.goto("/game.html");
  await x.page.evaluate(() => window.__game.ready);
  await expect(x.page.locator("#titleStart")).toBeVisible();
  await expect(x.page.locator("#titleOnline")).toBeHidden();
  await Promise.all([a, b, x].map((s) => s.ctx.close()));
});

test("the passphrase and the invite are typed with the keyboard: letters go in, Enter sends, a wrong passphrase is told in words", async ({ browser }) => {
  // fill では受け手の取り消し（keydown の既定の動きを止める）が見えないので、キーを 1 つずつ押す
  const pass = "katana-sakura-2026";
  const at = await serve({ MJ_GS_HOST_PASSWORD: pass });
  const a = await openPage(browser, `/game.html?port=${at}&anim=0`);
  await a.page.locator("#titleOnline").click();
  await a.page.locator("#onName").pressSequentially("主");
  await a.page.locator("#onPass").pressSequentially("wrong-wrong-wrong");
  await expect(a.page.locator("#onPass")).toHaveValue("wrong-wrong-wrong");
  await a.page.locator("#onPass").press("Enter");
  await expect(a.page.locator("#onNote")).toContainText("合言葉が違います");
  await a.page.locator("#onPass").press("Control+A");
  await a.page.locator("#onPass").press("Backspace");
  await a.page.locator("#onPass").pressSequentially(pass);
  await expect(a.page.locator("#onPass")).toHaveValue(pass);
  await a.page.locator("#onPass").press("Enter");
  await expect(a.page.locator("#lobby")).toBeVisible();
  // 招待の符号も打って入れる（招待の URL を開かずに、符号だけを聞いた人）
  const room = (await a.page.locator("#lobbyRoom").textContent())!.trim();
  const b = await openPage(browser, `/game.html?port=${at}&anim=0`);
  await b.page.locator("#titleOnline").click();
  await b.page.locator("#onName").pressSequentially("友");
  await b.page.locator("#onRoom").pressSequentially(room);
  await expect(b.page.locator("#onRoom")).toHaveValue(room);
  await b.page.locator("#onRoom").press("Enter");
  await expect(b.page.locator("#lobby")).toBeVisible();
  await expect(a.page.locator("#lobbyMembers")).toContainText("友");
  await Promise.all([a, b].map((s) => s.ctx.close()));
});

test("the server gives the screen too: from its own address, 2 people play to the end under the CSP, and a game alone works there", async ({ browser }) => {
  const site = `http://127.0.0.1:${port}`;
  const bad: string[] = [];
  /** CSP に止められた読み込み・見つからないファイルは、コンソールのエラーに出る */
  const watch = (s: Screen) => {
    // 学習したモデルの一覧の 404 だけは、なくてよい（git に入れないので CI にはなく、サーバーに置く形〔deploy/pack.mjs〕にも入れない）。
    // この 1 つの道の、404 だけ。一覧がないときに RuleBot だけになって最後まで打てることは game-models.spec.ts
    const noModels = (url: string) => url === `${site}/models/index.json`;
    s.page.on("console", (m) => m.type() === "error" && !(noModels(m.location().url) && m.text().includes("404")) && bad.push(m.text()));
    s.page.on("response", (r) => r.status() >= 400 && !(noModels(r.url()) && r.status() === 404) && bad.push(`${r.status()} ${r.url()}`));
  };
  const a = await openPage(browser, `${site}/`);
  watch(a);
  expect(a.page.url()).toBe(`${site}/game.html?online=1`);
  // 音も出す（BGM の刻みは blob: の worker）。navigator.clipboard は、家の LAN の頁（http://住所）と同じく、ないものとする
  await a.page.addInitScript(() => Object.defineProperty(navigator, "clipboard", { value: undefined }));
  await a.page.goto(`${site}/game.html?online=1&anim=0&sound=1`);
  await a.page.evaluate(() => window.__game.ready);
  await a.page.locator("#titleOnline").click();
  await a.page.locator("#onName").fill("A");
  await a.page.locator("#onCreate").click();
  await expect(a.page.locator("#lobby")).toBeVisible();
  await expect(a.page.locator("#lobbySeats li")).toHaveCount(3);
  await sit(a, 0);
  await putAi(a, 2);
  const url = await a.page.locator("#lobbyUrl").inputValue();
  expect(url).toBe(`${site}/game.html?online=1#room=${mine(a).room}`);
  await a.page.locator("#lobbyCopy").click();
  await expect(a.page.locator("#lobbyNote")).toHaveText("URL を写しました");
  const b = await guest(browser, url, "B");
  watch(b);
  await begin(a, b);
  await Promise.all([playOn(a), playOn(b)]);
  checkFrames([a, b]);
  // 同じ所から、1 人の対局（Worker と WASM）も動く
  await b.page.goto(`${site}/game.html?seed=0x1&seat=0&botdelay=0&anim=0&autostart=1`);
  await b.page.waitForFunction(() => window.__game?.choices() !== null, null, { timeout: hang(30_000) });
  expect(bad).toEqual([]);
  await Promise.all([a, b].map((s) => s.ctx.close()));
});

test("a phone held sideways: the whole screen fits in what is seen, and a tap hits the button under the finger", async ({ browser }) => {
  // はみ出した中身のせいで window.innerWidth が見えている幅より広くなるのは、スマホの形（isMobile）のときだけ
  const ctx = await browser.newContext({ viewport: { width: 863, height: 360 }, deviceScaleFactor: 2.625, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  await page.goto(`/game.html?port=${port}&anim=0`);
  await page.evaluate(() => window.__game.ready);
  const r = (await page.locator("#screen").boundingBox())!;
  expect(r.x).toBeGreaterThanOrEqual(0);
  expect(r.x + r.width).toBeLessThanOrEqual(863.5);
  expect(r.y + r.height).toBeLessThanOrEqual(360.5);
  await page.locator("#titleOnline").tap();
  await expect(page.locator("#online")).toBeVisible();
  await ctx.close();
});

/** 詳細設定の窓の項目の行 */
const ruleRow = (p: Page, key: string) => p.locator(`#rulesGroups .row.rule[data-key="${key}"]`);

test("the detailed rules of a room (S1-f): the host changes them, everyone sees them at once and can only look; time cannot be turned off", async ({ browser }) => {
  const a = await host(browser, "主");
  const b = await guest(browser, a.url, "友", { sit: false });
  // 部屋を作った時のルール：天鳳三麻の 1 局戦に、友人戦の持ち時間（1 手 3.0 秒 ＋ 予備 20.0 秒）
  for (const s of [a, b]) await expect(s.page.locator("#lobbyForm")).toHaveText("天鳳三麻・1 局戦・持ち時間 1 手 3.0 秒 ＋ 予備 20.0 秒");
  await expect(a.page.locator("#lobbyDetail")).toHaveText("詳細設定");
  await expect(b.page.locator("#lobbyDetail")).toHaveText("ルールを見る");
  // ホストが変える：持ち時間の 1 手を 5 秒・祝儀あり
  await a.page.locator("#lobbyDetail").click();
  await expect(a.page.locator("#rulesEdit")).toBeVisible();
  await ruleRow(a.page, "time.per_action").locator("input").fill("5");
  await ruleRow(a.page, "time.per_action").locator("input").dispatchEvent("change");
  for (const s of [a, b]) await expect(s.page.locator("#lobbyForm")).toHaveText("天鳳三麻・1 局戦・持ち時間 1 手 5.0 秒 ＋ 予備 20.0 秒");
  await ruleRow(a.page, "chips.enabled").locator("button").click();
  for (const s of [a, b]) await expect(s.page.locator("#lobbyForm")).toContainText("・詳細設定で 1 個の項目を変えています");
  // 持ち時間を切る変更は、画面で断る（何も送らない）
  await ruleRow(a.page, "time.enabled").locator("button").click();
  await expect(a.page.locator("#rulesEditNote")).toHaveText("変えられませんでした：友人戦では持ち時間が要ります");
  await expect(ruleRow(a.page, "time.enabled").locator("button")).toHaveAttribute("aria-checked", "true");
  await expect(b.page.locator("#lobbyForm")).toContainText("持ち時間 1 手 5.0 秒");
  // 持ち時間なしのルールの文字列も、取り込まずに理由を出す（天鳳三麻のプリセットは持ち時間なし）
  const none = await a.page.evaluate(async () => {
    const out = new Blob([new TextEncoder().encode(JSON.stringify({ v: 1, base: "tenhou-sanma-v1", edits: { "table.length": "single" } }))]).stream().pipeThrough(new CompressionStream("deflate-raw"));
    const bytes = new Uint8Array(await new Response(out).arrayBuffer());
    return "mjr1." + btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
  });
  await a.page.locator("#rulesString").fill(none);
  await a.page.locator("#rulesImport").click();
  await expect(a.page.locator("#rulesNoticeList li")).toHaveText(["取り込めませんでした：友人戦では持ち時間が要ります"]);
  await a.page.locator("#rulesNoticeOk").click();
  await expect(b.page.locator("#lobbyForm")).toContainText("持ち時間 1 手 5.0 秒");
  // 書き出した文字列は取り込める（同じルール）
  await a.page.locator("#rulesExport").click();
  await expect(a.page.locator("#rulesString")).toHaveValue(/^mjr1\./);
  await a.page.locator("#rulesReset").click();
  for (const s of [a, b]) await expect(s.page.locator("#lobbyForm")).toHaveText("天鳳三麻・半荘・持ち時間 1 手 5.0 秒 ＋ 予備 20.0 秒");
  await a.page.locator("#rulesImport").click();
  for (const s of [a, b]) await expect(s.page.locator("#lobbyForm")).toHaveText("天鳳三麻・1 局戦・持ち時間 1 手 5.0 秒 ＋ 予備 20.0 秒・詳細設定で 1 個の項目を変えています");
  await a.page.locator("#rulesClose").click();
  // ほかの人は見るだけ：同じ値が出て、どの欄も押せない。取り込み・基本の値に戻すはない（書き出しはできる）
  await b.page.locator("#lobbyDetail").click();
  await expect(b.page.locator("#rulesEditBase")).toHaveText("天鳳三麻・見るだけ");
  await expect(ruleRow(b.page, "chips.enabled").locator("button")).toHaveAttribute("aria-checked", "true");
  await expect(ruleRow(b.page, "chips.enabled").locator("button")).toBeDisabled();
  await expect(ruleRow(b.page, "time.per_action").locator("input")).toHaveValue("5");
  // 押せるのは、牌の設定のまとまりを畳む見出しだけ（見るだけの窓でも開ける：GAME_TILES_UI §1.1）
  await expect(b.page.locator("#rulesGroups input:enabled, #rulesGroups select:enabled, #rulesGroups button:enabled:not(.fold)")).toHaveCount(0);
  await expect(b.page.locator("#tilesGroup .fold")).toBeEnabled();
  for (const id of ["#rulesReset", "#rulesImport"]) await expect(b.page.locator(id)).toBeHidden();
  await expect(b.page.locator("#rulesExport")).toBeVisible();
  // 開いたまま、ホストが変えるとすぐに出る
  await a.page.locator("#lobbyDetail").click();
  await ruleRow(a.page, "chips.enabled").locator("button").click();
  await expect(ruleRow(b.page, "chips.enabled").locator("button")).toHaveAttribute("aria-checked", "false");
  // 天鳳四麻に替えても持ち時間は持ち越す（プリセットは持ち時間なし）。席は 4 つ
  await a.page.locator("#rulesClose").click();
  await a.page.locator("#lobbyRules").selectOption("tenhou-yonma");
  for (const s of [a, b]) {
    await expect(s.page.locator("#lobbyForm")).toHaveText("天鳳四麻・半荘・持ち時間 1 手 5.0 秒 ＋ 予備 20.0 秒");
    await expect(s.page.locator("#lobbySeats li")).toHaveCount(4);
  }
  // フィーバー三麻には詳細設定がない（持ち時間もプリセットの 3.0 ＋ 20.0）
  await a.page.locator("#lobbyRules").selectOption("fever-sanma");
  for (const s of [a, b]) {
    await expect(s.page.locator("#lobbyForm")).toHaveText("フィーバー三麻・1 局戦・持ち時間 1 手 3.0 秒 ＋ 予備 20.0 秒");
    await expect(s.page.locator("#lobbyDetail")).toBeHidden();
  }
  expect([...a.errors, ...b.errors]).toEqual([]);
  await Promise.all([a, b].map((s) => s.ctx.close()));
});

const tileRowOf = (p: Page, tile: string, color: string) => p.locator(`#tilesGroup .tileRow[data-tile="${tile}"][data-color="${color}"]`);

test("the tile settings of a room (GAME_TILES_UI §1, Q-対戦-13 a): the host changes the rows and imports a CSV, the others see the same tiles and can only look; a set the server refuses keeps the room's rules and tells the host why", async ({ browser }) => {
  // サーバーが断る形を作る：ホストの画面のエンジンが受けた変更の set_rules に、tiles.set と一緒には使えない赤 5 の項目を足して送る
  // （画面のエンジンと同じ validate なので、画面からは作れない。サーバーの rules_full が断ることを見る）
  let spoil = false;
  const a = await host(browser, "主", {
    before: async (p) => {
      await p.routeWebSocket(/\/ws$/, (ws) => {
        const server = ws.connectToServer();
        ws.onMessage((m) => {
          const j = JSON.parse(String(m)) as { type: string; rules?: { edits: Record<string, unknown> } };
          if (spoil && j.type === "set_rules" && j.rules) {
            spoil = false;
            j.rules.edits["tiles.red_fives.m"] = 1;
            server.send(JSON.stringify(j));
          } else server.send(m);
        });
        server.onMessage((m) => ws.send(m));
        ws.onClose(() => {});
        server.onClose(() => {});
      });
    },
  });
  const b = await guest(browser, a.url, "友", { sit: false });
  await a.page.locator("#lobbyRules").selectOption("tenhou-yonma");
  for (const s of [a, b]) await expect(s.page.locator("#lobbyForm")).toContainText("天鳳四麻");
  // ホストが使う（G6）：赤 5 の 3 つの項目は 0 に直したと、ホストの画面にだけ知らせる
  await a.page.locator("#lobbyDetail").click();
  await a.page.locator("#tilesGroup .fold").click();
  await a.page.locator("#tilesUse").click();
  await expect(a.page.locator("#rulesNoticeList li")).toHaveCount(3);
  await a.page.keyboard.press("Escape");
  for (const s of [a, b]) await expect(s.page.locator("#lobbyForm")).toContainText("詳細設定で 4 個の項目を変えています");
  // ほかの人は見るだけ：同じ行が出て、畳む見出しのほかは押せない
  await b.page.locator("#lobbyDetail").click();
  await b.page.locator("#tilesGroup .fold").click();
  await expect(b.page.locator("#tilesGroup .tilesNow")).toContainText("牌の設定を使っています");
  await expect(tileRowOf(b.page, "5p", "red").locator(".chip")).toHaveAttribute("title", "ドラ ＋1");
  await expect(b.page.locator("#tilesGroup input:enabled, #tilesGroup select:enabled, #tilesGroup button:enabled:not(.fold)")).toHaveCount(0);
  // ホストが行を足すと、開いたままのほかの人の窓にもすぐに出る
  await a.page.locator("#tilesAddTile").selectOption("5p");
  await a.page.locator("#tilesAddColor").selectOption("gold");
  await a.page.locator("#tilesAdd").click();
  for (const s of [a, b]) await expect(tileRowOf(s.page, "5p", "gold").locator("input.tileCount")).toHaveValue("1");
  await expect(b.page.locator("#tilesGroup .tilesTotal")).toHaveText("牌山の合計 137 枚");
  // CSV の取り込みも同じ道で部屋に送る（1 人の対局と同じ）
  const csv = ["牌,色,枚数,効果,数", ...[..."mps"].flatMap((x) => [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `${n}${x}`)).concat(["E", "S", "W", "N", "P", "F", "C"]).map((k) => `${k},なし,4`)].join("\r\n");
  await a.page.locator("#tilesFile").setInputFiles({ name: "t.csv", mimeType: "text/csv", buffer: Buffer.from(`\ufeff${csv}`) });
  await expect(a.page.locator("#rulesEditNote")).toHaveText("CSV を取り込みました（34 行）");
  for (const s of [a, b]) {
    await expect(s.page.locator("#tilesGroup .tileRow")).toHaveCount(34);
    await expect(tileRowOf(s.page, "5p", "gold")).toHaveCount(0);
  }
  // サーバーが断る：部屋のルールは変わらず、ホストの窓に理由が出て、窓は部屋の値に戻る
  // 人と同じく、入れて Tab で決める（fill の後に change を手で送ると、欄を離れた時にもう 1 度 change が来て、同じ値を断られずに送り直す）
  spoil = true;
  await tileRowOf(a.page, "1m", "plain").locator("input.tileCount").fill("3");
  await tileRowOf(a.page, "1m", "plain").locator("input.tileCount").press("Tab");
  await expect(a.page.locator("#rulesEditNote")).toContainText("部屋のルールは変わりませんでした：");
  await expect(a.page.locator("#rulesEditNote")).toContainText("tiles.set");
  expect(spoil).toBe(false);
  for (const s of [a, b]) await expect(tileRowOf(s.page, "1m", "plain").locator("input.tileCount")).toHaveValue("4");
  await expect(b.page.locator("#tilesGroup .tilesTotal")).toHaveText("牌山の合計 136 枚");
  // 断られた後も、次の変更は通る
  await tileRowOf(a.page, "1m", "plain").locator("input.tileCount").fill("3");
  await tileRowOf(a.page, "1m", "plain").locator("input.tileCount").press("Tab");
  for (const s of [a, b]) await expect(tileRowOf(s.page, "1m", "plain").locator("input.tileCount")).toHaveValue("3");
  expect([...a.errors, ...b.errors]).toEqual([]);
  await Promise.all([a, b].map((s) => s.ctx.close()));
});

test("a set_rules over 64 KB is not sent: the host's window says why, the room keeps its rules and the next change goes through (GAME_PROTOCOL 37, owner 2027-01-01 23:15)", async ({ browser }) => {
  // 画面から送った set_rules を数える（送らないことを見る）
  let sent = 0;
  const a = await host(browser, "主", {
    before: async (p) => {
      await p.routeWebSocket(/\/ws$/, (ws) => {
        const server = ws.connectToServer();
        ws.onMessage((m) => {
          if ((JSON.parse(String(m)) as { type: string }).type === "set_rules") sent++;
          server.send(m);
        });
        server.onMessage((m) => ws.send(m));
        ws.onClose(() => {});
        server.onClose(() => {});
      });
    },
  });
  const b = await guest(browser, a.url, "友", { sit: false });
  await a.page.locator("#lobbyRules").selectOption("tenhou-yonma");
  for (const s of [a, b]) await expect(s.page.locator("#lobbyForm")).toContainText("天鳳四麻");
  await a.page.locator("#lobbyDetail").click();
  await a.page.locator("#tilesGroup .fold").click();
  await a.page.locator("#tilesUse").click();
  await expect(a.page.locator("#rulesNoticeList li")).toHaveCount(3);
  await a.page.keyboard.press("Escape");
  for (const s of [a, b]) await expect(s.page.locator("#lobbyForm")).toContainText("詳細設定で 4 個の項目を変えています");
  await b.page.locator("#lobbyDetail").click();
  await b.page.locator("#tilesGroup .fold").click();
  // 今の牌の 34 種類と赤 5 の 3 行
  await expect(b.page.locator("#tilesGroup .tileRow")).toHaveCount(37);
  // 正しい牌の設定・CSV（番号・値・重なりを読む時に確かめる）では 64 KB に届かないので、テストの口から 64 KB を越える値を入れる。
  // 窓の欄を変えたのと同じ道（editRule）で、エンジンに聞く前に大きさで断り、送らない
  const before = sent;
  const rows = Array.from({ length: 1000 }, () => ({ tile: "1m", color: "plain", count: 1, effects: [[1, 13], [2, 100], [3, 13]] }));
  await a.page.evaluate((r) => window.__game.editRule("tiles.set", r), rows);
  await expect(a.page.locator("#rulesEditNote")).toContainText("変えられませんでした：部屋に送るルールが大きすぎます（");
  await expect(a.page.locator("#rulesEditNote")).toContainText("上限は 65536 バイト）");
  expect(sent).toBe(before);
  for (const s of [a, b]) await expect(s.page.locator("#tilesGroup .tileRow")).toHaveCount(37);
  // 接続は続いていて、次の変更は通る
  await tileRowOf(a.page, "1m", "plain").locator("input.tileCount").fill("3");
  await tileRowOf(a.page, "1m", "plain").locator("input.tileCount").press("Tab");
  for (const s of [a, b]) await expect(tileRowOf(s.page, "1m", "plain").locator("input.tileCount")).toHaveValue("3");
  expect(sent).toBe(before + 1);
  expect([...a.errors, ...b.errors]).toEqual([]);
  await Promise.all([a, b].map((s) => s.ctx.close()));
});

/**
 * 新しいアリス（3 つとも tulip）・祝儀ありの天鳳三麻の半荘で、どの座り方（人 2 人の 3 通り）でも、下の打ち方（人は和了できれば和了、ほかはツモ切り・見送り。
 * AI の席は RuleBot）でヒットのある和了が出る種。種を決めないと、ヒットのない半荘になることがある（2027-01-02、手元の 2 回目で 0 ヒット）
 */
function aliceSeed(edits: Record<string, unknown>): string {
  initSync({ module: readFileSync(createRequire(import.meta.url).resolve("@mj/engine/wasm-file")) });
  const hits = (seed: string, people: number[]) => {
    const s = new TableSession(JSON.stringify({ rules: { base: "tenhou-sanma", edits }, seed, salt: "0".repeat(32), game_id: "find", players: ["a", "b", "c"], engine_git: "test", length: "hanchan", time: null }), new Uint8Array(people));
    while (!s.is_over()) {
      const humans = JSON.parse(s.humans()) as [number, string[]][];
      const bots = (JSON.parse(s.opponents()) as [number, string[]][]).map(([x]): [number, string] => [x, s.rulebot(x)]);
      s.act(JSON.stringify([...humans.map(([x, c]): [number, string] => [x, c.find((a) => /^(tsumo|ron|hora)/.test(a)) ?? c.find((a) => a.startsWith("dahai:") && a.endsWith(":tsumogiri")) ?? c.find((a) => a === "pass") ?? c[0]!]), ...bots]));
    }
    const n = s
      .finished_log()
      .split("\n")
      .filter((l) => l.trim())
      .map((l) => JSON.parse(l) as { type: string; alice_hits?: number })
      .filter((l) => l.type === "hora")
      .reduce((a, l) => a + (l.alice_hits ?? 0), 0);
    s.free();
    return n;
  };
  for (let n = 1; n < 200; n++) if ([[1, 2], [0, 2], [0, 1]].every((p) => hits(`0x${n.toString(16)}`, p) > 0)) return `0x${n.toString(16)}`;
  throw new Error("no such game");
}

test("the new alice in a friend room: the host picks it in the room's detailed settings, both see it, and a win with hits shows アリス in the chips (Q-対戦-16 の答えの 3)", async ({ browser }) => {
  test.setTimeout(hang(900_000));
  // 結果の窓を出すサーバー（OK を画面が自分で押すまで 1 秒。待ちなしのサーバーは窓を出さない）。山はヒットのある和了が出る種
  const at = await serve({ MJ_GS_TEST_WIN: "1000", MJ_GS_TEST_SEED: aliceSeed({ "table.length": "hanchan", "alice.on_riichi": "tulip", "alice.on_closed": "tulip", "alice.on_open": "tulip", "chips.enabled": true }) });
  const a = await host(browser, "主", { at, length: "hanchan" });
  const b = await guest(browser, a.url, "友");
  await a.page.locator("#lobbyDetail").click();
  const rowA = (key: string) => a.page.locator(`#rulesGroups .row[data-key="${key}"]`);
  for (const k of ["alice.on_riichi", "alice.on_closed", "alice.on_open"]) {
    await rowA(k).locator("select").selectOption("tulip");
    await expect(rowA(k).locator("select")).toHaveValue("tulip");
  }
  await rowA("chips.enabled").locator("button").click();
  await expect(rowA("chips.enabled").locator("button")).toHaveAttribute("aria-checked", "true");
  await a.page.keyboard.press("Escape");
  for (const s of [a, b]) await expect(s.page.locator("#lobbyForm")).toContainText("詳細設定で 4 個の項目を変えています");
  await begin(a, b);
  await Promise.all([a, b].map(started));
  // 結果の窓はサーバーが閉じる（打つ合間の見回しでは見逃す）ので、祝儀の欄に「アリス」が描かれたかを、画面の変わり目ごとに見ておく
  for (const s of [a, b])
    await s.page.evaluate(() => {
      const w = window as unknown as { aliceSeen?: boolean };
      new MutationObserver(() => {
        if ([...document.querySelectorAll("#table .result-chips")].some((e) => e.textContent?.includes("アリス"))) w.aliceSeen = true;
      }).observe(document.body, { childList: true, subtree: true, characterData: true });
    });
  // 最後まで打つ（和了できれば和了、ほかはツモ切り・見送り）
  const play = async (s: Screen) => {
    for (;;) {
      const h = await s.page.waitForFunction(
        () => {
          const g = window.__game;
          if (!document.getElementById("crash")!.hidden) return "crash";
          if (g.over()) return "over";
          return g.choices() ? "play" : null;
        },
        null,
        { timeout: hang(60_000), polling: 50 },
      );
      const what = await h.jsonValue();
      if (what === "over") return;
      if (what === "crash") throw new Error(await s.page.locator("#crash").innerText());
      await s.page.evaluate(() => {
        const g = window.__game;
        const c = g.choices();
        if (c) g.act(c.find((x) => /^(tsumo|ron|hora)/.test(x)) ?? c.find((x) => x.startsWith("dahai:") && x.endsWith(":tsumogiri")) ?? c.find((x) => x === "pass") ?? c[0]!);
      });
    }
  };
  await Promise.all([play(a), play(b)]);
  // 部屋のルールは、画面の config に届いた形で見る（start_game の行は update に載らない）
  expect(await a.page.evaluate(() => window.__game.config()!.rules)).toEqual({ base: "tenhou-sanma", edits: expect.objectContaining({ "alice.on_riichi": "tulip", "alice.on_closed": "tulip", "alice.on_open": "tulip", "chips.enabled": true }) });
  const hits = lines(a).filter((l) => l.type === "hora").reduce((n, l) => n + ((l.alice_hits as number | undefined) ?? 0), 0);
  expect(hits).toBeGreaterThan(0);
  const seen = await Promise.all([a, b].map((s) => s.page.evaluate(() => (window as unknown as { aliceSeen?: boolean }).aliceSeen === true)));
  expect(seen.some(Boolean)).toBe(true);
  expect([...a.errors, ...b.errors]).toEqual([]);
  await Promise.all([a, b].map((s) => s.ctx.close()));
});

/** 天鳳四麻 ＋ 北抜き ＋ 牌の設定（北の黒 2・金 2、どちらも効果 4〔和了に使える抜き牌〕、赤 5 なし）の詳細設定（game-pick.spec の T4e と同じ卓） */
function yonmaNukiEdits(): Record<string, unknown> {
  const kinds = [..."mps"].flatMap((x) => [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `${n}${x}`)).concat(["E", "S", "W", "N", "P", "F", "C"]);
  const set = kinds.map((t) => ({ tile: t, color: "plain", count: t === "N" ? 2 : 4, effects: t === "N" ? [[4, 1]] : ([] as number[][]) }));
  set.splice(kinds.indexOf("N") + 1, 0, { tile: "N", color: "gold", count: 2, effects: [[4, 1]] });
  return { "kita.mode": "nukidora", "tiles.red_fives.m": 0, "tiles.red_fives.p": 0, "tiles.red_fives.s": 0, "tiles.set": set };
}

/** 人の打ち方（抜ければ金の北から抜く、和了できれば和了、ほかはツモ切り・見送り）。種を探す時と画面で同じもの */
const nukiFirst = (c: string[]): string => c.find((a) => a.startsWith("kita:Ng")) ?? c.find((a) => a.startsWith("kita")) ?? c.find((a) => /^(tsumo|ron|hora)/.test(a)) ?? c.find((a) => a.startsWith("dahai:") && a.endsWith(":tsumogiri")) ?? c.find((a) => a === "pass") ?? c[0]!;

/** yonmaNukiEdits の半荘（友人戦の天鳳四麻は半荘だけ）で、人 2 人のどの座り方（6 通り）でも、人が金の北を抜く種（AI の席は RuleBot） */
function yonmaNukiSeed(edits: Record<string, unknown>): string {
  initSync({ module: readFileSync(createRequire(import.meta.url).resolve("@mj/engine/wasm-file")) });
  const pulled = (seed: string, people: number[]) => {
    const s = new TableSession(JSON.stringify({ rules: { base: "tenhou-yonma", edits: { ...edits, "table.length": "hanchan" } }, seed, salt: "0".repeat(32), game_id: "find", players: ["a", "b", "c", "d"], engine_git: "test", length: "hanchan", time: null }), new Uint8Array(people));
    while (!s.is_over()) {
      const humans = JSON.parse(s.humans()) as [number, string[]][];
      const bots = (JSON.parse(s.opponents()) as [number, string[]][]).map(([x]): [number, string] => [x, s.rulebot(x)]);
      s.act(JSON.stringify([...humans.map(([x, c]): [number, string] => [x, nukiFirst(c)]), ...bots]));
    }
    const ok = s
      .finished_log()
      .split("\n")
      .filter((l) => l.trim())
      .some((l) => {
        const e = JSON.parse(l) as { type: string; actor?: number; pai?: string };
        return e.type === "kita" && e.pai === "Ng" && people.includes(e.actor!);
      });
    s.free();
    return ok;
  };
  const sets = [[0, 1], [0, 2], [0, 3], [1, 2], [1, 3], [2, 3]];
  for (let n = 1; n < 300; n++) if (sets.every((p) => pulled(`0x${n.toString(16)}`, p))) return `0x${n.toString(16)}`;
  throw new Error("no such game");
}

test("a friend room of tenhou-yonma with a tile set and a gold north (C2 (i)): 2 people and 2 RuleBots play a hanchan to the end, a person pulls the gold north, and no screen paints an own tile without its picture", async ({ browser }) => {
  test.setTimeout(hang(1_200_000));
  const edits = yonmaNukiEdits();
  const at = await serve({ MJ_GS_TEST_WIN: "1000", MJ_GS_TEST_SEED: yonmaNukiSeed(edits) });
  // 自分の手牌（.slot）の牌に絵の名前のない時が 1 度でもあれば数える（C5：色の牌の絵の用意の前に描いていた）
  const watch = async (p: Page): Promise<void> => {
    await p.addInitScript(() => {
      const w = window as unknown as { faceless: string[] };
      w.faceless = [];
      new MutationObserver(() => {
        for (const t of document.querySelectorAll<HTMLElement>("#table .slot .tile")) if (!t.dataset.face) w.faceless.push(t.closest<HTMLElement>(".slot")?.dataset.action ?? t.className);
      }).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-face", "class"] });
    });
  };
  const a = await host(browser, "主", { at, before: watch });
  const b = await openPage(browser, a.url.replace("#", "&anim=0#"), watch).then(async (s) => {
    await expect(s.page.locator("#online")).toBeVisible();
    await s.page.locator("#onName").fill("友");
    await s.page.locator("#onJoin").click();
    await expect(s.page.locator("#lobby")).toBeVisible();
    await sit(s);
    return s;
  });
  await a.page.locator("#lobbyRules").selectOption("tenhou-yonma");
  for (const s of [a, b]) await expect(s.page.locator("#lobbySeats li")).toHaveCount(4);
  // 友人戦の天鳳四麻は半荘だけ（対局の形の欄は選べない）
  for (const s of [a, b]) await expect(s.page.locator("#lobbyForm")).toContainText("天鳳四麻・半荘");
  // 詳細設定の窓を開き、欄を変えたのと同じ道（editRule）で、1 つずつ部屋に送る（友人戦の editRule は窓を開いている時に部屋へ送る）
  await a.page.locator("#lobbyDetail").click();
  for (const [k, v] of Object.entries(edits)) {
    await a.page.evaluate(([k, v]) => window.__game.editRule(k as string, v), [k, v] as [string, unknown]);
    await expect(a.page.locator("#rulesEditNote")).not.toContainText("変えられませんでした");
  }
  // editRule は窓の外から呼ぶので、窓に焦点がなく Escape が届かない。閉じるボタンで閉じる
  await a.page.locator("#rulesClose").click();
  await expect(a.page.locator("#rulesEdit")).toBeHidden();
  for (const s of [a, b]) await expect(s.page.locator("#lobbyForm")).toContainText(/詳細設定で \d+ 個の項目を変えています/);
  for (const seat of [2, 3]) if ((await seatRow(a, seat).getAttribute("data-kind")) !== "ai") await putAi(a, seat);
  await begin(a, b);
  await Promise.all([a, b].map(started));
  const play = async (s: Screen) => {
    for (;;) {
      const h = await s.page.waitForFunction(
        () => {
          const g = window.__game;
          if (!document.getElementById("crash")!.hidden) return "crash";
          if (g.over()) return "over";
          return g.choices() ? "play" : null;
        },
        null,
        { timeout: hang(60_000) },
      );
      const what = await h.jsonValue();
      if (what === "over") return;
      if (what === "crash") throw new Error(await s.page.locator("#crash").innerText());
      const c = await s.page.evaluate(() => window.__game.choices());
      if (c) await s.page.evaluate((a) => window.__game.act(a), nukiFirst(c));
    }
  };
  await Promise.all([play(a), play(b)]);
  expect(await a.page.evaluate(() => window.__game.config()!.rules)).toEqual({ base: "tenhou-yonma", edits: expect.objectContaining({ "kita.mode": "nukidora", "tiles.set": edits["tiles.set"] }) });
  // 2 つの画面に同じ行が届き、人のどちらかが金の北を抜いた
  expect(lines(a).length).toBe(lines(b).length);
  const seats = await Promise.all([a, b].map((s) => s.page.evaluate(() => window.__game.config()!.human_seat)));
  expect(lines(a).filter((e) => e.type === "kita" && e.pai === "Ng" && seats.includes(e.actor as number)).length).toBeGreaterThan(0);
  expect(lines(a).some((e) => e.type === "game_end")).toBe(true);
  for (const s of [a, b]) expect(await s.page.evaluate(() => (window as unknown as { faceless: string[] }).faceless)).toEqual([]);
  expect([...a.errors, ...b.errors]).toEqual([]);
  await Promise.all([a, b].map((s) => s.ctx.close()));
});

/** 天鳳三麻で「牌の設定を使う」を押し、2m〜8m の黒を 0 枚から 4 枚ずつにした edits（画面と同じ道：mj-wasm の tiles_edit。C3） */
function sanmaManzuEdits(): Record<string, unknown> {
  initSync({ module: readFileSync(createRequire(import.meta.url).resolve("@mj/engine/wasm-file")) });
  let edits: Record<string, unknown> = { "table.length": "hanchan" };
  const step = (op: Record<string, unknown>) => {
    const r = JSON.parse(tiles_edit("tenhou-sanma", JSON.stringify(edits), JSON.stringify(op))) as { ok: boolean; edits?: Record<string, unknown>; refused?: unknown };
    if (!r.ok) throw new Error(`refused: ${JSON.stringify(op)} ${JSON.stringify(r.refused)}`);
    edits = r.edits!;
  };
  step({ op: "use" });
  for (let n = 2; n <= 8; n++) step({ op: "count", tile: `${n}m`, color: "plain", count: 4 });
  return edits;
}

const middleManzu = /^[2-8]m/;

/** sanmaManzuEdits の半荘で、人 2 人のどの座り方（3 通り）でも、人が 2m〜8m を切る種（AI の席は RuleBot、人はツモ切り・和了） */
function sanmaManzuSeed(edits: Record<string, unknown>): string {
  const cut = (seed: string, people: number[]) => {
    const s = new TableSession(JSON.stringify({ rules: { base: "tenhou-sanma", edits }, seed, salt: "0".repeat(32), game_id: "find", players: ["a", "b", "c"], engine_git: "test", length: "hanchan", time: null }), new Uint8Array(people));
    while (!s.is_over()) {
      const humans = JSON.parse(s.humans()) as [number, string[]][];
      const bots = (JSON.parse(s.opponents()) as [number, string[]][]).map(([x]): [number, string] => [x, s.rulebot(x)]);
      s.act(JSON.stringify([...humans.map(([x, c]): [number, string] => [x, nukiFirst(c)]), ...bots]));
    }
    const ok = s
      .finished_log()
      .split("\n")
      .filter((l) => l.trim())
      .some((l) => {
        const e = JSON.parse(l) as { type: string; actor?: number; pai?: string };
        return e.type === "dahai" && middleManzu.test(e.pai ?? "") && people.includes(e.actor!);
      });
    s.free();
    return ok;
  };
  const sets = [[0, 1], [0, 2], [1, 2]];
  for (let n = 1; n < 300; n++) if (sets.every((p) => cut(`0x${n.toString(16)}`, p))) return `0x${n.toString(16)}`;
  throw new Error("no such game");
}

test("a friend room of tenhou-sanma with a tile set that adds 2m〜8m (C3, C2 (iii)): the host presses 牌の設定を使う and raises 2m〜8m from 0 to 4 in the window, 2 people and 1 RuleBot play a hanchan to the end, and a person cuts a middle manzu", async ({ browser }) => {
  test.setTimeout(hang(1_200_000));
  const edits = sanmaManzuEdits();
  const at = await serve({ MJ_GS_TEST_WIN: "1000", MJ_GS_TEST_SEED: sanmaManzuSeed(edits) });
  const a = await host(browser, "主", { at, rules: "tenhou-sanma", length: "hanchan" });
  const b = await guest(browser, a.url, "友");
  // 天鳳三麻の「牌の設定を使う」は通る（萬子の欄が固定でも。Q-フィーバー-27 の答え b）。赤 5 の 2 つを 0 にしたと知らせる
  await a.page.locator("#lobbyDetail").click();
  await a.page.locator("#tilesGroup .fold").click();
  await expect(a.page.locator("#tilesGroup .tilesTotal")).toHaveText("牌山の合計 108 枚");
  await a.page.locator("#tilesUse").click();
  await expect(a.page.locator("#rulesNoticeList li")).toHaveCount(2);
  await a.page.locator("#rulesNoticeOk").click();
  // 2m〜8m の黒の行は 0 枚で出ていて、窓の欄で 4 枚にできる（1 つ変えるたびにエンジンへ）
  for (let n = 2; n <= 8; n++) {
    const count = tileRowOf(a.page, `${n}m`, "plain").locator("input.tileCount");
    await expect(count).toHaveValue("0");
    await count.fill("4");
    await count.dispatchEvent("change");
    // 部屋の返事（合計の枚数は部屋のルールから描く）を待ってから次の行へ。待たずに次の欄に打つと、前の行の返事で窓が描き直され、
    // 打った欄が新しい 0 の欄に替わって change が何も送らない（CI 53291551095、1/2 20:33 JST の pc-2 で 5m が 0 のまま）
    await expect(a.page.locator("#tilesGroup .tilesTotal")).toHaveText(`牌山の合計 ${108 + 4 * (n - 1)} 枚`);
    await expect(tileRowOf(a.page, `${n}m`, "plain").locator("input.tileCount")).toHaveValue("4");
    await expect(a.page.locator("#rulesEditNote")).not.toContainText("変えられませんでした");
  }
  await a.page.locator("#rulesClose").click();
  await expect(a.page.locator("#rulesEdit")).toBeHidden();
  // 見る人の窓にも同じ行（5m の黒 4 枚）が出る
  await b.page.locator("#lobbyDetail").click();
  await b.page.locator("#tilesGroup .fold").click();
  await expect(tileRowOf(b.page, "5m", "plain").locator("input.tileCount")).toHaveValue("4");
  await expect(b.page.locator("#tilesGroup .tilesTotal")).toHaveText("牌山の合計 136 枚");
  await b.page.locator("#rulesClose").click();
  await begin(a, b);
  await Promise.all([a, b].map(started));
  // 画面で作ったルールが、種を探した edits を全部含む（同じ山になる。ほかは部屋の持ち時間の time.* だけで、山に効かない）
  expect(await a.page.evaluate(() => window.__game.config()!.rules)).toEqual({ base: "tenhou-sanma", edits: expect.objectContaining(edits) });
  const play = async (s: Screen) => {
    for (;;) {
      const h = await s.page.waitForFunction(
        () => {
          const g = window.__game;
          if (!document.getElementById("crash")!.hidden) return "crash";
          if (g.over()) return "over";
          return g.choices() ? "play" : null;
        },
        null,
        { timeout: hang(60_000) },
      );
      const what = await h.jsonValue();
      if (what === "over") return;
      if (what === "crash") throw new Error(await s.page.locator("#crash").innerText());
      const c = await s.page.evaluate(() => window.__game.choices());
      if (c) await s.page.evaluate((a) => window.__game.act(a), nukiFirst(c));
    }
  };
  await Promise.all([play(a), play(b)]);
  expect(lines(a).length).toBe(lines(b).length);
  const seats = await Promise.all([a, b].map((s) => s.page.evaluate(() => window.__game.config()!.human_seat)));
  expect(lines(a).filter((e) => e.type === "dahai" && middleManzu.test(String(e.pai)) && seats.includes(e.actor as number)).length).toBeGreaterThan(0);
  expect(lines(a).some((e) => e.type === "game_end")).toBe(true);
  expect([...a.errors, ...b.errors]).toEqual([]);
  await Promise.all([a, b].map((s) => s.ctx.close()));
});

// ---- 家の LAN の確かめ（GAME_LAN_TRIAL §8）のうち、2 つのブラウザの場面で自動にできる所（§8.1 の表。オーナー 2026-12-31 の列の後ろの (1)） ----

/** タイトルの「友人と打つ」から部屋に戻る（同じブラウザの、新しいタブか、やめた後のタイトル）：招待の URL のままなら窓の「入る」、そうでなければ「入った部屋」の一覧から（comeBack と同じ分け方） */
async function fromRooms(s: Screen): Promise<void> {
  await s.page.evaluate(() => window.__game.ready);
  await s.page.locator("#titleOnline").click();
  if (new URL(s.page.url()).hash) await s.page.locator("#onJoin").click({ timeout: hang(5_000) });
  else await s.page.locator("#onRooms button").first().click({ timeout: hang(5_000) });
}

test("LAN G3: the host takes a person off a seat: the seat is open on both screens, the person stays in the room and can sit again", async ({ browser }) => {
  const a = await host(browser, "主");
  const b = await guest(browser, a.url, "友");
  const seat = await b.page.locator("#lobbySeats li", { hasText: "（あなた）" }).getAttribute("data-seat");
  await seatRow(a, Number(seat)).locator("button.kick").click();
  for (const s of [a, b]) await expect(seatRow(s, Number(seat))).toHaveAttribute("data-kind", "open");
  await expect(b.page.locator("#lobbySeats li", { hasText: "（あなた）" })).toHaveCount(0);
  await expect(a.page.locator("#lobbyMembers li", { hasText: "友" })).toHaveCount(1);
  await expect(b.page.locator("#lobbyNote")).toHaveText("打つなら、空いた席の「座る」を押してください");
  await expect(a.page.locator("#lobbyStart")).toBeDisabled();
  await sit(b);
  await expect(a.page.locator("#lobbyStart")).toBeEnabled();
  expect([...a.errors, ...b.errors]).toEqual([]);
  await Promise.all([a, b].map((s) => s.ctx.close()));
});

test("LAN H3: one person does not press もう 1 ゲーム！: after the 10 seconds the other is told そろいませんでした and cannot press", async ({ browser }) => {
  test.setTimeout(hang(120_000));
  const a = await host(browser, "主", { at: await serve({ MJ_GS_TEST_SEED: calmSeed("single") }) });
  const b = await guest(browser, a.url, "友");
  await begin(a, b);
  await Promise.all([started(a), started(b)]);
  await Promise.all([playOn(a), playOn(b)]);
  await a.page.locator("#onAgain").click();
  await expect(a.page.locator("#table [data-part=result-note]")).toHaveText("ほかの人を待っています");
  // 数えはサーバーの 10 秒。待つのは届いた知らせ（again_off）と、その後の画面
  await expect.poll(() => parse(a).some((m) => m.type === "again_off"), { timeout: hang(30_000) }).toBe(true);
  await expect(a.page.locator("#table [data-part=result-note]")).toHaveText("そろいませんでした");
  await expect(a.page.locator("#onAgain")).toBeDisabled();
  await expect(b.page.locator("#onAgain")).toBeDisabled();
  await expect(a.page.locator("#toLobby")).toBeEnabled();
  expect(parse(a).filter((m) => m.type === "started")).toHaveLength(1);
  await Promise.all([a, b].map((s) => s.ctx.close()));
});

test("LAN G5: a person closes the tab without OK in ③-1: the game starts with RuleBot in that seat, and a new tab of the same browser comes back to it", async ({ browser }) => {
  test.setTimeout(hang(120_000));
  // 持ち時間は 1 手 2 秒 ＋ 予備 3 秒：窓の間に切れた席は「切れた席」として配牌から始まり（hub.ts の startOk）、代わりの印が付くのは
  // その席の最初の判断の持ち時間が過ぎて（match.ts の cancelHuman）、その席のツモか局の終わりが届いた時（替わったことを遅らせて知らせる）。
  // 既定の 3 ＋ 20 秒では CI で 30 秒を越えた（CI 52855380501）。A は始まったらすぐ打つ（A の時間切れで A が替わらないように）
  const a = await host(browser, "主", { length: "hanchan", time: "2,3", at: await serve({ MJ_GS_TEST_SEED: calmSeed() }) });
  const b = await guest(browser, a.url, "友");
  await a.page.locator("#lobbyStart").click();
  await a.page.locator("#startOk").click();
  await b.page.close();
  // OK のない席は 15 秒で代わりが打って始まる（サーバー）。待つのは A に届いた、始まった後の部屋の様子
  await started(a);
  const go = playOn(a).catch(() => 0);
  const other = () => playingSeats(a).at(-1)?.find((x) => x.seat !== mine(a).seat && (x as { kind?: string }).kind !== "ai");
  await expect.poll(() => other()?.standin, { timeout: hang(60_000) }).toBe(true);
  // 同じブラウザの新しいタブ：「入った部屋」から同じ席へ。次の判断から本人が打つ
  const page = await b.ctx.newPage();
  const frames: string[] = [];
  page.on("websocket", (ws) => ws.on("framereceived", (f) => void frames.push(String(f.payload))));
  await page.goto(`/game.html?port=${new URL(a.page.url()).searchParams.get("port")}&anim=0`);
  const b2: Screen = { ctx: b.ctx, page, frames, errors: [] };
  page.on("pageerror", (e) => b2.errors.push(String(e)));
  await fromRooms(b2);
  await expect.poll(() => parse(b2).filter((m) => m.type === "resumed").length, { timeout: hang(30_000) }).toBe(1);
  await expect.poll(() => other()?.standin, { timeout: hang(60_000) }).toBe(false);
  expect([...a.errors, ...b2.errors]).toEqual([]);
  await Promise.all([a, b].map((s) => s.ctx.close()));
  await go;
});

test("LAN B6: a person presses 退出 and comes back from 友人と打つ (入る on the invite URL): RuleBot plays at once, and the person plays again from the next decision", async ({ browser }) => {
  test.setTimeout(hang(120_000));
  const a = await host(browser, "主", { length: "hanchan", time: "600,3600", at: await serve({ MJ_GS_TEST_SEED: calmSeed() }) });
  const b = await guest(browser, a.url, "友");
  await begin(a, b);
  await Promise.all([started(a), started(b)]);
  const bSeat = mine(b).seat;
  const bNow = () => playingSeats(a).at(-1)?.find((x) => x.seat === bSeat)?.standin;
  await b.page.locator("#exit").click();
  await b.page.locator("#leaveOk").click();
  await expect(b.page.locator("#title")).toBeVisible();
  // 持ち時間は 600 秒：待たずに代わったことが、その確かめ
  await expect.poll(bNow, { timeout: hang(30_000) }).toBe(true);
  const go = playOn(a).catch(() => 0);
  await fromRooms(b);
  await expect.poll(() => parse(b).filter((m) => m.type === "resumed").length, { timeout: hang(30_000) }).toBe(1);
  await expect.poll(bNow, { timeout: hang(60_000) }).toBe(false);
  expect([...a.errors, ...b.errors]).toEqual([]);
  await Promise.all([a, b].map((s) => s.ctx.close()));
  await go;
});

test("LAN B2: back from another app (the page becomes visible): the screen checks the line at once", async ({ browser }) => {
  const a = await host(browser, "主");
  // B の画面が送る確かめ（hello）を数える
  let asks = 0;
  const b = await openPage(browser, a.url.replace("#", "&anim=0#"), async (p) => {
    p.on("websocket", (ws) => ws.on("framesent", (f) => void ((JSON.parse(String(f.payload)) as { type: string }).type === "hello" && asks++)));
  });
  await b.page.locator("#onName").fill("友");
  await b.page.locator("#onJoin").click();
  await expect(b.page.locator("#lobby")).toBeVisible();
  const before = asks;
  // 見えない間の知らせでは確かめない（ほかのアプリにいる間）
  await b.page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await b.page.waitForTimeout(300);
  expect(asks).toBe(before);
  // 戻った：すぐ 1 回
  await b.page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect.poll(() => asks).toBe(before + 1);
  expect([...a.errors, ...b.errors]).toEqual([]);
  await Promise.all([a, b].map((s) => s.ctx.close()));
});

test("LAN A3: a phone turned from upright to sideways in the middle of a game: the line stays, the table is drawn again in the new size, and play goes on", async ({ browser }) => {
  test.setTimeout(hang(120_000));
  const a = await host(browser, "主", { length: "hanchan", at: await serve({ MJ_GS_TEST_SEED: calmSeed() }) });
  const b = await guest(browser, a.url, "友");
  await begin(a, b);
  await Promise.all([started(a), started(b)]);
  await b.page.setViewportSize({ width: 390, height: 844 });
  await b.page.waitForTimeout(500);
  await b.page.setViewportSize({ width: 844, height: 390 });
  const box = await b.page.locator("#table").boundingBox();
  expect(box!.width).toBeLessThanOrEqual(844);
  expect(box!.height).toBeLessThanOrEqual(390 + 1);
  await expect(b.page.locator("#relink")).toBeHidden();
  // 回した後も、両方が打てる：B の画面に届いた牌譜の行が 20 行より多く増える
  const before = lines(b).length;
  const go = Promise.all([playOn(a), playOn(b)]).catch(() => 0);
  await expect.poll(() => lines(b).length - before, { timeout: hang(60_000) }).toBeGreaterThan(20);
  expect(parse(b).filter((m) => m.type === "resumed")).toHaveLength(0);
  expect([...a.errors, ...b.errors]).toEqual([]);
  await Promise.all([a, b].map((s) => s.ctx.close()));
  await go;
});
