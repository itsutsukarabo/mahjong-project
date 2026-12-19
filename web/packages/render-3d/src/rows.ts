// 3D の置き場所の表（GAME_UI §9.19-3・§10.3.8 (1)）：2D の表（@mj/table-overlay の SHARED_ROWS_2D・GAME_ROWS_2D）と同じ id・同じ部品で、
// 結び付ける点とずらしだけが違う。自分の側（名前の札・持ち時間・ボタンの段）は 2D と同じ点（自分の手牌は 2D の DOM の層）。数字は仮
import { GAME_ROWS_2D, type PlaceRow, SHARED_ROWS_2D, plateId } from "@mj/table-overlay";

/** 左の席の帯の始まり（画面の奥）から左へ：ドラ表示・本場と供託・自動の設定を、帯に当たらないだけ離して縦に並べる */
const LEFT_GAP = 70;

const CHANGES: Record<string, Partial<PlaceRow>> = {
  dora: { dx: -LEFT_GAP, dy: -93 },
  sticks: { dx: -LEFT_GAP, dy: 8 },
  // 左の席の札：帯の手前の端の外、自分の名前の札より上
  [plateId("left")]: { ref: { of: "hand", pos: "left", at: "eo" }, corner: "br", dx: -24, dy: -60 },
  // 上の席の札：帯の始まり（画面の右）の上
  [plateId("top")]: { corner: "bl", dx: 8, dy: -8 },
  // 右の席の札：帯の手前の端の外（持ち時間より上）
  [plateId("right")]: { corner: "bl", dx: 8, dy: -60 },
  // 設定・退出：右の席の帯の終わり（画面の奥）の右。抜いた牌の欄に当たらないだけ離す
  settings: { dx: 36 },
  exit: { dx: 174 },
};

const apply = (r: PlaceRow): PlaceRow => {
  const auto = /^auto-(\d)$/.exec(r.id);
  if (auto) return { ...r, dx: -LEFT_GAP, dy: 50 + 58 * Number(auto[1]) };
  return { ...r, ...CHANGES[r.id] };
};

/** 2D の表の行を 3D の行に（同じ id・同じ大きさで、結び付ける点とずらしだけを替える。画面の側の行など、替えない行はそのまま） */
export const rows3d = (rows: readonly PlaceRow[]): readonly PlaceRow[] => rows.map(apply);

/** 対戦と配信の両方で使う行（3D） */
export const SHARED_ROWS_3D: readonly PlaceRow[] = SHARED_ROWS_2D.map(apply);
/** 対戦だけの行（3D）。持ち時間（とその左のボタンの段）は 2D と同じ点 */
export const GAME_ROWS_3D: readonly PlaceRow[] = GAME_ROWS_2D.map(apply);
