// キーボードの割り当て（GAME_UI §9.9・§9.21 K-1、2026-12-14 オーナーの決定）。
// 既定は §9.9 の表。設定の窓で、行動を選んで次に押したキーを割り当てる。ほかの行動のキーなら入れ替える。
// キーは位置（KeyboardEvent.code）で持つので、日本語入力がオンでも同じキーで効く。この PC の localStorage に覚える。

export type KeyAction =
  | "left"
  | "right"
  | "decide"
  | "pick"
  | "win"
  | "reach"
  | "feverReach"
  | "doubleReach"
  | "pon"
  | "kan"
  | "chi"
  | "nuki"
  | "nukiAll"
  | "kyushu"
  | "pass"
  | "auto1"
  | "auto2"
  | "auto3"
  | "auto4";

/** 割り当て：行動 → キー（"KeyN"・"Shift+KeyN" の形。Shift のほかの修飾は使わない） */
export type Bindings = Record<KeyAction, string>;

/** 設定の窓に出す順と名前。chi はルールにチーがあるときだけ出す（三麻では出さない） */
export const KEY_ACTIONS: { action: KeyAction; label: string }[] = [
  { action: "left", label: "牌を左へ" },
  { action: "right", label: "牌を右へ" },
  { action: "decide", label: "切る・決める・抜く" },
  { action: "pick", label: "抜く牌を選ぶ・外す" },
  { action: "win", label: "和了（ツモ・ロン）" },
  { action: "reach", label: "立直" },
  { action: "feverReach", label: "フィーバーリーチ" },
  { action: "doubleReach", label: "ダブルフィーバーリーチ" },
  { action: "pon", label: "ポン" },
  { action: "kan", label: "カン" },
  { action: "chi", label: "チー" },
  { action: "nuki", label: "抜き" },
  { action: "nukiAll", label: "全抜き" },
  { action: "kyushu", label: "九種九牌" },
  { action: "pass", label: "スキップ" },
  { action: "auto1", label: "自動和了" },
  { action: "auto2", label: "鳴きなし" },
  { action: "auto3", label: "ツモ切り" },
  { action: "auto4", label: "自動北抜き" },
];

export const DEFAULT_KEYS: Bindings = {
  left: "ArrowLeft",
  right: "ArrowRight",
  decide: "Enter",
  pick: "Space",
  win: "KeyA",
  reach: "KeyR",
  feverReach: "KeyF",
  doubleReach: "Shift+KeyF",
  pon: "KeyP",
  kan: "KeyK",
  chi: "KeyC",
  nuki: "KeyN",
  nukiAll: "Shift+KeyN",
  kyushu: "KeyQ",
  pass: "KeyS",
  auto1: "Shift+Digit1",
  auto2: "Shift+Digit2",
  auto3: "Shift+Digit3",
  auto4: "Shift+Digit4",
};

/** 変えられないキー（設定の窓では見せるだけ）：Esc・F11・Alt+Enter */
export const FIXED_KEYS: { label: string; keys: string }[] = [
  { label: "キャンセル・一時停止・窓を閉じる", keys: "Esc" },
  { label: "フルスクリーン", keys: "F11・Alt+Enter" },
  // 窓（設定・一時停止・相手を選ぶ など）とタイトルの中：↑↓ でボタンを移り、Enter で押す（GAME_UI §9.21。S1 の残り 2、2026-12-15）
  { label: "窓・タイトルの中で選ぶ・押す", keys: "↑↓・Enter" },
];

/** 割り当てられないキーの code と理由 */
const REFUSED: Record<string, string> = {
  Escape: "Esc はキャンセル・一時停止に使うので変えられません",
  F11: "F11 はフルスクリーンに使うので変えられません",
  Tab: "Tab は窓の中の移動に使うので割り当てられません",
};
const MODIFIERS = new Set(["ShiftLeft", "ShiftRight", "ControlLeft", "ControlRight", "AltLeft", "AltRight", "MetaLeft", "MetaRight", "CapsLock", "ContextMenu", "NumLock", "ScrollLock", "Lang1", "Lang2", "KanaMode", "Convert", "NonConvert", "Backquote"]);
// Backquote は日本語の配列で「半角／全角」（日本語入力の切り替え）なので使わない

export type KeyEventLike = Pick<KeyboardEvent, "code" | "shiftKey" | "ctrlKey" | "altKey" | "metaKey">;

/** 押したキーから割り当ての形を作る。使えないキーなら理由 */
export function keyFromEvent(e: KeyEventLike): { key: string } | { refused: string } {
  if (e.ctrlKey || e.altKey || e.metaKey) return { refused: "Ctrl・Alt と一緒に押すキーは割り当てられません（Shift は使えます）" };
  if (!e.code || e.code === "Unidentified") return { refused: "このキーは見分けられません。ほかのキーにしてください" };
  if (REFUSED[e.code]) return { refused: REFUSED[e.code]! };
  if (MODIFIERS.has(e.code)) return { refused: "Shift・Ctrl・Alt や、日本語入力の切り替えのキーだけは割り当てられません" };
  return { key: e.shiftKey ? `Shift+${e.code}` : e.code };
}

/** 押したキーがその割り当てに当たるか（Shift は合っていないといけない。Enter はテンキーの Enter も） */
export function matches(binding: string, e: KeyEventLike): boolean {
  if (e.ctrlKey || e.altKey || e.metaKey) return false;
  const shift = binding.startsWith("Shift+");
  const code = shift ? binding.slice(6) : binding;
  if (shift !== e.shiftKey) return false;
  return e.code === code || (code === "Enter" && e.code === "NumpadEnter");
}

/** 押したキーに当たる行動（なければ null） */
export function actionOf(b: Bindings, e: KeyEventLike, only?: (a: KeyAction) => boolean): KeyAction | null {
  for (const { action } of KEY_ACTIONS) if ((!only || only(action)) && matches(b[action], e)) return action;
  return null;
}

/**
 * 行動にキーを割り当てる。ほかの行動が使っているキーなら、2 つを入れ替える（その行動は今のキーを受け取る）。
 * 入れ替えにした理由：断ると、空いているキーを先に作るために 2 回押し直すことになる。入れ替えた相手は窓に出す
 */
export function assign(b: Bindings, action: KeyAction, key: string): { bindings: Bindings; swapped: KeyAction | null } {
  const out = { ...b };
  const other = (Object.keys(out) as KeyAction[]).find((a) => a !== action && out[a] === key) ?? null;
  if (other) out[other] = out[action];
  out[action] = key;
  return { bindings: out, swapped: other };
}

const CODE_LABEL: Record<string, string> = {
  ArrowLeft: "←",
  ArrowRight: "→",
  ArrowUp: "↑",
  ArrowDown: "↓",
  Space: "Space",
  Enter: "Enter",
  NumpadEnter: "テンキー Enter",
  Backspace: "BS",
  Delete: "Del",
  Insert: "Ins",
  PageUp: "PgUp",
  PageDown: "PgDn",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Semicolon: ";",
  Quote: ":",
  BracketLeft: "@",
  BracketRight: "[",
  Backslash: "]",
  Minus: "-",
  Equal: "^",
  IntlRo: "\\",
  IntlYen: "¥",
};

/**
 * 画面に出す名前（ボタンの隅は短い形：Shift は ⇧）。layout はキーボードの配列（navigator.keyboard.getLayoutMap、Chromium・Electron）。
 * なければ上の表（記号は日本語の配列のつもり［推測：英語の配列では違う字になる］）
 */
export function keyLabel(key: string, short = false, layout?: ReadonlyMap<string, string>): string {
  const shift = key.startsWith("Shift+");
  const code = shift ? key.slice(6) : key;
  const m = /^(?:Key|Digit)(.)$/.exec(code) ?? /^Numpad(\d)$/.exec(code);
  const fromLayout = !m && !CODE_LABEL[code]?.match(/^[←→↑↓]|^[A-Z]/) ? layout?.get(code) : undefined;
  const name = m ? (code.startsWith("Numpad") ? `テンキー ${m[1]}` : m[1]!) : (fromLayout ?? CODE_LABEL[code] ?? code);
  return shift ? (short ? `⇧${name}` : `Shift+${name}`) : name;
}

/** 覚えた割り当てを読む（壊れた値・知らない行動は捨てる。既定に 1 つずつ割り当て直すので、ぶつかりは残らない） */
export function loadKeys(text: string | null): Bindings {
  let out = { ...DEFAULT_KEYS };
  if (!text) return out;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return out;
  }
  if (!raw || typeof raw !== "object") return out;
  for (const { action } of KEY_ACTIONS) {
    const k = (raw as Record<string, unknown>)[action];
    if (typeof k !== "string" || !/^(Shift\+)?[A-Za-z0-9]+$/.test(k)) continue;
    const shift = k.startsWith("Shift+");
    const ok = keyFromEvent({ code: shift ? k.slice(6) : k, shiftKey: shift, ctrlKey: false, altKey: false, metaKey: false });
    if ("key" in ok) out = assign(out, action, ok.key).bindings;
  }
  return out;
}

/** 既定と違う所だけを覚える形にする */
export function saveKeys(b: Bindings): string {
  const diff: Partial<Bindings> = {};
  for (const { action } of KEY_ACTIONS) if (b[action] !== DEFAULT_KEYS[action]) diff[action] = b[action];
  return JSON.stringify(diff);
}
