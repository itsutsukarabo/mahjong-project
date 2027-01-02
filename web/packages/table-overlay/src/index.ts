// 固定レイアウトの重ねる表示の置き場所（GAME_UI §9.10・§9.19）。DOM を使わず、ほかのパッケージにも依存しない（2D・3D のどちらからも使う）
export { type Anchors, type Corner, type Point, type Quad, type Rect, SCREEN, SEAT_POSITIONS, type SeatPos, centerOf, quadOf } from "./anchors";
export { type BoxPoint, type PlaceRow, type Placed, type PointRef, placeOverlays, screenFit } from "./place";
export { NUKI_CELLS, type NukiPlace, type NukiSpot, nukiPlace, nukiRows, nukiTwoRows } from "./nuki";
export { BUTTON, GAME_ROWS_2D, SHARED_ROWS_2D, STREAM_ROWS_2D, actionRows2D, overTileRow2D, plateId, shoutId } from "./rows";
