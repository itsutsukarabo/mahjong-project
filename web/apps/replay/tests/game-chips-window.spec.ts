// 祝儀のあるルールの結果の窓（GAME_PROTOCOL §5.8 第30版、S1-h の A1、オーナー 2026-12-30）：局の最後の和了・流局の窓は、kyoku_end まで届いてから開き、
// 窓に同じ局の kyoku_end の祝儀を出す（枚数が動いた局だけ）。窓の間、卓は和了・流局の時点のまま（kyoku_end の時点へ進めない）。祝儀のないルールは今までどおり
import type { Page } from "@playwright/test";
import { expect, hang, test } from "./guard";
import { onFailure } from "./game-actions";

test.use(onFailure);

/** 1 人の対局（天鳳三麻の半荘、相手は RuleBot、窓あり）。edits は詳細設定 */
async function open(page: Page, edits: Record<string, unknown>) {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.addInitScript((e) => localStorage.setItem("game.ruleEdits", JSON.stringify({ base: "tenhou-sanma", edits: e })), edits);
  await page.goto("/game.html?seed=0x7&seat=0&botdelay=0&anim=0&winwait=2000&winanim=0&hideseed=1&time=none&autostart=1&rules=tenhou-sanma&length=hanchan");
  await page.evaluate(() => window.__game.ready);
}

/** 窓ごとに見たもの */
interface Seen {
  kyoku_idx: number;
  event_idx: number;
  /** 窓の時に届いていた最後の行の種類 */
  last: string;
  /** 卓が描いている時点の行の種類 */
  board: string;
  /** その局の kyoku_end の祝儀の移動（届いていれば） */
  deltas: number[] | null;
  chipsBox: number;
}

/** 最後まで打ち、窓ごとに Seen を集める（人の席は和了できれば和了、ほかは出された選択肢の最後） */
async function playAll(page: Page): Promise<Seen[]> {
  const seen: Seen[] = [];
  for (let n = 0; n < 400; n++) {
    const x = await page
      .waitForFunction(
        () => {
          const g = window.__game;
          const w = g.resultWindow();
          if (w) return w.open && document.querySelector("#winOk:not([disabled])") ? { kind: "win" as const } : null;
          if (g.over()) return { kind: "over" as const };
          return g.choices() ? { kind: "choose" as const } : null;
        },
        null,
        { timeout: hang(60_000) },
      )
      .then((h) => h.jsonValue());
    if (x!.kind === "over") return seen;
    if (x!.kind === "win") {
      seen.push(
        await page.evaluate(() => {
          const g = window.__game;
          const w = g.resultWindow()!;
          const lines = g.lines() as { type: string; kyoku_idx?: number; chips?: { deltas: number[] } }[];
          const end = lines.find((l) => l.type === "kyoku_end" && l.kyoku_idx === w.kyoku_idx);
          return { kyoku_idx: w.kyoku_idx, event_idx: w.event_idx, last: lines.at(-1)!.type, board: g.view()!.event_type, deltas: end?.chips?.deltas ?? null, chipsBox: document.querySelectorAll("#table .result-chips").length };
        }),
      );
      await page.locator("#winOk").click();
      await expect.poll(() => page.evaluate(() => window.__game.resultWindow()?.event_idx ?? null)).not.toBe(seen.at(-1)!.event_idx);
      continue;
    }
    await page.evaluate(() => {
      const ch = window.__game.choices()!;
      window.__game.act(ch.find((c) => /^(tsumo|ron|hora)/.test(c)) ?? ch.at(-1)!);
    });
  }
  throw new Error("the game did not end");
}

test("with chips: the last window of a kyoku comes with its kyoku_end and shows the chips of that kyoku only when they moved; the board stays on the win", async ({ page }) => {
  test.setTimeout(hang(300_000));
  await open(page, { "table.length": "hanchan", "chips.enabled": true });
  const seen = await playAll(page);
  expect(seen.length).toBeGreaterThan(3);
  for (const s of seen) {
    // 天鳳三麻には局の途中の和了の窓がない。同時のロンの 1 人目の窓だけは局の途中（kyoku_end はまだ来ず、祝儀も出さない）
    expect(s.board === "hora" || s.board === "ryukyoku", JSON.stringify(s)).toBe(true);
    if (s.last === "hora" && s.deltas === null) {
      expect(s.chipsBox, JSON.stringify(s)).toBe(0);
      continue;
    }
    expect(s.last, JSON.stringify(s)).toBe("kyoku_end");
    const moved = !!s.deltas && s.deltas.some((d) => d !== 0);
    expect(s.chipsBox, JSON.stringify(s)).toBe(moved ? 1 : 0);
  }
  // この種・この打ち方では、祝儀の動く局がある（赤 5 か裏ドラか一発の和了）
  expect(seen.some((s) => s.chipsBox === 1), JSON.stringify(seen)).toBe(true);
});

test("without chips: the windows are as before (the last line is the win or the draw, kyoku_end comes after OK), and no chips box", async ({ page }) => {
  test.setTimeout(hang(300_000));
  await open(page, { "table.length": "hanchan" });
  const seen = await playAll(page);
  expect(seen.length).toBeGreaterThan(3);
  for (const s of seen) {
    expect([s.last === "hora" || s.last === "ryukyoku", s.board === s.last, s.chipsBox], JSON.stringify(s)).toEqual([true, true, 0]);
  }
});
