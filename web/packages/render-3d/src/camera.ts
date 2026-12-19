// カメラ（GAME_UI §10.3.8 (1)）：卓の上の点 → 1920×1080 の画面の点。Three.js の PerspectiveCamera（縦の画角・lookAt）と同じ計算
// （D1b で、Three.js のカメラが写す点と 0.01px まで同じことを確かめる）。数字は仮
import { type Point, SCREEN } from "@mj/table-overlay";
import type { Vec3 } from "./frames";

export interface CameraSpec {
  /** 見る点（卓の上） */
  target: Vec3;
  /** 卓の面から見上げる角度（度。90 で真上） */
  elevation: number;
  /** 見る点からの距離（牌の幅が 1） */
  distance: number;
  /** 縦の画角（度。小さいほど遠近が弱い） */
  fovY: number;
}

/** 仮の値：斜め上から 55°、弱い遠近（§10.3.8 (2) の仮の形）。自分の手牌（DOM、y 933〜）と持ち時間・ボタンの段（y 840〜）より上に卓が入るように、見る点を手前へずらす */
export const CAMERA_3D: CameraSpec = { target: [0, 0, 3.5], elevation: 55, distance: 82, fovY: 22 };

export interface Camera {
  spec: CameraSpec;
  eye: Vec3;
  /** 卓の上の点 → 画面の点（1920×1080 の px）。カメラの後ろの点は null */
  project(p: Vec3): Point | null;
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: Vec3): Vec3 => {
  const l = Math.hypot(...a);
  return [a[0] / l, a[1] / l, a[2] / l];
};

export function makeCamera(spec: CameraSpec = CAMERA_3D, screen: { w: number; h: number } = SCREEN): Camera {
  const e = (spec.elevation * Math.PI) / 180;
  const t = spec.target;
  // 自分の席（+z）の側から見る
  const eye: Vec3 = [t[0], t[1] + spec.distance * Math.sin(e), t[2] + spec.distance * Math.cos(e)];
  const f = norm(sub(t, eye));
  const r = norm(cross(f, [0, 1, 0]));
  const up = cross(r, f);
  const k = Math.tan((spec.fovY * Math.PI) / 360);
  const aspect = screen.w / screen.h;
  return {
    spec,
    eye,
    project(p) {
      const d = sub(p, eye);
      const z = dot(d, f);
      if (z <= 0) return null;
      const nx = dot(d, r) / (z * k * aspect);
      const ny = dot(d, up) / (z * k);
      return [((nx + 1) / 2) * screen.w, ((1 - ny) / 2) * screen.h];
    },
  };
}
