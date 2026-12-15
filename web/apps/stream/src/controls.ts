// 再生の操作（STREAM_UI §3.8）：一時停止・1手・局の移動・飛ぶ・速さ・過去の牌譜・最新に戻る・局面を写す・牌譜再生画面で開く。
// 部品は卓の右側の空き（盤と右の学習の欄の間）に縦に並べる。手牌・河・副露・北抜き・判断カード・結果の窓に重ねない。
// 空きが足りない（1280×720 など）ときはたたみ、小さなボタンだけ出す。押すと空きの中で開く（入りきらない分は欄の中で送る）。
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

/** 部品を置ける空き（#left の中の座標、px） */
export interface Area {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface Controls {
  update(s: ControlState): void;
  /** 空きに合わせて置く。入りきらなければたたむ */
  place(area: Area | null): void;
}

export const SPEEDS: [number, string][] = [
  [1000, "遅い（1手/秒）"],
  [500, "ふつう（2手/秒）"],
  [250, "速い（4手/秒）"],
  [100, "とても速い（10手/秒）"],
];

const WIND: Record<string, string> = { E: "東", S: "南", W: "西", N: "北" };
const MODE: Record<string, string> = { greedy: "最大確率", sample: "抽選" };
const WALL: Record<string, string> = { same: "同じ牌山", new: "新しい牌山" };
export const kyokuName = (k: { bakaze: string; kyoku: number; honba: number }) => `${WIND[k.bakaze] ?? k.bakaze}${k.kyoku}局 ${k.honba}本場`;

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = ""): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
};

/** 牌譜の一覧を、更新の番号ごと（新しい順）のまとまりにして、選び方（最大確率→抽選）・牌山（同じ→新しい）の順に並べる */
export function groupSamples(list: SampleEntry[], mode: string, wall: string): { update: number; items: SampleEntry[] }[] {
  const keep = list.filter((x) => (mode === "all" || x.mode === mode) && (wall === "all" || (x.wall ?? "new") === wall));
  const byUpdate = new Map<number, SampleEntry[]>();
  for (const x of keep) byUpdate.set(x.update, [...(byUpdate.get(x.update) ?? []), x]);
  const rank = (x: SampleEntry) => (x.mode === "greedy" ? 0 : 2) + (x.wall === "same" ? 0 : 1);
  return [...byUpdate.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([update, items]) => ({ update, items: items.sort((a, b) => rank(a) - rank(b) || a.game.localeCompare(b.game)) }));
}

/** 部品を作る。host は卓の領域（#left） */
export function createControls(host: HTMLElement, a: Actions): Controls {
  const bar = el("div", "ctl");
  bar.id = "controls";
  bar.dataset.part = "controls";
  const toggle = el("button", "ctl-toggle", "⚙ 再生の操作");
  toggle.type = "button";
  toggle.dataset.ctl = "toggle";
  const body = el("div", "ctl-body");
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
  const pauseB = btn("⏸ 一時停止", "一時停止・再開（スペース）", () => a.togglePause(), "pause");
  pauseB.classList.add("ctl-span");
  const nav = el("div", "ctl-grid");
  // 2列：前の局｜次の局、1手戻る｜1手進む、局の頭｜（なし）、一時停止（2列ぶん）
  nav.append(
    btn("⏫ 前の局", "前の局（↑）", () => a.kyoku(-1), "kyoku-prev"),
    btn("⏬ 次の局", "次の局（↓）", () => a.kyoku(1), "kyoku-next"),
    btn("◀ 1手", "1手戻る（←）", () => a.step(-1), "prev"),
    btn("1手 ▶", "1手進む（→）", () => a.step(1), "next"),
    pauseB,
    btn("⏮ 局の頭", "局の頭へ（Home）", () => a.kyokuStart(), "kyoku-start"),
  );
  nav.lastElementChild?.classList.add("ctl-span");
  const kyokuSel = el("select", "ctl-s");
  kyokuSel.dataset.ctl = "kyoku";
  const evInput = el("input", "ctl-n");
  evInput.type = "number";
  evInput.min = "0";
  evInput.dataset.ctl = "event";
  const evMax = el("span", "ctl-t");
  // 選んだ・打ち込んだ後は、キーボード（← → など）がそのまま使えるように入力から外す
  kyokuSel.onchange = () => {
    a.jump(Number(kyokuSel.value), 0);
    kyokuSel.blur();
  };
  evInput.onchange = () => {
    a.jump(Number(kyokuSel.value), Number(evInput.value));
    evInput.blur();
  };
  const speedSel = el("select", "ctl-s");
  speedSel.dataset.ctl = "speed";
  for (const [ms, label] of SPEEDS) speedSel.append(new Option(label, String(ms)));
  speedSel.onchange = () => {
    a.setSpeed(Number(speedSel.value));
    speedSel.blur();
  };
  // 牌譜：選び方・牌山で絞り、更新の番号ごとにまとめて選ぶ
  const modeSel = el("select", "ctl-s ctl-half");
  modeSel.dataset.ctl = "sample-mode";
  for (const [v, l] of [["all", "選び方：全部"], ["greedy", "最大確率"], ["sample", "抽選"]]) modeSel.append(new Option(l, v));
  const wallSel = el("select", "ctl-s ctl-half");
  wallSel.dataset.ctl = "sample-wall";
  for (const [v, l] of [["all", "牌山：全部"], ["same", "同じ牌山"], ["new", "新しい牌山"]]) wallSel.append(new Option(l, v));
  const sampleSel = el("select", "ctl-s");
  sampleSel.dataset.ctl = "sample";
  sampleSel.onchange = () => {
    a.pick(sampleSel.value);
    sampleSel.blur();
  };
  const latestB = btn("⟳ 最新に戻る", "いつもの自動再生（最新の牌譜）に戻る（L）", () => a.latest(), "latest");
  const copyB = btn("📋 局面を写す", "牌譜・game_id・局・event_idx・席を写す（C）", () => a.copy(), "copy");
  const link = el("a", "ctl-b ctl-link", "↗ 牌譜再生画面");
  link.title = "同じ局面を牌譜再生画面で開く";
  link.target = "_blank";
  link.rel = "noopener";
  link.dataset.ctl = "replay";
  const label = (t: string) => el("div", "ctl-t ctl-label", t);
  const evRow = el("div", "ctl-row");
  evRow.append(evInput, evMax);
  const filt = el("div", "ctl-row");
  filt.append(modeSel, wallSel);
  body.append(nav, label("局"), kyokuSel, label("手（event_idx）"), evRow, label("速さ"), speedSel, label("牌譜"), filt, sampleSel, latestB, copyB, link);
  bar.append(toggle, body);
  host.append(bar);

  // たたんだとき：小さなボタンを押すと開く（もう一度押すとたたむ）
  let collapsible = false;
  let open = true;
  const applyOpen = () => {
    bar.classList.toggle("ctl-collapsible", collapsible);
    bar.classList.toggle("ctl-collapsed", collapsible && !open);
    bar.dataset.open = String(!collapsible || open);
    toggle.textContent = collapsible && open ? "✕ たたむ" : "⚙ 再生の操作";
  };
  toggle.onclick = (e) => {
    e.stopPropagation();
    open = !open;
    applyOpen();
  };

  // マウスを乗せた・クリックしたときだけ出す。3 秒動かさなければ隠す（部品の上にマウスがあるあいだは隠さない）
  let hideTimer: number | null = null;
  let over = false;
  let shown = false;
  const show = () => {
    if (!shown) {
      shown = true;
      bar.classList.add("ctl-on");
      syncSamples();
    }
    if (hideTimer !== null) window.clearTimeout(hideTimer);
    hideTimer = window.setTimeout(() => {
      if (over) return;
      shown = false;
      bar.classList.remove("ctl-on");
      syncSamples();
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

  // 牌譜の選択肢は、部品が見えている間だけ持つ。保存した牌譜は学習が続くかぎり増えるので、隠れている間も持っていると
  // 流し続ける配信の DOM が増え続ける（2026-12-15 の実測：6 時間で 970 → 1,754、STREAM_UI §3.10）
  let filledKey: string | null = null;
  let kyokuKey = "";
  let samples: SampleEntry[] = [];
  let current: string | null = null;
  const fillSamples = () => {
    const groups = groupSamples(samples, modeSel.value, wallSel.value);
    sampleSel.replaceChildren(
      ...groups.map((g) => {
        const og = el("optgroup");
        og.label = `更新 ${g.update}`;
        og.append(...g.items.map((x) => new Option(`${MODE[x.mode] ?? x.mode}・${x.wall ? WALL[x.wall] : "牌山？"}・${x.game.replace(/^mjpy-\d+-/, "#")}`, x.id)));
        return og;
      }),
    );
    if (current) sampleSel.value = current;
  };
  /** 見えていれば一覧に合わせて作り直し、隠れたら全部外す。選んでいる最中（選択の窓が開いている間）は触らない */
  const syncSamples = () => {
    if (!shown) {
      if (document.activeElement === sampleSel) return; // 外すのは選び終わったとき（blur）
      sampleSel.replaceChildren();
      filledKey = null;
      return;
    }
    const key = samples.map((x) => `${x.id}:${x.wall}`).join("|");
    if (key === filledKey) return;
    filledKey = key;
    fillSamples();
  };
  sampleSel.addEventListener("blur", syncSamples);
  modeSel.onchange = () => {
    fillSamples();
    modeSel.blur();
  };
  wallSel.onchange = () => {
    fillSamples();
    wallSel.blur();
  };

  return {
    update(s) {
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
      current = s.current;
      // 一覧は届くたびに新しい配列に替わる（main.ts）。1 手ごとに全部の名前を並べて比べない
      if (s.samples !== samples) {
        samples = s.samples;
        syncSamples();
      }
      if (shown && s.current) sampleSel.value = s.current;
      latestB.disabled = !s.manual;
      if (s.replayUrl) {
        link.href = s.replayUrl;
        link.removeAttribute("aria-disabled");
      } else {
        link.removeAttribute("href");
        link.setAttribute("aria-disabled", "true");
      }
    },
    place(area) {
      if (!area) {
        bar.style.display = "none";
        return;
      }
      bar.style.display = "";
      bar.style.left = `${Math.round(area.left)}px`;
      bar.style.top = `${Math.round(area.top)}px`;
      bar.style.width = `${Math.round(area.width)}px`;
      bar.style.maxHeight = `${Math.round(area.height)}px`;
      // 全部を開いたときの高さが空きに入らない、または幅が狭いときはたためるようにする（最初はたたむ）
      bar.classList.remove("ctl-collapsed");
      const was = collapsible;
      const need = body.scrollHeight + toggle.offsetHeight + 12;
      collapsible = need > area.height || area.width < 150;
      if (collapsible && !was) open = false;
      if (!collapsible) open = true;
      applyOpen();
    },
  };
}
