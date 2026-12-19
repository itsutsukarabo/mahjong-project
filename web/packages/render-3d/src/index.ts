// 3D の卓（GAME_UI §10.3）。D1a は計算だけ（Three.js を使わない）：卓の上の枠・カメラ・牌の場所・置き場所の表
export { CAMERA_3D, type Camera, type CameraSpec, makeCamera } from "./camera";
export { FRAMES_3D, type Frame, TILE, type Vec3, centerFrame, nukiFrame, riverFrame, stripFrame, toWorld, yawOf } from "./frames";
export { type Layout3D, type Tile3D, anchors3d, frameQuad, layoutTable, tileQuad } from "./layout";
export { GAME_ROWS_3D, SHARED_ROWS_3D } from "./rows";
