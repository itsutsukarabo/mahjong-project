// 3D の卓（GAME_UI §10.3）。D1a：卓の上の枠・カメラ・牌の場所・置き場所の表（計算だけ）。D1b：Three.js で箱を描く（gl.ts だけが WebGL を使う）
export { applyHomography, centerCorners, homographyCss, rectToQuad } from "./center";
export { CAMERA_3D, type Camera, type CameraSpec, makeCamera } from "./camera";
export { FRAMES_3D, type Frame, TILE, type Vec3, centerFrame, nukiFrame, riverFrame, stripFrame, toWorld, yawOf } from "./frames";
export { type Layout3D, type Tile3D, anchors3d, frameQuad, layoutTable, tileQuad } from "./layout";
export { GAME_ROWS_3D, SHARED_ROWS_3D, rows3d } from "./rows";
export { type Screen3D, render3D } from "./screen";
export { type BenchResult, type GpuProbe, RECOMMENDED_GPUS, VIEW_KEY, VIEW_NOTICE, type View, type ViewDecision, benchLine, benchSummary, decideView, detectGpu, gpuListed, gpuName, rememberView, rememberedView } from "./device";
export { COLORS_3D, type FaceMeta, type FaceSource, type GL3D, type Scene3D, type TileMeta, buildScene, canUseWebGL, mountGL, projectThree, threeCamera } from "./gl";
