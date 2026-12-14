// 対戦の画面を包む Electron の小さな試し（GAME_UI §8.5 の S1-7）。画面の中身は何も変えず、組み立てたもの（web/apps/replay/dist）を
// 独自のスキーム app://mj/ で出すだけ。file:// でも 1 局打てた（2026-12-13 に試した）が、使わない：file:// の画面は PC の中のどのファイルも
// 読める扱いで（Electron の文書も独自のスキームを勧めている）、モデルを画面と別のフォルダに置けず、CSP も付けられないため。
// 画面には Node の力を渡さない（contextIsolation・sandbox、preload なし）。
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BrowserWindow, Menu, app, protocol, session } from "electron";
import { ORIGIN, SCHEME, fileFor } from "./files.mjs";

const here = dirname(fileURLToPath(import.meta.url));
// 包んだもの：resources/web・resources/models（scripts/pack.mjs）。開発中：replay の dist と public/models
const packed = existsSync(join(process.resourcesPath, "web", "game.html"));
const replay = join(here, "..", "..", "replay");
const roots = packed
  ? { web: join(process.resourcesPath, "web"), models: join(process.resourcesPath, "models") }
  : { web: join(replay, "dist"), models: join(replay, "public", "models") };

protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true } }]);

/** 読み込めるのは自分の中のものだけ（外へは何も取りに行かない）。WASM を組み立てる分と、作った絵・牌譜の blob: だけ許す */
const CSP = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; media-src 'self'; connect-src 'self' blob: data:";

/** テスト・確かめる用：画面の URL の引数（例 --query=autostart=1&seed=0x5） */
const query = process.argv.find((a) => a.startsWith("--query="))?.slice("--query=".length) ?? "";

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 720,
    useContentSize: true,
    // 最小の窓は 1280×720（倍率 0.667。GAME_UI §9.22、オーナーの決定 2026-12-14：これより小さいと字の下限で入らない字が多い）
    minWidth: 1280,
    minHeight: 720,
    backgroundColor: "#0d141c",
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false },
  });
  // F11・Alt+Enter でフルスクリーン
  win.webContents.on("before-input-event", (ev, input) => {
    if (input.type === "keyDown" && (input.code === "F11" || (input.alt && input.code === "Enter"))) {
      win.setFullScreen(!win.isFullScreen());
      ev.preventDefault();
    }
  });
  const inside = (/** @type {string} */ url) => url.startsWith(`${ORIGIN}/`);
  win.webContents.on("will-navigate", (ev) => {
    if (!inside(ev.url)) ev.preventDefault();
  });
  win.webContents.setWindowOpenHandler(({ url }) => (inside(url) ? { action: "allow" } : { action: "deny" }));
  void win.loadURL(`${ORIGIN}/game.html${query ? `?${query}` : ""}`);
}

Menu.setApplicationMenu(null);
void app.whenReady().then(() => {
  protocol.handle(SCHEME, async (req) => {
    const f = fileFor(req.url, roots);
    if (!f) return new Response("not found", { status: 404 });
    try {
      return new Response(await readFile(f.path), { headers: { "content-type": f.type, "content-security-policy": CSP, "x-content-type-options": "nosniff" } });
    } catch {
      return new Response("not found", { status: 404 });
    }
  });
  // 画面は何の許可（カメラ・位置など）も要らない
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, done) => done(false));
  createWindow();
});
app.on("window-all-closed", () => app.quit());
