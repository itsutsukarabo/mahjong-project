// 四麻の北抜き（R15 を外した f4b4743 の後、オーナー 2026-12-30）を牌譜の再生の画面で 1 手ずつ見る。配信の画面の同じ確かめは
// web/apps/stream/tests/yonma-kita.spec.ts。牌譜は配信のテストの tests/logs/yonma-kita/（天鳳四麻のプリセットに kita.mode = "nukidora"・
// wall.rinshan_max = 8 を足したルールで、RuleBot の自己対戦。crates/mj-log/tests/f20_yonma_kita_logs.rs）。測りと決まりは stream/tests/kita-walk.ts
// ・北を抜く前から、4 席とも北の置き場がある（天鳳四麻〔北抜きなし〕の牌譜では置き場がない）
// ・北を抜いても、手牌の抜けた所より前の牌・今ある副露・ほかの席の牌が動かない（2026-12-10 オーナー）。
//   スマホの縦画面も同じ（下の席の手牌の行は 2026-12-30 から幅を決めて左端にそろえる。前は 17.5px 動いた：REPLAY_UI §7.5。
//   縦画面の 1 手ずつの確かめは layout-stable.spec.ts の portrait の形にもある）
// ・牌の大きさが天鳳四麻と同じ、牌が画面からはみ出さない
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { checkWalk, KITA_LOG, measure, moments, PLAIN_YONMA_LOG, SHOT, walk } from "../../stream/tests/kita-walk";
import { expect, test } from "./guard";

const open = async (page: Page, file: URL, query = "") => {
  const body = readFileSync(file, "utf8");
  await page.route("**/fixtures/dump.mjlog.jsonl", (r) => r.fulfill({ body, contentType: "text/plain" }));
  await page.goto(`/?log=fixtures/dump.mjlog.jsonl&anim=0${query}`);
  await page.evaluate(() => window.__replay.ready);
};
const goto = (page: Page, m: { kyoku: number; event: number }) => page.evaluate(({ k, e }) => window.__replay.goto(k, e), { k: m.kyoku, e: m.event });

test("yonma with the north pulled: the slot is kept from the start, pulling moves nothing before it, the tiles are as big as tenhou yonma and stay on the screen", async ({ page }, info) => {
  test.setTimeout(300_000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await open(page, PLAIN_YONMA_LOG);
  await goto(page, { kyoku: 0, event: 0 });
  const plain = await page.evaluate(measure, {});
  // 北抜きのない天鳳四麻は、置き場を取らない（今のまま）
  expect(plain.slots).toBe(0);
  await open(page, KITA_LOG);
  const seen = await walk(page, moments(readFileSync(KITA_LOG, "utf8")), goto);
  const r = checkWalk(seen, plain);
  expect(r.pulls).toBe(31);
  expect(r.noSlot).toEqual([]);
  // PC もスマホの縦画面も、何も動かない（縦画面の下の席の手牌の行は 2026-12-30 から幅を決めて左端にそろえる。前は 17.5px 動いた：REPLAY_UI §7.5）
  expect(r.moved).toEqual([]);
  expect(r.over).toEqual([]);
  for (const [seat, w] of Object.entries(r.widths)) expect(w, `seat ${seat}`).toEqual([plain.width[Number(seat)]]);
  expect(errors).toEqual([]);
});

test("screenshot yonma-kita", async ({ page }, info) => {
  test.skip(process.platform !== "linux", "snapshots are taken on the ubuntu CI");
  const file = fileURLToPath(new URL(`./__screenshots__/yonma-kita-${info.project.name}.png`, import.meta.url));
  test.skip(!existsSync(file) && !process.env.UPDATE_SNAPSHOTS, `no committed snapshot yonma-kita-${info.project.name}.png yet`);
  await open(page, KITA_LOG);
  await goto(page, SHOT);
  await expect(page).toHaveScreenshot("yonma-kita.png");
});

// まだ見ていなかった形（2026-12-30 オーナー）：牌譜の再生の PC の別の大きさ（1920×1080・1280×720）とスマホの横画面（844×390）でも、
// 全部の時点で北の置き場がある・何も動かない・はみ出さない。結果の窓（和了 6 回・流局 3 回）と終わりの窓も、画面からはみ出さず、
// 和了の窓のドラが「ドラ」（抜きドラも足した、裏ドラのほかのドラの類の合計）と「裏ドラ」の 2 つで、牌譜の役の翻と同じ（オーナー 2026-12-31）
// スマホの横画面 844×390 は縦画面の配置で描き、下の席の手牌が卓の下で切れる（REPLAY_UI §3.4 の「スマホの横画面は対象外」）。この形だけ、
// はみ出しの確かめ（kita-walk.ts の over）で下を見ない（ほかは左・上・右・下）
const SIZES: Record<string, [number, number][]> = { pc: [[1920, 1080], [1280, 720]], phone: [[844, 390]] };
for (const project of Object.keys(SIZES))
  for (const [w, h] of SIZES[project]!) {
    test(`yonma with the north pulled at ${w}×${h} (${project}): north slots, nothing moves, the tiles stay on the screen; the result and end windows fit and show the dora sum and the winner's pulled norths`, async ({ page }, info) => {
      test.skip(info.project.name !== project, `${project} の project で見る`);
      test.setTimeout(600_000);
      await page.setViewportSize({ width: w, height: h });
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(String(e)));
      await open(page, PLAIN_YONMA_LOG);
      await goto(page, { kyoku: 0, event: 0 });
      // スマホの 844×390 は REPLAY_UI §3.4 で対象外の形（横画面の配置が高さに入らず縦画面の配置で縮めて描き、下の席の手牌が卓の下で切れる）。
      // 下のはみ出しの確かめだけを飛ばす（オーナー 2026-12-31）。ほかの大きさでは下も見る
      const opts = project === "phone" ? { bottom: false } : {};
      const plain = await page.evaluate(measure, opts);
      await open(page, KITA_LOG);
      const text = readFileSync(KITA_LOG, "utf8");
      const seen = await walk(page, moments(text), goto, opts);
      const r = checkWalk(seen, plain);
      expect(r.pulls).toBe(31);
      expect(r.noSlot).toEqual([]);
      // スマホの 844×390 も縦画面の配置で描くので、縦画面の手牌の行の直し（REPLAY_UI §7.5、2026-12-31 に main へ）の後は何も動かない
      expect(r.moved).toEqual([]);
      expect(r.over).toEqual([]);
      for (const [seat, wd] of Object.entries(r.widths)) expect(wd, `seat ${seat}`).toEqual([plain.width[Number(seat)]]);
      // 結果の窓
      const rows = text.trim().split("\n").map((l) => JSON.parse(l) as { type: string; kyoku_idx: number; event_idx: number; yaku?: { id: string; han?: number }[] });
      const ends = rows.filter((x) => x.type === "hora" || x.type === "ryukyoku");
      expect(ends.map((x) => x.type).sort()).toEqual(["hora", "hora", "hora", "hora", "hora", "hora", "ryukyoku", "ryukyoku", "ryukyoku"]);
      const bad: string[] = [];
      let pulledWins = 0;
      for (const e of ends) {
        await goto(page, { kyoku: e.kyoku_idx, event: e.event_idx });
        const win = await page.evaluate(() => {
          const box = document.querySelector<HTMLElement>("[data-part=result]");
          if (!box) return null;
          const b = box.getBoundingClientRect();
          const dora = [...box.querySelectorAll(".dora-item")].map((x) => x.textContent ?? "");
          // 和了形の抜いた牌（.result-kita）と、和了した人の席の kita（オーナー 2026-12-31 の割り込みの 3）
          const kita = [...box.querySelectorAll<HTMLElement>(".result-hora")].map((x) => [...x.querySelectorAll<HTMLElement>(".result-kita [data-tile]")].map((t) => t.dataset.tile));
          const seats = [...box.querySelectorAll<HTMLElement>(".result-hora")].map((x) => window.__replay.view()!.seats[Number(x.dataset.actor)]!.kita);
          const anyKita = box.querySelectorAll(".result-kita").length;
          return { l: b.left, t: b.top, r: b.right, b: b.bottom, sw: box.scrollWidth - box.clientWidth, dora, kita, seats, anyKita };
        });
        const at = `${e.kyoku_idx}:${e.event_idx} ${e.type}`;
        if (!win) {
          bad.push(`${at}: no result window`);
          continue;
        }
        if (win.l < -0.5 || win.t < -0.5 || win.r > w + 0.5 || win.b > h + 0.5 || win.sw > 1) bad.push(`${at}: window ${JSON.stringify(win)}`);
        if (e.type === "hora") {
          // 和了の窓（ダブロンでなければ 1 つ）のドラは「ドラ」（抜きドラも足した、裏ドラのほかのドラの類の合計）と「裏ドラ」の 2 つ（オーナー 2026-12-31）
          const sum = (ids: string[]) => (e.yaku ?? []).filter((y) => ids.includes(y.id)).reduce((a, y) => a + (y.han ?? 0), 0);
          const want = [`ドラ ${sum(["dora", "aka", "kita", "red_seven", "rainbow_seven"])}`, `裏ドラ ${sum(["ura"])}`];
          if (JSON.stringify(win.dora) !== JSON.stringify(want)) bad.push(`${at}: ${JSON.stringify(win.dora)} (log ${JSON.stringify(want)})`);
          if (JSON.stringify(win.kita) !== JSON.stringify(win.seats)) bad.push(`${at}: kita ${JSON.stringify(win.kita)} (seat ${JSON.stringify(win.seats)})`);
          pulledWins += win.kita.filter((k) => k.length > 0).length;
        } else if (win.anyKita > 0) bad.push(`${at}: kita in the ryukyoku window`);
      }
      // 終わりの窓：最後の局の最後の行から 1 つ進める
      const last = rows.filter((x) => x.kyoku_idx >= 0).at(-1)!;
      await goto(page, { kyoku: last.kyoku_idx, event: last.event_idx });
      await page.evaluate(() => window.__replay.next());
      const end = await page.evaluate(() => {
        const box = document.querySelector<HTMLElement>("[data-part=game-end]");
        if (!box) return null;
        const b = box.getBoundingClientRect();
        return { l: b.left, t: b.top, r: b.right, b: b.bottom, sw: box.scrollWidth - box.clientWidth };
      });
      if (!end) bad.push("no game-end window");
      else if (end.l < -0.5 || end.t < -0.5 || end.r > w + 0.5 || end.b > h + 0.5 || end.sw > 1) bad.push(`game-end ${JSON.stringify(end)}`);
      expect(bad).toEqual([]);
      // 抜いてから和了した窓が少なくとも 1 つある（抜いた牌が並ぶ所を見ている）
      expect(pulledWins).toBeGreaterThan(0);
      expect(errors).toEqual([]);
    });
  }
