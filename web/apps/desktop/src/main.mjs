// 対戦の画面を包む Electron の小さな試し（GAME_UI §8.5 の S1-7）。画面の中身は何も変えず、組み立てたもの（web/apps/replay/dist）を
// 独自のスキーム app://mj/ で出すだけ。file:// でも 1 局打てた（2026-12-13 に試した）が、使わない：file:// の画面は PC の中のどのファイルも
// 読める扱いで（Electron の文書も独自のスキームを勧めている）、モデルを画面と別のフォルダに置けず、CSP も付けられないため。
// 画面には Node の力を渡さない（contextIsolation・sandbox、preload なし）。
import { readFile } from "node:fs/promises";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BrowserWindow, Menu, app, protocol, screen, session } from "electron";
import { ORIGIN, SCHEME, fileFor } from "./files.mjs";
import { firstContent, minContent } from "./window-size.mjs";

const here = dirname(fileURLToPath(import.meta.url));
// 包んだもの：resources/web・resources/models（scripts/pack.mjs）。開発中：replay の dist と public/models
const packed = existsSync(join(process.resourcesPath, "web", "game.html"));
const replay = join(here, "..", "..", "replay");
const roots = packed
  ? { web: join(process.resourcesPath, "web"), models: join(process.resourcesPath, "models") }
  : { web: join(replay, "dist"), models: join(replay, "public", "models") };

protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true } }]);

/** 読み込めるのは自分の中のものだけ（外へは何も取りに行かない）。WASM を組み立てる分と、作った絵・牌譜の blob: だけ許す */
const CSP = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; media-src 'self'; connect-src 'self' blob: data:";

/** テスト・確かめる用：画面の URL の引数（例 --query=autostart=1&seed=0x5） */
const query = process.argv.find((a) => a.startsWith("--query="))?.slice("--query=".length) ?? "";

/**
 * 窓の枠の分（DIP。窓 − 中身）と、中身の大きさ
 * @param {BrowserWindow} win
 */
function sizesOf(win) {
  const [ww = 0, wh = 0] = win.getSize();
  const [cw = 0, ch = 0] = win.getContentSize();
  return { frame: { width: ww - cw, height: wh - ch }, content: { width: cw, height: ch } };
}

/** 窓ごとの、最小の窓を決めたときの拡大の率と、丸めのずれを直した回数 */
const fitted = new WeakMap();

/**
 * 最小の窓を、いま窓のある画面の拡大の率で決め直す（実際の画素で 1280×720。window-size.mjs）。setMinimumSize は枠を含む窓の大きさで
 * 数えるので、枠の分を足す。率が変わったときだけ行う
 * @param {BrowserWindow} win
 */
function fitMinimum(win) {
  if (win.isDestroyed() || win.isFullScreen() || win.isMaximized()) return;
  const f = screen.getDisplayMatching(win.getBounds()).scaleFactor;
  if (fitted.get(win)?.f === f) return;
  fitted.set(win, { f, fixes: 0 });
  const want = minContent(f);
  const { frame, content } = sizesOf(win);
  win.setMinimumSize(want.width + frame.width, want.height + frame.height);
  if (content.width < want.width || content.height < want.height) win.setContentSize(Math.max(content.width, want.width), Math.max(content.height, want.height));
}

/**
 * 最小で止まった窓の中身が、決めた最小とずれていたら直す。拡大の率によって DIP と実際の画素の丸めがずれ、枠の分を足しても中身が
 * 数 DIP 違うことがある（--force-device-scale-factor で 1.25 は 4×3 DIP 大きく、1.5 は 0×2 DIP 小さかった。2026-12-14 に測った。
 * 隠した窓で一度小さくして測っても、後の結果と合わなかった）。そこで実際に最小で止まったときの中身で、ずれた分だけ最小を動かす（率ごとに 3 回まで）
 * @param {BrowserWindow} win
 */
function fixMinimum(win) {
  const at = fitted.get(win);
  if (!at || at.fixes >= 3 || win.isDestroyed() || win.isFullScreen() || win.isMaximized()) return;
  const [mw = 0, mh = 0] = win.getMinimumSize();
  const [ww = 0, wh = 0] = win.getSize();
  // 最小で止まると、窓は決めた最小より数 DIP 大きいことがある（1.25 で 4 DIP）。SLACK の内なら最小で止まったと見る
  const SLACK = 8;
  const atW = ww - mw <= SLACK;
  const atH = wh - mh <= SLACK;
  if (!atW && !atH) return;
  const want = minContent(at.f);
  const { content } = sizesOf(win);
  const dw = atW ? content.width - want.width : 0;
  const dh = atH ? content.height - want.height : 0;
  if (dw === 0 && dh === 0) return;
  at.fixes += 1;
  win.setMinimumSize(mw - dw, mh - dh);
  win.setContentSize(content.width - dw, content.height - dh);
}

function createWindow() {
  const display = screen.getPrimaryDisplay();
  const win = new BrowserWindow({
    width: 1280,
    height: 720,
    useContentSize: true,
    show: false,
    backgroundColor: "#0d141c",
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false },
  });
  // 最小の窓は実際の画素で 1280×720（倍率 0.667。GAME_UI §9.22、オーナーの決定 2026-12-14 の案 1）。初めの大きさは使える場所に入るように縮める
  const first = firstContent(display.scaleFactor, display.workAreaSize, sizesOf(win).frame);
  win.setContentSize(first.width, first.height);
  win.center();
  fitMinimum(win);
  win.once("ready-to-show", () => win.show());
  // 拡大の率が変わったとき・窓を別の画面へ移したときに決め直す
  const refit = () => fitMinimum(win);
  win.on("moved", refit);
  win.on("leave-full-screen", refit);
  win.on("unmaximize", refit);
  win.on("resize", () => fixMinimum(win));
  screen.on("display-metrics-changed", refit);
  win.on("closed", () => screen.off("display-metrics-changed", refit));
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
  // 落ちたときの記録（GAME_UI §9.23 の案 A。画面が mj-crash-<game_id>.json の名前で落とす）は、尋ねずにアプリのデータのフォルダの crash/ へ。
  // ほかの保存（牌譜など）は、ふつうに保存の場所を尋ねる
  session.defaultSession.on("will-download", (_ev, item) => {
    const name = item.getFilename();
    if (!/^mj-crash-[\w-]+\.json$/.test(name)) return;
    const dir = join(app.getPath("userData"), "crash");
    mkdirSync(dir, { recursive: true });
    item.setSavePath(join(dir, name));
  });
  // 画面は何の許可（カメラ・位置など）も要らない
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, done) => done(false));
  createWindow();
});
app.on("window-all-closed", () => app.quit());
