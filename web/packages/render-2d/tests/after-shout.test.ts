// 抜きからのフィーバーリーチの 2 つ目の掛け声（REPLAY_UI §5.2）：1 つ目の間に置き場が作り直されても（固定レイアウトは描くたびに
// [data-shout] を作り直す。対戦の画面では嶺上のツモが 0.25 秒後に描かれる）、2 つ目はその席の今の置き場に出る。
// 本物の画面での形は apps/stream の tests/fever-reach.spec.ts
import { describe, expect, it } from "vitest";
import { afterShout } from "../src/anim";

/** 置き場の代わり：isConnected と席の番号だけ */
const anchorOf = (seat: number) => ({ seat, isConnected: true }) as unknown as HTMLElement & { seat: number; isConnected: boolean };

/** root の代わり：querySelector が今の置き場の表を引く */
function fakeRoot() {
  const anchors = new Map<number, ReturnType<typeof anchorOf>>();
  const root = {
    querySelector: (sel: string) => {
      const m = /^\[data-shout="(\d+)"\]$/.exec(sel);
      return (m && anchors.get(Number(m[1]))) ?? null;
    },
  } as unknown as ParentNode;
  /** 描き直し：前の置き場は外れ、新しい置き場に替わる */
  const redraw = (seat: number) => {
    const old = anchors.get(seat);
    if (old) old.isConnected = false;
    const a = anchorOf(seat);
    anchors.set(seat, a);
    return a;
  };
  return { root, anchors, redraw };
}

describe("afterShout (the second call after a kita that starts fever)", () => {
  it("shows the second call on the seat's current anchor even when the anchor was rebuilt during the first", () => {
    const { root, redraw } = fakeRoot();
    const before = redraw(1);
    redraw(0);
    const first = new EventTarget();
    const shown: unknown[] = [];
    afterShout(first, root, 1, (a) => shown.push(a));
    const after = redraw(1); // 1 つ目の間の描き直し（嶺上のツモ）
    expect(shown).toEqual([]);
    first.dispatchEvent(new Event("finish"));
    expect(shown).toEqual([after]);
    expect(shown[0]).not.toBe(before);
  });

  it("shows it once, on the same anchor when nothing was redrawn, and also when the first is cancelled", () => {
    const { root, redraw } = fakeRoot();
    const a = redraw(2);
    const first = new EventTarget();
    const shown: unknown[] = [];
    afterShout(first, root, 2, (x) => shown.push(x));
    first.dispatchEvent(new Event("cancel"));
    first.dispatchEvent(new Event("finish"));
    expect(shown).toEqual([a]);
  });

  it("shows nothing when the seat has no anchor any more (the table was closed)", () => {
    const { root, anchors, redraw } = fakeRoot();
    redraw(0);
    const first = new EventTarget();
    const shown: unknown[] = [];
    afterShout(first, root, 0, (x) => shown.push(x));
    anchors.get(0)!.isConnected = false;
    first.dispatchEvent(new Event("finish"));
    anchors.clear();
    expect(shown).toEqual([]);
  });
});
