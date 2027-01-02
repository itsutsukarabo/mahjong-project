// D1b（GAME_UI §10.3.7）：Three.js の側を WebGL なしで確かめる（案の a）。
// - Three.js のカメラが写す点が、camera.ts の点と 0.01px まで同じ（1920×1080・1280×720・2560×1440）
// - 場面の牌の箱は layoutTable の id ごとに 1 つ。同じ id は作り直さずに動かし、無くなった id は外す。箱は牌の名前を持たない
import type { SeatView, TableView } from "@mj/log-types";
import { SEAT_POSITIONS } from "@mj/table-overlay";
import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { CAMERA_3D, COLORS_3D, TILE, anchors3d, buildScene, layoutTable, makeCamera, projectThree, threeCamera, toWorld } from "../src/index";

const seat = (i: number, o: Partial<SeatView> = {}): SeatView => ({ seat: i, name: `p${i}`, wind: "ESW"[i]!, score: 35000, hand: Array(13).fill("?"), drawn: null, river: [], melds: [], kita: [], riichi: false, ...o }) as SeatView;
const table = (seats: SeatView[]): TableView => ({ kyoku_idx: 0, event_idx: 0, event_type: "tsumo", actor: 0, bakaze: "E", kyoku: 1, honba: 0, kyotaku: 0, oya: 0, dora_indicators: ["1m"], live_remaining: 40, junme: 1, seats, result: null }) as TableView;
const riverOf = (n: number, riichiAt = -1) => Array.from({ length: n }, (_, i) => ({ pai: "9p", tsumogiri: false, riichi: i === riichiAt, called: false, ron: false }));

/** 河・手牌・暗槓（伏せた牌）・抜いた牌のある卓 */
const busy = () =>
  table([
    seat(0, { hand: ["1m", "1m", "2p", "3p", "4p", "5s", "6s", "7s", "N", "N", "P", "P", "C"], river: riverOf(14, 5), kita: ["N"] }),
    seat(1, { drawn: "?", river: riverOf(11, 2), kita: ["N", "N"], melds: [{ type: "ankan", actor: 1, pai: "5p", consumed: ["5p", "5p", "5p", "5p"] } as unknown as SeatView["melds"][number]] }),
    seat(2, { river: riverOf(18) }),
  ]);

describe("the Three.js camera", () => {
  for (const screen of [
    { w: 1920, h: 1080 },
    { w: 1280, h: 720 },
    { w: 2560, h: 1440 },
  ])
    it(`sends every point of the table to the same pixel as camera.ts, to 0.01 px (${screen.w}×${screen.h})`, () => {
      const ours = makeCamera(CAMERA_3D, screen);
      const three = threeCamera(CAMERA_3D, screen);
      const pts: [number, number, number][] = [];
      const l = layoutTable(busy(), 0);
      for (const t of l.tiles)
        for (const du of [-0.5, 0.5])
          for (const dv of [-0.5, 0.5]) for (const y of [t.y, t.y + t.h]) pts.push([...toWorld(t.pos, t.u + du * t.du, t.v + dv * t.dv, y)] as [number, number, number]);
      for (const x of [-15, 0, 15]) for (const z of [-15, 0, 15]) pts.push([x, 0, z]);
      expect(pts.length).toBeGreaterThan(400);
      let worst = 0;
      for (const p of pts) {
        const a = ours.project(p)!;
        const b = projectThree(three, p, screen)!;
        worst = Math.max(worst, Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]));
      }
      expect(worst).toBeLessThan(0.01);
    });

  it("says behind the camera for the same points as camera.ts", () => {
    const ours = makeCamera();
    const three = threeCamera();
    const behind: [number, number, number] = [0, ours.eye[1] + 10, ours.eye[2] + 10];
    expect([ours.project(behind), projectThree(three, behind)]).toEqual([null, null]);
  });
});

describe("the scene of boxes", () => {
  it("has one box for each tile of the layout, named by its id, at its place, with no tile names", () => {
    const view = busy();
    const l = layoutTable(view, 0);
    const s = buildScene();
    s.update(l);
    expect([...s.tiles().keys()].sort()).toEqual(l.tiles.map((t) => t.id).sort());
    for (const t of l.tiles) {
      const m = s.tiles().get(t.id)!;
      const c = toWorld(t.pos, t.u, t.v, t.y + t.h / 2);
      expect([m.position.x, m.position.y, m.position.z].map((v, i) => Math.abs(v - c[i]!) < 1e-9)).toEqual([true, true, true]);
      expect(m.scale.y).toBeCloseTo(t.h, 9);
      // 牌の名前（pai）は箱に持たせない
      expect(Object.keys(m.userData).sort()).toEqual(["faceDown", "id", "seat", "sideways", "stand"]);
      expect(JSON.stringify(m.userData)).not.toMatch(/"pai"/);
      expect(((m.material as THREE.MeshLambertMaterial).color.getHex())).toBe(t.faceDown ? COLORS_3D.back : COLORS_3D.tile);
    }
    // 暗槓の両端は伏せた色、他家の手牌は立てた箱
    expect(l.tiles.filter((t) => t.faceDown).length).toBe(2);
    expect(l.tiles.filter((t) => t.stand).length).toBe(13 + 14);
    s.dispose();
  });

  it("the box of a tile is moved, not made again, while the tile stays; a tile that goes away takes its box with it", () => {
    const s = buildScene();
    const v1 = busy();
    s.update(layoutTable(v1, 0));
    const before = new Map(s.tiles());
    // 下家が 1 枚切る：ツモ牌がなくなり、河が 1 枚増える
    const v2 = table(v1.seats.map((x) => (x.seat === 1 ? { ...x, drawn: null, river: [...x.river, { pai: "1s", tsumogiri: true, riichi: false, called: false, ron: false }] } : x)) as SeatView[]);
    const l2 = layoutTable(v2, 0);
    s.update(l2);
    const after = s.tiles();
    expect([...after.keys()].sort()).toEqual(l2.tiles.map((t) => t.id).sort());
    for (const [id, m] of after) if (before.has(id)) expect(m).toBe(before.get(id));
    const gone = [...before.keys()].filter((id) => !after.has(id));
    expect(gone.length).toBe(1);
    expect(s.scene.getObjectByName(gone[0]!)).toBeUndefined();
    // 空の卓（null）では牌の箱は 0、卓と中央の板は残る
    s.update(null);
    expect(s.tiles().size).toBe(0);
    expect(["table", "center"].map((n) => !!s.scene.getObjectByName(n))).toEqual([true, true]);
    s.dispose();
  });

  it("the table and every tile box are in front of the camera and inside the screen; the anchors of D1a stay the same points", () => {
    const l = layoutTable(busy(), 0);
    const cam = threeCamera();
    const a = anchors3d(l);
    for (const t of l.tiles) {
      const p = projectThree(cam, [...toWorld(t.pos, t.u, t.v, t.y + t.h)] as [number, number, number])!;
      expect(p[0] >= 0 && p[0] <= 1920 && p[1] >= 0 && p[1] <= 1080, t.id).toBe(true);
      // 手がかりの点（牌の上の面）の中に、Three.js が写す牌の上の中央がある
      const q = a.tile(t.id)!;
      const xs = Object.values(q).map((x) => x[0]);
      const ys = Object.values(q).map((x) => x[1]);
      expect(p[0] >= Math.min(...xs) - 0.01 && p[0] <= Math.max(...xs) + 0.01 && p[1] >= Math.min(...ys) - 0.01 && p[1] <= Math.max(...ys) + 0.01, t.id).toBe(true);
    }
    expect(SEAT_POSITIONS.length).toBe(4);
    expect(TILE.w).toBe(1);
  });
});

describe("the faces of the tiles (S1)", () => {
  /** 一枚絵の代わり：名前ごとに違う UV を返し、聞かれた名前を覚える */
  const fakeFaces = () => {
    const asked = new Set<string>();
    const names = ["1m", "2p", "3p", "4p", "5s", "6s", "7s", "9p", "N", "P", "C", "5p", "1s"];
    return {
      asked,
      src: {
        canvas: { width: 100, height: 40 } as unknown as HTMLCanvasElement,
        uv(t: string) {
          asked.add(t);
          const i = names.indexOf(t);
          return i < 0 ? null : ([i / 20, 0, i / 20 + 0.05, 0.1] as const);
        },
      },
    };
  };
  const facesOf = (s: ReturnType<typeof buildScene>) =>
    new Map([...s.tiles()].flatMap(([id, m]) => m.children.filter((c) => c.name === "face").map((c) => [id, c as THREE.Mesh] as const)));

  it("puts a face on every lying face-up tile with the name of the table, and none on face-down or standing tiles", () => {
    const s = buildScene();
    const f = fakeFaces();
    s.setFaces(f.src);
    const l = layoutTable(busy(), 0);
    s.update(l);
    const faces = facesOf(s);
    const want = l.tiles.filter((t) => !t.stand && !t.faceDown && t.pai);
    expect(want.length).toBeGreaterThan(40);
    expect([...faces.keys()].sort()).toEqual(want.map((t) => t.id).sort());
    for (const t of want) expect(faces.get(t.id)!.userData).toEqual({ pai: t.pai });
    // 伏せた牌・立てた牌・見えない牌には面がなく、その名前を一枚絵の口に聞かない（聞いたのは見える牌の名前だけ）
    for (const t of l.tiles.filter((t) => t.stand || t.faceDown || !t.pai)) expect(faces.has(t.id)).toBe(false);
    expect([...f.asked].sort()).toEqual([...new Set(want.map((t) => t.pai!))].sort());
  });
  it("turns the face of a sideways tile a quarter to the left, and shares one shape per name", () => {
    const s = buildScene();
    s.setFaces(fakeFaces().src);
    const l = layoutTable(busy(), 0);
    s.update(l);
    const faces = facesOf(s);
    const side = l.tiles.filter((t) => faces.has(t.id) && t.sideways);
    expect(side.length).toBeGreaterThan(0);
    for (const t of l.tiles.filter((t) => faces.has(t.id))) expect(faces.get(t.id)!.rotation.y).toBeCloseTo(t.sideways ? Math.PI / 2 : 0, 9);
    const byName = new Map<string, THREE.BufferGeometry>();
    for (const t of l.tiles.filter((t) => faces.has(t.id))) {
      const g = faces.get(t.id)!.geometry;
      expect(byName.get(t.pai!) ?? g).toBe(g);
      byName.set(t.pai!, g);
    }
  });
  it("draws no face without the atlas, takes faces off with null, and keeps the material for the same atlas", () => {
    const s = buildScene();
    const l = layoutTable(busy(), 0);
    s.update(l);
    expect(facesOf(s).size).toBe(0);
    const f = fakeFaces();
    s.setFaces(f.src);
    s.update(l);
    const mat = [...facesOf(s).values()][0]!.material;
    s.setFaces({ ...f.src });
    s.update(l);
    expect([...facesOf(s).values()][0]!.material).toBe(mat);
    s.setFaces(null);
    expect(facesOf(s).size).toBe(0);
    s.update(l);
    expect(facesOf(s).size).toBe(0);
  });
});
