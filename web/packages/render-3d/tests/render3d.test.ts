// D1a（GAME_UI §10.3.7・§10.3.8 (1)）：3D の卓の枠・カメラ・牌の場所・置き場所の表。Three.js を使わず、計算だけを確かめる
import { readFileSync } from "node:fs";
import type { SeatView, TableView } from "@mj/log-types";
import { FIXED_2D, fixedAnchors } from "@mj/render-2d";
import { placeKey } from "@mj/table-model";
import { GAME_ROWS_2D, type Quad, SEAT_POSITIONS, type SeatPos, actionRows2D, placeOverlays, quadOf, screenFit } from "@mj/table-overlay";
import { beforeAll, describe, expect, it } from "vitest";
import init, { Replay } from "@mj/engine/wasm";
import { CAMERA_3D, FRAMES_3D, GAME_ROWS_3D, type Layout3D, SHARED_ROWS_3D, TILE, type Tile3D, anchors3d, centerFrame, frameQuad, layoutTable, makeCamera, nukiFrame, riverFrame, stripFrame, toWorld, yawOf } from "../src/index";
import { onScreen, polysOverlap, rectRing, ring } from "./geometry";

const cam = makeCamera();
const frames = (a = anchors3d(null)) => ({ hand: a.hand, river: a.river, melds: a.melds, drawn: a.drawn, center: a.center });

/** 卓の上の枠の四角（自分の手牌の帯・ツモ牌・副露の始まりは DOM の層なので、2D と同じ点） */
function tableQuads(): [string, Quad][] {
  const a = anchors3d(null);
  return [
    ...SEAT_POSITIONS.filter((p) => p !== "self").flatMap((p): [string, Quad][] => [
      [`hand-${p}`, a.hand[p]],
      [`melds-${p}`, a.melds[p]],
    ]),
    ...SEAT_POSITIONS.map((p): [string, Quad] => [`river-${p}`, a.river[p]]),
    // 中央の板は足もと（卓の面）の四角で比べる。台の上の面（a.center、高さ FRAMES_3D.centerTop）は遠近で奥の河の足もとに掛かるが、
    // それは 3D で台が手前にあるため（同じ高さの牌の上の面とは重ならない：下の確かめ）
    ["center", frameQuad(cam, "self", centerFrame())],
  ];
}

const seat = (i: number, o: Partial<SeatView> = {}): SeatView => ({ seat: i, name: `p${i}`, wind: "ESW"[i]!, score: 35000, hand: Array(13).fill("?"), drawn: null, river: [], melds: [], kita: [], riichi: false, ...o }) as SeatView;
const table = (seats: SeatView[]): TableView => ({ kyoku_idx: 0, event_idx: 0, event_type: "tsumo", actor: 0, bakaze: "E", kyoku: 1, honba: 0, kyotaku: 0, oya: 0, dora_indicators: ["1m"], live_remaining: 40, junme: 1, seats, result: null }) as TableView;
const riverOf = (n: number, riichiAt = -1) => Array.from({ length: n }, (_, i) => ({ pai: "9p", tsumogiri: false, riichi: i === riichiAt, called: false, ron: false }));

/** 席から見た足もとの長方形（重ねた加槓の牌は高さが違うので外す） */
const foot = (t: Tile3D) => ({ u0: t.u - t.du / 2, u1: t.u + t.du / 2, v0: t.v - t.dv / 2, v1: t.v + t.dv / 2 });
const within = (t: Tile3D, f: { u0: number; u1: number; v0: number; v1: number }) => {
  const r = foot(t);
  return r.u0 >= f.u0 - 1e-9 && r.u1 <= f.u1 + 1e-9 && r.v0 >= f.v0 - 1e-9 && r.v1 <= f.v1 + 1e-9;
};

/** 1 つの卓の牌の確かめ：寝かせた牌どうし・立てた牌どうしが重ならない、席の帯・河の中、画面の中、自分の手牌の DOM に当たらない */
function checkLayout(l: Layout3D, where: string): void {
  const self = [fixedAnchors().hand.self, fixedAnchors().drawn, fixedAnchors().melds.self].map(ring);
  const river = riverFrame();
  const riverLong = { ...river, u1: FRAMES_3D.river.u0 + FRAMES_3D.river.lastRow * TILE.w + TILE.l - TILE.w, v1: river.v1 + 3 * TILE.l };
  const strip = stripFrame();
  const side = { u0: strip.u0, u1: strip.u1, v0: nukiFrame().v0 - TILE.l, v1: nukiFrame().v1 };
  const byPos = new Map<SeatPos, Tile3D[]>();
  const a = anchors3d(l);
  for (const t of l.tiles) {
    const at = `${where} ${t.id}`;
    if (t.river) expect(within(t, riverLong), at).toBe(true);
    else if (t.stand) expect(within(t, strip), at).toBe(true);
    else expect(within(t, side), at).toBe(true);
    const q = ring(a.tile(t.id)!);
    expect(onScreen(q), at).toBe(true);
    for (const s of self) expect(polysOverlap(q, s), `${at} × the hand on the screen`).toBe(false);
    byPos.set(t.pos, [...(byPos.get(t.pos) ?? []), t]);
  }
  for (const [, ts] of byPos)
    for (let i = 0; i < ts.length; i++)
      for (let j = i + 1; j < ts.length; j++) {
        const a = ts[i]!;
        const b = ts[j]!;
        if (a.y !== b.y) continue;
        const fa = foot(a);
        const fb = foot(b);
        const over = Math.min(fa.u1, fb.u1) - Math.max(fa.u0, fb.u0) > 1e-6 && Math.min(fa.v1, fb.v1) - Math.max(fa.v0, fb.v0) > 1e-6;
        expect(over, `${where} ${a.id} × ${b.id}`).toBe(false);
      }
}

describe("the 3D table's frames and camera (D1a, the numbers are provisional)", () => {
  it("projects like a perspective camera that looks at the target: the target is the screen's center, nearer things are lower and larger", () => {
    const c = cam.project(CAMERA_3D.target)!;
    expect(c[0]).toBeCloseTo(960, 6);
    expect(c[1]).toBeCloseTo(540, 6);
    const near = cam.project([0, 0, 8])!;
    const far = cam.project([0, 0, -8])!;
    expect(near[1]).toBeGreaterThan(far[1]);
    const w = (z: number) => cam.project([1, 0, z])![0] - cam.project([0, 0, z])![0];
    expect(w(8)).toBeGreaterThan(w(-8));
    // 左右は対称
    const l = cam.project([-5, 0, 3])!;
    const r = cam.project([5, 0, 3])!;
    expect(l[0] + r[0]).toBeCloseTo(1920, 6);
    expect(l[1]).toBeCloseTo(r[1], 6);
    // カメラの後ろは写さない
    expect(cam.project([0, cam.eye[1] + 10, cam.eye[2] + 10])).toBeNull();
  });

  it("turns each seat's u and v like that seat sees them (the start of the hand is the seat's left; the outer side is the seat's own)", () => {
    expect(toWorld("self", 1, 2)).toEqual([1, 0, 2]);
    expect(toWorld("right", 1, 2)).toEqual([2, 0, -1]);
    expect(toWorld("top", 1, 2)).toEqual([-1, 0, -2]);
    expect(toWorld("left", 1, 2)).toEqual([-2, 0, 1]);
    // Three.js の rotation.y：(1, 0, 0) を (cos, 0, −sin) へ回す
    for (const p of SEAT_POSITIONS) {
      const [x, , z] = toWorld(p, 1, 0);
      expect(Math.cos(yawOf(p))).toBeCloseTo(x, 9);
      expect(-Math.sin(yawOf(p))).toBeCloseTo(z, 9);
    }
  });

  it("keeps every frame on the screen, without two frames overlapping, and away from the hand that stays on the screen layer", () => {
    const qs = tableQuads();
    for (const [id, q] of qs) expect(onScreen(ring(q)), id).toBe(true);
    // 他家の帯は、右の端に抜いた牌の欄（副露の始まり）を含む（2D の帯と同じ）。ほかの枠どうしは重ならない
    const sameSeat = (a: string, b: string) => a.split("-")[1] === b.split("-")[1] && [a, b].every((x) => /^(hand|melds)-/.test(x));
    for (let i = 0; i < qs.length; i++)
      for (let j = i + 1; j < qs.length; j++) if (!sameSeat(qs[i]![0], qs[j]![0])) expect(polysOverlap(ring(qs[i]![1]), ring(qs[j]![1])), `${qs[i]![0]} × ${qs[j]![0]}`).toBe(false);
    const flat = fixedAnchors();
    const a = anchors3d(null);
    // 自分の側は 2D と同じ点（自分の手牌は 2D の DOM の層）
    expect([a.hand.self, a.drawn, a.melds.self]).toEqual([flat.hand.self, flat.drawn, flat.melds.self]);
    expect(a.hand.self).toEqual(quadOf(FIXED_2D.hand.self, "self"));
    for (const [id, q] of qs) for (const s of [flat.hand.self, flat.drawn, flat.melds.self]) expect(polysOverlap(ring(q), ring(s)), id).toBe(false);
    // 卓の上の枠は、自分の手牌の帯の上の端より上
    for (const [id, q] of qs) for (const p of ring(q)) expect(p[1], id).toBeLessThan(FIXED_2D.hand.self.y);
    // 中央の台の上の面（字の DOM の層、S2）：画面の中で、同じ高さ（寝かせた牌の上の面）の河の枠と重ならず、自分の手牌の DOM にも当たらない
    expect(FRAMES_3D.centerTop).toBe(TILE.t);
    expect(onScreen(ring(a.center))).toBe(true);
    for (const p of SEAT_POSITIONS) expect(polysOverlap(ring(a.center), ring(frameQuad(cam, p, riverFrame(), TILE.t))), `center top × river-${p} top`).toBe(false);
    for (const s of [flat.hand.self, flat.drawn, flat.melds.self]) expect(polysOverlap(ring(a.center), ring(s))).toBe(false);
  });

  it("places the overlay boxes of the 3D rows on the screen, pushed back nowhere, not on each other and not on the table", () => {
    const a = anchors3d(null);
    const { rects, pushed } = placeOverlays(a, [...SHARED_ROWS_3D, ...GAME_ROWS_3D, ...actionRows2D(6)]);
    expect(pushed).toEqual([]);
    const boxes = Object.entries(rects).filter(([, r]) => r.w > 0);
    expect(boxes.length).toBe(SHARED_ROWS_3D.filter((r) => r.w > 0).length + GAME_ROWS_3D.length + 6);
    for (const [id, r] of boxes) expect(onScreen(rectRing(r)), id).toBe(true);
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) expect(polysOverlap(rectRing(boxes[i]![1]), rectRing(boxes[j]![1])), `${boxes[i]![0]} × ${boxes[j]![0]}`).toBe(false);
    for (const [id, r] of boxes) for (const [f, q] of [...tableQuads(), ["center-top", a.center] as [string, Quad]]) expect(polysOverlap(rectRing(r), ring(q)), `${id} × ${f}`).toBe(false);
    // 同じ id・同じ部品（表の形は 2D と同じで、ずらしだけ違う）
    expect(GAME_ROWS_3D.map((r) => [r.id, r.w, r.h])).toEqual(GAME_ROWS_2D.map((r) => [r.id, r.w, r.h]));
    // 大きな文字は河の真ん中、結果の窓は中央の板の真ん中
    expect(rects["shout-top"]!.w).toBe(0);
  });

  it("keeps the boxes inside the window at 1280×720, 1920×1080 and 2560×1440 (the whole 1920×1080 screen is scaled: GAME_UI §9.10)", () => {
    const { rects } = placeOverlays(anchors3d(null), [...SHARED_ROWS_3D, ...GAME_ROWS_3D, ...actionRows2D(6)]);
    for (const [w, h] of [
      [1280, 720],
      [1920, 1080],
      [2560, 1440],
    ] as const) {
      const f = screenFit(w, h);
      for (const [id, r] of Object.entries(rects)) expect(onScreen([[f.left + r.x * f.scale, f.top + r.y * f.scale], [f.left + (r.x + r.w) * f.scale, f.top + (r.y + r.h) * f.scale]], w, h), `${w} ${id}`).toBe(true);
    }
  });
});

describe("the tiles on the 3D table", () => {
  it("gives the same frames whichever seat of three is empty (left, top or right), and puts no tile on the empty place", () => {
    const v = table([seat(0, { river: riverOf(3) }), seat(1, { river: riverOf(2) }), seat(2, { river: riverOf(1) })]);
    const empty: SeatPos[] = [];
    for (const viewSeat of [0, 1, 2]) {
      const l = layoutTable(v, viewSeat);
      expect(frames(anchors3d(l))).toEqual(frames());
      const used = new Set(l.tiles.map((t) => t.pos));
      const none = SEAT_POSITIONS.filter((p) => !used.has(p));
      expect(none.length).toBe(1);
      empty.push(none[0]!);
      // 自分の席は河だけ（手牌・副露・抜いた牌は DOM の層）
      expect(l.tiles.filter((t) => t.seat === viewSeat).every((t) => t.river !== undefined)).toBe(true);
      checkLayout(l, `view ${viewSeat}`);
    }
    expect(empty.sort()).toEqual(["left", "right", "top"]);
  });

  it("does not give the names of hidden tiles: the others' concealed tiles and the face-down tiles of a closed kan", () => {
    const v = table([seat(0), seat(1, { hand: Array(10).fill("?"), drawn: "?", melds: [{ type: "ankan", consumed: ["5m", "5m", "5m", "5mr"] }] }), seat(2)]);
    const l = layoutTable(v, 0);
    const of1 = l.tiles.filter((t) => t.seat === 1);
    expect(of1.filter((t) => t.stand).every((t) => t.pai === null)).toBe(true);
    const kan = of1.filter((t) => !t.stand);
    expect(kan.map((t) => [t.faceDown, t.pai])).toEqual([
      [true, null],
      [false, "5mr"],
      [false, "5m"],
      [true, null],
    ]);
  });

  it("shows the others' hands like the 2D fixed screen (S4): standing and nameless even when the view has the real tiles, laid face up with hand_open or devMode", () => {
    const real = ["1m", "9m", "1p", "2p", "3p", "4s", "5s", "6s", "1z", "1z"];
    const v = (open: boolean) => table([seat(0), seat(1, { hand: real, drawn: "7z", hand_open: open }), seat(2, { hand: real })]);
    // 配信の卓の状態（全部の手を持つ）でも、見せない手の名前は渡さない
    const hidden = layoutTable(v(false), 0);
    checkLayout(hidden, "hidden");
    const hands = (l: Layout3D, seatNo: number) => l.tiles.filter((t) => t.seat === seatNo && /^(h|d):/.test(t.id));
    expect(hands(hidden, 1).length).toBe(11);
    for (const t of [...hands(hidden, 1), ...hands(hidden, 2)]) {
      expect(t.stand, t.id).toBe(true);
      expect(t.pai, t.id).toBe(null);
    }
    // 局が続く和了の後（hand_open）：その席だけ倒して表
    const open = layoutTable(v(true), 0);
    checkLayout(open, "hand_open");
    expect(hands(open, 1).map((t) => [t.stand, t.pai])).toEqual([...real, "7z"].map((p) => [false, p]));
    expect(hands(open, 2).every((t) => t.stand && t.pai === null)).toBe(true);
    // 倒しても、牌の u（手の並び）と内側の端は立てた時と同じ
    for (const [a, b] of hands(open, 1).map((t, i) => [t, hands(hidden, 1)[i]!] as const)) {
      expect(a.u).toBe(b.u);
      expect(a.v - a.dv / 2).toBeCloseTo(b.v - b.dv / 2, 9);
    }
    // devMode：全部の席を表に
    const dev = layoutTable(v(false), 0, undefined, true);
    checkLayout(dev, "devMode");
    expect(hands(dev, 2).map((t) => t.pai)).toEqual(real);
  });

  it("answers tile(key) with the top of a tile on the table, the whole of a meld, and asks the screen layer for the own hand", () => {
    const v = table([seat(0, { hand: ["1m"], river: riverOf(2) }), seat(1, { river: riverOf(1), melds: [{ type: "pon", pai: "7z", consumed: ["7z", "7z"], target: 0 }] }), seat(2)]);
    const l = layoutTable(v, 0);
    const mine = quadOf({ x: 202, y: 933, w: 96, h: 131 }, "self");
    const a = anchors3d(l, cam, (k) => (k === placeKey({ kind: "hand", seat: 0, index: 0 }) ? mine : null));
    expect(a.tile("r:0:1")).not.toBeNull();
    expect(a.tile("r:0:2")).toBeNull();
    expect(a.tile("h:0:0")).toEqual(mine);
    expect(a.tile("h:1:0")).not.toBeNull();
    const meld = ring(a.tile("m:1:0")!);
    for (const t of l.tiles.filter((x) => x.id.startsWith("m:1:0/"))) {
      const c = ring(a.tile("r:1:0")!);
      expect(polysOverlap(meld, c)).toBe(false);
      expect(t.pai).toBe("7z");
    }
    // 河の 1 枚目は、その席から見て河の左の手前（中央の板の側）
    const first = l.tiles.find((t) => t.id === "r:0:0")!;
    expect(first.u - first.du / 2).toBe(FRAMES_3D.river.u0);
    expect(first.v - first.dv / 2).toBe(FRAMES_3D.river.v0);
  });

  it("fits the longest seat: one tile, the drawn tile, four open kans and eight kita, on every place, without overlap", () => {
    const kan = (p: string, t: number) => ({ type: "daiminkan", pai: p, consumed: [p, p, p], target: t });
    const big = (i: number) => seat(i, { hand: ["?"], drawn: "?", melds: [kan("1p", (i + 1) % 3), kan("2p", (i + 2) % 3), kan("3p", (i + 1) % 3), kan("4p", (i + 2) % 3)], kita: Array(8).fill("4z"), river: riverOf(22, 7) });
    for (const viewSeat of [0, 1, 2]) {
      const l = layoutTable(table([big(0), big(1), big(2)]), viewSeat);
      checkLayout(l, `view ${viewSeat}`);
      const kita = l.tiles.filter((t) => t.id.startsWith("k:"));
      expect(kita.length).toBe(16);
      for (const t of kita) expect(within(t, nukiFrame()), t.id).toBe(true);
    }
  });

  it("keeps the kita place of the table's size from the start, like 2D: none on a table without kita, one row of four on a table with four kita tiles (S3)", () => {
    const pon = (p: string, t: number) => ({ type: "pon", pai: p, consumed: [p, p], target: t });
    const at = (kita: string[], cells: number) => {
      const v = table([seat(0), seat(1, { hand: Array(10).fill("?"), melds: [pon("6z", 2)], kita }), seat(2)]);
      return layoutTable(v, 0, cells);
    };
    const meldFrame = (l: Layout3D) => l.groups[placeKey({ kind: "meld", seat: 1, index: 0 })]!.frame;
    // 北抜きのない卓：欄を取らないので、副露は帯の右の端から
    const none = at([], 0);
    checkLayout(none, "no kita");
    expect(meldFrame(none).u1).toBe(FRAMES_3D.strip.u1);
    expect(none.nukiCells).toBe(0);
    // 4 枚の欄：1 段。抜く前と 4 枚抜いた後で副露の場所と手がかりの点が同じ
    const before = at([], 4);
    const after = at(Array(4).fill("4z"), 4);
    checkLayout(after, "four kita");
    expect(meldFrame(after)).toEqual(meldFrame(before));
    expect(anchors3d(after).melds.right).toEqual(anchors3d(before).melds.right);
    const f = nukiFrame(4);
    expect(f.v1 - f.v0).toBeCloseTo(TILE.l, 9);
    expect(f.u1 - f.u0).toBe(4 * TILE.w);
    for (const t of after.tiles.filter((x) => x.id.startsWith("k:"))) expect(within(t, f), t.id).toBe(true);
    expect(meldFrame(before).u1).toBe(f.u0 - FRAMES_3D.gap.block);
    // 8 枚の欄（今までの既定の形）は 2 段
    expect(nukiFrame(8)).toEqual(nukiFrame());
    expect(nukiFrame(8).v1 - nukiFrame(8).v0).toBeCloseTo(2 * TILE.l, 9);
  });

  it("keeps a closed kan, a pon and its added kan inside the seat's place (the added tile lies on the sideways tile)", () => {
    const v = table([
      seat(0),
      seat(1, { hand: Array(7).fill("?"), melds: [{ type: "ankan", consumed: ["9s", "9s", "9s", "9s"] }, { type: "kakan", pai: "5p", consumed: ["5p", "5p", "0p"], target: 2 }] }),
      seat(2, { hand: Array(10).fill("?"), melds: [{ type: "pon", pai: "6z", consumed: ["6z", "6z"], target: 1 }] }),
    ]);
    const l = layoutTable(v, 0);
    checkLayout(l, "kan");
    const added = l.tiles.find((t) => t.id === "ka:1:1")!;
    const under = l.tiles.find((t) => t.seat === 1 && t.sideways && t.y === 0 && Math.abs(t.u - added.u) < 1e-9)!;
    expect(added.y).toBe(TILE.t);
    expect(under).toBeDefined();
  });
});

describe("every moment of real logs (mj-wasm's replay)", () => {
  beforeAll(async () => {
    await init({ module_or_path: readFileSync(new URL("../../engine/pkg/mj_wasm_bg.wasm", import.meta.url)) });
  });
  const logs = ["game-hanchan.mjlog.jsonl", "rl-kita-riichi.mjlog.jsonl", "rl-ankan-red.mjlog.jsonl", "rl-kakan-red.mjlog.jsonl"].map((f) => new URL(`../../../apps/replay/public/fixtures/${f}`, import.meta.url));
  logs.push(new URL("../../../../docs/spec/samples/fever_full.jsonl", import.meta.url));

  it("lays out every view from every seat inside the frames, and the frames never move (draw, discard, call, kan, kita)", () => {
    let views = 0;
    for (const f of logs) {
      const r = new Replay(readFileSync(f, "utf8"));
      const meta = JSON.parse(r.meta()) as { kyokus: unknown[] };
      for (let k = 0; k < meta.kyokus.length; k++) {
        const vs = JSON.parse(r.kyoku_states(k)) as TableView[];
        for (const v of vs) {
          if (v.seats.length !== 3) continue;
          for (const viewSeat of [0, 1, 2]) {
            const l = layoutTable(v, viewSeat);
            expect(frames(anchors3d(l))).toEqual(frames());
            checkLayout(l, `${f.pathname.split("/").at(-1)} ${k}:${v.event_idx} view ${viewSeat}`);
          }
          views++;
        }
      }
      r.free();
    }
    expect(views).toBeGreaterThan(500);
  }, 120_000);
});
