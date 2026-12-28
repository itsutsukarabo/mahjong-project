// 祝儀のあるルールの牌譜を牌譜の再生の画面で見る（CUSTOM_RULES_PLAN §7「祝儀を見せる」、オーナー 2026-12-28）。配信の画面の同じ確かめは
// web/apps/stream/tests/chips.spec.ts。牌譜は配信のテストの tests/logs/chips/ の 2 つ（エンジンの自己対戦、crates/mj-log/tests/f19_chips_view.rs）。
// ・局の結果の窓：祝儀の枚数が動いた局だけ、点の増減の下に祝儀の欄（席ごとの枚数と内訳）。動かない局は出ない（案 B）。値は kyoku_end の chips
// ・対局の終わりの窓：「祝儀（枚）」の列
// ・祝儀のないルール（天鳳三麻・天鳳四麻・フィーバー三麻）の牌譜では、欄も列も出ない
import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { expect, test } from "./guard";

type Chips = { deltas: number[]; items: { seat: number; kind: string; count: number }[] };
type Ev = { type: string; kyoku_idx: number; event_idx: number; chips?: Chips; chips_total?: number[] };
const at = (p: string) => new URL(p, import.meta.url);
const LOGS: Record<string, URL> = {
  "tenhou-sanma-chips-1": at("../../stream/tests/logs/chips/tenhou-sanma-chips-1.mjlog.jsonl"),
  "tenhou-yonma-chips-1": at("../../stream/tests/logs/chips/tenhou-yonma-chips-1.mjlog.jsonl"),
  sanma: at("../public/fixtures/rulebot.mjlog.jsonl"),
  yonma: at("../../stream/tests/logs/tenhou-yonma/rulebot-hanchan-2.mjlog.jsonl"),
  fever: at("../../../../docs/spec/samples/fever_full.jsonl"),
};
const text = (name: string) => readFileSync(LOGS[name]!, "utf8");
const events = (name: string) => text(name).trim().split("\n").map((l) => JSON.parse(l) as Ev);
const JA: Record<string, string> = { ippatsu: "一発", aka: "赤", ura: "裏", yakuman: "役満" };

test.beforeEach(({}, info) => {
  test.skip(info.project.name !== "pc", "画面の大きさによらない");
});

const open = async (page: Page, name: string) => {
  const body = text(name);
  await page.route("**/fixtures/dump.mjlog.jsonl", (r) => r.fulfill({ body, contentType: "text/plain" }));
  await page.goto("/?log=fixtures/dump.mjlog.jsonl&anim=0");
  await page.evaluate(() => window.__replay.ready);
};

/** 局ごとの、結果の窓を出す行（局の最後の和了か流局）と、その局の kyoku_end の chips */
const windows = (name: string) => {
  const evs = events(name);
  return evs
    .filter((e) => e.type === "kyoku_end")
    .map((end) => {
      const k = evs.filter((e) => e.kyoku_idx === end.kyoku_idx && (e.type === "hora" || e.type === "ryukyoku"));
      return { kyoku: end.kyoku_idx, at: k[k.length - 1]!, chips: end.chips! };
    });
};

for (const name of ["tenhou-sanma-chips-1", "tenhou-yonma-chips-1"])
  test(`replay: the result window shows the chips only where they moved, and the game-end window has the chips column (${name})`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await open(page, name);
    let shown = 0;
    let hidden = 0;
    for (const w of windows(name)) {
      const label = `${name} kyoku ${w.kyoku} ${w.at.type} ${w.at.event_idx}`;
      await page.evaluate(({ k, n }) => window.__replay.goto(k, n), { k: w.kyoku, n: w.at.event_idx });
      await expect(page.locator("[data-part=result]"), label).toBeVisible();
      const box = page.locator("[data-part=result] [data-part=chips]");
      if (!w.chips.deltas.some((d) => d !== 0)) {
        await expect(box, label).toHaveCount(0);
        hidden++;
        continue;
      }
      shown++;
      // 点の増減のすぐ下
      expect(await page.evaluate(() => document.querySelector("[data-part=result] [data-part=deltas]")!.nextElementSibling?.getAttribute("data-part")), label).toBe("chips");
      await expect(box.locator(".chips-row .delta"), label).toHaveText(w.chips.deltas.map((d) => (d > 0 ? `+${d}枚` : d < 0 ? `${d}枚` : "±0枚")));
      const cls = await box.locator(".chips-row .delta").evaluateAll((xs) => xs.map((x) => x.className));
      expect(cls, label).toEqual(w.chips.deltas.map((d) => (d > 0 ? "delta delta-plus" : d < 0 ? "delta delta-minus" : "delta")));
      const seats = [...new Set(w.chips.items.map((x) => x.seat))];
      const items = await box.locator(".chips-items").allTextContents();
      expect(items.length, label).toBe(seats.length);
      seats.forEach((s, i) => expect(items[i], label).toContain(`：${w.chips.items.filter((x) => x.seat === s).map((x) => `${JA[x.kind]} ${x.count}`).join("・")}（1 人あたりの枚数）`));
    }
    expect(shown, name).toBeGreaterThan(3);
    expect(hidden, name).toBeGreaterThan(3);
    // 牌譜の最後で、対局の終わりの窓
    const last = windows(name).at(-1)!;
    const ends = events(name).filter((e) => e.kyoku_idx === last.kyoku);
    await page.evaluate(({ k, n }) => window.__replay.goto(k, n), { k: last.kyoku, n: ends.at(-1)!.event_idx });
    // 牌譜の最後では、終わりの窓が局の窓の代わりに出る（出ていなければ局の窓を閉じる）
    if ((await page.locator("[data-part=game-end]").count()) === 0) await page.locator("[data-part=result] .result-close").click();
    const end = page.locator("[data-part=game-end]");
    await expect(end).toBeVisible();
    await expect(end.locator(".final-headrow span").last()).toHaveText("祝儀（枚）");
    const total = events(name).find((e) => e.type === "game_end")!.chips_total!;
    const cells = await end.locator(".final-row:not(.final-headrow)").evaluateAll((rows) => rows.map((r) => [Number((r as HTMLElement).dataset.seat), r.querySelector(".final-chips")!.textContent]));
    expect(cells.sort((a, b) => Number(a[0]) - Number(b[0])).map((c) => c[1])).toEqual(total.map((c) => (c > 0 ? `+${c}` : String(c))));
    expect(errors).toEqual([]);
  });

test("replay: logs of the rules without chips (tenhou sanma, tenhou yonma, fever sanma) show no chips box and no chips column", async ({ page }) => {
  for (const name of ["sanma", "yonma", "fever"]) {
    await open(page, name);
    for (const w of windows(name).slice(0, 6)) {
      await page.evaluate(({ k, n }) => window.__replay.goto(k, n), { k: w.kyoku, n: w.at.event_idx });
      await expect(page.locator("[data-part=result]"), name).toBeVisible();
      await expect(page.locator("[data-part=chips]"), name).toHaveCount(0);
    }
    await page.unroute("**/fixtures/dump.mjlog.jsonl");
  }
});
