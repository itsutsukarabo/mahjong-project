// 報告用の連続のスクリーンショット（SEQ_DIR を決めたときだけ。CI では動かさない）。
// 1 手進めた直後のアニメーションを止め、決まった時間の所の画面を撮って横に並べる（REPLAY_UI §5.4・§5.5）。
//   SEQ_DIR=<出力先> npx playwright test tests/sequence.spec.ts --project=pc
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Page, expect, test } from "@playwright/test";

const DIR = process.env.SEQ_DIR;

/** 全部のアニメーションを止めて、t ms の所にする */
const frameAt = (page: Page, t: number) =>
  page.evaluate((ms) => {
    for (const a of document.getAnimations()) {
      a.pause();
      const end = Number(a.effect?.getComputedTiming().endTime ?? 0);
      a.currentTime = Math.min(ms, Math.max(0, end - 1));
    }
  }, t);

async function sequence(page: Page, name: string, title: string, query: string, kyoku: number, event: number, clip: (p: Page) => Promise<{ x: number; y: number; width: number; height: number }>, times: number[]): Promise<void> {
  await page.goto(`/?${query}&kyoku=${kyoku}&event=${event - 1}`);
  await page.evaluate(() => window.__replay.ready);
  await expect(page.locator("#error")).toHaveText("");
  const raw = await clip(page);
  const box = { x: Math.round(raw.x), y: Math.round(raw.y), width: Math.round(raw.width), height: Math.round(raw.height) };
  const shots: { label: string; png: string }[] = [{ label: "直前", png: (await page.screenshot({ clip: box })).toString("base64") }];
  await page.evaluate(() => window.__replay.next());
  for (const t of times) {
    await frameAt(page, t);
    shots.push({ label: `${(t / 1000).toFixed(t % 100 === 0 ? 1 : 2)} 秒`, png: (await page.screenshot({ clip: box })).toString("base64") });
  }
  const u = await page.evaluate(() => window.__replay.drawnUse());
  const html = `<body style="margin:0;background:#0d141c;color:#e6ebf2;font:14px sans-serif;padding:10px">
    <div style="margin:0 0 8px;font-weight:700">${title}${u ? `　（判定：${u.kind} ${u.used === "drawn" ? "ツモった牌" : u.used === "hand" ? "手牌の牌" : "分からない"}）` : ""}</div>
    <div style="display:flex;gap:8px">${shots.map((s) => `<figure style="margin:0"><img src="data:image/png;base64,${s.png}" style="display:block;border:1px solid #3a4a5e"><figcaption style="text-align:center">${s.label}</figcaption></figure>`).join("")}</div></body>`;
  const sheet = await page.context().newPage();
  await sheet.setViewportSize({ width: shots.length * (box.width + 10) + 20, height: box.height + 70 });
  await sheet.setContent(html);
  writeFileSync(join(DIR!, `${name}.png`), await sheet.screenshot({ fullPage: true }));
  await sheet.close();
}

/** 下の席の手牌の行（副露・北を含む） */
const selfRow = async (p: Page) => {
  const r = (await p.locator(".self-row").boundingBox())!;
  return { x: Math.max(0, r.x + r.width * 0.45), y: r.y - 10, width: r.width * 0.55, height: r.height + 20 };
};
/** 右の席の手牌の帯と河 */
const rightSeat = async (p: Page) => {
  const s = (await p.locator(".strip[data-seat='1']").boundingBox())!;
  const r = (await p.locator("[data-part=river][data-seat='1']").boundingBox())!;
  const x = Math.min(s.x, r.x) - 8;
  const y = Math.min(s.y, r.y) - 8;
  return { x, y, width: Math.max(s.x + s.width, r.x + r.width) - x + 8, height: Math.max(s.y + s.height, r.y + r.height) - y + 8 };
};

test("sequences for the report", async ({ page }, info) => {
  test.skip(!DIR || info.project.name !== "pc", "SEQ_DIR を決めたとき、PC の大きさでだけ");
  test.setTimeout(300_000);
  const flash = [300, 1000, 1990, 2100, 2300];
  // 作業 1：北抜き・暗槓・加槓（下の席を行動した席にして、大きな牌で見る）
  await sequence(page, "1-kita-drawn", "ツモった北を抜く（RuleBot 東1局 event 6）", "log=fixtures/rulebot.mjlog.jsonl&seat=1", 0, 6, selfRow, flash);
  await sequence(page, "2-kita-hand", "手牌の北を抜く（RuleBot 東1局 event 4）", "log=fixtures/rulebot.mjlog.jsonl&seat=1", 0, 4, selfRow, flash);
  await sequence(page, "3-kita-unknown", "ツモも手牌も北で、分からない（mj-py の自己対戦 局 8 event 58）", "log=fixtures/mjpy-selfplay.mjlog.jsonl&seat=1", 7, 58, selfRow, flash);
  // 暗槓（D-145 の判断 1：表の左の 1 枚をツモった牌にして、その牌だけ色を変える）
  await sequence(page, "4-ankan-drawn", "ツモった普通の牌で暗槓（v0.6 の自己対戦 局 2 event 89）", "log=fixtures/v06-selfplay.mjlog.jsonl&seat=0", 1, 89, selfRow, flash);
  await sequence(page, "4b-ankan-drawn-red", "ツモった赤 5 で暗槓（学習の自己対戦 event 32）", "log=fixtures/rl-ankan-red.mjlog.jsonl&seat=1", 0, 32, selfRow, flash);
  await sequence(page, "4c-ankan-drawn-normal5-red-in-hand", "ツモった普通の 5 で暗槓・手に赤 5（学習の自己対戦 event 42）", "log=fixtures/rl-ankan-normal5.mjlog.jsonl&seat=1", 0, 42, selfRow, flash);
  await sequence(page, "5-ankan-hand", "手の 4 枚で暗槓（赤 5 を含む。学習の自己対戦 event 54）", "log=fixtures/rl-ankan-hand.mjlog.jsonl&seat=2", 0, 54, selfRow, flash);
  await sequence(page, "6-ankan-riichi", "立直中にツモった牌で暗槓（学習の自己対戦 event 54）", "log=fixtures/rl-ankan-riichi.mjlog.jsonl&seat=1", 0, 54, selfRow, flash);
  await sequence(page, "7-kakan-drawn", "ツモった牌で加槓（mj-py の自己対戦 局 4 event 90）", "log=fixtures/mjpy-selfplay.mjlog.jsonl&seat=1", 3, 90, selfRow, flash);
  await sequence(page, "8-kakan-hand-red", "手に持っていた赤 5 で加槓（学習の自己対戦 event 66）", "log=fixtures/rl-kakan-red.mjlog.jsonl&seat=1", 0, 66, selfRow, flash);
  // 作業 3：他家の手牌を伏せる（右の席。牌が動く途中を 0.06 秒ずつ）
  const move = [0, 60, 120, 180, 300];
  const hide = "log=fixtures/rulebot.mjlog.jsonl&hide=1&hideseed=7&seat=0";
  const firsts = await (async () => {
    await page.goto(`/?${hide}&kyoku=0&event=0&anim=0`);
    await page.evaluate(() => window.__replay.ready);
    return page.evaluate(async () => {
      const out: Record<string, number> = {};
      for (let e = 1; e < 120; e++) {
        await window.__replay.goto(0, e);
        const v = window.__replay.view()!;
        if (v.actor !== 1 || v.event_type !== "dahai") continue;
        const r = v.seats[1]!.river.at(-1)!;
        const k = r.tsumogiri ? "tsumogiri" : "tedashi";
        if (!(k in out) && e > 8) out[k] = e;
      }
      return out;
    });
  })();
  await sequence(page, "9-hidden-tedashi", `伏せた他家の手出し：でたらめな位置から（種 7、event ${firsts.tedashi}）`, hide, 0, firsts.tedashi!, rightSeat, move);
  await sequence(page, "10-hidden-tsumogiri", `伏せた他家のツモ切り：ツモ牌から（event ${firsts.tsumogiri}）`, hide, 0, firsts.tsumogiri!, rightSeat, move);
  await sequence(page, "11-hidden-kita-drawn", "伏せた他家の北抜き（ツモった北）：ツモ牌から（event 6）", hide, 0, 6, rightSeat, [0, 60, 120, 180, 300, 2100]);
  await sequence(page, "12-hidden-kita-hand", "伏せた他家の北抜き（手牌の北）：でたらめな位置から（event 4）", hide, 0, 4, rightSeat, move);
  await sequence(page, "13-hidden-ankan-hand", "伏せた他家の暗槓（手の 4 枚）：でたらめな位置から（四麻 局 1 event 108 は加槓。こちらは学習の自己対戦 event 54）", "log=fixtures/rl-ankan-hand.mjlog.jsonl&hide=1&hideseed=7&seat=0", 0, 54, async (p) => {
    const s = (await p.locator(".strip[data-seat='2']").boundingBox())!;
    return { x: Math.max(0, s.x - 8), y: s.y - 8, width: s.width + 16, height: s.height + 16 };
  }, move);
});
