// 画面 → サーバーの中身（src/messages.ts）：大きさ・形・知らない種類と欄を拒む、待ちの範囲（pacing）はどの種類でも受けない、数の上限（行動の番・番号・選択肢の確かめは match.test.ts）
import { describe, expect, it } from "vitest";
import { Budget, EDITS_MAX, MESSAGE_MAX_BYTES, parseClient, SET_RULES_MAX_BYTES, WIRE_MAX_BYTES } from "../src/messages.ts";
import { bigRules } from "./big-rules.ts";

const ok = (m: unknown) => parseClient(JSON.stringify(m));
const KEY = "k".repeat(43);
const P = "0123456789abcdef0123456789abcdef";

const TIME = { enabled: true, per_action: 10, reserve: 20 };

describe("parseClient", () => {
  it("accepts every kind in its shape", () => {
    for (const m of [
      { type: "hello", protocol: 12, screen: "abc1234" },
      { type: "create", name: "主", player: P },
      { type: "create", name: "主", player: P, password: "p" },
      { type: "enter", room: "ABCD", name: "友人", player: P },
      { type: "rejoin", room: "ABCD", member_key: KEY },
      { type: "sit", member_key: KEY, seat: 2 },
      { type: "stand", member_key: KEY },
      { type: "set_rules", member_key: KEY, rules: "fever-sanma", length: "single", time: TIME },
      { type: "set_rules", member_key: KEY, rules: { base: "tenhou-sanma", edits: { "time.enabled": true, "time.per_action": 5 } } },
      { type: "set_rules", member_key: KEY, rules: { base: "tenhou-yonma", edits: {} }, length: "tonpuu", time: TIME },
      { type: "set_seat", member_key: KEY, seat: 1, spec: { kind: "ai", model: "s3c@u150" } },
      { type: "set_seat", member_key: KEY, seat: 1, spec: { kind: "ai", model: null } },
      { type: "set_seat", member_key: KEY, seat: 0, spec: { kind: "open" } },
      { type: "pass_host", member_key: KEY, to: 1 },
      { type: "start", member_key: KEY },
      { type: "start_ok", seat_key: KEY },
      { type: "act", seat_key: KEY, action: "5p", decision: 3 },
      { type: "act", seat_key: KEY, action: "pass", decision: 3, screen_ms: 812.5, mode_ms: 0, by: "auto" },
      { type: "nuki", seat_key: KEY, tiles: "all", decision: 4 },
      { type: "nuki", seat_key: KEY, tiles: ["kita:tsumogiri", "kita"], decision: 4 },
      { type: "shown", seat_key: KEY, decision: 4 },
      { type: "auto", seat_key: KEY, auto: { autoWin: true, noCalls: false, autoDiscard: true, autoNuki: false } },
      { type: "log", member_key: KEY },
      { type: "log", member_key: KEY, game_id: "online-20261220-abcd" },
      { type: "again", member_key: KEY },
      { type: "to_lobby", member_key: KEY },
      { type: "win_ok", seat_key: KEY, kyoku_idx: 0, event_idx: 83 },
      { type: "back", seat_key: KEY },
      { type: "leave", seat_key: KEY },
    ])
      expect(ok(m)).toEqual({ ok: true, msg: m });
  });
  it("refuses the kinds that only the local Worker takes (selfplay, rebuild, verify_model) and unknown kinds", () => {
    for (const type of ["selfplay", "rebuild", "verify_model", "timing", "timing_log", "pause", "check_models", "__proto__", "constructor", "toString"]) expect(ok({ type }).ok, type).toBe(false);
    expect(ok({}).ok).toBe(false);
    expect(ok([]).ok).toBe(false);
    expect(ok(null).ok).toBe(false);
  });
  it("refuses fields that are not in the shape — a seat number from the screen above all", () => {
    expect(ok({ type: "act", seat_key: KEY, action: "5p", decision: 3, seat: 1 })).toEqual({ ok: false, error: "unknown field seat" });
    expect(ok({ type: "enter", room: "A", name: "a", player: P, seat: 0 }).ok).toBe(false);
    // 作る時に席・ルールは受けない（② で決める）
    expect(ok({ type: "create", name: "a", player: P, rules: "tenhou-sanma" })).toEqual({ ok: false, error: "unknown field rules" });
    expect(ok({ type: "set_seat", member_key: KEY, seat: 1, spec: { kind: "human" } }).ok).toBe(false);
    expect(ok({ type: "set_seat", member_key: KEY, seat: 1, spec: { kind: "open", model: null } }).ok).toBe(false);
    // 席の番号の上限は部屋のルールの人数で決まる（rooms.ts・hub.ts が確かめる：四麻なら席 3 もある）。形の確かめは 0 以上の整数だけ
    expect(ok({ type: "set_seat", member_key: KEY, seat: 3, spec: { kind: "open" } }).ok).toBe(true);
    expect(ok({ type: "set_seat", member_key: KEY, seat: 1.5, spec: { kind: "open" } }).ok).toBe(false);
    expect(ok({ type: "sit", member_key: KEY, seat: -1 }).ok).toBe(false);
    // 席の鍵で部屋の操作はできない（欄の名前から違う）
    expect(ok({ type: "start", seat_key: KEY })).toEqual({ ok: false, error: "unknown field seat_key" });
    // 牌譜も入室の鍵で（F3：② の一覧から、座っていなかった人も取れる）。席の鍵では取れない
    expect(ok({ type: "log", seat_key: KEY })).toEqual({ ok: false, error: "unknown field seat_key" });
    expect(ok({ type: "log", member_key: KEY, game_id: "" })).toEqual({ ok: false, error: "bad game_id" });
    expect(ok({ type: "again", member_key: KEY, seat: 0 })).toEqual({ ok: false, error: "unknown field seat" });
    // 切り替えは 4 つの真偽値だけ（足りない・多い・真偽値でない形は断る）
    for (const auto of [{ autoWin: true }, { autoWin: true, noCalls: false, autoDiscard: true, autoNuki: false, extra: true }, { autoWin: 1, noCalls: false, autoDiscard: true, autoNuki: false }, null, []]) expect(ok({ type: "auto", seat_key: KEY, auto }).ok).toBe(false);
  });
  it("takes no waiting range from a screen: pacing is refused in every kind (one person could speed up or slow down the others)", () => {
    const pacing = { afterDiscard: [0, 0], turn: [0, 0], replacement: [0, 0] };
    for (const m of [
      { type: "hello", protocol: 12, screen: "x" },
      { type: "create", name: "a", player: P },
      { type: "enter", room: "A", name: "a", player: P },
      { type: "start", member_key: KEY },
      { type: "set_rules", member_key: KEY, rules: "tenhou-sanma", length: "single", time: TIME },
      { type: "act", seat_key: KEY, action: "5p", decision: 0 },
      { type: "win_ok", seat_key: KEY, kyoku_idx: 0, event_idx: 1 },
    ]) {
      expect(ok(m).ok).toBe(true);
      expect(ok({ ...m, pacing })).toEqual({ ok: false, error: "unknown field pacing" });
    }
  });
  it("the next-kyoku button is gone (the friend flow F2): next_kyoku is an unknown type", () => {
    expect(ok({ type: "next_kyoku", seat_key: KEY })).toEqual({ ok: false, error: 'unknown type "next_kyoku"' });
  });
  it("refuses wrong types, missing fields, broken JSON and messages over the size limit", () => {
    expect(ok({ type: "act", seat_key: KEY, action: "5p" })).toEqual({ ok: false, error: "missing decision" });
    expect(ok({ type: "act", seat_key: KEY, action: "5p", decision: -1 }).ok).toBe(false);
    expect(ok({ type: "win_ok", seat_key: KEY, kyoku_idx: 0 })).toEqual({ ok: false, error: "missing event_idx" });
    expect(ok({ type: "win_ok", seat_key: KEY, kyoku_idx: 0, event_idx: "83" })).toEqual({ ok: false, error: "bad event_idx" });
    expect(ok({ type: "act", seat_key: KEY, action: "5p", decision: 1.5 }).ok).toBe(false);
    expect(ok({ type: "act", seat_key: KEY, action: "", decision: 1 }).ok).toBe(false);
    expect(ok({ type: "act", seat_key: 5, action: "5p", decision: 1 }).ok).toBe(false);
    expect(ok({ type: "hello", protocol: "12", screen: "x" }).ok).toBe(false);
    expect(ok({ type: "set_rules", member_key: KEY, rules: "tenhou-sanma", length: "tonpu", time: TIME }).ok).toBe(false);
    // プレイヤーの番号は 16 進 32 字だけ
    for (const player of ["0".repeat(31), "0".repeat(33), "G".repeat(32), "A".repeat(32), 5]) expect(ok({ type: "create", name: "a", player }).ok).toBe(false);
    expect(ok({ type: "act", seat_key: KEY, action: "5p", decision: 1, screen_ms: -1 }).ok).toBe(false);
    expect(ok({ type: "act", seat_key: KEY, action: "5p", decision: 1, by: "nuki" }).ok).toBe(false);
    for (const tiles of ["some", [], ["kita"], Array(15).fill("kita"), [1, 2]]) expect(ok({ type: "nuki", seat_key: KEY, tiles, decision: 1 }).ok).toBe(false);
    // なし・省略も断る（オンラインには必ずある）
    for (const time of [undefined, null, 5, {}, { enabled: false, per_action: 5, reserve: 20 }, { enabled: true, per_action: -1, reserve: 0 }, { enabled: true, per_action: 1, reserve: 1, x: 1 }])
      expect(ok({ type: "set_rules", member_key: KEY, rules: "tenhou-sanma", length: "single", time }).ok).toBe(false);
    // 第24版の {base, edits}：欄は base と edits だけ、基本は知っている名前、edits は項目の数まで（値はエンジンが確かめる）
    for (const rules of [{ base: "tenhou-sanma" }, { base: "mahjong", edits: {} }, { base: "tenhou-sanma", edits: [] }, { base: "tenhou-sanma", edits: {}, v: 1 }, { base: "tenhou-sanma", edits: { "": 1 } }, { base: "tenhou-sanma", edits: Object.fromEntries(Array.from({ length: EDITS_MAX + 1 }, (_, i) => [`k${i}`, 1])) }, null, 5])
      expect(ok({ type: "set_rules", member_key: KEY, rules }).ok).toBe(false);
    // 名前の形は、移る間の古い形なので長さも持ち時間も要る
    expect(ok({ type: "set_rules", member_key: KEY, rules: "tenhou-sanma", time: TIME })).toEqual({ ok: false, error: "missing length" });
    expect(ok({ type: "set_rules", member_key: KEY, rules: "tenhou-sanma", length: "single" })).toEqual({ ok: false, error: "missing time" });
    expect(parseClient("{").ok).toBe(false);
    const big = JSON.stringify({ type: "enter", room: "A", player: "0".repeat(32), name: "x".repeat(MESSAGE_MAX_BYTES) });
    expect(parseClient(big)).toEqual({ ok: false, error: `enter too large (${Buffer.byteLength(big)} > ${MESSAGE_MAX_BYTES} bytes)` });
    expect(parseClient(Buffer.from(big)).ok).toBe(false);
  });

  it("the limits by type (GAME_PROTOCOL 37, owner 2027-01-01 23:15): set_rules up to 64 KB, the others 16 KB, anything over 64 KB before reading it", () => {
    expect([MESSAGE_MAX_BYTES, SET_RULES_MAX_BYTES, WIRE_MAX_BYTES]).toEqual([16384, 65536, 65536]);
    // 16 KB を越え 64 KB に収まる正しいルール（牌の設定の全部の行と全部の効果）は受ける
    const rules = bigRules();
    const text = JSON.stringify({ type: "set_rules", member_key: KEY, rules });
    const bytes = Buffer.byteLength(text);
    expect(bytes).toBeGreaterThan(MESSAGE_MAX_BYTES);
    expect(bytes).toBeLessThan(SET_RULES_MAX_BYTES);
    expect(parseClient(text)).toEqual({ ok: true, msg: { type: "set_rules", member_key: KEY, rules } });
    // 同じ大きさのほかの種類は、その種類の上限で断る（種類と大きさと上限を言う）
    const other = JSON.stringify({ type: "sit", member_key: "k".repeat(bytes - 40), seat: 0 });
    expect(parseClient(other)).toEqual({ ok: false, error: `sit too large (${Buffer.byteLength(other)} > ${MESSAGE_MAX_BYTES} bytes)` });
    // 64 KB を越えるものは、種類を読む前に断る（受け口の maxPayload と同じ値）
    const huge = JSON.stringify({ type: "set_rules", member_key: KEY, rules: { base: "tenhou-yonma", edits: { "tiles.set": "x".repeat(SET_RULES_MAX_BYTES) } } });
    expect(parseClient(huge)).toEqual({ ok: false, error: `too large (${Buffer.byteLength(huge)} > ${WIRE_MAX_BYTES} bytes)` });
  });
});

describe("Budget", () => {
  it("allows a burst, then the rate per second", () => {
    let now = 0;
    const b = new Budget(2, 3, () => now);
    expect([b.take(), b.take(), b.take(), b.take()]).toEqual([true, true, true, false]);
    now = 500;
    expect([b.take(), b.take()]).toEqual([true, false]);
  });
});
