import { describe, expect, it } from "vitest";
import { type Bar, Composer, STYLES, bgmTone } from "../src/composer";

const run = (c: Composer, n: number): Bar[] => Array.from({ length: n }, () => c.next());
const sig = (b: Bar) => `${b.chord.join(",")}|${b.melody.map((m) => `${m.step}:${m.midi}:${m.len}`).join(",")}`;

describe("BGM composer (STREAM_UI 3.9)", () => {
  it("is reproducible from a seed", () => {
    expect(run(new Composer(5), 64).map(sig)).toEqual(run(new Composer(5), 64).map(sig));
    expect(run(new Composer(5), 64).map(sig)).not.toEqual(run(new Composer(6), 64).map(sig));
  });

  it("does not loop over three hours (no repeated 8-bar phrase)", () => {
    // 72 bpm・4 拍で 1 小節 約 3.3 秒：3 時間 ≈ 3300 小節
    const bars = run(new Composer(42), 3300);
    const phrases = new Set<string>();
    let repeats = 0;
    for (let i = 0; i + 8 <= bars.length; i += 8) {
      const p = bars.slice(i, i + 8).map(sig).join("/");
      if (phrases.has(p)) repeats++;
      phrases.add(p);
    }
    expect(repeats).toBe(0);
  });

  it("switches between several moods over time", () => {
    const bars = run(new Composer(7, 180), 3300);
    const used = new Set(bars.map((b) => b.style));
    expect(used.size).toBe(STYLES.length);
    // 雰囲気は 180 小節ごとにしか替わらない
    for (let i = 1; i < bars.length; i++) if (bars[i]!.style !== bars[i - 1]!.style) expect(i % 180).toBe(0);
  });

  it("keeps notes in a comfortable range and steps of eighth notes", () => {
    // 音符ごとに expect を呼ぶと 1 万回を超え、混んだ PC で 5 秒の上限を超えた（push の検査 2026-12-25）。
    // 確かめる中身は同じまま、外れた所を集めて最後に 1 回だけ確かめる（上限は変えない。D-169）
    const bad: string[] = [];
    run(new Composer(9), 2000).forEach((b, i) => {
      for (const m of b.melody) {
        if (!(m.midi >= 57 && m.midi <= 84)) bad.push(`bar ${i} melody midi ${m.midi}`);
        if (!(m.step >= 0 && m.step < 8)) bad.push(`bar ${i} melody step ${m.step}`);
      }
      for (const n of b.chord) if (!(n > 40)) bad.push(`bar ${i} chord ${n}`);
      if (!(b.bpm >= 60 && b.bpm <= 90)) bad.push(`bar ${i} bpm ${b.bpm}`);
    });
    expect(bad).toEqual([]);
  });

  it("reacts to game events: riichi adds tension, hora closes on the tonic", () => {
    const c = new Composer(3, 1000, "calm");
    run(c, 5);
    c.cue("riichi");
    const t = run(c, 6);
    expect(t.slice(0, 4).every((b) => b.tension && b.pedal !== null)).toBe(true);
    expect(t[4]!.tension).toBe(false);
    c.cue("hora");
    const h = c.next();
    expect(h.cadence).toBe(true);
    expect(h.kick.every((v) => v === 0)).toBe(true);
    expect(c.next().cadence).toBe(false);
  });
});

// 明るさの案（2026-12-12 オーナー：落ち着いたまま少し明るく。?bgmtone=。STREAM_UI §3.9）
describe("BGM brightness proposals (bgmtone)", () => {
  const minorShare = (bars: ReturnType<typeof run>) => {
    const m = bars.filter((b) => !b.cadence && !b.tension && (((b.chord[1]! - b.chord[0]!) % 12) + 12) % 12 === 3).length;
    return m / bars.filter((b) => !b.cadence && !b.tension).length;
  };
  const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
  it("the stream plays b unless ?bgmtone= says now, a or c (owner's choice 2026-12-12)", () => {
    expect(bgmTone(null)).toBe("b");
    expect(bgmTone("b")).toBe("b");
    expect(bgmTone("x")).toBe("b");
    for (const v of ["now", "a", "c"] as const) expect(bgmTone(v)).toBe(v);
  });
  it("now is exactly the current music (same seed, same bars)", () => {
    expect(run(new Composer(5), 200).map(sig)).toEqual(run(new Composer(5, 180, undefined, "now"), 200).map(sig));
  });
  for (const mood of ["calm", "night", "dawn"]) {
    it(`${mood}: the proposals lower the share of minor chords; b and c voice the chords higher and add no minor 7th on minor chords`, () => {
      const share: Record<string, number> = {};
      const low: Record<string, number> = {};
      for (const t of ["now", "a", "b", "c"] as const) {
        const bars = run(new Composer(11, 100000, mood, t), 2000);
        share[t] = minorShare(bars);
        low[t] = avg(bars.map((b) => Math.min(...b.chord)));
        if (t === "b" || t === "c") {
          for (const b of bars) {
            expect(Math.min(...b.chord)).toBeGreaterThanOrEqual(55);
            // 短和音（根音から短 3 度）に短 7 度（根音から 10 半音）を足さない
            const r = b.chord[0]! % 12;
            const rel = b.chord.map((c) => (((c - r) % 12) + 12) % 12);
            if (!b.tension && rel.includes(3) && rel.includes(7)) expect(rel).not.toContain(10);
          }
        }
      }
      console.log(`${mood}: minor-chord share ${JSON.stringify(Object.fromEntries(Object.entries(share).map(([k, v]) => [k, Math.round(v * 100)])))} %, lowest chord note ${JSON.stringify(Object.fromEntries(Object.entries(low).map(([k, v]) => [k, Math.round(v * 10) / 10])))}`);
      expect(share.a!).toBeLessThan(share.now!);
      expect(low.b!).toBeGreaterThan(low.now!);
    });
  }
  it("the night mood becomes a major-key evening in the proposals", () => {
    expect(new Composer(1, 100000, "night", "now").style.scale).toEqual([0, 2, 3, 5, 7, 8, 10]);
    const c = new Composer(1, 100000, "night", "a");
    expect(c.style.label).toBe("夕方");
    expect(c.style.scale).toEqual([0, 2, 4, 5, 7, 9, 11]);
    expect(c.style.bpm).toEqual([62, 68]);
  });
});
