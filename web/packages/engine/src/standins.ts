// 代わりの打ち手が人の席を打った所の一覧（LOG_FORMAT §4.1 の注の game_start.standins）：型と、牌譜の 1 行目からの読み方
export type StandinReason = "disconnected" | "timeouts" | "record_end";

export interface Standin {
  seat: number;
  /** 代わりが最初に打った判断の番号 */
  from_decision: number;
  /** その判断の直前の最後のイベント [kyoku_idx, event_idx] */
  after: [number, number];
  /** 人がまた判断した最初の判断の直前の最後のイベント。null は、その後に人の判断がない */
  until: [number, number] | null;
  by: string;
  reason: StandinReason;
}

/** game_start から一覧を読む（なければ空）。古い牌譜の `standin`（1 席分）は 1 行として読む */
export function standinsOf(gameStart: { standins?: unknown; standin?: unknown }): Standin[] {
  if (Array.isArray(gameStart.standins)) return gameStart.standins as Standin[];
  const old = gameStart.standin;
  if (typeof old !== "object" || old === null) return [];
  return [{ ...(old as Omit<Standin, "until" | "reason">), until: null, reason: "record_end" }];
}
