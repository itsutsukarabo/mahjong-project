// S8（オーナー 2027-01-02 18:25 の答え b）：名前の表にある GPU なら 3D、ない名前・分からない物は 2D と 1 行の知らせ、利用者の選びは覚えて次からそのまま
import { describe, expect, it } from "vitest";
import { RECOMMENDED_GPUS, VIEW_KEY, VIEW_NOTICE, benchLine, benchSummary, decideView, gpuListed, gpuName, rememberView, rememberedView } from "../src/index";

const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), m };
};
const TABLE = ["Test GPU 9000"];

describe("the GPU name table", () => {
  it("is empty at first: every device opens in 2D with the one line until the owner adds measured names", () => {
    expect(RECOMMENDED_GPUS).toEqual([]);
    expect(decideView({ chosen: null, gpu: "ANGLE (Vendor, Some GPU Direct3D11)" })).toEqual({ mode: "2d", notice: VIEW_NOTICE, why: "unlisted" });
  });
  it("opens in 3D when the renderer names a GPU in the table (case does not matter)", () => {
    expect(decideView({ chosen: null, gpu: "ANGLE (Vendor, test gpu 9000 Direct3D11 vs_5_0)", table: TABLE })).toEqual({ mode: "3d", notice: null, why: "listed" });
  });
  it("opens in 2D with the one line for a name not in the table, and for a device whose GPU cannot be told", () => {
    expect(decideView({ chosen: null, gpu: "Other GPU 100", table: TABLE })).toEqual({ mode: "2d", notice: VIEW_NOTICE, why: "unlisted" });
    expect(decideView({ chosen: null, gpu: null, table: TABLE })).toEqual({ mode: "2d", notice: VIEW_NOTICE, why: "unknown" });
    expect(VIEW_NOTICE).toBe("この端末は 3D の推奨の表にありません。2D で開きました（設定で 3D に切り替えられます）");
  });
  it("an empty entry matches nothing", () => {
    expect(gpuListed("Any GPU", ["", "  "])).toBe(false);
  });
});

describe("the user's own choice", () => {
  it("is remembered and opens the same way next time, before the table, and can be taken back", () => {
    const s = memory();
    expect(rememberedView(s)).toBe(null);
    rememberView(s, "3d");
    expect(s.m.get(VIEW_KEY)).toBe("3d");
    expect(decideView({ chosen: rememberedView(s), gpu: "Other GPU 100", table: TABLE })).toEqual({ mode: "3d", notice: null, why: "chosen" });
    rememberView(s, "2d");
    expect(decideView({ chosen: rememberedView(s), gpu: "ANGLE (test gpu 9000)", table: TABLE })).toEqual({ mode: "2d", notice: null, why: "chosen" });
    rememberView(s, null);
    expect(decideView({ chosen: rememberedView(s), gpu: "ANGLE (test gpu 9000)", table: TABLE }).why).toBe("listed");
  });
  it("ignores an unknown stored value and a storage that throws", () => {
    const s = memory();
    s.m.set(VIEW_KEY, "4d");
    expect(rememberedView(s)).toBe(null);
    const bad = { getItem: () => { throw new Error("x"); }, setItem: () => { throw new Error("x"); }, removeItem: () => { throw new Error("x"); } };
    expect(rememberedView(bad)).toBe(null);
    expect(() => rememberView(bad, "3d")).not.toThrow();
  });
});

describe("reading the GPU name", () => {
  it("reads UNMASKED_RENDERER, and is null without the extension", () => {
    const gl = (name: unknown, ext = true) => ({ getExtension: () => (ext ? { UNMASKED_RENDERER_WEBGL: 37446 } : null), getParameter: (p: number) => (p === 37446 ? name : null) });
    expect(gpuName(gl(" Test GPU 9000 "))).toBe("Test GPU 9000");
    expect(gpuName(gl("x", false))).toBe(null);
    expect(gpuName(gl(""))).toBe(null);
    expect(gpuName(null)).toBe(null);
  });
});

describe("the bench line", () => {
  it("gives the median, the 95% point and the dropped frames in one line", () => {
    const iv = [...Array(95).fill(16), 17, 17, 17, 40, 50];
    const r = benchSummary(iv);
    expect(r).toEqual({ frames: 100, medianMs: 16, p95Ms: 16, dropped: 2 });
    expect(benchLine(r, { gpu: "Test GPU 9000", screen: { w: 1920, h: 1080, dpr: 1 }, seconds: 30 })).toBe("bench3d v1 | gpu=Test GPU 9000 | screen=1920x1080@1 | seconds=30 | frames=100 | median_ms=16.00 | p95_ms=16.00 | dropped=2");
    expect(benchSummary([])).toEqual({ frames: 0, medianMs: 0, p95Ms: 0, dropped: 0 });
  });
});
