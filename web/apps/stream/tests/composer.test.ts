import { describe, expect, it } from "vitest";
import { type Bar, Composer, STYLES } from "../src/composer";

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
    for (const b of run(new Composer(9), 2000)) {
      for (const m of b.melody) {
        expect(m.midi).toBeGreaterThanOrEqual(57);
        expect(m.midi).toBeLessThanOrEqual(84);
        expect(m.step).toBeGreaterThanOrEqual(0);
        expect(m.step).toBeLessThan(8);
      }
      for (const n of b.chord) expect(n).toBeGreaterThan(40);
      expect(b.bpm).toBeGreaterThanOrEqual(60);
      expect(b.bpm).toBeLessThanOrEqual(90);
    }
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
