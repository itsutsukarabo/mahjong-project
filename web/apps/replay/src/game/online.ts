// オンラインの入口の、画面の部品を持たない部分（GAME_UI §10.2.13）：つなぎ先・招待の URL・名前・断られた理由の文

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
    "the host left the room": "部屋を作った人が出たので、部屋はなくなりました",
    no_seat: "その対局にはもう戻れません（終わってから時間がたったか、止まりました）",
    "this seat was opened on another screen": "この席は、別の画面で開かれました",
    "the server is stopping": "サーバーを止めます（入れ替えなど）。この対局は続けられません。少し待ってから、部屋を作り直してください",
    no_room: "その招待の部屋はありません（終わったか、符号の打ち間違いです）",
    full: "その部屋はもう満席です",
    started: "その部屋の対局はもう始まっています",
    bad_name: "その名前は使えません",
    "wrong password": "合言葉が違います",
    "no such model on the server": "その AI は、もうサーバーにありません。窓を開き直して選んでください",
    "the models stopped working on the server": "サーバーの AI が動かなくなっています。RuleBot を選んでください",
    "seats are still open": "まだ全員がそろっていません",
  };
  return known[message] ?? `サーバーに断られました：${message}`;
}
