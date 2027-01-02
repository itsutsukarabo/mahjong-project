// 3D の卓を Three.js で描く（GAME_UI §10.3.7 の D1b）。WebGL のいる所はこのファイルだけ。
// D1 は箱と単色だけ（牌の面の絵・明かりの作り込み・牌の動きは D2 から）。ほかのゲームの見た目は真似しない（オーナー 2026-12-19）。
// - threeCamera：camera.ts と同じ数字の PerspectiveCamera（同じ点に写すことを vitest で確かめる。WebGL なし）
// - buildScene：卓・中央の板・牌の箱の場面。牌は layoutTable の id ごとに 1 つの箱で、同じ id の箱は作り直さずに動かす。
//   箱に持たせるのは id・席・立てたか・伏せたか・横かだけで、牌の名前（pai）は持たせない（伏せた牌・見えない牌の名前を描く側に渡さない：§10.3.8）
// - mountGL：canvas に描く。WebGL が使えなければ null（呼ぶ側が 2D に戻る）
import { type Point, SCREEN, type SeatPos } from "@mj/table-overlay";
import * as THREE from "three";
import { CAMERA_3D, type CameraSpec, makeCamera } from "./camera";
import { FRAMES_3D, type Frame, centerFrame, toWorld, yawOf } from "./frames";
import type { Layout3D, Tile3D } from "./layout";

/** D1 の色（仮。どこかのゲームの色を写したものではない。D4 でオーナーが決める） */
export const COLORS_3D = {
  background: 0x1d2327,
  table: 0x35584a,
  plate: 0x24302b,
  river: 0x3d6455,
  tile: 0xe9e4d4,
  back: 0x5b7f95,
} as const;

/** 卓の面の半分の幅（他家の帯と抜いた牌の欄の外まで） */
const TABLE_HALF = FRAMES_3D.strip.v0 + 2.2;

/** camera.ts と同じ見方の Three.js のカメラ */
export function threeCamera(spec: CameraSpec = CAMERA_3D, screen: { w: number; h: number } = SCREEN): THREE.PerspectiveCamera {
  const eye = makeCamera(spec, screen).eye;
  const cam = new THREE.PerspectiveCamera(spec.fovY, screen.w / screen.h, 1, 400);
  cam.position.set(eye[0], eye[1], eye[2]);
  cam.up.set(0, 1, 0);
  cam.lookAt(spec.target[0], spec.target[1], spec.target[2]);
  cam.updateMatrixWorld(true);
  cam.updateProjectionMatrix();
  return cam;
}

/** Three.js のカメラで卓の上の点を画面の点（px）に。後ろの点は null（camera.ts と比べる用） */
export function projectThree(cam: THREE.PerspectiveCamera, p: readonly [number, number, number], screen: { w: number; h: number } = SCREEN): Point | null {
  const v = new THREE.Vector3(p[0], p[1], p[2]).applyMatrix4(cam.matrixWorldInverse);
  if (v.z >= 0) return null;
  v.applyMatrix4(cam.projectionMatrix);
  return [((v.x + 1) / 2) * screen.w, ((1 - v.y) / 2) * screen.h];
}

/** 箱が持つもの（牌の名前は持たない） */
export interface TileMeta {
  id: string;
  seat: number;
  stand: boolean;
  faceDown: boolean;
  sideways: boolean;
}

/**
 * 牌の面の絵の口（S1）：一枚絵と、見える牌の表記 → UV [u0, v0, u1, v1]（下が 0）。@mj/render-2d の tileFaceSource() がこの形を返す。
 * 渡すのは見える牌（寝かせて表の牌）の名前だけ。伏せた牌・見えない牌（pai が null）には面を張らない
 */
export interface FaceSource {
  canvas: HTMLCanvasElement | OffscreenCanvas | ImageBitmap;
  uv(tile: string): readonly [number, number, number, number] | null;
}

/** 面の板が持つもの（見える牌の名前だけ。テスト・確かめ用） */
export interface FaceMeta {
  pai: string;
}

export interface Scene3D {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  /** 牌の箱を layout に合わせる（同じ id は動かすだけ。無くなった id は外す） */
  update(layout: Layout3D | null): void;
  /** 今ある牌の箱（id → 箱） */
  tiles(): ReadonlyMap<string, THREE.Mesh>;
  /** 牌の面の絵を替える（null で外す。一枚絵を作り直した時も呼ぶ）。次の update から張る */
  setFaces(src: FaceSource | null): void;
  dispose(): void;
}

const flat = (f: Frame, pos: SeatPos, y: number, color: number, name: string, geo: THREE.BufferGeometry, mats: THREE.Material[], thick = 0.02) => {
  const m = new THREE.MeshLambertMaterial({ color });
  mats.push(m);
  const mesh = new THREE.Mesh(geo, m);
  const c = toWorld(pos, (f.u0 + f.u1) / 2, (f.v0 + f.v1) / 2, y);
  mesh.position.set(c[0], c[1], c[2]);
  mesh.rotation.y = yawOf(pos);
  mesh.scale.set(f.u1 - f.u0, thick, f.v1 - f.v0);
  mesh.name = name;
  return mesh;
};

/** 卓・中央の板・牌の箱の場面（WebGL なしで作れる） */
export function buildScene(spec: CameraSpec = CAMERA_3D, screen: { w: number; h: number } = SCREEN): Scene3D {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(COLORS_3D.background);
  const camera = threeCamera(spec, screen);
  const box = new THREE.BoxGeometry(1, 1, 1);
  const mats: THREE.Material[] = [];
  const mat = (color: number) => {
    const m = new THREE.MeshLambertMaterial({ color });
    mats.push(m);
    return m;
  };
  // 明かりは 2 つだけ（全体の明るさと、上からの 1 つ。箱の面が見分けられる程度）
  scene.add(new THREE.AmbientLight(0xffffff, 1.6));
  const sun = new THREE.DirectionalLight(0xffffff, 1.6);
  sun.position.set(-8, 30, 18);
  scene.add(sun);
  // 卓の面（少し下げて、牌の足もとの y = 0 と重ねない）
  const table = new THREE.Mesh(box, mat(COLORS_3D.table));
  table.position.set(0, -0.06, 0);
  table.scale.set(TABLE_HALF * 2, 0.1, TABLE_HALF * 2);
  table.name = "table";
  scene.add(table);
  // 中央の板は牌の厚みの高さの台（上の面が FRAMES_3D.centerTop）
  scene.add(flat(centerFrame(), "self", FRAMES_3D.centerTop / 2, COLORS_3D.plate, "center", box, mats, FRAMES_3D.centerTop));
  const tileMat = mat(COLORS_3D.tile);
  const backMat = mat(COLORS_3D.back);
  const live = new Map<string, THREE.Mesh>();
  // 牌の面（S1）：箱の上の面に重ねる板。材質は 1 つ（一枚絵の絵）で、牌ごとの違いは板の UV だけ（牌の名前ごとに 1 つの形を使い回す）
  let faces: FaceSource | null = null;
  let faceTex: THREE.Texture | null = null;
  let faceMat: THREE.MeshLambertMaterial | null = null;
  const faceGeo = new Map<string, THREE.PlaneGeometry>();
  const dropFaces = () => {
    for (const g of faceGeo.values()) g.dispose();
    faceGeo.clear();
    faceTex?.dispose();
    faceMat?.dispose();
    faceTex = null;
    faceMat = null;
  };
  const geoOf = (pai: string): THREE.PlaneGeometry | null => {
    const hit = faceGeo.get(pai);
    if (hit) return hit;
    const uv = faces?.uv(pai);
    if (!uv) return null;
    const g = new THREE.PlaneGeometry(1, 1);
    // 板を寝かせる（絵の上が −z：席から見て奥＝卓の中央の向き）
    g.rotateX(-Math.PI / 2);
    const [u0, v0, u1, v1] = uv;
    // PlaneGeometry の頂点の順：左上・右上・左下・右下
    g.setAttribute("uv", new THREE.Float32BufferAttribute([u0, v1, u1, v1, u0, v0, u1, v0], 2));
    faceGeo.set(pai, g);
    return g;
  };
  const putFace = (mesh: THREE.Mesh, t: Tile3D) => {
    let face = mesh.children.find((c): c is THREE.Mesh => c.name === "face");
    const geo = !t.stand && !t.faceDown && t.pai && faceMat ? geoOf(t.pai) : null;
    if (!geo || !t.pai) {
      if (face) mesh.remove(face);
      return;
    }
    if (!face) {
      face = new THREE.Mesh(geo, faceMat!);
      face.name = "face";
      mesh.add(face);
    }
    face.geometry = geo;
    face.material = faceMat!;
    // 箱の上の面の少し上（箱の大きさは親の scale。横の牌は左に 90° 倒す：絵の上が席から見て左）
    face.position.set(0, 0.5 + 0.004, 0);
    face.rotation.set(0, t.sideways ? Math.PI / 2 : 0, 0);
    const meta: FaceMeta = { pai: t.pai };
    face.userData = meta;
  };
  const place = (mesh: THREE.Mesh, t: Tile3D) => {
    const c = toWorld(t.pos, t.u, t.v, t.y + t.h / 2);
    mesh.position.set(c[0], c[1], c[2]);
    mesh.rotation.y = yawOf(t.pos);
    // 箱の x は席の u、y は高さ、z は席の v
    mesh.scale.set(t.du * 0.98, t.h, t.dv * 0.98);
    mesh.material = t.faceDown ? backMat : tileMat;
    const meta: TileMeta = { id: t.id, seat: t.seat, stand: t.stand, faceDown: t.faceDown, sideways: t.sideways };
    mesh.userData = meta;
    putFace(mesh, t);
  };
  return {
    scene,
    camera,
    update(layout) {
      const keep = new Set<string>();
      for (const t of layout?.tiles ?? []) {
        keep.add(t.id);
        let mesh = live.get(t.id);
        if (!mesh) {
          mesh = new THREE.Mesh(box, tileMat);
          mesh.name = t.id;
          live.set(t.id, mesh);
          scene.add(mesh);
        }
        place(mesh, t);
      }
      for (const [id, mesh] of live)
        if (!keep.has(id)) {
          scene.remove(mesh);
          live.delete(id);
        }
    },
    tiles: () => live,
    setFaces(src) {
      // 同じ一枚絵なら作り直さない（tileFaceSource() は呼ぶたびに新しい口を返すので、絵の canvas で比べる）
      if (src && faces && src.canvas === faces.canvas) {
        faces = src;
        return;
      }
      if (!src && !faces) return;
      for (const mesh of live.values()) for (const c of [...mesh.children]) if (c.name === "face") mesh.remove(c);
      dropFaces();
      faces = src;
      if (!src) return;
      faceTex = new THREE.Texture(src.canvas as HTMLCanvasElement);
      faceTex.colorSpace = THREE.SRGBColorSpace;
      faceTex.anisotropy = 4;
      faceTex.needsUpdate = true;
      faceMat = new THREE.MeshLambertMaterial({ map: faceTex, transparent: true });
    },
    dispose() {
      dropFaces();
      box.dispose();
      for (const m of mats) m.dispose();
      live.clear();
    },
  };
}

/** このブラウザで WebGL（2 か 1）の文脈が取れるか */
export function canUseWebGL(doc: Document = document): boolean {
  try {
    const c = doc.createElement("canvas");
    return !!(c.getContext("webgl2") ?? c.getContext("webgl"));
  } catch {
    return false;
  }
}

export interface GL3D {
  /** その卓の状態の牌を描く（呼ぶたびに 1 枚描く） */
  draw(layout: Layout3D | null): void;
  /** 描いている場面（テスト・確かめ用） */
  scene: Scene3D;
  dispose(): void;
}

/**
 * canvas に 1920×1080 の論理の大きさで描く（画面の拡大は canvas の CSS の大きさで、2D の #screen と同じ）。
 * WebGL が使えないか、文脈が作れなければ null（呼ぶ側が 2D に戻る）
 */
export function mountGL(canvas: HTMLCanvasElement, o: { pixelRatio?: number; spec?: CameraSpec; faces?: FaceSource | null } = {}): GL3D | null {
  if (!canUseWebGL(canvas.ownerDocument)) return null;
  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
  } catch {
    return null;
  }
  renderer.setPixelRatio(o.pixelRatio ?? 1);
  renderer.setSize(SCREEN.w, SCREEN.h, false);
  const scene = buildScene(o.spec);
  if (o.faces) scene.setFaces(o.faces);
  return {
    scene,
    draw(layout) {
      scene.update(layout);
      renderer.render(scene.scene, scene.camera);
    },
    dispose() {
      scene.dispose();
      renderer.dispose();
    },
  };
}
