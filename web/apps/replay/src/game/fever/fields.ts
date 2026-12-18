// フィーバーの欄の読み取り（GAME_UI §10.1.6・§10.1.8、段 A1）：卓の状態（TableView）・牌譜の hora・ルールから、画面の部品が使う形に直す。
// 欄の名前は案（§10.1.6）で、フィーバーのセッションが F1-4・F1-5 で変えることがある。**名前は共通の部品（@mj/render-2d の fever-win.ts）の FEVER_FIELDS にだけ書く**：
// 変わったら、その表の右側を直すだけで画面の部品（text.ts・paint.ts）は直さない。形（入れ子・型）が変わったら、下の読む関数を直す。
// 画面は欄を読んで見せるだけで、フィーバーの決まり（誰がツモ切りだけか・アリスのヒット）を判断しない（原則 1）。
// 欄がない卓（天鳳三麻・欄が入る前の牌譜）では readFever が null を返し、画面は今までのまま
import type { Hora, TableView } from "@mj/log-types";
import { FEVER_FIELDS, type FeverFields, type FeverHora, readHora } from "@mj/render-2d";

export interface SeatFever {
  double: boolean;
  wins: number;
  points: number;
}

export interface FeverSeat {
  fever: SeatFever | null;
  tsumogiriOnly: boolean;
  /** 局が続く和了の後で、手が表になっている（v0.9 の hand_open。手の牌は卓の状態の hand がそのまま本当の牌） */
  handOpen: boolean;
  /** 河の何枚目が、局が続くツモ和了の後のツモ切りの牌か（v0.9 の river[].tsumo_hora。ロンされた牌は river[].ron のまま） */
  tsumoHora: number[];
}

export interface FeverTable {
  seats: FeverSeat[];
  /** この局の中でここまでの和了（欄がなければ result の和了） */
  horas: FeverHora[];
  rake: number[] | null;
}

type Obj = Record<string, unknown>;
/**
 * v0.9 の欄の名前（LOG_FORMAT §4.7）。共通の部品の FEVER_FIELDS にまだないので、ここで既定の名前を持つ。
 * 配信が FEVER_FIELDS に足したら（kitaFever・handOpen・tsumoHora）、そちらの名前を使う（下の nameOf）
 */
const V09 = { kitaFever: "fever", handOpen: "hand_open", tsumoHora: "tsumo_hora" } as const;
const nameOf = (F: FeverFields, k: keyof typeof V09): string => (F as Partial<Record<string, string>>)[k] ?? V09[k];
const isObj = (x: unknown): x is Obj => typeof x === "object" && x !== null && !Array.isArray(x);
const num = (x: unknown): number | null => (typeof x === "number" && Number.isFinite(x) ? x : null);
const field = (o: unknown, name: string): unknown => (isObj(o) ? o[name] : undefined);

function readSeatFever(x: unknown, F: FeverFields): SeatFever | null {
  if (!isObj(x)) return null;
  return { double: x[F.double] === true, wins: num(x[F.wins]) ?? 0, points: num(x[F.points]) ?? 0 };
}

/** 卓の状態からフィーバーの欄を読む。どの欄もない卓（天鳳三麻）は null */
export function readFever(v: TableView, F: FeverFields = FEVER_FIELDS): FeverTable | null {
  const seatsRaw = v.seats.map((s) => ({
    fever: field(s, F.seatFever),
    only: field(s, F.tsumogiriOnly),
    open: field(s, nameOf(F, "handOpen")),
    tsumoHora: (Array.isArray(s.river) ? (s.river as unknown[]) : []).flatMap((r, i) => (field(r, nameOf(F, "tsumoHora")) === true ? [i] : [])),
  }));
  const horasRaw = field(v, F.horasInKyoku);
  const rakeRaw = field(v, F.rake);
  const any = seatsRaw.some((s) => s.fever !== undefined || s.only !== undefined) || horasRaw !== undefined || rakeRaw !== undefined;
  if (!any) return null;
  const horas = (Array.isArray(horasRaw) ? (horasRaw as Hora[]) : (v.result?.horas ?? [])).map((h) => readHora(h, F));
  const rake = Array.isArray(rakeRaw) && rakeRaw.every((x) => num(x) !== null) ? (rakeRaw as number[]) : null;
  return { seats: seatsRaw.map((s) => ({ fever: readSeatFever(s.fever, F), tsumogiriOnly: s.only === true, handOpen: s.open === true, tsumoHora: s.tsumoHora })), horas, rake };
}

/**
 * 「フィーバーリーチ」の宣言 1 つ。after：その局で、宣言の前にあった和了の数（並べる順）。
 * by：立直の宣言（reach.fever）か、立直の後の抜きでの昇格（v0.9 の kita.fever。フィーバーの人ならダブルへの昇格）か
 */
export interface FeverReach {
  seat: number;
  double: boolean;
  after: number;
  by: "reach" | "kita";
}
/**
 * その局の、その時点までの「フィーバーリーチ」の宣言（牌譜の行 reach・kita の印から）。
 * 宣言牌・抜いた牌がロンされても宣言は残る（掛け声は出たので。卓の状態の fever_reach と同じ、LOG_FORMAT §4.7）
 */
export function feverReachesOf(lines: readonly Record<string, unknown>[], kyokuIdx: number, eventIdx: number, F: FeverFields = FEVER_FIELDS): FeverReach[] {
  const out: FeverReach[] = [];
  let after = 0;
  for (const l of lines) {
    if (l.kyoku_idx !== kyokuIdx || Number(l.event_idx) > eventIdx) continue;
    if (l.type === "hora") after++;
    const f = l.type === "reach" ? l[F.reachFever] : l.type === "kita" ? l[nameOf(F, "kitaFever")] : undefined;
    if (isObj(f)) out.push({ seat: Number(l.actor), double: f[F.double] === true, after, by: l.type === "kita" ? "kita" : "reach" });
  }
  return out;
}
