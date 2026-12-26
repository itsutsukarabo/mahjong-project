// オンラインの入口の、画面の部品を持たない部分（GAME_UI §10.2.13・§10.2.21）：つなぎ先・招待の URL・名前・プレイヤーの番号・入った部屋の一覧・断られた理由の文
import { GAME_RULES, type GameRules } from "@mj/engine/game-protocol";

interface Place {
  protocol: string;
  host: string;
  origin: string;
  pathname: string;
  search: string;
}

/**
 * つなぎ先の WebSocket の URL。オンラインの入口を出さないなら null。
 * 選べるのは、この頁を配ったサーバー（online=1）か、この PC のサーバー（port=番号）だけ：
 * ほかの所の番地を URL で渡せると、にせのサーバーへつながせて合言葉を取る頁が作れる
 */
export function serverUrl(l: Place): string | null {
  const q = new URLSearchParams(l.search);
  const port = q.get("port");
  if (port !== null) return /^\d{1,5}$/.test(port) && Number(port) > 0 && Number(port) < 65536 ? `ws://127.0.0.1:${Number(port)}/ws` : null;
  if (q.get("online") !== "1" || !/^https?:$/.test(l.protocol)) return null;
  return `${l.protocol === "https:" ? "wss" : "ws"}://${l.host}/ws`;
}

/** 友人に送る URL。招待の符号は # の後に置く（# の後はブラウザがサーバーへ送らないので、配る側の記録や参照元に残らない） */
export function inviteUrl(l: Place, room: string): string {
  const q = new URLSearchParams(l.search);
  const port = q.get("port");
  return `${l.origin}${l.pathname}?${port !== null ? `port=${port}` : "online=1"}#room=${room}`;
}

export function roomFromHash(hash: string): string | null {
  const room = new URLSearchParams(hash.replace(/^#/, "")).get("room")?.trim() ?? "";
  return /^[0-9A-Za-z-]{1,24}$/.test(room) ? room : null;
}

/** 名前：前後の空白を取り、制御文字を外す。空なら "" */
export function cleanName(text: string): string {
  return text.replace(/\p{C}/gu, "").trim().slice(0, 12);
}

/** プレイヤーの番号（GAME_FRIEND_FLOW §1：端末ごと、成績の見分け）。16 進 32 字。覚えたものが壊れていれば作り直す */
export function playerId(saved: string | null, make: () => string): { id: string; fresh: boolean } {
  if (saved !== null && /^[0-9a-f]{32}$/.test(saved)) return { id: saved, fresh: false };
  return { id: make(), fresh: true };
}

/** 入った部屋（①-2）：部屋の符号・入室の鍵・最後に入った時刻・ルール。入室の鍵はこの端末だけのもの（ほかの人に見せない） */
export interface RoomEntry {
  room: string;
  member_key: string;
  at: number;
  rules: GameRules;
}

/** ルールの短い名前（画面の字。並びは GAME_RULES） */
export const RULES_JA: Record<GameRules, string> = { "tenhou-sanma": "天鳳三麻", "fever-sanma": "フィーバー三麻", "tenhou-yonma": "天鳳四麻" };
/** 覚えておく長さ（サーバーは最後の入室から 24 時間で部屋を消す：GAME_FRIEND_FLOW §1.1）と、覚える数の上限 */
export const ROOM_KEEP_MS = 24 * 60 * 60_000;
export const ROOM_KEEP_MAX = 20;

/** 覚えた一覧を読む：壊れた中身・24 時間を過ぎたものは捨て、新しい順に */
export function readRooms(text: string | null, now: number): RoomEntry[] {
  let v: unknown;
  try {
    v = JSON.parse(text ?? "[]");
  } catch {
    return [];
  }
  if (!Array.isArray(v)) return [];
  const ok = (e: unknown): e is RoomEntry => {
    if (typeof e !== "object" || e === null) return false;
    const r = e as Record<string, unknown>;
    return typeof r.room === "string" && /^[0-9A-Z]{16}$/.test(r.room) && typeof r.member_key === "string" && /^[A-Za-z0-9_-]{43}$/.test(r.member_key) && typeof r.at === "number" && Number.isFinite(r.at) && GAME_RULES.includes(r.rules as GameRules);
  };
  return v
    .filter(ok)
    .filter((e) => now - e.at < ROOM_KEEP_MS && e.at <= now + 60_000)
    .map(({ room, member_key, at, rules }) => ({ room, member_key, at, rules }))
    .sort((a, b) => b.at - a.at)
    .slice(0, ROOM_KEEP_MAX);
}

/** 部屋を覚える（同じ部屋は置き換える）・忘れる */
export function putRoom(list: RoomEntry[], e: RoomEntry): RoomEntry[] {
  return [e, ...list.filter((x) => x.room !== e.room)].slice(0, ROOM_KEEP_MAX);
}
export function dropRoom(list: RoomEntry[], room: string): RoomEntry[] {
  return list.filter((x) => x.room !== room);
}

/** 一覧の 1 行：部屋の符号の頭 4 字・ルール・最後に入った日時（その端末の時刻） */
export function roomLine(e: RoomEntry, at: Date = new Date(e.at)): string {
  const two = (n: number) => String(n).padStart(2, "0");
  return `${e.room.slice(0, 4)}…・${RULES_JA[e.rules]}・${at.getMonth() + 1}/${at.getDate()} ${two(at.getHours())}:${two(at.getMinutes())}`;
}

/** 切れた後に、つなぎ直すまでの間（ミリ秒）。使い切ったらあきらめる（人が全員切れた対局はサーバーが 60 秒で止める） */
export const RELINK_MS = [300, 1000, 2000, 3000, 5000, 5000, 10_000, 10_000, 15_000, 15_000, 30_000, 30_000] as const;

/** 持ち時間の設定を、オンラインの対局の持ち時間に（必ずある：なし・ルールのままなら、設定の窓の「自分で決める」の既定の値） */
export function onlineTime<T extends { enabled: boolean; per_action: number; reserve: number }>(t: T | undefined): T | { enabled: true; per_action: number; reserve: number } {
  return t?.enabled ? t : { enabled: true, per_action: 3, reserve: 20 };
}

/** ほかの人の席が変わった知らせ（変わっていなければ null）。切れただけの間は、持ち時間まで本人を待っている */
export function seatNews(name: string, was: { connected: boolean; standin: boolean }, now: { connected: boolean; standin: boolean }): string | null {
  if (now.standin && !was.standin) return `${name} さんの代わりに RuleBot が打ちます`;
  if (!now.connected && was.connected && !now.standin) return `${name} さんの回線が切れました。持ち時間の間は戻るのを待ちます`;
  if ((now.connected && !was.connected) || (!now.standin && was.standin)) return `${name} さんが戻りました`;
  return null;
}

/** 断られた理由を、人が読む文に（知らない理由はそのまま出す） */
export function onlineNote(message: string): string {
  if (message.startsWith("protocol ")) return "サーバーと画面の版が違います。ページを読み込み直してください";
  const known: Record<string, string> = {
    "this seat was opened on another screen": "この席は、別の画面で開かれました",
    "the server is stopping": "サーバーを止めます（入れ替えなど）。この対局は続けられません。少し待ってから、部屋を作り直してください",
    no_room: "その部屋はありません（最後に入ってから 24 時間たったか、符号の打ち間違いです）",
    full: "その部屋はもう満席です",
    started: "対局中です。終わるまで待ってください",
    bad_name: "その名前は使えません",
    "wrong password": "合言葉が違います",
    "no such model on the server": "その AI は、もうサーバーにありません。選び直してください",
    "the models stopped working on the server": "サーバーの AI が動かなくなっています。RuleBot を選んでください",
    "seats are still open": "まだ席が埋まっていません",
    taken: "その席にはもうだれかが座っています",
    "only the host does this": "ホストだけができます",
    "only the host starts the game": "ホストだけが始められます",
    too_many_rooms: "サーバーの部屋がいっぱいです。少し待ってから作ってください",
    "not your room": "この部屋の操作はできません。部屋に入り直してください",
  };
  return known[message] ?? `サーバーに断られました：${message}`;
}
