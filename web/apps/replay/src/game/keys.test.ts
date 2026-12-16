import { describe, expect, it } from "vitest";
import { DEFAULT_KEYS, KEY_ACTIONS, actionOf, assign, keyFromEvent, keyLabel, loadKeys, matches, saveKeys } from "./keys";

const ev = (code: string, mods: Partial<{ shiftKey: boolean; ctrlKey: boolean; altKey: boolean; metaKey: boolean }> = {}) => ({ code, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, ...mods });

describe("key bindings (GAME_UI 9.9, 9.21 K-1)", () => {
  it("the defaults are the table of 9.9, every action has its own key", () => {
    expect(KEY_ACTIONS.map((a) => DEFAULT_KEYS[a.action])).toEqual(["ArrowLeft", "ArrowRight", "Enter", "Space", "KeyA", "KeyR", "KeyF", "Shift+KeyF", "KeyP", "KeyK", "KeyC", "KeyN", "Shift+KeyN", "KeyQ", "KeyS", "Shift+Digit1", "Shift+Digit2", "Shift+Digit3", "Shift+Digit4"]);
    expect(new Set(Object.values(DEFAULT_KEYS)).size).toBe(KEY_ACTIONS.length);
  });

  it("matches by position, with Shift as part of the key; Enter also takes the keypad Enter; Ctrl/Alt never match", () => {
    expect(actionOf(DEFAULT_KEYS, ev("KeyN"))).toBe("nuki");
    expect(actionOf(DEFAULT_KEYS, ev("KeyN", { shiftKey: true }))).toBe("nukiAll");
    expect(actionOf(DEFAULT_KEYS, ev("NumpadEnter"))).toBe("decide");
    expect(actionOf(DEFAULT_KEYS, ev("KeyR", { ctrlKey: true }))).toBeNull();
    expect(matches("Shift+Digit1", ev("Digit1"))).toBe(false);
    expect(actionOf(DEFAULT_KEYS, ev("KeyA"), (a) => a !== "win")).toBeNull();
  });

  it("assigning a key that another action has swaps the two; a free key just moves", () => {
    const a = assign(DEFAULT_KEYS, "reach", "KeyA");
    expect(a.swapped).toBe("win");
    expect([a.bindings.reach, a.bindings.win]).toEqual(["KeyA", "KeyR"]);
    const b = assign(DEFAULT_KEYS, "reach", "KeyZ");
    expect(b.swapped).toBeNull();
    expect(b.bindings.reach).toBe("KeyZ");
    expect(new Set(Object.values(b.bindings)).size).toBe(KEY_ACTIONS.length);
  });

  it("refuses Esc, F11, Tab, Ctrl/Alt combinations, modifier keys alone and the IME switch key", () => {
    for (const e of [ev("Escape"), ev("F11"), ev("Tab"), ev("KeyA", { ctrlKey: true }), ev("Enter", { altKey: true }), ev("ShiftLeft", { shiftKey: true }), ev("Backquote"), ev("Lang1"), ev("")]) {
      expect("refused" in keyFromEvent(e)).toBe(true);
    }
    expect(keyFromEvent(ev("KeyZ", { shiftKey: true }))).toEqual({ key: "Shift+KeyZ" });
    expect(keyFromEvent(ev("F2"))).toEqual({ key: "F2" });
  });

  it("keeps only what differs from the defaults, and reads it back; broken or clashing values fall back without two actions on one key", () => {
    const b = assign(assign(DEFAULT_KEYS, "reach", "KeyA").bindings, "pass", "KeyX").bindings;
    const text = saveKeys(b);
    expect(JSON.parse(text)).toEqual({ win: "KeyR", reach: "KeyA", pass: "KeyX" });
    expect(loadKeys(text)).toEqual(b);
    expect(loadKeys("{not json")).toEqual(DEFAULT_KEYS);
    expect(loadKeys(null)).toEqual(DEFAULT_KEYS);
    const bad = loadKeys(JSON.stringify({ reach: "Escape", pon: 3, nope: "KeyZ", kan: "KeyA", win: "KeyA" }));
    expect(bad.reach).toBe("KeyR");
    expect(bad.pon).toBe("KeyP");
    expect(new Set(Object.values(bad)).size).toBe(KEY_ACTIONS.length);
  });

  it("labels: letters and digits as they are, Shift as ⇧ on the buttons, arrows as arrows", () => {
    expect(["KeyA", "Shift+KeyN", "Digit1", "ArrowLeft", "Space", "Numpad3"].map((k) => keyLabel(k, true))).toEqual(["A", "⇧N", "1", "←", "Space", "テンキー 3"]);
    expect(keyLabel("Shift+Digit2")).toBe("Shift+2");
    expect(keyLabel("Semicolon", false, new Map([["Semicolon", "+"]]))).toBe("+");
  });
});
