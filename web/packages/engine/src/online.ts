// オンライン対戦の、画面の側の受け口（GAME_PROTOCOL §5.6）。1 人の対局の GameClient（Worker）に当たるもので、サーバー（web/apps/game-server）と
// WebSocket で話す。席の鍵はここが覚えて付けるので、画面は席の番号も鍵も送らない。待ちの範囲を送る口はない（サーバーが決める）
import type { GameLength, GameMessage, GameRules, TimeSetting } from "./game-protocol";
import type { ReplyMeta } from "./game";
import type { WinAt } from "./win-wait";

/** やり取りの版（GAME_PROTOCOL の版）。サーバーと違えば始めない */
export const ONLINE_PROTOCOL = 18;

export type OnlineSeat = { kind: "human" } | { kind: "ai"; model?: string | null };
/** 席の一覧（ほかの人に見せてよいものだけ） */
export interface PublicSeat {
  seat: number;
  kind: "human" | "ai";
  /** 人の名前（空きなら null）。AI の席は学習したモデルの id（RuleBot なら null） */
  name: string | null;
  connected: boolean;
  /** 代わりの打ち手（RuleBot）が打っているか（GAME_PROTOCOL §5.6。理由は入らない） */
  standin: boolean;
}

/** 部屋の対局の形（主が作るときに決める。待つ部屋にいる人・始まった人・戻った人に知らせる） */
export interface RoomForm {
  rules: GameRules;
  length: GameLength;
  /** 持ち時間（いつもある） */
  time: TimeSetting;
}

/** サーバーで選べる学習したモデルと、使える対局の形（GAME_UI §10.2.19。置き場所は入れない） */
export interface ServerModel {
  /** `s3@u560` の形（牌譜に残る名前と同じ） */
  id: string;
  forms: { rules: GameRules; length: GameLength }[];
}

/** サーバー → 画面 */
export type OnlineMessage =
  | { type: "hello"; protocol: number; screen: string; models: ServerModel[] }
  | ({ type: "created"; room: string; seat: number; seat_key: string } & RoomForm)
  | ({ type: "joined"; room: string; seat: number; seat_key: string } & RoomForm)
  /** 席の鍵で戻った。続けて、それまでの行の update（from は 0）が来る。over なら対局は終わっていて、牌譜（log）だけ取れる */
  | ({ type: "resumed"; room: string; seat: number; over: boolean } & RoomForm)
  | { type: "seats"; seats: PublicSeat[] }
  /** 対局が始まった。席はサーバーのくじで決まる（待つ部屋の席から変わる）。待ちの範囲・種・塩は入れない */
  | ({ type: "started"; seat: number } & RoomForm)
  | { type: "rejected"; message: string; action?: string }
  | Extract<GameMessage, { type: "update" | "clock" | "win_wait" | "log" | "error" }>;

export interface Ticket {
  room: string;
  seat_key: string;
}

/** 線が生きているかを確かめる間と、返事・つながるのを待つ長さ（ミリ秒） */
const CHECK_MS = 10_000;
const ANSWER_MS = 4_000;
const CONNECT_MS = 8_000;

export class OnlineClient {
  private readonly ws: WebSocket;
  private key: string | null = null;
  private room: string | null = null;
  /** 自分の席（座るまで null） */
  seat: number | null = null;
  private readonly listeners: ((m: OnlineMessage) => void)[] = [];
  /** サーバーの hello が届いたら解ける（切れたら断る） */
  readonly ready: Promise<void>;
  private readonly closers: (() => void)[] = [];
  private closed = false;
  private readonly checking: ReturnType<typeof setInterval>;
  /** 返事を待っている確かめ（つながるまでは、つながるのを待つ） */
  private waiting: ReturnType<typeof setTimeout> | null;
  private readonly hello: object;
  /** サーバーで選べるモデル（ready の後） */
  models: ServerModel[] = [];

  constructor(url: string, screen: string) {
    this.ws = new WebSocket(url);
    this.ready = new Promise((resolve, reject) => {
      this.onMessage((m) => {
        if (m.type !== "hello") return;
        this.models = m.models;
        resolve();
      });
      this.onClose(() => reject(new Error("the connection closed")));
    });
    this.ready.catch(() => {});
    this.hello = { type: "hello", protocol: ONLINE_PROTOCOL, screen };
    this.waiting = setTimeout(() => this.lost(), CONNECT_MS);
    this.checking = setInterval(() => this.check(), CHECK_MS);
    this.ws.addEventListener("open", () => this.send(this.hello));
    this.ws.addEventListener("close", () => this.lost());
    this.ws.addEventListener("message", (ev) => {
      if (this.closed) return;
      this.answered();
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
    this.closers.push(f);
  }

  /**
   * 線が生きているか確かめる。スマホの画面を消した・Wi-Fi が切れたときは、切れた知らせ（close）が来ないまま黙って止まることがある
   * （ブラウザの WebSocket は、サーバーの ping を頁に見せない）。hello を送り、どの中身も返らなければ切れたとみなす。画面に戻った時にも呼ぶ
   */
  check(): void {
    if (this.closed || this.waiting !== null || this.ws.readyState !== 1) return;
    this.waiting = setTimeout(() => this.lost(), ANSWER_MS);
    this.send(this.hello);
  }
  private answered(): void {
    if (this.waiting !== null) clearTimeout(this.waiting);
    this.waiting = null;
  }
  /** 切れた（知らせが来たか、返事がない）。1 度だけ知らせ、この後に届くものは見ない */
  private lost(): void {
    if (this.closed) return;
    this.closed = true;
    this.answered();
    clearInterval(this.checking);
    this.ws.close();
    for (const f of this.closers) f();
  }

  private send(m: object): void {
    if (!this.closed) this.ws.send(JSON.stringify(m));
  }
  /** 席の鍵を付けて送る（座る前は何もしない） */
  private mine(m: object): void {
    if (this.key !== null) this.send({ ...m, seat_key: this.key });
  }

  create(o: { seats: OnlineSeat[]; name: string; password?: string } & RoomForm): void {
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
  /** 和了のたびの結果の窓の「確認」（番号は win_wait のまま） */
  winOk(at: WinAt): void {
    this.mine({ type: "win_ok", kyoku_idx: at.kyoku_idx, event_idx: at.event_idx });
  }
  log(): void {
    this.mine({ type: "log" });
  }
  /**
   * 対局の途中で自分からやめる：席をすぐ代わりの打ち手に渡してもらい、閉じる（送った順に届くので、閉じる前に届く）。券で戻れる。
   * 届かなければ（その前に線が切れていたなど）、サーバーからは切れたのと同じに見えて、持ち時間まで待つ
   */
  leave(): void {
    this.mine({ type: "leave" });
    this.close();
  }
  /** 閉じる（サーバーは、対局の途中なら代わりの打ち手にする） */
  close(): void {
    this.ws.close();
  }
}
