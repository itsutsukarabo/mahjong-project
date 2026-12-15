import { describe, expect, it } from "vitest";
import { cleanName, inviteUrl, onlineNote, onlineTime, roomFromHash, seatNews, serverUrl } from "./online";

const at = (url: string) => new URL(url);

describe("the online entrance", () => {
  it("connects only to the server of this page or to this PC: no address can be given in the URL", () => {
    expect(serverUrl(at("https://mj.example/game.html?online=1"))).toBe("wss://mj.example/ws");
    expect(serverUrl(at("http://127.0.0.1:4192/game.html?port=8800"))).toBe("ws://127.0.0.1:8800/ws");
    for (const q of ["", "?online=0", "?port=evil.example", "?port=8800@evil.example", "?port=0", "?port=99999", "?server=wss://evil.example/ws", "?port="])
      expect(serverUrl(at(`https://mj.example/game.html${q}`)), q).toBeNull();
    // アプリ（app://）には、まだ入口を出さない
    expect(serverUrl({ protocol: "app:", host: "web", origin: "app://web", pathname: "/game.html", search: "?online=1" })).toBeNull();
  });
  it("puts the invite after #, and reads it back; nothing else of the URL goes along", () => {
    for (const u of ["https://mj.example/game.html?online=1&seed=0x5", "http://127.0.0.1:4192/game.html?port=8800&seat=1"]) {
      const url = new URL(inviteUrl(at(u), "0123456789ABCDEF"));
      expect(url.search).not.toContain("0123456789ABCDEF");
      expect(url.search).not.toMatch(/seed|seat/);
      expect(roomFromHash(url.hash)).toBe("0123456789ABCDEF");
      expect(serverUrl(url)).toBe(serverUrl(at(u)));
    }
    for (const h of ["", "#", "#room=", "#room=<b>", `#room=${"A".repeat(25)}`]) expect(roomFromHash(h)).toBeNull();
  });
  it("names and reasons", () => {
    expect(cleanName("  友人\u0000\u202e  ")).toBe("友人");
    expect(cleanName(" \n ")).toBe("");
    expect(onlineNote("no_room")).toContain("ありません");
    expect(onlineNote("protocol 11 is not 12: reload the page")).toContain("読み込み直して");
    expect(onlineNote("the server is stopping")).toContain("サーバーを止めます");
    expect(onlineNote("x")).toContain("x");
  });
});

describe("what the others are told about a seat", () => {
  it("a lost line, the stand-in after the time, and the return, each once", () => {
    const [on, off, sub, late] = [{ connected: true, standin: false }, { connected: false, standin: false }, { connected: false, standin: true }, { connected: true, standin: true }];
    expect(seatNews("B", on, off)).toBe("B さんの回線が切れました。持ち時間の間は戻るのを待ちます");
    expect([seatNews("B", off, sub), seatNews("B", on, late)]).toEqual(Array(2).fill("B さんの代わりに RuleBot が打ちます"));
    expect([seatNews("B", off, on), seatNews("B", sub, on), seatNews("B", late, on)]).toEqual(Array(3).fill("B さんが戻りました"));
    expect([seatNews("B", on, on), seatNews("B", sub, sub), seatNews("B", late, sub)]).toEqual([null, null, null]);
  });
});

describe("the time limit of an online game", () => {
  it("is always there: the chosen one, or 3.0 + 20.0 seconds when the setting is none or the rules' own", () => {
    const own = { enabled: true, per_action: 5, reserve: 10 };
    expect(onlineTime(own)).toBe(own);
    for (const t of [undefined, { enabled: false, per_action: 0, reserve: 0 }]) expect(onlineTime(t)).toEqual({ enabled: true, per_action: 3, reserve: 20 });
  });
});
