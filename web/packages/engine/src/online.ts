// オンライン対戦の、画面の側の受け口（GAME_PROTOCOL §5.6）。1 人の対局の GameClient（Worker）に当たるもので、サーバー（web/apps/game-server）と
// WebSocket で話す。席の鍵はここが覚えて付けるので、画面は席の番号も鍵も送らない。待ちの範囲を送る口はない（サーバーが決める）
import type { GameLength, GameMessage, TimeSetting } from "./game-protocol";
import type { ReplyMeta } from "./game";

/** やり取りの版（GAME_PROTOCOL の版）。サーバーと違えば始めない */
export const ONLINE_PROTOCOL = 14;

export type OnlineSeat = { kind: "human" } | { kind: "ai"; model?: string | null };
/** 席の一覧（ほかの人に見せてよいものだけ） */
export interface PublicSeat {
  seat: number;
  kind: "human" | "ai";
  name: string | null;
  connected: boolean;
  /** 代わりの打ち手（RuleBot）が打っているか（GAME_PROTOCOL §5.6。理由は入らない） */
  standin: boolean;
}

/** サーバー → 画面 */
export type OnlineMessage =
  | { type: "hello"; protocol: number; screen: string }
  | { type: "created"; room: string; seat: number; seat_key: string }
  | { type: "joined"; room: string; seat: number; seat_key: string }
  /** 席の鍵で戻った。続けて、それまでの行の update（from は 0）が来る。over なら対局は終わっていて、牌譜（log）だけ取れる */
  | { type: "resumed"; room: string; seat: number; length: GameLength; time: TimeSetting; over: boolean }
  | { type: "seats"; seats: PublicSeat[] }
  /** 対局が始まった。席はサーバーのくじで決まる（待つ部屋の席から変わる）。time は持ち時間（いつもある）。待ちの範囲・種・塩は入れない */
  | { type: "started"; seat: number; length: GameLength; time: TimeSetting }
  | { type: "rejected"; message: string; action?: string }
  | Extract<GameMessage, { type: "update" | "clock" | "log" | "error" }>;

export interface Ticket {
  room: string;
  seat_key: string;
}

export class OnlineClient {
  private readonly ws: WebSocket;
  private key: string | null = null;
  private room: string | null = null;
  /** 自分の席（座るまで null） */
  seat: number | null = null;
  private readonly listeners: ((m: OnlineMessage) => void)[] = [];
  /** サーバーの hello が届いたら解ける（切れたら断る） */
  readonly ready: Promise<void>;

  constructor(url: string, screen: string) {
    this.ws = new WebSocket(url);
    this.ready = new Promise((resolve, reject) => {
      this.onMessage((m) => {
        if (m.type === "hello") resolve();
      });
      this.ws.addEventListener("close", () => reject(new Error("the connection closed")));
    });
    this.ready.catch(() => {});
    this.ws.addEventListener("open", () => this.send({ type: "hello", protocol: ONLINE_PROTOCOL, screen }));
    this.ws.addEventListener("message", (ev) => {
      const m = JSON.parse(String(ev.data)) as OnlineMessage;
      if (m.type === "created" || m.type === "joined") [this.key, this.seat, this.room] = [m.seat_key, m.seat, m.room];
      if (m.type === "started" || m.type === "resumed") this.seat = m.seat;
      for (const l of [...this.listeners]) l(m);
    });
  }

  onMessage(f: (m: OnlineMessage) => void): void {
    this.listeners.push(f);
  }
  onClose(f: () => void): void {
    this.ws.addEventListener("close", f);
  }

  private send(m: object): void {
    this.ws.send(JSON.stringify(m));
  }
  /** 席の鍵を付けて送る（座る前は何もしない） */
  private mine(m: object): void {
    if (this.key !== null) this.send({ ...m, seat_key: this.key });
  }

  create(o: { length: GameLength; seats: OnlineSeat[]; name: string; password?: string; time: TimeSetting }): void {
    this.send({ type: "create", ...o });
  }
  join(room: string, name: string): void {
    this.send({ type: "join", room, name });
  }
  /** 切れた後に戻るための券（座る前は null）。この席の人だけのもの：ほかの人に見せない */
  get ticket(): Ticket | null {
    return this.key !== null && this.room !== null ? { room: this.room, seat_key: this.key } : null;
  }
  /** 券で自分の席に戻る */
  resume(t: Ticket): void {
    [this.key, this.room] = [t.seat_key, t.room];
    this.send({ type: "resume", room: t.room, seat_key: t.seat_key });
  }
  /** 続けて時間切れで代わりの打ち手になった後、次の判断から自分で打つ */
  back(): void {
    this.mine({ type: "back" });
  }
  start(): void {
    this.mine({ type: "start" });
  }
  act(action: string, meta: ReplyMeta & { decision: number }): void {
    this.mine({ type: "act", action, ...meta });
  }
  nuki(tiles: "all" | string[], meta: ReplyMeta & { decision: number }): void {
    this.mine({ type: "nuki", tiles, ...meta });
  }
  shown(decision: number): void {
    this.mine({ type: "shown", decision });
  }
  nextKyoku(): void {
    this.mine({ type: "next_kyoku" });
  }
  log(): void {
    this.mine({ type: "log" });
  }
  /** 閉じる（サーバーは、対局の途中なら代わりの打ち手にする） */
  close(): void {
    this.ws.close();
  }
}
