// 音の設定（GAME_UI §8.6-2）：BGM と効果音を別々に、消す・音量。その PC の localStorage に覚える
import { describe, expect, it, vi } from "vitest";
import { AudioSettings, DEFAULT_PREFS, type PrefsStorage, parsePatch } from "../src/settings";

const memory = (init: Record<string, string> = {}): PrefsStorage & { data: Record<string, string> } => {
  const data = { ...init };
  return { data, getItem: (k) => data[k] ?? null, setItem: (k, v) => void (data[k] = v) };
};

describe("audio settings", () => {
  it("starts from the defaults and remembers each channel separately (another screen has its own)", () => {
    const st = memory();
    const a = new AudioSettings("game", DEFAULT_PREFS, {}, st);
    expect(a.get()).toEqual({ bgm: { on: true, volume: 35 }, se: { on: true, volume: 35 } });
    expect(st.data).toEqual({});
    a.set("bgm", { volume: 60 });
    a.set("se", { on: false });
    expect(new AudioSettings("game", DEFAULT_PREFS, {}, st).get()).toEqual({ bgm: { on: true, volume: 60 }, se: { on: false, volume: 35 } });
    expect(new AudioSettings("stream", DEFAULT_PREFS, {}, st).get()).toEqual(DEFAULT_PREFS);
  });

  it("muting keeps the volume", () => {
    const a = new AudioSettings("game", DEFAULT_PREFS, {}, memory());
    a.set("bgm", { volume: 80 });
    a.set("bgm", { on: false });
    expect(a.get().bgm).toEqual({ on: false, volume: 80 });
    a.set("bgm", { on: true });
    expect(a.get().bgm).toEqual({ on: true, volume: 80 });
  });

  it("values from the URL win over the saved ones and are not saved", () => {
    const st = memory({ "mj-audio:stream": JSON.stringify({ bgm: { volume: 60 }, se: { volume: 10 } }) });
    const a = new AudioSettings("stream", DEFAULT_PREFS, { bgm: { volume: 20 } }, st);
    expect(a.get().bgm.volume).toBe(20);
    expect(a.get().se.volume).toBe(10);
    a.set("se", { volume: 5 });
    expect(JSON.parse(st.data["mj-audio:stream"]!)).toEqual({ bgm: { volume: 60 }, se: { volume: 5 } });
  });

  it("clamps to whole numbers in 0-100 and drops broken saved values", () => {
    const a = new AudioSettings("game", DEFAULT_PREFS, { se: { volume: 999 } }, memory());
    expect(a.get().se.volume).toBe(100);
    a.set("bgm", { volume: -5 });
    expect(a.get().bgm.volume).toBe(0);
    a.set("bgm", { volume: 33.4 });
    a.set("bgm", { volume: Number.NaN });
    expect(a.get().bgm.volume).toBe(33);
    for (const x of [null, "", "{", "null", "3", '"x"', '{"bgm":5}', '{"bgm":null}']) expect(parsePatch(x), String(x)).toEqual({});
    expect(parsePatch('{"bgm":{"on":"yes","volume":"9"},"se":{"volume":200,"x":1},"y":2}')).toEqual({ bgm: {}, se: { volume: 100 } });
  });

  it("works without a storage, and with one that throws", () => {
    const bad: PrefsStorage = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("full"); } };
    for (const st of [null, bad]) {
      const a = new AudioSettings("game", DEFAULT_PREFS, {}, st);
      a.set("bgm", { volume: 12 });
      expect(a.get().bgm.volume).toBe(12);
    }
  });

  it("tells the listeners until they leave", () => {
    const a = new AudioSettings("game", DEFAULT_PREFS, {}, null);
    const f = vi.fn();
    const off = a.onChange(f);
    a.set("se", { volume: 1 });
    expect(f).toHaveBeenCalledExactlyOnceWith({ bgm: { on: true, volume: 35 }, se: { on: true, volume: 1 } });
    off();
    a.set("se", { volume: 2 });
    expect(f).toHaveBeenCalledTimes(1);
  });
});
