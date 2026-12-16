// 予測の確認（REPLAY_UI §12、D-134）：判断の場面で、左に AI の予測（注釈の predict.candidates・predict.reads）、
// 右に全情報版の牌譜から分かる本当の値（mj-wasm の predict_truth：エンジンが出す。ここでは計算しない）を並べる。
// 本当の値（相手の手牌・山）は、この表示を開いたときに初めてエンジンに頼む。牌譜再生画面だけの機能で、配信画面からは読み込まない。
import { YAKU_JA, actionLabel, tileH, tilesNow } from "@mj/render-2d";
import {
  type CandReview, type Flag, KINDS, type PointReview, type PredictEntry, type PredictTruth, type ReadReview,
  REL_NAME, SHANTEN_LABEL, describeReview, reviewAll, seekReview,
} from "@mj/table-model";

export const predictCss = `
#predict { position: fixed; z-index: 150; top: 36px; right: 0; bottom: 61px; width: min(640px, 100%); overflow: auto; background: #0f1822;
  border-left: 1px solid #33445a; box-shadow: -8px 0 24px rgba(0,0,0,.45); padding: 8px 10px 16px; box-sizing: border-box; font-size: 12px; }
#predict[hidden] { display: none; }
#predict h3 { margin: 10px 0 4px; font-size: 13px; color: #c9d5e3; }
#predict .pv-bar { display: flex; flex-wrap: wrap; gap: 4px; align-items: center; position: sticky; top: -8px; background: #0f1822; padding: 4px 0 6px; z-index: 2; border-bottom: 1px solid #243244; }
#predict .pv-bar button { height: 28px; padding: 0 8px; cursor: pointer; }
#predict .pv-bar .pv-count { color: #8d9bad; font-variant-numeric: tabular-nums; }
#predict .pv-bar .pv-close { margin-left: auto; }
#predict .pv-head { margin: 6px 0; color: #e6ebf2; }
#predict .pv-sub { color: #8d9bad; }
#predict .pv-note { color: #8d9bad; margin: 6px 0; }
#predict .pv-flags { margin: 6px 0; padding: 6px 8px; border: 1px solid #6b3a3a; background: #2a1517; border-radius: 6px; }
#predict .pv-flags.ok { border-color: #2f4a3a; background: #13221a; }
#predict .pv-flags li { margin: 2px 0; }
#predict .lv { display: inline-block; min-width: 18px; text-align: center; border-radius: 4px; padding: 0 4px; margin-right: 6px; font-weight: 700; font-size: 11px; }
#predict .lv-big { background: #d9534f; color: #fff; }
#predict .lv-minor { background: #8a6d1f; color: #fff; }
#predict table { border-collapse: collapse; width: 100%; font-variant-numeric: tabular-nums; }
#predict th, #predict td { border-bottom: 1px solid #223042; padding: 3px 4px; text-align: left; vertical-align: middle; }
#predict th { color: #8d9bad; font-weight: 400; font-size: 11px; }
#predict td.num, #predict th.num { text-align: right; }
#predict .pv-read { border: 1px solid #2a3a4e; border-radius: 6px; padding: 4px 6px; margin: 6px 0; }
#predict .pv-read-title { display: flex; gap: 8px; align-items: baseline; }
#predict .pv-read-title b { font-size: 13px; }
#predict .col-pred { color: #9fd0ff; }
#predict .col-true { color: #ffd27a; }
#predict .bad { outline: 2px solid #d9534f; outline-offset: -2px; border-radius: 3px; }
#predict .warn { outline: 2px solid #c9a227; outline-offset: -2px; border-radius: 3px; }
#predict .tiles { display: inline-flex; flex-wrap: wrap; gap: 2px; align-items: center; }
#predict .tp { display: inline-flex; align-items: center; gap: 1px; margin-right: 4px; }
#predict .sh { display: inline-flex; gap: 1px; align-items: flex-end; height: 22px; margin-right: 6px; vertical-align: middle; }
#predict .sh i { display: block; width: 9px; background: #4b84c4; }
#predict .sh i.t { background: #ffd27a; }
#predict .grid { display: grid; grid-template-columns: 34px repeat(9, minmax(0, 1fr)); gap: 1px 2px; align-items: center; margin: 2px 0 6px; }
#predict .grid .g-h { color: #8d9bad; font-size: 10px; }
#predict .grid .g-c { display: flex; flex-direction: column; align-items: center; font-size: 10px; line-height: 1.15; padding: 1px 0; }
#predict .grid .g-c .p { color: #9fd0ff; }
#predict .grid .g-c .t { color: #ffd27a; }
#predict tr.chosen td { background: #18283a; }
#predict .hit { color: #ff8a80; font-weight: 700; }
#predict .safe { color: #8fd19e; }
#predict .actual td { color: #ffd27a; }
#predict .legend { color: #8d9bad; font-size: 11px; }
#predict textarea { width: 100%; height: 160px; font: 11px monospace; background: #0b1118; color: #e6ebf2; border: 1px solid #33445a; }
`;

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};
const pc = (p: number | undefined | null): string => (p === undefined || p === null ? "—" : p >= 0.995 ? "100%" : p > 0 && p < 0.01 ? "<1%" : `${Math.round(p * 100)}%`);
const pts = (v: number | undefined): string => (v === undefined ? "—" : `${v > 0 ? "+" : ""}${Math.round(v).toLocaleString("ja-JP")}`);
const TW = 18;

function tileEl(t: string): HTMLElement {
  const r = tilesNow();
  const e = r.render(t);
  e.style.setProperty("--tw", `${TW}px`);
  e.style.setProperty("--th", `${tileH(TW)}px`);
  for (const [k, v] of Object.entries(r.vars?.(TW) ?? {})) e.style.setProperty(k, v);
  return e;
}

function tilesWithP(list: [string, number][]): HTMLElement {
  const box = el("span", "tiles");
  if (list.length === 0) box.append(el("span", "pv-sub", "なし"));
  for (const [t, p] of list) {
    const x = el("span", "tp");
    x.append(tileEl(t), el("span", "", pc(p)));
    box.append(x);
  }
  return box;
}

function tilesOnly(list: string[]): HTMLElement {
  const box = el("span", "tiles");
  if (list.length === 0) box.append(el("span", "pv-sub", "なし"));
  for (const t of list) box.append(tileEl(t));
  return box;
}

const yakuName = (y: string): string => YAKU_JA[y] ?? y;

/** 種類ごとの枚数の表（予測・本当）。三麻は萬子が 1m・9m だけ */
function countGrid(rows: { kind: string; pred: number; truth: number | null }[], n: number, hasTruth: boolean): HTMLElement {
  const g = el("div", "grid");
  const by = new Map(rows.map((r) => [r.kind, r]));
  const suits: [string, string[]][] = [
    ["萬", n === 3 ? ["1m", "9m"] : KINDS.slice(0, 9)],
    ["筒", KINDS.slice(9, 18)],
    ["索", KINDS.slice(18, 27)],
    ["字", KINDS.slice(27)],
  ];
  for (const [name, kinds] of suits) {
    g.append(el("span", "g-h", name));
    for (let i = 0; i < 9; i++) {
      const k = kinds[i];
      const c = el("span", "g-c");
      if (k) {
        const r = by.get(k);
        const pred = r?.pred ?? 0;
        // 表に出てこない種類は 0 枚（本当の値がないときは ?）
        const tr = r ? r.truth : hasTruth ? 0 : null;
        c.append(tileEl(k), el("span", "p", pred.toFixed(1)), el("span", "t", tr === null ? "?" : String(tr)));
        if (tr !== null && Math.abs(pred - tr) >= 1.5) c.classList.add("warn");
        c.dataset.kind = k;
      }
      g.append(c);
    }
  }
  return g;
}

function flagClass(flags: Flag[], where: string): string {
  const f = flags.filter((x) => x.where === where);
  if (f.some((x) => x.level === "big")) return "bad";
  return f.length ? "warn" : "";
}

function readCard(r: ReadReview, pr: PointReview, names: string[]): HTMLElement {
  const n = pr.n;
  const t = r.truth;
  const card = el("div", "pv-read");
  card.dataset.seatRel = String(r.seat_rel);
  const title = el("div", "pv-read-title");
  title.append(el("b", "", `${REL_NAME(r.seat_rel, n)}`), el("span", "pv-sub", `席 ${r.seat}・${names[r.seat] ?? ""}`));
  if (t) title.append(el("span", "col-true", t.tenpai ? "聴牌" : SHANTEN_LABEL(t.shanten + 1)));
  card.append(title);
  const tb = el("table");
  tb.innerHTML = `<thead><tr><th style="width:84px">項目</th><th>AI の予測</th><th>本当</th></tr></thead>`;
  const body = el("tbody");
  const row = (label: string, pred: Node | string, truth: Node | string, cls = "") => {
    const tr = el("tr");
    if (cls) tr.className = cls;
    const a = el("td", "", label);
    const b = el("td", "col-pred");
    const c = el("td", "col-true");
    b.append(pred);
    c.append(truth);
    tr.append(a, b, c);
    body.append(tr);
    return tr;
  };
  // シャンテン数の分布（0 = 和了形、1 = 聴牌、…）。本当の区分を黄色に
  const sh = r.pred.shanten ?? [];
  const shBox = el("span");
  const bars = el("span", "sh");
  const last = Math.max(3, ...sh.map((p, i) => (p >= 0.01 ? i : 0)));
  for (let i = 1; i <= Math.min(sh.length - 1, last); i++) {
    const b = el("i");
    b.style.height = `${Math.max(1, Math.round((sh[i] ?? 0) * 22))}px`;
    if (t && t.shanten + 1 === i) b.classList.add("t");
    b.title = `${SHANTEN_LABEL(i)} ${pc(sh[i])}`;
    bars.append(b);
  }
  shBox.append(bars, r.shantenTop ? `${SHANTEN_LABEL(r.shantenTop.cls)} ${pc(r.shantenTop.p)}` : "—");
  row("シャンテン数", shBox, t ? `${SHANTEN_LABEL(t.shanten + 1)}（予測 ${pc(r.shantenTrueP)}）` : "?", flagClass(pr.flags, `read:${r.seat_rel}:shanten`));
  row("聴牌の確率", pc(r.pred.tenpai), t ? (t.tenpai ? "聴牌" : "ノーテン") : "?", flagClass(pr.flags, `read:${r.seat_rel}:tenpai`));
  row("待ち（上位）", tilesWithP(r.pred.waits ?? []), t ? (t.tenpai ? tilesOnly(t.waits) : "—") : "?", flagClass(pr.flags, `read:${r.seat_rel}:waits`));
  const yk = (r.pred.yaku ?? []).map(([y, p]) => `${yakuName(y)} ${pc(p)}`).join("・") || "—";
  const ytrue = r.wonYaku
    ? `和了：${r.wonYaku.map(yakuName).join("・") || "—"}`
    : t?.tenpai_yaku
      ? `今の形の役：${t.tenpai_yaku.map(yakuName).join("・") || "なし（役なし）"}`
      : "和了していない";
  row("和了役（上位）", yk, ytrue);
  card.append(tb);
  tb.append(body);
  const hb = el("div");
  hb.append(el("span", "legend", "所持牌（上：予測の枚数の期待値、下：本当の枚数）"));
  hb.append(countGrid(r.hand, n, t !== null));
  if (flagClass(pr.flags, `read:${r.seat_rel}:hand`)) hb.dataset.flag = "1";
  card.append(hb);
  return card;
}

function candTable(pr: PointReview): HTMLElement {
  const n = pr.n;
  const tb = el("table");
  const rel = Array.from({ length: n }, (_, i) => REL_NAME(i, n));
  const head = el("tr");
  head.append(el("th", "", "候補"), el("th", "num", "方策"), el("th", "num", "放銃"), el("th", "", "当たり牌"));
  for (const r of rel) head.append(el("th", "num", `和了 ${r}`));
  head.append(el("th", "num", "流局"));
  for (const r of rel) head.append(el("th", "num", `点 ${r}`));
  const thead = el("thead");
  thead.append(head);
  tb.append(thead);
  const body = el("tbody");
  const isDiscard = pr.cands.some((c) => c.kind !== null);
  const cands = [...pr.cands].sort((a, b) => (b.policy ?? -1) - (a.policy ?? -1));
  for (const c of cands) body.append(candRow(c, pr, isDiscard));
  // 実際の結果（局全体）。和了した人は ●、点数の移動は局の終わり − 局の始め
  if (pr.winnersRel.length > 0) {
    const tr = el("tr", "actual");
    tr.append(el("td", "", "実際"), el("td"), el("td"), el("td"));
    for (let i = 0; i <= n; i++) tr.append(el("td", "num", pr.winnersRel.includes(i) ? "●" : ""));
    for (let i = 0; i < n; i++) tr.append(el("td", "num", pr.deltaRel ? pts(pr.deltaRel[i]) : "—"));
    body.append(tr);
  }
  tb.append(body);
  return tb;
}

function candRow(c: CandReview, pr: PointReview, isDiscard: boolean): HTMLElement {
  const n = pr.n;
  const tr = el("tr");
  tr.dataset.action = c.action;
  if (c.chosen) tr.classList.add("chosen");
  const name = el("td");
  const lab = actionLabel(c.action, pr.entry.fever_reaches?.[c.action]);
  const box = el("span", "tiles");
  box.append(el("span", "", `${c.chosen ? "★" : ""}${lab.verb}`));
  for (const t of lab.tiles) box.append(tileEl(t));
  if (lab.extra) box.append(el("span", "pv-sub", lab.extra));
  name.append(box);
  tr.append(name, el("td", "num", pc(c.policy)));
  const di = el("td", "num", c.pred.deal_in !== undefined ? pc(c.pred.deal_in) : "—");
  const dc = flagClass(pr.flags, `cand:${c.action}:deal_in`);
  if (dc) di.classList.add(dc);
  tr.append(di);
  const hit = el("td");
  if (c.dealIn === true) hit.append(el("span", "hit", "当たり"));
  else if (c.dealIn === false) hit.append(el("span", "safe", c.waitOnly ? "待ちだが和了できない" : "通る"));
  else hit.textContent = isDiscard ? "—" : "";
  tr.append(hit);
  const wc = flagClass(pr.flags, `cand:${c.action}:winner`);
  for (let i = 0; i <= n; i++) {
    const td = el("td", "num", pc(c.pred.winner?.[i]));
    if (wc && pr.winnersRel.includes(i)) td.classList.add(wc);
    tr.append(td);
  }
  for (let i = 0; i < n; i++) tr.append(el("td", "num", pts(c.pred.delta?.[i])));
  return tr;
}

/** 選んだ候補の「和了した人ごとの点数の移動」の予測と、実際に和了した人の実際の移動 */
function givenWinner(pr: PointReview): HTMLElement | null {
  const c = pr.cands.find((x) => x.chosen) ?? null;
  const m = c?.pred.delta_given_winner;
  if (!c || !m) return null;
  const n = pr.n;
  const tb = el("table");
  const head = el("tr");
  head.append(el("th", "", "和了した人"));
  for (let i = 0; i < n; i++) head.append(el("th", "num", REL_NAME(i, n)));
  tb.append(head);
  m.forEach((row, w) => {
    const tr = el("tr");
    tr.append(el("td", "", `${REL_NAME(w, n)}（予測）`));
    for (let i = 0; i < n; i++) tr.append(el("td", "num col-pred", pts(row[i])));
    tb.append(tr);
    if (pr.winnersRel.includes(w) && pr.deltaRel && pr.kyoku?.horas.length === 1) {
      const a = el("tr", "actual");
      a.append(el("td", "", `${REL_NAME(w, n)}（実際）`));
      for (let i = 0; i < n; i++) a.append(el("td", "num", pts(pr.deltaRel[i])));
      tb.append(a);
    }
  });
  return tb;
}

export interface PanelHost {
  /** 判断の場面へ移る（局の kyoku_idx・event_idx、視点の席） */
  goto(kyokuIdx: number, eventIdx: number, seat: number): Promise<void>;
  /** 今の位置と視点の席 */
  position(): { kyoku: number; event: number; seat: number } | null;
  /** 本当の値をエンジンに頼む（全情報版でなければ例外） */
  truth(keys: [number, number, number][]): Promise<unknown>;
  names(): string[];
  numPlayers(): number;
  roundLabel(kyokuIdx: number): string;
  source(): { log: string | null; annot: string | null; url: string | null };
}

export class PredictPanel {
  private entries: PredictEntry[] = [];
  private reviews: PointReview[] | null = null;
  private truthError: string | null = null;
  private loading: Promise<void> | null = null;
  private minor = false;
  readonly root: HTMLElement;
  private button: HTMLButtonElement;

  constructor(private host: PanelHost, parent: HTMLElement, button: HTMLButtonElement) {
    this.root = el("aside");
    this.root.id = "predict";
    this.root.hidden = true;
    parent.append(this.root);
    this.button = button;
    button.onclick = () => (this.open ? this.close() : void this.show());
    this.setEntries([]);
  }

  get open(): boolean {
    return !this.root.hidden;
  }

  /** 牌譜・注釈を読み直したとき。予測の付いた行がなければボタンを隠す（古い牌譜では何も出さない） */
  setEntries(list: PredictEntry[]): void {
    this.entries = list;
    this.reviews = null;
    this.truthError = null;
    this.loading = null;
    this.button.hidden = list.length === 0;
    if (list.length === 0) this.close();
    else if (this.open) void this.show();
  }

  /** 他家の手牌を伏せている間は使えない（本当の値に他家の手牌が出るため） */
  setLocked(locked: boolean): void {
    if (locked && this.open) this.close();
    this.button.disabled = locked;
    this.button.title = locked ? "他家の手牌を伏せている間は使えない（本当の値に他家の手牌が出るため）" : "AI の予測と全情報版の本当の値を並べて確かめる（予測の付いた注釈のときだけ）";
  }

  get count(): number {
    return this.entries.length;
  }

  close(): void {
    this.root.hidden = true;
    this.root.replaceChildren();
    this.button.setAttribute("aria-pressed", "false");
    document.body.removeAttribute("data-predict");
  }

  async show(): Promise<void> {
    if (this.entries.length === 0) return;
    this.root.hidden = false;
    this.button.setAttribute("aria-pressed", "true");
    document.body.dataset.predict = "loading";
    await this.ensure();
    document.body.dataset.predict = "1";
    this.update();
  }

  /** 本当の値を一度だけ頼む（開いたときに初めて） */
  private ensure(): Promise<void> {
    this.loading ??= (async () => {
      const n = this.host.numPlayers();
      let truth: PredictTruth | null = null;
      try {
        truth = (await this.host.truth(this.entries.map((e) => [e.kyoku_idx, e.event_idx, e.seat]))) as PredictTruth;
      } catch (e) {
        this.truthError = String(e instanceof Error ? e.message : e);
      }
      this.reviews = reviewAll(this.entries, truth, n);
    })();
    return this.loading;
  }

  /** 外れの数（大だけ、または小も含む） */
  misses(): { big: number; any: number } {
    const r = this.reviews ?? [];
    return { big: r.filter((x) => x.flags.some((f) => f.level === "big")).length, any: r.filter((x) => x.flags.length > 0).length };
  }

  private pick = (r: PointReview): boolean => r.flags.some((f) => this.minor || f.level === "big");

  private async jump(dir: 1 | -1, missesOnly: boolean): Promise<void> {
    const list = this.reviews;
    const pos = this.host.position();
    if (!list || !pos) return;
    const here = this.current();
    const seat = here ? here.entry.seat : dir > 0 ? -1 : 99;
    const i = seekReview(list, pos.kyoku, pos.event, seat, dir, missesOnly ? this.pick : () => true);
    if (i === null) return;
    const r = list[i]!;
    await this.host.goto(r.entry.kyoku_idx, r.entry.event_idx, r.entry.seat);
  }

  /** 今の位置の判断（視点の席のものを優先） */
  current(): PointReview | null {
    const pos = this.host.position();
    if (!pos || !this.reviews) return null;
    const here = this.reviews.filter((r) => r.entry.kyoku_idx === pos.kyoku && r.entry.event_idx === pos.event);
    return here.find((r) => r.entry.seat === pos.seat) ?? here[0] ?? null;
  }

  update(): void {
    if (!this.open || !this.reviews) return;
    const root = this.root;
    root.replaceChildren();
    const n = this.host.numPlayers();
    const names = this.host.names();
    const bar = el("div", "pv-bar");
    const btn = (label: string, title: string, f: () => void, id?: string) => {
      const b = el("button", "", label);
      b.title = title;
      if (id) b.dataset.act = id;
      b.onclick = f;
      bar.append(b);
      return b;
    };
    btn("◀ 判断", "前の予測の付いた判断へ", () => void this.jump(-1, false), "prev");
    btn("判断 ▶", "次の予測の付いた判断へ", () => void this.jump(1, false), "next");
    btn("◀ 外れ", "前の大きく外れた判断へ", () => void this.jump(-1, true), "prev-miss");
    btn("外れ ▶", "次の大きく外れた判断へ", () => void this.jump(1, true), "next-miss");
    const m = this.misses();
    const minor = el("label", "pv-count");
    const cb = el("input");
    cb.type = "checkbox";
    cb.checked = this.minor;
    cb.onchange = () => {
      this.minor = cb.checked;
      this.update();
    };
    minor.append(cb, " 小さい外れも");
    bar.append(el("span", "pv-count", `外れ ${this.minor ? m.any : m.big}／判断 ${this.reviews.length}`), minor);
    const cur = this.current();
    const copy = btn("局面を写す", "この局面の予測と本当の値を、学習のセッションに渡せる文にしてクリップボードへ", () => void this.copy(cur, copy), "copy");
    copy.disabled = !cur;
    const close = btn("閉じる ×", "予測の確認を閉じる", () => this.close(), "close");
    close.classList.add("pv-close");
    root.append(bar);
    if (this.truthError) {
      root.append(el("div", "pv-note", `本当の値を出せません（全情報版の牌譜ではないか、エンジンでの再生が食い違いました）：${this.truthError}`));
    }
    if (!cur) {
      root.append(el("div", "pv-note", "この時点に予測の付いた判断はありません。「判断 ▶」「外れ ▶」で移れます。"));
      return;
    }
    const e = cur.entry;
    root.dataset.key = `${e.kyoku_idx}:${e.event_idx}:${e.seat}`;
    const head = el("div", "pv-head");
    const lab = actionLabel(e.decision, e.fever_reaches?.[e.decision]);
    head.append(
      el("b", "", `${this.host.roundLabel(e.kyoku_idx)}　#${e.event_idx}　席 ${e.seat}（${names[e.seat] ?? ""}）の判断：`),
      `${lab.verb}${lab.tiles.length ? ` ${lab.tiles.join(" ")}` : ""}${lab.extra ? ` ${lab.extra}` : ""}`,
      el("span", "pv-sub", `　方策 ${pc(e.policy.get(e.decision))}${e.model ? `　${e.model}` : ""}${cur.truth?.hidden ? "　（ほかの席のロン・鳴きが優先され、牌譜にはこの行動が残っていない）" : ""}`),
    );
    root.append(head);
    const fl = el("div", cur.flags.length ? "pv-flags" : "pv-flags ok");
    if (cur.flags.length === 0) fl.textContent = cur.truth ? "大きな外れはありません" : "本当の値がないので比べられません";
    else {
      const ul = el("ul");
      ul.style.margin = "0";
      ul.style.paddingLeft = "4px";
      ul.style.listStyle = "none";
      for (const f of [...cur.flags].sort((a, b) => (a.level === b.level ? 0 : a.level === "big" ? -1 : 1))) {
        const li = el("li");
        li.dataset.level = f.level;
        li.append(el("span", `lv lv-${f.level}`, f.level === "big" ? "大" : "小"), f.text);
        ul.append(li);
      }
      fl.append(ul);
    }
    root.append(fl);
    if (cur.reads.length) {
      root.append(el("h3", "", "切る前の読み（相手ごと）"));
      root.append(el("div", "legend", "青：AI の予測　黄：全情報版の牌譜から分かる本当の値（エンジンが出した値）"));
      for (const r of cur.reads) root.append(readCard(r, cur, names));
      if (cur.wall.length) {
        root.append(el("h3", "", "山の残り（ツモ山＋王牌）"));
        root.append(el("div", "legend", "予測：見えていない枚数 − 予測の所持牌の合計　本当：エンジンの牌山の残り"));
        root.append(countGrid(cur.wall, n, true));
      }
    }
    if (cur.cands.length) {
      root.append(el("h3", "", "候補ごとの予測（和了する人の確率・点数の移動の期待値は判断した席から見た並び）"));
      root.append(candTable(cur));
      const gw = givenWinner(cur);
      if (gw) {
        root.append(el("h3", "", "選んだ行動の後、和了した人ごとの点数の移動の期待値"));
        root.append(gw);
      }
    }
  }

  private async copy(cur: PointReview | null, b: HTMLButtonElement): Promise<void> {
    if (!cur) return;
    const text = describeReview(cur, { ...this.host.source(), round: this.host.roundLabel(cur.entry.kyoku_idx) });
    try {
      await navigator.clipboard.writeText(text);
      b.textContent = "写しました";
      window.setTimeout(() => (b.textContent = "局面を写す"), 1500);
    } catch {
      // クリップボードが使えないとき（http の別の端末など）は、選んで写せる欄を出す
      const ta = el("textarea");
      ta.value = text;
      this.root.append(ta);
      ta.select();
    }
    (window as unknown as { __lastPredictCopy?: string }).__lastPredictCopy = text;
  }
}
