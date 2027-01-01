// 部屋のルールの知らせの大きさ（GAME_PROTOCOL §5.6 第37版、オーナー 2027-01-01 23:15）：画面が送る前に測る大きさ（setRulesBytes）は、
// 受け口が実際に送る文字列を UTF-8 にした長さと同じ。上限は種類ごと（set_rules 64 KB、ほかは 16 KB）
import { afterEach, describe, expect, it, vi } from "vitest";
import { MESSAGE_MAX_BYTES, messageBytes, messageMaxBytes, OnlineClient, SET_RULES_MAX_BYTES } from "../src/online";

/** 送った文字列を集めるだけの WebSocket */
class FakeSocket extends EventTarget {
  static last: FakeSocket | null = null;
  readyState = 1;
  sent: string[] = [];
  constructor(_url: string) {
    super();
    FakeSocket.last = this;
  }
  send(s: string): void {
    this.sent.push(s);
  }
  close(): void {}
  /** サーバーからの中身 */
  say(m: object): void {
    this.dispatchEvent(Object.assign(new Event("message"), { data: JSON.stringify(m) }));
  }
}

afterEach(() => vi.unstubAllGlobals());

describe("the size of set_rules", () => {
  it("is measured as the very string the client sends (UTF-8), with the member key; the limits are by type", () => {
    vi.stubGlobal("WebSocket", FakeSocket);
    const c = new OnlineClient("ws://x/ws", "test");
    const ws = FakeSocket.last!;
    ws.say({ type: "entered", member_key: "鍵".repeat(10), member: 0, room: "ABC" });
    const rules = { base: "tenhou-yonma" as const, edits: { "tiles.set": [{ tile: "5p", color: "gold", count: 2, effects: [[1, 2]] }], 名前: "全角の字" } };
    c.setRules(rules);
    const sent = ws.sent.at(-1)!;
    expect(JSON.parse(sent)).toMatchObject({ type: "set_rules", rules });
    expect(c.setRulesBytes(rules)).toBe(new TextEncoder().encode(sent).length);
    expect(c.setRulesBytes(rules)).toBeGreaterThan(sent.length); // 全角の字は 3 バイト
    expect(messageBytes(sent)).toBe(c.setRulesBytes(rules));
    expect([messageMaxBytes("set_rules"), messageMaxBytes("sit"), messageMaxBytes("hello")]).toEqual([SET_RULES_MAX_BYTES, MESSAGE_MAX_BYTES, MESSAGE_MAX_BYTES]);
    expect([MESSAGE_MAX_BYTES, SET_RULES_MAX_BYTES]).toEqual([16384, 65536]);
    c.close();
  });
});
