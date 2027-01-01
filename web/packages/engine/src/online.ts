// オンライン対戦の、画面の側の受け口（GAME_PROTOCOL §5.6）。1 人の対局の GameClient（Worker）に当たるもので、サーバー（web/apps/game-server）と
// WebSocket で話す。席の鍵はここが覚えて付けるので、画面は席の番号も鍵も送らない。待ちの範囲を送る口はない（サーバーが決める）
import type { GameAuto } from "./auto";
import type { GameLength, GameMessage, GameRules, RulesDetail } from "./game-protocol";
import type { ReplyMeta } from "./game";
import type { WinAt } from "./win-wait";

/** やり取りの版（GAME_PROTOCOL の版）。サーバーと違えば始めない（第19版：友人戦の流れ、第20版：結果の窓 F2、第22版：終わりの画面 F3、第23版：通算成績 F4、第24版：ルールの詳細設定 S1-f、第30版〔25〕：祝儀のあるルールの局の最後の窓に kyoku_end まで送る S1-h A1、第32版〔26〕：4 つの切り替えを局を進める側が持つ、第37版〔27〕：部屋のルールの知らせの上限を 64 KB に。§5.9・§5.8・§5.6） */
export const ONLINE_PROTOCOL = 27;
/** 画面 → サーバーの 1 つの中身の上限（バイト。UTF-8 の JSON の長さ。GAME_PROTOCOL §5.6 第37版）。部屋のルール `set_rules` のほかの種類 */
export const MESSAGE_MAX_BYTES = 16384;
/** 部屋のルール `set_rules` の上限（バイト。牌の設定 `tiles.set` の全部の行を送れるように：オーナー 2027-01-01 23:15。前は 16384） */
export const SET_RULES_MAX_BYTES = 65536;
/** その種類の中身の上限（バイト）。サーバーの受け口（WebSocket の maxPayload）は一番大きい上限 {@link SET_RULES_MAX_BYTES} */
export const messageMaxBytes = (type: string): number => (type === "set_rules" ? SET_RULES_MAX_BYTES : MESSAGE_MAX_BYTES);
/** 中身の大きさ（バイト）：画面が送る JSON の文字列を UTF-8 にした長さ。サーバーも受けた文字列を同じ物差しで測る */
export const messageBytes = (json: string): number => new TextEncoder().encode(json).length;
/** 友人戦では持ち時間が要る（オーナーの決め 2026-12-29、案 A）：持ち時間なしのルールを、画面もサーバーも断る言葉 */
export const NEED_TIME = "友人戦では持ち時間が要ります";

/** ホストが席に置くもの（②-4）：AI（model が null なら RuleBot）か、空き（人を席から外す・AI を退かす） */
export type SeatSet = { kind: "ai"; model: string | null } | { kind: "open" };
/** 席の一覧（ほかの人に見せてよいものだけ） */
export interface PublicSeat {
  seat: number;
  /** open は空いた人の席（だれも座っていない） */
  kind: "human" | "ai" | "open";
  /** 座っているメンバーの番号（人の席だけ） */
  member: number | null;
  /** 人の名前（空きなら null）。AI の席は学習したモデルの id（RuleBot なら null） */
  name: string | null;
  connected: boolean;
  /** 代わりの打ち手（RuleBot）が打っているか（GAME_PROTOCOL §5.6。理由は入らない） */
  standin: boolean;
}
/** 部屋のメンバー（鍵・プレイヤーの番号は入らない） */
export interface PublicMember {
  member: number;
  name: string;
  connected: boolean;
}

/** 部屋のルール（② でホストが決める。「開始」の時に決まる。第24版：基本の名前と、プリセットと違う値。長さ・持ち時間もルールの値で、持ち時間はいつもある） */
export interface RoomForm {
  rules: RoomRules;
}
/** 友人戦のルール（edits はいつもある。空ならプリセットのまま） */
export type RoomRules = Required<RulesDetail>;

/** サーバーで選べる学習したモデル（GAME_UI §10.2.19。置き場所は入れない。使えるかは部屋のルールで決まる：RoomView.models） */
export interface ServerModel {
  /** `s3@u560` の形（牌譜に残る名前と同じ） */
  id: string;
}
/** 部屋のルールで、そのモデルが使えるか（problems が空なら使える。中身はエンジンの確かめの言葉：キーの名前など） */
export interface ModelFit {
  id: string;
  problems: string[];
}

/** この部屋で打った対局（② の一覧。新しいものが後ろ。部屋が残る間、1 部屋 ROOM_GAMES_MAX 局まで） */
export interface RoomGame {
  game_id: string;
  rules: RoomRules;
  /** 終わった時刻（ISO 8601） */
  ended_at: string;
  /** finished は最後まで。ほかは途中で止まった（全員が切れた・サーバーを止めた・続けられなかった） */
  end: string;
  /** 牌譜を取れるか（止まった対局でエンジンが出せなかった時は false） */
  log: boolean;
}
/** 通算成績の表の 1 行（メンバーごと。GAME_FRIEND_FLOW §5） */
export interface StatsRow {
  /** メンバーの番号 */
  member: number;
  /** 今の名前（その部屋で最後に使ったもの） */
  name: string;
  games: number;
  /** 1 位・2 位・3 位の数 */
  ranks: number[];
  mean_rank: number;
  mean_score: number;
  /** 通算：その形の、終わった対局の点の合計（平均点 × 対局。丸めない。GAME_PROTOCOL 第25版） */
  total_score: number;
  /** その席を代わりの打ち手が 1 度でも打った対局の数（games に入っている） */
  standin_games: number;
  /**
   * 祝儀の枚数の合計（牌譜の game_end.chips_total の、その席の分の和。GAME_RULES_EDIT §6.2、S1-h の C1）。祝儀のないタブは 0。
   * 枚数の分からない対局（新しい行の形の前の行で、牌譜も残っていない）が 1 つでもあれば null（画面は「—」）
   */
  chips_total: number | null;
}
/**
 * 通算成績のタブ（GAME_PROTOCOL 第29版・第30版の stats、S1-h）。key：基本の名前 ＋ ":" ＋ time.*・log_visibility.* を除いた全部の値の指紋（stats-key.ts）。
 * rules：そのタブの最初の対局のルール（見出しの名前と違いの一覧を作るため）。length はそのルールの table.length。chips：祝儀のあるルールか（祝儀の列を出す）
 */
export interface StatsTab {
  key: string;
  rules: RoomRules;
  length: GameLength;
  chips: boolean;
  rows: StatsRow[];
}
/** 1 部屋に覚える対局の数（古いものから忘れる） */
export const ROOM_GAMES_MAX = 20;
/** ③-5「もう 1 ゲーム！」を押せる秒（GAME_FRIEND_FLOW ③-5、Q6） */
export const AGAIN_SECONDS = 10;

/** 部屋の様子（② の画面はこれだけで描く。変わるたびに部屋の全員に届く） */
export interface RoomView extends RoomForm {
  type: "room";
  code: string;
  /** ホストのメンバーの番号 */
  host: number;
  members: PublicMember[];
  seats: PublicSeat[];
  state: "waiting" | "playing";
  games: RoomGame[];
  /** ルールの全部の値（エンジンの rules_full：ルールの TOML と同じ入れ子。見るだけの人の窓・持ち時間の字に使う） */
  rules_full: Record<string, Record<string, unknown>>;
  /** サーバーのモデルが、このルールで使えるか（hello の models と同じ順） */
  models: ModelFit[];
}

/** サーバー → 画面 */
export type OnlineMessage =
  | { type: "hello"; protocol: number; screen: string; models: ServerModel[] }
  /** 部屋に入った（作った・招待で入った・入室の鍵で戻った）。member は自分の番号 */
  | { type: "entered"; room: string; member: number; member_key: string }
  /** 席に座った（入室の鍵で戻った時、座っていればもう 1 度） */
  | { type: "seated"; seat: number; seat_key: string }
  | RoomView
  /** ルールが変わって使えなくなった AI の席を空けた（全員に。GAME_RULES_EDIT §3、Q9・Q10。problems はエンジンの確かめの言葉） */
  | { type: "seat_cleared"; seats: { seat: number; model: string; problems: string[] }[] }
  /** ③-1 開始の知らせの窓：くじの後の席。ok が false なら OK のない 2 秒の窓（2 回目） */
  | { type: "start_check"; seats: { seat: number; member: number | null; name: string | null; kind: "human" | "ai" }[]; ok: boolean }
  /** ③-1 の残りの秒（サーバーが数える。画面は 0 が届いたら自分から start_ok を送る） */
  | { type: "start_wait"; left: number }
  /** 配牌を配った時の往復の測り（2026-12-31、pace.ts）。画面の受け口は届いたらすぐ同じ番号の pong を返す（画面には渡さない） */
  | { type: "ping"; n: number }
  /** 対局が始まった。待ちの範囲・種・塩は入れない */
  | ({ type: "started"; seat: number } & RoomForm)
  /** 打っている対局に入室の鍵で戻った。続けて、それまでの行の update（from は 0）が来る */
  | ({ type: "resumed"; room: string; seat: number; over: boolean } & RoomForm)
  /** ③-5「もう 1 ゲーム！」の残りの秒（10・9…0。サーバーが数える。対局に座っていた人だけに） */
  | { type: "again_wait"; left: number }
  /** ③-5 でそろわないと決まった（だれかが待機場所に戻った・切れた／代わりの打ち手がいた／10 秒が過ぎた。だれが押さなかったかは入れない） */
  | { type: "again_off"; why: "left" | "standin" | "timeout" }
  | { type: "rejected"; message: string; action?: string }
  | Extract<GameMessage, { type: "update" | "clock" | "win_wait" | "error" }>
  /** 全情報版の牌譜。game_id はどの対局か（② の一覧から頼んだ時と同じ） */
  | { type: "log"; text: string; game_id?: string }
  /** 通算成績（stats の返事） */
  | { type: "stats"; tabs: StatsTab[] };

/** 部屋に戻るための券（入室の鍵。この人だけのもの：ほかの人に見せない） */
export interface Ticket {
  room: string;
  member_key: string;
}

/** 線が生きているかを確かめる間と、返事・つながるのを待つ長さ（ミリ秒） */
const CHECK_MS = 10_000;
const ANSWER_MS = 4_000;
const CONNECT_MS = 8_000;

export class OnlineClient {
  private readonly ws: WebSocket;
  /** 入室の鍵と席の鍵 */
  private memberKey: string | null = null;
  private seatKey: string | null = null;
  private room: string | null = null;
  /** 部屋の中の自分の番号（入るまで null） */
  member: number | null = null;
  /** 自分の席（座るまで null。対局の間は、くじの後の席） */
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
      // 往復の測り：すぐ返す（画面の描き直しを待たない）。画面には渡さない
      if (m.type === "ping") return this.mine({ type: "pong", n: m.n });
      if (m.type === "entered") [this.memberKey, this.member, this.room] = [m.member_key, m.member, m.room];
      if (m.type === "seated") [this.seatKey, this.seat] = [m.seat_key, m.seat];
      if (m.type === "started" || m.type === "resumed") this.seat = m.seat;
      // 立った・席から外された：席の鍵は使えなくなっている
      if (m.type === "room" && this.member !== null && m.state === "waiting" && !m.seats.some((x) => x.kind === "human" && x.member === this.member)) [this.seatKey, this.seat] = [null, null];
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
    if (this.seatKey !== null) this.send({ ...m, seat_key: this.seatKey });
  }
  /** 入室の鍵を付けて送る（入る前は何もしない） */
  private asMember(m: object): void {
    if (this.memberKey !== null) this.send({ ...m, member_key: this.memberKey });
  }

  /** 部屋を作る（①-1）。player はブラウザに覚えたプレイヤーの番号 */
  create(o: { name: string; player: string; password?: string }): void {
    this.send({ type: "create", ...o });
  }
  /** 招待で入る（②-1。席には座らない） */
  enter(room: string, name: string, player: string): void {
    this.send({ type: "enter", room, name, player });
  }
  /** 部屋に戻るための券（入る前は null）。この人だけのもの：ほかの人に見せない */
  get ticket(): Ticket | null {
    return this.memberKey !== null && this.room !== null ? { room: this.room, member_key: this.memberKey } : null;
  }
  /** 券で部屋に戻る（①-2・つなぎ直し）。対局の途中なら、サーバーは行・時計・窓を送り直す */
  rejoin(t: Ticket): void {
    [this.memberKey, this.room] = [t.member_key, t.room];
    this.send({ type: "rejoin", room: t.room, member_key: t.member_key });
  }
  sit(seat: number): void {
    this.asMember({ type: "sit", seat });
  }
  stand(): void {
    this.asMember({ type: "stand" });
  }
  /** ホストだけ：ルール（②-3。長さ・持ち時間もルールの値。全部の値を送り、サーバーは確かめるだけ：第24版） */
  setRules(rules: RoomRules): void {
    this.asMember({ type: "set_rules", rules });
  }
  /** そのルールを送る set_rules の大きさ（バイト。{@link setRules} が送る中身と同じもの。入る前は入室の鍵を空で数える） */
  setRulesBytes(rules: RoomRules): number {
    return messageBytes(JSON.stringify({ type: "set_rules", rules, member_key: this.memberKey ?? "" }));
  }
  /** ホストだけ：席に AI を置く・席を空ける（②-4） */
  setSeat(seat: number, spec: SeatSet): void {
    this.asMember({ type: "set_seat", seat, spec });
  }
  /** ホストだけ：ほかのメンバーにホストを渡す */
  passHost(to: number): void {
    this.asMember({ type: "pass_host", to });
  }
  /** ③-1 の OK */
  startOk(): void {
    this.mine({ type: "start_ok" });
  }
  /** 続けて時間切れで代わりの打ち手になった後、次の判断から自分で打つ */
  back(): void {
    this.mine({ type: "back" });
  }
  /** ホストだけ：開始（②-5） */
  start(): void {
    this.asMember({ type: "start" });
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
  /** 4 つの切り替え（GAME_PROTOCOL §5.6）。変えた時と、始める時（start_check）・戻った時（resumed）に送る。サーバーが席ごとに持つ */
  auto(a: GameAuto): void {
    this.mine({ type: "auto", auto: a });
  }
  /** 結果の窓の OK（③-3。番号は win_wait のまま。GAME_PROTOCOL §5.9） */
  winOk(at: WinAt): void {
    this.mine({ type: "win_ok", kyoku_idx: at.kyoku_idx, event_idx: at.event_idx });
  }
  /** 全情報版の牌譜：game_id なしは今の部屋の最後の対局（終わってから）、ありは ② の一覧の対局 */
  log(gameId?: string): void {
    this.asMember(gameId === undefined ? { type: "log" } : { type: "log", game_id: gameId });
  }
  /** 通算成績（② を開いた時・一覧が増えた時・③-5） */
  stats(): void {
    this.asMember({ type: "stats" });
  }
  /** ③-5「もう 1 ゲーム！」 */
  again(): void {
    this.asMember({ type: "again" });
  }
  /** ③-5「待機場所に戻る」（押せる 10 秒の間なら、ほかの人にそろわないと知らせる） */
  toLobby(): void {
    this.asMember({ type: "to_lobby" });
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
