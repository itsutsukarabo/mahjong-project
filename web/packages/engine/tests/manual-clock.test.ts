import { describe, expect, it } from "vitest";
import { ManualClock } from "../src/manual-clock";
import { PausableClock } from "../src/pacing";

describe("the clock that only the test moves", () => {
  it("stands still by itself; wakes the sleepers in order of time, with what they add in between", async () => {
    const c = new ManualClock();
    const seen: [string, number][] = [];
    void c.sleep(300).then(() => seen.push(["late", c.now()]));
    void (async () => {
      for (let i = 0; i < 4; i++) {
        await c.sleep(100);
        seen.push([`tick${i}`, c.now()]);
      }
    })();
    await new Promise((r) => setTimeout(r, 20));
    expect([c.now(), seen]).toEqual([0, []]);
    await c.advance(299);
    expect([c.now(), seen]).toEqual([299, [["tick0", 100], ["tick1", 200]]]);
    await c.advance(1);
    expect(seen.slice(2)).toEqual([["late", 300], ["tick2", 300]]);
    await c.next();
    expect([c.now(), seen.at(-1)]).toEqual([400, ["tick3", 400]]);
    // だれも眠っていなければ進まない
    await c.next();
    expect(c.now()).toBe(400);
  });

  it("keeps whole milliseconds, and works under the pausable clock of the game", async () => {
    const m = new ManualClock();
    const c = new PausableClock(m);
    let woke = false;
    void c.sleep(400.3).then(() => (woke = true));
    c.pause();
    await m.advance(1000);
    expect([woke, c.now()]).toEqual([false, 0]);
    c.resume();
    await m.advance(400);
    expect(woke).toBe(false);
    await m.advance(1);
    expect([woke, c.now()]).toEqual([true, 401]);
  });
});
