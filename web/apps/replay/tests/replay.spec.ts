// 牌譜再生画面のテスト（PC の横画面・スマホの縦画面の2つの project で回す。playwright.config.ts）：
// 1. サンプル・ボット対局・mj-py の自己対戦・学習の自己対戦・四麻の牌譜を最後まで1手ずつ再生し、各時点で
//    例外が出ない、各席の「手牌（ツモ牌を含む） ＋ 3 × 副露」が 13 か 14、牌が画面の枠からはみ出さない、
//    手牌の下の帯の区画と手牌の各牌の左右がそろう、を確かめる
// 2. 帯の区画と牌の対応（全席を視点にして、ツモ牌・副露・抜いた北・手牌の枚数が変わる場面を含む）
// 3. AI の判断の表示（区画ごとの確率・区画外の一覧・選んだ行動と最大確率の違い・選び方）
// 4. アニメーション（入れると動く、切ると何も動かない）
// 5. 決まった時点の画面のスナップショット（アニメーションを切って撮る。ubuntu の CI でだけ比べる）。
//    スナップショットは CI の「web-snapshots」ワークフロー（--update-snapshots）で撮り、成果物を取り込んでコミットする。
//    まだコミットされていないスナップショットの比較は飛ばす（UPDATE_SNAPSHOTS=1 のときは撮る）
// 6. アニメーションの性能（PERF=1 のときだけ。docs/spec/REPLAY_UI.md §10）
// 7. 予測の確認（REPLAY_UI §12）：予測の付いた注釈でだけボタンが出る、本当の値がエンジンから来る、外れを順に見る、局面を写す
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { type Page, expect, test } from "@playwright/test";
import { SHOUT_PHASE_MS } from "../../../packages/table-model/src/shout-phase";

const LOGS: [string, string | null][] = [
  ["fixtures/sample.mjlog.jsonl", "fixtures/sample.annot.jsonl"],
  ["fixtures/sample.public.mjlog.jsonl", null],
  ["fixtures/rulebot.mjlog.jsonl", "fixtures/rulebot.annot.jsonl"],
  ["fixtures/rulebot.public.mjlog.jsonl", null],
  ["fixtures/rulebot-v04.mjlog.jsonl", null],
  ["fixtures/mjpy-selfplay.mjlog.jsonl", null],
  ["fixtures/rl-u157.mjlog.jsonl", "fixtures/rl-u157.annot.jsonl"],
  ["fixtures/rl-s2b-predict.mjlog.jsonl", "fixtures/rl-s2b-predict.annot.jsonl"],
  ["fixtures/rl-s2b-reachpon.mjlog.jsonl", "fixtures/rl-s2b-reachpon.annot.jsonl"],
  ["fixtures/yonma.mjlog.jsonl", null],
  ["fixtures/kiriage-mangan.mjlog.jsonl", null],
  // 北抜き・暗槓・加槓の色の試験用（REPLAY_UI §5.4）：手の 4 枚の暗槓・ツモった赤 5 の暗槓・立直中の暗槓・赤 5 の加槓・立直中の北抜き
  ["fixtures/rl-ankan-hand.mjlog.jsonl", null],
  ["fixtures/rl-ankan-red.mjlog.jsonl", null],
  ["fixtures/rl-ankan-riichi.mjlog.jsonl", null],
  ["fixtures/rl-kakan-red.mjlog.jsonl", null],
  ["fixtures/rl-kita-riichi.mjlog.jsonl", null],
  ["fixtures/rl-ankan-normal5.mjlog.jsonl", null],
  ["fixtures/v06-selfplay.mjlog.jsonl", null],
  ["fixtures/v06-selfplay.public.mjlog.jsonl", null],
  ["fixtures/v05-selfplay.mjlog.jsonl", null],
];

async function open(page: Page, query: string): Promise<string[]> {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  await page.goto(`/?${query}`);
  await page.evaluate(() => window.__replay.ready);
  await expect(page.locator("#error")).toHaveText("");
  return errors;
}

/** 画面の中で確かめる（page.evaluate に渡す。牌の枚数・はみ出し・帯の区画） */
function installChecks(page: Page): Promise<void> {
  return page.evaluate(() => {
    (window as unknown as { __check: () => string[] }).__check = () => {
      const bad: string[] = [];
      const pos = JSON.stringify(window.__replay.position());
      const stage = document.querySelector<HTMLElement>(".stage");
      if (!stage) return [`${pos}: no stage`];
      const sr = stage.getBoundingClientRect();
      const vw = document.documentElement.clientWidth;
      if (sr.right > vw + 1) bad.push(`${pos}: stage wider than the viewport (${sr.right} > ${vw})`);
      // 牌の枚数
      for (const seat of document.querySelectorAll<HTMLElement>(".seat[data-seat]")) {
        const hand = seat.querySelectorAll("[data-part=hand] .tile").length;
        const melds = seat.querySelectorAll("[data-part=melds] .meld").length;
        const n = hand + 3 * melds;
        if (n !== 13 && n !== 14) bad.push(`${pos} seat ${seat.dataset.seat}: ${n} tiles`);
      }
      // はみ出し（結果の窓と、横に送れる一覧の中は除く）
      for (const t of stage.querySelectorAll<HTMLElement>(".tile")) {
        if (t.closest(".result, .ai-list")) continue;
        const r = t.getBoundingClientRect();
        if (r.left < sr.left - 1 || r.right > sr.right + 1 || r.top < sr.top - 1 || r.bottom > sr.bottom + 1) {
          bad.push(`${pos}: tile ${t.dataset.key ?? t.dataset.tile} outside the stage`);
          break;
        }
      }
      // 帯の区画と、その真上の牌の左右がそろう
      const slots = [...stage.querySelectorAll<HTMLElement>(".self .slot")];
      const v = window.__replay.view();
      const seatNo = Number(stage.querySelector<HTMLElement>(".self")?.dataset.seat ?? 0);
      const sv = v?.seats[seatNo];
      if (sv && slots.length !== sv.hand.length + (sv.drawn === null ? 0 : 1)) bad.push(`${pos}: ${slots.length} slots`);
      slots.forEach((s, i) => {
        const tile = s.querySelector(".tile")!.getBoundingClientRect();
        const cell = s.querySelector(".band-cell")!.getBoundingClientRect();
        if (Number(s.dataset.slot) !== i) bad.push(`${pos}: slot ${i} numbered ${s.dataset.slot}`);
        if (Math.abs(tile.left - cell.left) > 0.5 || Math.abs(tile.right - cell.right) > 0.5 || cell.top < tile.bottom - 0.5) {
          bad.push(`${pos}: slot ${i} not under its tile`);
        }
      });
      return bad;
    };
  });
}

for (const [log, annot] of LOGS) {
  test(`plays ${log} to the end without layout breaks`, async ({ page }) => {
    const errors = await open(page, `log=${log}${annot ? `&annot=${annot}` : ""}&anim=0`);
    await installChecks(page);
    const r = await page.evaluate(async () => {
      const check = (window as unknown as { __check: () => string[] }).__check;
      const bad: string[] = [...check()];
      let steps = 0;
      while (await window.__replay.next()) {
        steps++;
        bad.push(...check());
        if (bad.length > 20) break;
      }
      return { steps, bad };
    });
    expect(r.bad).toEqual([]);
    expect(r.steps).toBeGreaterThan(10);
    expect(errors).toEqual([]);
  });
}

test("band slots line up with the hand for every seat (calls, kakan, kita, drawn tile)", async ({ page }) => {
  for (const [log, kyoku, seats] of [
    ["fixtures/yonma.mjlog.jsonl", 5, 4],
    ["fixtures/rulebot.mjlog.jsonl", 0, 3],
  ] as const) {
    for (let seat = 0; seat < seats; seat++) {
      await open(page, `log=${log}&anim=0&seat=${seat}&kyoku=${kyoku}&event=0`);
      await installChecks(page);
      const r = await page.evaluate(async (k) => {
        const check = (window as unknown as { __check: () => string[] }).__check;
        const bad: string[] = [];
        const sizes = new Set<number>();
        do {
          const p = window.__replay.position()!;
          if (p.kyoku !== k) break;
          bad.push(...check());
          sizes.add(document.querySelectorAll(".self .slot").length);
        } while (await window.__replay.next());
        return { bad, sizes: [...sizes] };
      }, kyoku);
      expect(r.bad).toEqual([]);
      // 手牌の枚数が変わる場面（副露で減る・ツモ牌で増える）を通っている
      expect(r.sizes.length).toBeGreaterThan(1);
    }
  }
});

test("AI annotations go under their tiles and into the list", async ({ page }) => {
  await open(page, "log=fixtures/rl-u157.mjlog.jsonl&annot=fixtures/rl-u157.annot.jsonl&kyoku=0&event=1&anim=0");
  // 席0 の第1打：12 択のうち、同じ牌の2枚目（3s・E）を除く区画に確率が出る
  const cells = page.locator(".self .band-cell[data-action]");
  expect(await cells.count()).toBeGreaterThan(8);
  await expect(page.locator(".self .band-chosen")).toHaveCount(1);
  await expect(page.locator(".self .band-chosen")).toHaveAttribute("data-action", "dahai:F");
  await expect(page.locator(".self .band-best")).toHaveAttribute("data-action", "dahai:9m");
  await expect(page.locator(".differs")).toBeVisible();
  await expect(page.locator(".mode")).toHaveText("抽選");
  await expect(page.locator(".value-num")).toHaveText("+0.381");
  // 区画の確率の行動と、真上の牌の行動が同じ
  const mismatched = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>(".self .band-cell[data-action]")]
      .filter((c) => c.closest<HTMLElement>(".slot")?.dataset.action !== c.dataset.action)
      .map((c) => c.dataset.action),
  );
  expect(mismatched).toEqual([]);
  // 鳴きの判断（区画に結び付かない）：一覧に出る
  await open(page, "log=fixtures/sample.mjlog.jsonl&annot=fixtures/sample.annot.jsonl&kyoku=0&event=8&anim=0");
  await expect(page.locator(".ai-list .chip")).toHaveCount(2);
  await expect(page.locator(".ai-list .chip-chosen")).toHaveAttribute("data-action", "pon:C,C");
  // 他の席の判断：視点を切り替えると、その席の帯に出る
  await open(page, "log=fixtures/rulebot.mjlog.jsonl&annot=fixtures/rulebot.annot.jsonl&kyoku=0&event=31&anim=0&seat=0");
  await page.locator(".other-seat[data-seat='1']").click();
  await expect(page.locator(".self")).toHaveAttribute("data-seat", "1");
  expect(await page.locator(".self .band-cell[data-action]").count()).toBeGreaterThan(5);
  // 表示を切る
  await open(page, "log=fixtures/rl-u157.mjlog.jsonl&annot=fixtures/rl-u157.annot.jsonl&kyoku=0&event=1&anim=0&ai=0");
  await expect(page.locator(".self .band-cell[data-action]")).toHaveCount(0);
});

test("animations run when enabled and nothing animates when disabled", async ({ page }) => {
  await open(page, "log=fixtures/sample.mjlog.jsonl&kyoku=0&event=7");
  // 次は席0 のポン（event 9 は pon。8 は dahai）
  const moved = await page.evaluate(async () => {
    const out: { anims: number; shout: boolean; type: string }[] = [];
    for (let i = 0; i < 3; i++) {
      await window.__replay.next();
      out.push({ anims: window.__replay.perf.lastAnims, shout: !!document.querySelector(".shout"), type: window.__replay.view()!.event_type });
    }
    return out;
  });
  expect(moved.some((m) => m.anims > 0)).toBe(true);
  expect(moved.some((m) => m.type === "pon" && m.shout)).toBe(true);
  await open(page, "log=fixtures/sample.mjlog.jsonl&kyoku=0&event=7&anim=0");
  const still = await page.evaluate(async () => {
    for (let i = 0; i < 3; i++) await window.__replay.next();
    return { anims: window.__replay.perf.lastAnims, running: document.getAnimations().length, shout: !!document.querySelector(".shout") };
  });
  expect(still).toEqual({ anims: 0, running: 0, shout: false });
});

test("after a hora, the shout shows and the result window waits for the shout phase (SHOUT_PHASE_MS)", async ({ page }) => {
  // 演出フェーズ（@mj/table-model の SHOUT_PHASE_MS、ロン・ツモは 1000 ms〔オーナー 2027-01-02 15:35〕。REPLAY_UI §5.2）：1 手進んで和了の行に来たら、発声を出し、
  // その長さだけ点数の窓を出さない。時計を止めて、窓の前と後を見る
  // install だけでは時計が本当の時間で進む（配信の同じテストが CI で落ちた。run 52936509484）。1 手進める前に止める
  await page.clock.install({ time: new Date("2026-12-31T00:00:00Z") });
  await open(page, "log=fixtures/sample.mjlog.jsonl&kyoku=0&event=20");
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 100));
  await page.keyboard.press("ArrowRight");
  await expect(page.locator("body")).toHaveAttribute("data-event", "21");
  const shout = page.locator(".shout");
  await expect(shout).toHaveCount(1);
  expect(await shout.getAttribute("class")).toMatch(/shout-(ron|tsumo)/);
  // 待つのは表の長さ（ロン・ツモは同じ長さ）。表の長さの 50 ms 前はまだ窓がなく、50 ms 後に出る
  const ms = SHOUT_PHASE_MS.ron!;
  expect(SHOUT_PHASE_MS.tsumo).toBe(ms);
  expect(ms).toBe(1000);
  await expect(page.locator("[data-part=result]")).toHaveCount(0);
  await page.clock.runFor(ms - 50);
  await expect(page.locator("[data-part=result]")).toHaveCount(0);
  await page.clock.runFor(100);
  await expect(page.locator("[data-part=result]")).toBeVisible();
  // 飛んで来た時（URL・戻る）は待たない
  await open(page, "log=fixtures/sample.mjlog.jsonl&kyoku=0&event=21");
  await expect(page.locator("[data-part=result]")).toBeVisible();
});

test("result window closes and autoplay holds then continues", async ({ page }) => {
  await open(page, "log=fixtures/sample.mjlog.jsonl&kyoku=0&event=21&anim=0");
  await expect(page.locator("[data-part=result]")).toBeVisible();
  await page.locator(".result-close").click();
  await expect(page.locator("[data-part=result]")).toHaveCount(0);
  // 自動再生（最速）：和了の窓で一度止まり、自動で閉じて対局の終わりまで進む
  await open(page, "log=fixtures/sample.mjlog.jsonl&kyoku=0&event=19&anim=0&speed=40");
  // 和了の窓は 1 秒で自動で閉じる（main.ts の schedule）。外から見に行くと、混んだ PC では窓が出て閉じた後になり見逃すので、
  // ページの中で出た・消えたを記録しておき、終わってから順番を確かめる
  await page.evaluate(() => {
    const log: string[] = [];
    (window as unknown as { __windows: string[] }).__windows = log;
    const look = () => {
      const now = document.querySelector("[data-part=game-end]") ? "game-end" : document.querySelector("[data-part=result]") ? "result" : "none";
      if (log.at(-1) !== now) log.push(now);
    };
    look();
    new MutationObserver(look).observe(document.body, { childList: true, subtree: true });
    window.__replay.play();
  });
  await expect(page.locator("[data-part=game-end]")).toBeVisible({ timeout: 30_000 });
  expect(await page.evaluate(() => (window as unknown as { __windows: string[] }).__windows)).toEqual(["none", "result", "game-end"]);
  await expect.poll(() => page.evaluate(() => window.__replay.playing())).toBe(false);
});

test("result window names the hand from hora.limit, and from han only in old logs", async ({ page }) => {
  // LOG_FORMAT v0.5（limit あり）：6翻 → 跳満（limit = haneman）、4翻20符 → 名前なし（limit = none）
  await open(page, "log=fixtures/rulebot.mjlog.jsonl&kyoku=0&event=82&anim=0");
  await expect(page.locator(".result-limit")).toHaveText("跳満");
  await expect(page.locator(".result-points")).toHaveText("12,000点");
  // 窓の中身が横にはみ出さない（スマホの縦画面を含む）
  const fits = await page.evaluate(() => {
    const r = document.querySelector<HTMLElement>("[data-part=result]")!;
    const box = r.getBoundingClientRect();
    return [...r.querySelectorAll(".tile")].every((t) => t.getBoundingClientRect().right <= box.right - 4);
  });
  expect(fits).toBe(true);
  await open(page, "log=fixtures/rulebot.mjlog.jsonl&kyoku=4&event=102&anim=0");
  await expect(page.locator("[data-part=result]")).toBeVisible();
  await expect(page.locator(".result-limit")).toHaveCount(0);
  // v0.4（limit なし）：翻数だけで決まるもの（5翻以上）だけ名前を出す
  await open(page, "log=fixtures/rulebot-v04.mjlog.jsonl&kyoku=3&event=94&anim=0");
  await expect(page.locator(".result-limit")).toHaveText("満貫");
  await open(page, "log=fixtures/rulebot-v04.mjlog.jsonl&kyoku=4&event=102&anim=0");
  await expect(page.locator("[data-part=result]")).toBeVisible();
  await expect(page.locator(".result-limit")).toHaveCount(0);
});

test("result window names a 4 han 30 fu kiriage mangan from hora.limit", async ({ page }) => {
  // mj-scenarios が書き出した局面（fixtures/scenarios/mangan-4han30fu-kiriage、rules.points.kiriage_mangan = true）：
  // 4翻30符（子 7700 → 切り上げて 8000）。親のロンなので 12,000点。翻数だけでは満貫と決まらない形（limit があるから出せる）
  await open(page, "log=fixtures/kiriage-mangan.mjlog.jsonl&kyoku=0&event=19&anim=0");
  await expect(page.locator(".result-limit")).toHaveText("満貫");
  await expect(page.locator(".result-points")).toHaveText("12,000点");
  await expect(page.locator(".result-sum")).toHaveText("4翻 30符");
});

test("tsumo result shows per-player payments with honba and kyotaku apart", async ({ page }) => {
  // 三麻（ツモ損）：親のツモ 12,000 → 6,000オール、供託 1,000
  await open(page, "log=fixtures/rulebot.mjlog.jsonl&kyoku=0&event=82&anim=0");
  const pay = page.locator("[data-part=payments]");
  await expect(pay.locator(".pay-text")).toHaveText("6,000オール");
  await expect(pay.locator(".pay-kyotaku")).toHaveText("供託 +1,000");
  await expect(pay.locator(".pay-honba")).toHaveCount(0);
  // 子のツモ・2本場：2,000・4,000、本場 +2,000、供託 +1,000
  await open(page, "log=fixtures/rulebot.mjlog.jsonl&kyoku=6&event=98&anim=0");
  await expect(pay.locator(".pay-text")).toHaveText("2,000・4,000");
  await expect(pay.locator(".pay-honba")).toHaveText("本場 +2,000");
  await expect(pay.locator(".pay-kyotaku")).toHaveText("供託 +1,000");
  // 四麻：親のツモ・1本場 → 3,900オール、本場 +300
  await open(page, "log=fixtures/yonma.mjlog.jsonl&kyoku=11&event=50&anim=0");
  await expect(pay.locator(".pay-text")).toHaveText("3,900オール");
  await expect(pay.locator(".pay-honba")).toHaveText("本場 +300");
  // ロンは書き方なし、本場・供託だけ
  await open(page, "log=fixtures/rulebot.mjlog.jsonl&kyoku=2&event=107&anim=0");
  await expect(pay.locator(".pay-text")).toHaveCount(0);
  await expect(pay.locator(".pay-honba")).toHaveText("本場 +2,000");
});

// 抜いた北は、抜いた順に 1 枚ずつ、天鳳三麻で抜ける一番多い数（4）の欄に（REPLAY_UI §3.1.1、Q-配信-12 の答え 2027-01-02。前は 1 枚と「×枚数」）
test("kita is shown as every pulled north in a box of 4 cells", async ({ page }) => {
  await open(page, "log=fixtures/rulebot.mjlog.jsonl&kyoku=0&event=60&anim=0&seat=1");
  const grid = page.locator(".self [data-part=nuki]");
  const n = Number(await grid.getAttribute("data-count"));
  expect(n).toBeGreaterThan(1);
  await expect(grid.locator(".nuki-cell")).toHaveCount(4);
  await expect(grid.locator(".tile")).toHaveCount(n);
  expect(await grid.locator(".tile").evaluateAll((ts) => ts.map((t) => (t as HTMLElement).dataset.tile))).toEqual(Array(n).fill("N"));
  await expect(page.locator(".kita-count")).toHaveCount(0);
});

const SNAPSHOTS: [string, string][] = [
  ["sample-start", "log=fixtures/sample.mjlog.jsonl&kyoku=0&event=0"],
  ["sample-pon-decision", "log=fixtures/sample.mjlog.jsonl&annot=fixtures/sample.annot.jsonl&kyoku=0&event=8"],
  ["sample-pon", "log=fixtures/sample.mjlog.jsonl&annot=fixtures/sample.annot.jsonl&kyoku=0&event=9"],
  ["sample-riichi", "log=fixtures/sample.mjlog.jsonl&kyoku=0&event=14"],
  ["sample-hora", "log=fixtures/sample.mjlog.jsonl&kyoku=0&event=21"],
  ["sample-public", "log=fixtures/sample.public.mjlog.jsonl&kyoku=0&event=14&dev=0"],
  ["rulebot-kita", "log=fixtures/rulebot.mjlog.jsonl&annot=fixtures/rulebot.annot.jsonl&kyoku=0&event=4&seat=1"],
  ["rulebot-annotated", "log=fixtures/rulebot.mjlog.jsonl&annot=fixtures/rulebot.annot.jsonl&kyoku=0&event=31&seat=1"],
  ["rulebot-game-end", "log=fixtures/rulebot.mjlog.jsonl&kyoku=9&event=-1"],
  ["rulebot-haneman", "log=fixtures/rulebot.mjlog.jsonl&kyoku=0&event=82"],
  ["rl-annotated", "log=fixtures/rl-u157.mjlog.jsonl&annot=fixtures/rl-u157.annot.jsonl&kyoku=0&event=1"],
  ["rl-ryukyoku", "log=fixtures/rl-u157.mjlog.jsonl&annot=fixtures/rl-u157.annot.jsonl&kyoku=0&event=-2"],
  ["yonma-calls", "log=fixtures/yonma.mjlog.jsonl&kyoku=5&event=92"],
];

for (const [name, query] of SNAPSHOTS) {
  test(`screenshot ${name}`, async ({ page }, info) => {
    test.skip(process.platform !== "linux", "snapshots are taken on the ubuntu CI");
    const file = fileURLToPath(new URL(`./__screenshots__/${name}-${info.project.name}.png`, import.meta.url));
    test.skip(!existsSync(file) && !process.env.UPDATE_SNAPSHOTS, `no committed snapshot ${name}-${info.project.name}.png yet`);
    await open(page, `${query}&anim=0`);
    await expect(page).toHaveScreenshot(`${name}.png`);
  });
}

// 副露の晒し方（REPLAY_UI §2.4）：テスト用の見本のページ（melds.html）で、どの席にも同じ形の副露を置いて描く。
// 牌の並び（横・伏せ・重ね）が決まりどおりか、最初の副露が一番右か（下の席）、赤5が見えるかを確かめ、全部の席の向きをスナップショットに撮る
const MELD_SETS: [string, string[]][] = [
  // 席の副露を、最初の副露から順に（横 = _、伏せ = #、重ね = [上/下]）
  ["sanma-a", ["_ | r", "| | _", "_ | | |", "| | | _"]],
  ["sanma-b", ["[_/_] | |", "| | [_r/_]", "# | | #", "# r | #"]],
  ["yonma-a", ["| _ |", "_ | r", "| _ | |", "_ | |"]],
  ["yonma-b", ["| [_/_] |", "# r | #", "| | _", "r | | _"]],
];
for (const [set, want] of MELD_SETS) {
  test(`melds are laid out by the common rules (${set})`, async ({ page }, info) => {
    await page.goto(`/melds.html?set=${set}${info.project.name === "phone" ? "&layout=portrait" : ""}`);
    await page.waitForSelector("body[data-ready]");
    const got = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>(".seat[data-seat]")].map((seat) => ({
        seat: seat.dataset.seat,
        melds: [...seat.querySelectorAll<HTMLElement>("[data-part=melds] .meld")].map((m) =>
          [...m.children]
            .map((c) => {
              const t = (e: Element) => {
                const d = (e as HTMLElement).dataset;
                const red = (d.hidden ?? d.tile ?? "").endsWith("r");
                return d.meldTile === "down" ? "#" : d.meldTile === "side" ? (red ? "_r" : "_") : red ? "r" : "|";
              };
              return c.classList.contains("kakan-stack") ? `[${[...c.children].map(t).join("/")}]` : t(c);
            })
            .join(" "),
        ),
      })),
    );
    expect(got.length).toBe(set.startsWith("yonma") ? 4 : 3);
    for (const g of got) expect(g.melds, `seat ${g.seat}`).toEqual(want);
    // 下の席：最初の副露が一番右（後の副露ほど左）
    const xs = await page.locator(".self [data-part=melds] .meld").evaluateAll((els) => els.map((e) => e.getBoundingClientRect().left));
    for (let i = 1; i < xs.length; i++) expect(xs[i]!).toBeLessThan(xs[i - 1]!);
  });
  test(`screenshot melds-${set}`, async ({ page }, info) => {
    test.skip(process.platform !== "linux", "snapshots are taken on the ubuntu CI");
    const file = fileURLToPath(new URL(`./__screenshots__/melds-${set}-${info.project.name}.png`, import.meta.url));
    test.skip(!existsSync(file) && !process.env.UPDATE_SNAPSHOTS, `no committed snapshot melds-${set}-${info.project.name}.png yet`);
    await page.goto(`/melds.html?set=${set}${info.project.name === "phone" ? "&layout=portrait" : ""}`);
    await page.waitForSelector("body[data-ready]");
    await expect(page).toHaveScreenshot(`melds-${set}.png`);
  });
}

// 牌の絵（REPLAY_UI §7）：一覧のページ（tiles.html）に 34 種・赤5・裏が大・小・横向きで並び、一枚絵（テクスチャアトラス）ができる
test("tile list: every tile in every size, and the texture atlas", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto("/tiles.html");
  await page.waitForSelector("body[data-ready]");
  for (const id of ["big", "small", "side"]) await expect(page.locator(`#${id} > *`)).toHaveCount(38);
  // 横向きは幅と高さが入れ替わる
  const side = await page.locator("#side > *").first().boundingBox();
  expect(side!.width).toBeGreaterThan(side!.height);
  const atlas = await page.evaluate(() => (window as unknown as { __atlas: unknown }).__atlas);
  // 既定は FluffyStuff の素材。大きさの段は 3 つ、牌は 38 枚（34 種・赤5・裏）
  expect(atlas).toMatchObject({ set: "fluffy", levels: [32, 64, 128], tiles: 38, cellW: 64, cellH: 85, up: [640, 340], side: [850, 256] });
  // 牌は一枚絵の背景で描く（SVG の図形を牌ごとに描かない）
  expect(await page.locator("#big .tile svg").count()).toBe(0);
  expect(await page.locator("#big .tile-a").count()).toBe(38);
  // 一枚絵に何か描かれている（真っ白・透明でない）
  const painted = await page.evaluate(() => {
    const c = document.querySelectorAll<HTMLCanvasElement>("#atlas canvas")[0]!;
    const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i]! > 0) n++;
    return n / (d.length / 4);
  });
  expect(painted).toBeGreaterThan(0.5);
  expect(errors).toEqual([]);
});
test("tile art can be switched: own SVG art through the atlas (tiles=own), the old vector drawing (tiles=svg)", async ({ page }) => {
  await page.goto("/tiles.html?tiles=own");
  await page.waitForSelector("body[data-ready]");
  expect(await page.evaluate(() => (window as unknown as { __atlas: { set: string } }).__atlas.set)).toBe("own");
  await page.goto("/?log=fixtures/rulebot.mjlog.jsonl&kyoku=0&event=60&anim=0&dev=1&tiles=svg");
  await page.waitForFunction(() => (window as unknown as { __replay?: unknown }).__replay);
  await page.evaluate(() => (window as unknown as { __replay: { ready: Promise<void> } }).__replay.ready);
  expect(await page.locator(".self .tile svg use").count()).toBeGreaterThan(0);
  expect(await page.locator(".self .tile-a").count()).toBe(0);
  // 既定（一枚絵）：赤5は赤5のマスで描く
  await page.goto("/?log=fixtures/rulebot.mjlog.jsonl&kyoku=0&event=60&anim=0&dev=1");
  await page.waitForFunction(() => (window as unknown as { __replay?: unknown }).__replay);
  await page.evaluate(() => (window as unknown as { __replay: { ready: Promise<void> } }).__replay.ready);
  expect(await page.locator(".self .tile-a").count()).toBeGreaterThan(0);
  const red = page.locator("#table .tile-red").first();
  if ((await red.count()) > 0) expect(await red.getAttribute("data-tile")).toMatch(/^5[mps]r$/);
});

test("predict review: shown only for annotations with predict detail, truth from the engine, misses in order, copy", async ({ page }) => {
  // 予測のない注釈（D-134 より前）：ボタンを出さず、predict=1 でも開かない
  let errors = await open(page, "log=fixtures/rl-u157.mjlog.jsonl&annot=fixtures/rl-u157.annot.jsonl&predict=1");
  await expect(page.locator("#predictBtn")).toBeHidden();
  await expect(page.locator("#predict")).toBeHidden();
  // 予測の付いた注釈：開くまで本当の値を頼まない
  errors = await open(page, "log=fixtures/rl-s2b-reachpon.mjlog.jsonl&annot=fixtures/rl-s2b-reachpon.annot.jsonl");
  await expect(page.locator("#predictBtn")).toBeVisible();
  expect(await page.evaluate(() => (window.__replay.predict as unknown as { reviews: unknown }).reviews)).toBeNull();
  await page.click("#predictBtn");
  await expect(page.locator("#predict")).toBeVisible();
  await page.waitForFunction(() => document.body.dataset.predict === "1");
  // 外れ ▶：最初の大きな外れ（聴牌の上家を聴牌 2% と読んだ、event 49）
  await page.click('#predict [data-act="next-miss"]');
  await expect(page.locator("#predict")).toHaveAttribute("data-key", "0:49:0");
  await expect(page.locator('#predict .pv-flags li[data-level="big"]')).toContainText("聴牌の上家");
  await expect(page.locator("#predict .bad")).not.toHaveCount(0);
  expect(await page.evaluate(() => window.__replay.position())).toEqual({ kyoku: 0, event: 49 });
  // 本当の値：上家は聴牌で待ちは F（エンジンが出した値）
  const kami = page.locator('#predict .pv-read[data-seat-rel="2"]');
  await expect(kami).toContainText("聴牌");
  await expect(kami.locator("tr", { hasText: "待ち" }).locator('.col-true .tile[data-tile="F"]')).toHaveCount(1);
  // 局面を写す
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]).catch(() => undefined);
  await page.click('#predict [data-act="copy"]');
  await expect.poll(() => page.evaluate(() => (window as unknown as { __lastPredictCopy?: string }).__lastPredictCopy ?? "")).toContain("event_idx=49 seat=0");
  const copied = await page.evaluate(() => (window as unknown as { __lastPredictCopy: string }).__lastPredictCopy);
  expect(copied).toContain("[大] 聴牌の上家");
  expect(copied).toContain("predict=1");
  // 外れを順に：次へ進むと位置が先へ、最後は動かない
  const seen: number[] = [49];
  for (let i = 0; i < 5; i++) {
    await page.click('#predict [data-act="next-miss"]');
    const ev = (await page.evaluate(() => window.__replay.position()))!.event;
    if (ev === seen[seen.length - 1]) break;
    expect(ev).toBeGreaterThan(seen[seen.length - 1]!);
    seen.push(ev);
  }
  expect(seen.length).toBeGreaterThan(1);
  // ロンに負けたポン（event 92 の席 2）：注釈はポン、エンジンの再生は見送り（隠れた行動）と示す
  await open(page, "log=fixtures/rl-s2b-predict.mjlog.jsonl&annot=fixtures/rl-s2b-predict.annot.jsonl&kyoku=0&event=92&seat=2&predict=1");
  await page.waitForFunction(() => document.body.dataset.predict === "1");
  await expect(page.locator("#predict")).toHaveAttribute("data-key", "0:92:2");
  await expect(page.locator("#predict .pv-head")).toContainText("優先され");
  // 閉じると消える
  await page.click('#predict [data-act="close"]');
  await expect(page.locator("#predict")).toBeHidden();
  expect(errors).toEqual([]);
});

test("screenshot tiles", async ({ page }, info) => {
  test.skip(process.platform !== "linux", "snapshots are taken on the ubuntu CI");
  const file = fileURLToPath(new URL(`./__screenshots__/tiles-${info.project.name}.png`, import.meta.url));
  test.skip(!existsSync(file) && !process.env.UPDATE_SNAPSHOTS, `no committed snapshot tiles-${info.project.name}.png yet`);
  await page.goto("/tiles.html");
  await page.waitForSelector("body[data-ready]");
  await expect(page).toHaveScreenshot("tiles.png", { fullPage: true });
});

// フィーバーの牌の絵（GAME_UI §10.1.7）：?fever=1 のときだけ一枚絵に 9 枚足す（5 段）。既定の一枚絵（上のテスト：38 枚・4 段）は変わらない
test("fever tiles: added to the atlas only when asked, each drawn from its own picture", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  const svgs: string[] = [];
  page.on("request", (r) => {
    if (/(Man7-Red|Pin7-Red|Sou7-Red|Man7-Rainbow|Pin7-Rainbow|Sou7-Rainbow|Haku-Pocchi|Man-Fi|Man-Ba)[-.]/.test(r.url())) svgs.push(r.url());
  });
  // 既定のページは、フィーバーの絵を読まない
  await page.goto("/tiles.html");
  await page.waitForSelector("body[data-ready]");
  expect(svgs, "no fever picture is loaded for today's games").toEqual([]);
  expect(await page.locator("#fever").count()).toBe(0);
  await page.goto("/tiles.html?fever=1");
  await page.waitForSelector("body[data-ready]");
  const atlas = await page.evaluate(() => (window as unknown as { __atlas: unknown }).__atlas);
  expect(atlas).toMatchObject({ set: "fluffy", tiles: 47, cellW: 64, up: [640, 425] });
  expect(svgs.length, "the nine fever pictures are loaded").toBe(9);
  // 9 枚とも裏（?）でなく自分のマスで描かれ、マスは互いに違う。段の数（5）に合わせた背景の大きさ
  const cells = await page.locator("#fever .tile-a").evaluateAll((els) => els.map((e) => ({ tile: (e as HTMLElement).dataset.tile, cls: e.className, pos: (e as HTMLElement).style.backgroundPosition, size: (e as HTMLElement).style.backgroundSize })));
  expect(cells).toHaveLength(18);
  const up = cells.filter((c) => !c.cls.includes("tile-sideways"));
  expect(up.every((c) => !c.cls.includes("tile-back"))).toBe(true);
  expect(new Set(up.map((c) => c.pos)).size).toBe(9);
  expect(up.every((c) => c.size === "1000% 500%")).toBe(true);
  expect(up.filter((c) => c.cls.includes("tile-red")).map((c) => c.tile)).toEqual(["7mr", "7pr", "7sr"]);
  expect(up.filter((c) => c.cls.includes("tile-rainbow")).map((c) => c.tile)).toEqual(["7mn", "7pn", "7sn"]);
  // 今の牌は、フィーバーの一枚絵でも同じマス（38 枚の後ろに足すだけ）
  expect(await page.locator("#big .tile-a").count()).toBe(38);
  expect(errors).toEqual([]);
});

// 卓の見せ方（抜きの言葉・牌の絵）は牌譜の 1 行目のルールで決まる（table-model の tableKind）：天鳳三麻の牌譜は今のまま、
// フィーバー三麻の見本の牌譜（LOG_FORMAT §7、v0.7 の表記）は最後まで例外なく再生でき、どの牌も裏でなく自分の絵で出る
for (const [name, file, want] of [
  // 北だけの卓も、抜いた順に 1 枚ずつの欄（天鳳三麻で抜ける一番多い数 4。Q-配信-12 の答え、2027-01-02）。pulled は最後に見えた欄の中身
  ["tenhou sanma", null, { shout: "キタ", art: 0, marked: [] as string[], cells: 4, pulled: null as Record<string, string[]> | null }],
  ["fever sanma", "fever_full.jsonl", { shout: "抜き", art: 9, marked: ["7mn", "7mr", "Bm", "Fm", "Pp"], cells: 8, pulled: {"0": ["Bm", "1m", "1m"], "1": ["Bm", "Fm"], "2": ["1m"]} as Record<string, string[]> | null }],
] as const) {
  test(`the rules in the first line decide the words for pulled tiles and the tile art: ${name}`, async ({ page }, info) => {
    const url = file ? "fixtures/fever.mjlog.jsonl" : "fixtures/rl-kita-riichi.mjlog.jsonl";
    if (file) {
      // 見本の牌譜をそのまま（1 萬・フィ萬・バ萬を抜く行の欄 tsumogiri も、エンジンの数え直しと合う。mj-log は 94bf4a1 で直った）
      const body = readFileSync(fileURLToPath(new URL(`../../../../docs/spec/samples/${file}`, import.meta.url)), "utf8");
      await page.route(`**/${url}`, (route) => route.fulfill({ body, contentType: "text/plain" }));
    }
    const art = new Set<string>();
    page.on("request", (r) => {
      const m = /(Man7-Red|Pin7-Red|Sou7-Red|Man7-Rainbow|Pin7-Rainbow|Sou7-Rainbow|Haku-Pocchi|Man-Fi|Man-Ba)[-.]/.exec(r.url());
      if (m) art.add(m[1]!);
    });
    const errors = await open(page, `log=${url}&anim=1`);
    const tiles = new Set<string>();
    const back = new Set<string>();
    const shouts = new Set<string>();
    // 北以外も抜く卓：抜いた牌は、牌譜の抜いた順のまま 8 枚の欄に並ぶ（席ごとに、どの時点でも）
    const pulled: Record<string, string[]> = {};
    for (let moved = true; moved; ) {
      moved = await page.evaluate(() => window.__replay.next());
      const got = await page.evaluate(() => ({
        tiles: [...document.querySelectorAll<HTMLElement>(".tile-a")].map((e) => [e.dataset.tile!, e.classList.contains("tile-back")] as const),
        shouts: [...document.querySelectorAll(".shout-kita")].map((e) => e.textContent!),
        nuki: [...document.querySelectorAll<HTMLElement>("[data-part=nuki]")].map((g) => [g.closest<HTMLElement>("[data-seat]")!.dataset.seat!, g.children.length, [...g.querySelectorAll<HTMLElement>(".tile")].map((t) => t.dataset.tile!)] as const),
      }));
      for (const [seat, cells, row] of got.nuki) {
        if (info.project.name === "pc") expect(cells).toBe(want.cells);
        const before = pulled[seat] ?? [];
        expect(row.slice(0, before.length), `seat ${seat}`).toEqual(before);
        pulled[seat] = row;
      }
      for (const [t, b] of got.tiles) if (t !== "?") (b ? back : tiles).add(t);
      for (const x of got.shouts) shouts.add(x);
    }
    expect([...back], "no known tile is drawn face down").toEqual([]);
    expect([...shouts]).toEqual([want.shout]);
    if (info.project.name === "pc" && want.pulled) expect(pulled).toEqual(want.pulled);
    if (info.project.name === "pc" && !want.pulled) {
      expect(Object.keys(pulled).length).toBeGreaterThan(0);
      for (const row of Object.values(pulled)) expect(row.every((t) => t === "N")).toBe(true);
    }
    expect(art.size).toBe(want.art);
    expect([...tiles]).toEqual(expect.arrayContaining([...want.marked]));
    expect(errors).toEqual([]);
  });
}

test("screenshot fever tiles", async ({ page }, info) => {
  test.skip(process.platform !== "linux", "snapshots are taken on the ubuntu CI");
  // スマホの project（isMobile）はこのページを 708px 幅で組んで縮めるので、要素の写しが別の所を撮る（2026-12-15 の手元で確かめた）。
  // 牌は同じ一枚絵なので PC だけで撮る
  test.skip(info.project.name !== "pc", "the fever row is shot on pc only (phone zooms this page out and the element shot lands elsewhere)");
  const file = fileURLToPath(new URL(`./__screenshots__/tiles-fever-${info.project.name}.png`, import.meta.url));
  test.skip(!existsSync(file) && !process.env.UPDATE_SNAPSHOTS, `no committed snapshot tiles-fever-${info.project.name}.png yet`);
  await page.goto("/tiles.html?fever=1");
  await page.waitForSelector("body[data-ready]");
  await expect(page.locator("#fever")).toHaveScreenshot("tiles-fever.png");
});

test("animation performance (PERF=1)", async ({ page }, info) => {
  test.skip(!process.env.PERF, "set PERF=1 to measure");
  await open(page, "log=fixtures/rulebot.mjlog.jsonl&annot=fixtures/rulebot.annot.jsonl&speed=40");
  const r = await page.evaluate(async () => {
    const frames: number[] = [];
    let last = performance.now();
    let on = true;
    const loop = (t: number) => {
      frames.push(t - last);
      last = t;
      if (on) requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
    window.__replay.perf.renders = 0;
    window.__replay.perf.totalMs = 0;
    window.__replay.perf.maxMs = 0;
    window.__replay.play();
    await new Promise((res) => setTimeout(res, 10_000));
    window.__replay.stop();
    on = false;
    frames.shift();
    const sorted = [...frames].sort((a, b) => a - b);
    const q = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]!;
    const p = window.__replay.perf;
    return {
      frames: frames.length,
      fps: frames.length / 10,
      p50: q(0.5),
      p95: q(0.95),
      p99: q(0.99),
      over20ms: frames.filter((f) => f > 20).length,
      over33ms: frames.filter((f) => f > 33.4).length,
      renders: p.renders,
      renderAvgMs: p.totalMs / Math.max(1, p.renders),
      renderMaxMs: p.maxMs,
    };
  });
  console.log(`PERF ${info.project.name} ${JSON.stringify(r)}`);
});

// 上の帯のメニューのボタン「≡」は帯の中に収まり、上端が整数の px（2026-12-31 オーナー：前は帯から 1.5px はみ出し、上端が 2.5px で、
// 写しの角の丸みが撮るたびに揺れることがあった〔web-snapshots の run 52774453657・52774483181 の sample-hora-phone〕）
test("the menu button, the kyoku and seat selects and the predict button sit inside the top bar at a whole pixel", async ({ page }) => {
  await open(page, "log=fixtures/sample.mjlog.jsonl&kyoku=0&event=21&anim=0");
  // 「予測の確認」は予測の付いた注釈の時だけ出るので、確かめる間だけ出す（上の帯の高さの決まりは同じ。Q-配信-3、2026-12-31）
  await page.evaluate(() => (document.getElementById("predictBtn")!.hidden = false));
  const r = await page.evaluate(() => {
    const bar = document.getElementById("topbar")!.getBoundingClientRect();
    return ["#menu > summary", "#kyoku", "#viewSeat", "#predictBtn"].map((q) => {
      const b = document.querySelector<HTMLElement>(q)!.getBoundingClientRect();
      return { q, top: b.top, bottom: b.bottom, barTop: bar.top, barInner: bar.bottom - 1 };
    });
  });
  for (const x of r) {
    expect(Number.isInteger(x.top), `${x.q} top ${x.top}`).toBe(true);
    expect(x.top, x.q).toBeGreaterThanOrEqual(x.barTop);
    expect(x.bottom, x.q).toBeLessThanOrEqual(x.barInner);
  }
});
