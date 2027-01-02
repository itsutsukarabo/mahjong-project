// 2D レンダラー（DOM）：卓の状態（mj_log::view の TableView）を描く。描くだけで、和了判定・点数計算・合法手の判定は
// しない（原則1）。配置・帯・アニメーションの決めごとは docs/spec/REPLAY_UI.md。牌の絵は tile-art.ts（1か所）。
export { type AiOptions, type RenderOptions, type SticksPlace, fitStrip, render, stripLength } from "./table";
export { FIXED_2D, SELF_LINE_MAX, type FixedOptions, type FixedScreen, fixedAnchors, paintCenter, paintOverlay, paintSelfHand, paintTable, renderFixed, seatPosOf, selfNukiTileW, selfNukiTopUnder } from "./fixed";
export { type TileState, type TileStates, applyStates } from "./states";
export { FLASH_DIM, FLASH_FADE_MS, FLASH_HOLD_MS, type FlashUse, Flashes, afterShout, captureRects, flashElement, playCues, type PlayOptions, type Rects } from "./anim";
export { type HandBlock, type LayoutKind, type LayoutOptions, type MeldFit, type Metrics, ROT, type Seating, chooseLayout, computeMetrics, meldGapMin, relPos, seatPlaces, slotMeldGap, slotMeldW, tileH } from "./layout";
export { type TileOptions, type TileRenderer, ensureTileSprite, rebuildTileSprite, svgTiles, tileKind, tilesNow, useTiles } from "./tiles";
export { type AtlasRenderer, type TileAtlas, type TileImages, type TileSetId, ATLAS_COLS, ATLAS_ROWS, atlasFaceUv, atlasJson, buildTileAtlas, colorTilesOf, createAtlasTiles, loadTileSet, prepareTiles, tileFaceSource, type TileFaceSource, tileSvg, useTableRules } from "./atlas";
export { FLUFFY_URLS, fluffyName } from "./tiles-fluffy";
export { FEVER_URLS } from "./tiles-fever";
export { FEVER_TILES, type TileFace, type TileMark, atlasTiles, tileFace } from "./tile-faces";
export { type TileEffectLine, tileEffectLines, tileEffectsEl } from "./tile-effects";
export { tileArt, ALL_TILES, TILE_STYLE, type TileStyle } from "./tile-art";
export { YAKU_JA, REASON_JA, WIND_JA, actionLabel, limitName, pct, shoutLabel } from "./labels";
export { nukiCellsNow, nukiTable, tableKindNow } from "./table-kind";
export { MIN_FONT_VAR, css } from "./style";
export { type GameEndParts, type ResultButton, type ResultMore, feverDouble, holdWinSwap, resultKey } from "./result";
export { ResultShow, showStage } from "./result-stage";
export { PLATE_FONT_MAX, PLATE_FONT_MIN, PLATE_INNER, plateNameSize, textEm } from "./plate-fit";
export { type Payments, horaPayments } from "./payments";
export { renderSide, sideCss } from "./side";
export { ALICE_ALL_MAX, ALICE_MIN_HOLD_MS, ALICE_MODE_JA, type AliceCell, AliceFlip, type AliceStep, FEVER_FIELDS, FEVER_RULE_KEYS, type FeverFields, type FeverHora, type FeverScoring, aliceCells, aliceCount, aliceFalls, aliceStepMs, aliceStepText, aliceTitle, hanLinearText, playAlice, readHora, readScoring, showAlice } from "./fever-win";
