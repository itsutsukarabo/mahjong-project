// サーバーの設定（GAME_UI §10.2.11）。値は環境変数か、このフォルダの .env（.gitignore に入っている。例は .env.example）から読む。
// 秘密（部屋を作る合言葉）はリポジトリに入れない。待ち受けるのはこの PC の中だけで、外へは前に置いた Caddy（TLS）が渡す（GAME_UI §10.2.15）。
// 外に出す（MJ_GS_ORIGIN を入れる）のに合言葉がなければ起動しない
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export interface ServerConfig {
  host: string;
  port: number;
  /** 部屋を作れる合言葉（空なら誰でも作れる：手元だけ） */
  hostPassword: string;
  roomIdleMs: number;
  /** 外に出すときの URL（https://名前）。つなぎに来た頁の出どころは、これと同じものだけを受ける。null なら手元だけ */
  origin: string | null;
  /** 配る画面のフォルダ（null なら配らない） */
  pages: string | null;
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
  if (!LOOPBACK.has(host)) throw new Error(`MJ_GS_HOST is ${host}: the server listens on this PC only (127.0.0.1); put Caddy (TLS) in front of it`);
  const origin = get("MJ_GS_ORIGIN") || null;
  if (origin !== null) {
    if (!URL.canParse(origin) || new URL(origin).protocol !== "https:" || new URL(origin).origin !== origin) throw new Error(`MJ_GS_ORIGIN ${origin} is not an origin like https://example.com (https, no path, no trailing slash)`);
    if (hostPassword.length < 16) throw new Error("MJ_GS_ORIGIN is set (open to the internet): set MJ_GS_HOST_PASSWORD (16 characters or more) so that only the host can create rooms");
  }
  const idle = Number(get("MJ_GS_ROOM_IDLE_MIN") || 30);
  return { host, port, hostPassword, roomIdleMs: idle * 60_000, origin, pages: get("MJ_GS_PAGES") || null };
}
