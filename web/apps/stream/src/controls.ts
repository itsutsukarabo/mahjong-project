// 再生の操作（STREAM_UI §3.8）：一時停止・1手・局の移動・飛ぶ・速さ・過去の牌譜・最新に戻る・局面を写す・牌譜再生画面で開く。
// 部品はマウスを乗せたとき（OBS の「操作」でクリックしたとき）だけ出し、しばらく動かさないと隠れる（配信に映さない）。
// ?controls=0 なら部品を作らない（キーボードの操作は使える）。操作の中身は main.ts が渡す Actions が行う。
import type { ReplayMeta, TableView } from "@mj/log-types";
import type { SampleEntry } from "../shared/protocol";

export interface Actions {
  togglePause(): void;
  step(dir: 1 | -1): void;
  kyokuStart(): void;
  kyoku(dir: 1 | -1): void;
  jump(kyokuPos: number, eventIdx: number): void;
  setSpeed(ms: number): void;
  pick(id: string): void;
  latest(): void;
  copy(): void;
}

export interface ControlState {
  meta: ReplayMeta | null;
  view: TableView | null;
  kyokuPos: number;
  length: number;
  paused: boolean;
  manual: boolean;
  speed: number;
  samples: SampleEntry[];
  current: string | null;
  replayUrl: string | null;
}

export const SPEEDS: [number, string][] = [
  [1000, "遅い（1手/秒）"],
  [500, "ふつう（2手/秒）"],
  [250, "速い（4手/秒）"],
  [100, "とても速い（10手/秒）"],
];

const WIND: Record<string, string> = { E: "東", S: "南", W: "西", N: "北" };
const MODE: Record<string, string> = { greedy: "最大確率", sample: "抽選" };
export const kyokuName = (k: { bakaze: string; kyoku: number; honba: number }) => `${WIND[k.bakaze] ?? k.bakaze}${k.kyoku}局 ${k.honba}本場`;

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = ""): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
};

/** 部品を作り、表示の更新の関数を返す。host は卓の領域（#left） */
export function createControls(host: HTMLElement, a: Actions): (s: ControlState) => void {
  const bar = el("div", "ctl");
  bar.id = "controls";
  bar.dataset.part = "controls";
  const btn = (label: string, title: string, f: () => void, key: string) => {
    const b = el("button", "ctl-b", label);
    b.type = "button";
    b.title = title;
    b.dataset.ctl = key;
    b.onclick = (e) => {
      e.stopPropagation();
      f();
    };
    return b;
  };
  const row1 = el("div", "ctl-row");
  const pauseB = btn("⏸ 一時停止", "一時停止・再開（スペース）", () => a.togglePause(), "pause");
  row1.append(
    btn("⏮ 局の頭", "局の頭へ（Home）", () => a.kyokuStart(), "kyoku-start"),
    btn("⏫ 前の局", "前の局（↑）", () => a.kyoku(-1), "kyoku-prev"),
    btn("◀ 1手", "1手戻る（←）", () => a.step(-1), "prev"),
    pauseB,
    btn("1手 ▶", "1手進む（→）", () => a.step(1), "next"),
    btn("次の局 ⏬", "次の局（↓）", () => a.kyoku(1), "kyoku-next"),
  );
  const kyokuSel = el("select", "ctl-s");
  kyokuSel.dataset.ctl = "kyoku";
  const evInput = el("input", "ctl-n");
  evInput.type = "number";
  evInput.min = "0";
  evInput.dataset.ctl = "event";
  const evMax = el("span", "ctl-t");
  // 選んだ・打ち込んだ後は、キーボード（← → など）がそのまま使えるように入力から外す
  const go = () => {
    a.jump(Number(kyokuSel.value), Number(evInput.value));
    evInput.blur();
  };
  kyokuSel.onchange = () => {
    a.jump(Number(kyokuSel.value), 0);
    kyokuSel.blur();
  };
  evInput.onchange = go;
  const speedSel = el("select", "ctl-s");
  speedSel.dataset.ctl = "speed";
  for (const [ms, label] of SPEEDS) speedSel.append(new Option(label, String(ms)));
  speedSel.onchange = () => {
    a.setSpeed(Number(speedSel.value));
    speedSel.blur();
  };
  const row2 = el("div", "ctl-row");
  row2.append(el("span", "ctl-t", "局"), kyokuSel, el("span", "ctl-t", "手（event_idx）"), evInput, evMax, el("span", "ctl-t", "速さ"), speedSel);
  const sampleSel = el("select", "ctl-s ctl-wide");
  sampleSel.dataset.ctl = "sample";
  sampleSel.onchange = () => {
    a.pick(sampleSel.value);
    sampleSel.blur();
  };
  const latestB = btn("⟳ 最新に戻る", "いつもの自動再生（最新の牌譜）に戻る（L）", () => a.latest(), "latest");
  const copyB = btn("📋 局面を写す", "牌譜・game_id・局・event_idx・席を写す（C）", () => a.copy(), "copy");
  const link = el("a", "ctl-b ctl-link", "牌譜再生画面で開く ↗");
  link.target = "_blank";
  link.rel = "noopener";
  link.dataset.ctl = "replay";
  const row3 = el("div", "ctl-row");
  row3.append(el("span", "ctl-t", "牌譜"), sampleSel, latestB, copyB, link);
  bar.append(row1, row2, row3);
  host.append(bar);

  // マウスを乗せた・クリックしたときだけ出す。3 秒動かさなければ隠す（部品の上にマウスがあるあいだは隠さない）
  let hideTimer: number | null = null;
  let over = false;
  const show = () => {
    bar.classList.add("ctl-on");
    if (hideTimer !== null) window.clearTimeout(hideTimer);
    hideTimer = window.setTimeout(() => {
      if (!over) bar.classList.remove("ctl-on");
    }, 3000);
  };
  host.addEventListener("mousemove", show);
  host.addEventListener("pointerdown", show);
  bar.addEventListener("mouseenter", () => (over = true));
  bar.addEventListener("mouseleave", () => {
    over = false;
    show();
  });
  (window as unknown as { __showControls: () => void }).__showControls = show;

  let sampleKey = "";
  let kyokuKey = "";
  return (s) => {
    pauseB.textContent = s.paused ? "▶ 再開" : "⏸ 一時停止";
    pauseB.dataset.paused = String(s.paused);
    // URL の speed が一覧にない値なら、その値を選べるように足す
    if (![...speedSel.options].some((o) => o.value === String(s.speed))) speedSel.append(new Option(`指定（${s.speed}ms/手）`, String(s.speed)));
    speedSel.value = String(s.speed);
    if (s.meta) {
      const key = `${s.meta.game_id}:${s.meta.kyokus.length}`;
      if (key !== kyokuKey) {
        kyokuKey = key;
        kyokuSel.replaceChildren(...s.meta.kyokus.map((k, i) => new Option(`${i + 1}. ${kyokuName(k)}（${k.end}）`, String(i))));
      }
      kyokuSel.value = String(s.kyokuPos);
    }
    if (s.view) {
      evInput.max = String(Math.max(0, s.length - 1));
      if (document.activeElement !== evInput) evInput.value = String(s.view.event_idx);
      evMax.textContent = `/ ${Math.max(0, s.length - 1)}（${s.view.event_type}）`;
    }
    const skey = s.samples.map((x) => x.id).join("|");
    if (skey !== sampleKey) {
      sampleKey = skey;
      sampleSel.replaceChildren(...s.samples.map((x) => new Option(`更新 ${x.update}・${MODE[x.mode] ?? x.mode}・${x.game}`, x.id)));
    }
    if (s.current) sampleSel.value = s.current;
    latestB.disabled = !s.manual;
    if (s.replayUrl) {
      link.href = s.replayUrl;
      link.removeAttribute("aria-disabled");
    } else {
      link.removeAttribute("href");
      link.setAttribute("aria-disabled", "true");
    }
  };
}
