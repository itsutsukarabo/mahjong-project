// 四麻の北抜き（R15 を外した f4b4743 の後、オーナー 2026-12-30）を牌譜の再生の画面で 1 手ずつ見る。配信の画面の同じ確かめは
// web/apps/stream/tests/yonma-kita.spec.ts。牌譜は配信のテストの tests/logs/yonma-kita/（天鳳四麻のプリセットに kita.mode = "nukidora"・
// wall.rinshan_max = 8 を足したルールで、RuleBot の自己対戦。crates/mj-log/tests/f20_yonma_kita_logs.rs）。測りと決まりは stream/tests/kita-walk.ts
// ・北を抜く前から、4 席とも北の置き場がある（天鳳四麻〔北抜きなし〕の牌譜では置き場がない）
// ・北を抜いても、手牌の抜けた所より前の牌・今ある副露・ほかの席の牌が動かない（2026-12-10 オーナー）。
//   スマホの縦画面の下の席だけは、最初の北を抜く時に手牌が動く（北の置き場の空きが北 1 枚と枚数より狭い。天鳳三麻の今の牌譜でも同じ 17.5px。
//   縦画面は帯の作りが違うので、layout-stable.spec.ts も PC でだけ比べている）。スマホではそれ以外が動かないことを確かめる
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
  const plain = await page.evaluate(measure);
  // 北抜きのない天鳳四麻は、置き場を取らない（今のまま）
  expect(plain.slots).toBe(0);
  await open(page, KITA_LOG);
  const seen = await walk(page, moments(readFileSync(KITA_LOG, "utf8")), goto);
  const r = checkWalk(seen, plain);
  expect(r.pulls).toBe(31);
  expect(r.noSlot).toEqual([]);
  if (info.project.name === "pc") expect(r.moved).toEqual([]);
  else {
    // 縦画面：下の席（席 0）の手牌が、その局で最初の北を抜く時にだけ動く（上の注）
    const firsts = new Set(r.moved.map((x) => x.split(" ")[0]!));
    expect(r.moved.filter((x) => !/ seat 0 pulled: h:0:\d+ /.test(x))).toEqual([]);
    const evs = readFileSync(KITA_LOG, "utf8").trim().split("\n").map((l) => JSON.parse(l) as { type: string; kyoku_idx: number; event_idx: number; actor?: number });
    const first = new Set<string>();
    for (const k of new Set(evs.map((e) => e.kyoku_idx))) {
      const e = evs.find((x) => x.kyoku_idx === k && x.type === "kita" && x.actor === 0);
      if (e) first.add(`${k}:${e.event_idx}`);
    }
    expect([...firsts].filter((x) => !first.has(x))).toEqual([]);
  }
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
