// サーバーの設定（GAME_UI §10.2.11）。値は環境変数か、このフォルダの .env（.gitignore に入っている。例は .env.example）から読む。
// 秘密（部屋を作る合言葉）はリポジトリに入れない。待ち受けるのはこの PC の中だけで、外へは前に置いた Caddy（TLS）が渡す（GAME_UI §10.2.15）。
// 例外は、家の中の 2 台で試すとき（§10.2.16、deploy/lan.mjs）：家の LAN の住所 1 つだけで待ち受ける。合言葉が要る
// 外に出す（MJ_GS_ORIGIN を入れる）のに合言葉がなければ起動しない
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export interface ServerConfig {
  host: string;
  port: number;
  /** 部屋を作れる合言葉（空なら誰でも作れる：手元だけ） */
  hostPassword: string;
  roomIdleMs: number;
  /** 外に出すときの URL（https://名前。家の LAN なら http://住所:番号）。つなぎに来た頁の出どころは、これと同じものだけを受ける。null なら手元だけ */
  origin: string | null;
  /** 配る画面のフォルダ（null なら配らない） */
  pages: string | null;
  /** 学習したモデルのフォルダ（null なら RuleBot だけ。src/models.ts） */
  models: string | null;
  /** 対局の記録を残すフォルダ（null なら決めていない：手元では main.ts が既定の所にする。src/records.ts） */
  logs: string | null;
  /** 待機中の部屋と通算成績を残すフォルダ（null なら決めていない：手元では main.ts が既定の所にする。src/room-store.ts） */
  rooms: string | null;
  /** この PC からのつなぎだけを受ける（家の LAN の住所での確かめ用。ほかの機械は中身を読む前に切る） */
  selfOnly: boolean;
}

/** .env の KEY=VALUE（# の行と空の行は飛ばす。値の前後の引用符は外す） */
export function parseEnvFile(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (!m || line.trimStart().startsWith("#")) continue;
    out[m[1]!] = m[2]!.replace(/^(["'])(.*)\1$/, "$2");
  }
  return out;
}

/** 家の LAN の住所（IPv4 の私用の範囲）。この範囲の外（0.0.0.0・Tailscale の 100.x など）では待ち受けない */
const LAN = /^(10\.\d{1,3}|172\.(1[6-9]|2\d|3[01])|192\.168)\.\d{1,3}\.\d{1,3}$/;
const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);

export function loadConfig(env: Record<string, string | undefined> = process.env, envFile: string | null = fileURLToPath(new URL("../.env", import.meta.url))): ServerConfig {
  const file = envFile && existsSync(envFile) ? parseEnvFile(readFileSync(envFile, "utf8")) : {};
  // 環境変数が先（サーバーの上で .env を置かずに渡せる）
  const get = (k: string) => env[k] ?? file[k] ?? "";
  const host = get("MJ_GS_HOST") || "127.0.0.1";
  // 0 は空いている番号（テスト用。番号は起動の行に出る）
  const port = Number(get("MJ_GS_PORT") || 8800);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`MJ_GS_PORT ${get("MJ_GS_PORT")} is not a port`);
  const hostPassword = get("MJ_GS_HOST_PASSWORD");
  // 外で直に待ち受けると、合言葉も牌も暗号なしで流れる
  const lan = LAN.test(host);
  if (!LOOPBACK.has(host) && !lan) throw new Error(`MJ_GS_HOST is ${host}: the server listens on this PC only (127.0.0.1) or on one address of the home LAN; put Caddy (TLS) in front of it for the internet`);
  let origin = get("MJ_GS_ORIGIN") || null;
  if (lan) {
    if (origin !== null) throw new Error("MJ_GS_ORIGIN is for the internet, with MJ_GS_HOST=127.0.0.1 behind Caddy");
    if (port === 0) throw new Error("MJ_GS_PORT 0 is only for 127.0.0.1");
    if (hostPassword.length < 16) throw new Error("MJ_GS_HOST is on the home LAN: set MJ_GS_HOST_PASSWORD (16 characters or more) so that only the host can create rooms");
    origin = new URL(`http://${host}:${port}`).origin;
  } else if (origin !== null) {
    if (!URL.canParse(origin) || new URL(origin).protocol !== "https:" || new URL(origin).origin !== origin) throw new Error(`MJ_GS_ORIGIN ${origin} is not an origin like https://example.com (https, no path, no trailing slash)`);
    if (hostPassword.length < 16) throw new Error("MJ_GS_ORIGIN is set (open to the internet): set MJ_GS_HOST_PASSWORD (16 characters or more) so that only the host can create rooms");
  }
  const idle = Number(get("MJ_GS_ROOM_IDLE_MIN") || 1440);
  return { host, port, hostPassword, roomIdleMs: idle * 60_000, origin, pages: get("MJ_GS_PAGES") || null, models: get("MJ_GS_MODELS") || null, logs: get("MJ_GS_LOGS") || null, rooms: get("MJ_GS_ROOMS") || null, selfOnly: get("MJ_GS_SELF_ONLY") === "1" };
}
