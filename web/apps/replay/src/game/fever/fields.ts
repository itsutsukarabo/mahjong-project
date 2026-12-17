// フィーバーの欄の読み取り（GAME_UI §10.1.6・§10.1.8、段 A1）：卓の状態（TableView）・牌譜の hora・ルールから、画面の部品が使う形に直す。
// 欄の名前は案（§10.1.6）で、フィーバーのセッションが F1-4・F1-5 で変えることがある。**名前はこのファイルの FEVER_FIELDS にだけ書く**：
// 変わったら、この表の右側を直すだけで画面の部品（text.ts・paint.ts）は直さない。形（入れ子・型）が変わったら、下の読む関数を直す。
// 画面は欄を読んで見せるだけで、フィーバーの決まり（誰がツモ切りだけか・アリスのヒット）を判断しない（原則 1）。
// 欄がない卓（天鳳三麻・欄が入る前の牌譜）では readFever が null を返し、画面は今までのまま
import type { Hora, TableView } from "@mj/log-types";
import { FEVER_FIELDS, type FeverFields, type FeverHora, readHora } from "@mj/render-2d";

// 和了の読み取り（欄の名前の表・hora・点のルール）は共通の部品へ移した（@mj/render-2d の fever-win.ts、2026-12-17）
export { type AliceStep, FEVER_FIELDS, FEVER_RULE_KEYS, type FeverFields, type FeverHora, type FeverScoring, readHora, readScoring } from "@mj/render-2d";

export interface SeatFever {
  double: boolean;
  wins: number;
  points: number;
}

export interface FeverSeat {
  fever: SeatFever | null;
  tsumogiriOnly: boolean;
}

export interface FeverTable {
  seats: FeverSeat[];
  /** この局の中でここまでの和了（欄がなければ result の和了） */
  horas: FeverHora[];
  rake: number[] | null;
}

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === "object" && x !== null && !Array.isArray(x);
const num = (x: unknown): number | null => (typeof x === "number" && Number.isFinite(x) ? x : null);
const field = (o: unknown, name: string): unknown => (isObj(o) ? o[name] : undefined);

function readSeatFever(x: unknown, F: FeverFields): SeatFever | null {
  if (!isObj(x)) return null;
  return { double: x[F.double] === true, wins: num(x[F.wins]) ?? 0, points: num(x[F.points]) ?? 0 };
}

/** 卓の状態からフィーバーの欄を読む。どの欄もない卓（天鳳三麻）は null */
export function readFever(v: TableView, F: FeverFields = FEVER_FIELDS): FeverTable | null {
  const seatsRaw = v.seats.map((s) => ({ fever: field(s, F.seatFever), only: field(s, F.tsumogiriOnly) }));
  const horasRaw = field(v, F.horasInKyoku);
  const rakeRaw = field(v, F.rake);
  const any = seatsRaw.some((s) => s.fever !== undefined || s.only !== undefined) || horasRaw !== undefined || rakeRaw !== undefined;
  if (!any) return null;
  const horas = (Array.isArray(horasRaw) ? (horasRaw as Hora[]) : (v.result?.horas ?? [])).map((h) => readHora(h, F));
  const rake = Array.isArray(rakeRaw) && rakeRaw.every((x) => num(x) !== null) ? (rakeRaw as number[]) : null;
  return { seats: seatsRaw.map((s) => ({ fever: readSeatFever(s.fever, F), tsumogiriOnly: s.only === true })), horas, rake };
}

/** 「フィーバーリーチ」の宣言 1 つ。after：その局で、宣言の前にあった和了の数（並べる順） */
export interface FeverReach {
  seat: number;
  double: boolean;
  after: number;
}
/** その局の、その時点までの「フィーバーリーチ」の宣言（牌譜の行 reach の印から） */
export function feverReachesOf(lines: readonly Record<string, unknown>[], kyokuIdx: number, eventIdx: number, F: FeverFields = FEVER_FIELDS): FeverReach[] {
  const out: FeverReach[] = [];
  let after = 0;
  for (const l of lines) {
    if (l.kyoku_idx !== kyokuIdx || Number(l.event_idx) > eventIdx) continue;
    if (l.type === "hora") after++;
    const f = l.type === "reach" ? l[F.reachFever] : undefined;
    if (isObj(f)) out.push({ seat: Number(l.actor), double: f[F.double] === true, after });
  }
  return out;
}
