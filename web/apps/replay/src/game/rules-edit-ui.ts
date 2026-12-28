// ルールの詳細設定の窓（GAME_RULES_EDIT §1、CUSTOM_RULES_PLAN §2.2）。中身はエンジン（mj-wasm の rules_edit_view）が決め、ここは描くだけ。
// 値を確かめるのも直すのもエンジン（rules_edit）。ここにルールの決まりを書かない（CLAUDE.md 原則 1）
import type { RuleItem, RuleKind, RulesView } from "@mj/engine/game-protocol";

/** 項目を変えた（値は JSON の値。組の項目は真偽） */
export type RuleChange = (key: string, value: unknown) => void;

/** 詳細設定の窓の中身を描く：まとまりごとに見出しと項目（スクロールで並べる）。変えられない項目・効かない項目は薄く出し、理由を添える */
export function renderRulesView(box: HTMLElement, view: RulesView, change: RuleChange): void {
  box.replaceChildren(
    ...view.groups
      .filter((g) => g.items.length > 0)
      .map((g) => {
        const sec = document.createElement("section");
        sec.className = "ruleGroup";
        const h = document.createElement("h3");
        h.textContent = g.title;
        sec.append(h, ...g.items.map((it) => ruleRow(it, change)));
        return sec;
      }),
  );
}

/** 項目の題（窓にない項目はキーのまま） */
export function itemTitle(view: RulesView | null, key: string): string {
  return findItem(view, key)?.title ?? key;
}

/** 値の字（選ぶ項目はその字、真偽は入・切の字、ほかは数のまま） */
export function valueText(view: RulesView | null, key: string, v: unknown): string {
  const k = findItem(view, key)?.kind;
  if (k?.type === "bool" && typeof v === "boolean") return v ? k.on : k.off;
  if (k?.type === "enum") return k.values.find((x) => x.value === v)?.text ?? String(v);
  if (k?.type === "set" && Array.isArray(v)) return v.length === 0 ? "なし" : v.map((x) => k.values.find((y) => y.value === x)?.text ?? String(x)).join("・");
  if (Array.isArray(v)) return v.join("・");
  if (typeof v === "boolean") return v ? "あり" : "なし";
  return String(v);
}

function findItem(view: RulesView | null, key: string): RuleItem | undefined {
  for (const g of view?.groups ?? []) for (const it of g.items) if (it.key === key) return it;
  return undefined;
}

function ruleRow(it: RuleItem, change: RuleChange): HTMLElement {
  const row = document.createElement("div");
  row.className = "row rule";
  row.dataset.key = it.key;
  const off = it.state === "fixed" || it.inactive !== undefined;
  if (it.state === "fixed") row.dataset.state = "fixed";
  if (it.inactive !== undefined) row.dataset.inactive = "1";
  const label = document.createElement("span");
  label.textContent = it.title;
  row.append(label, control(it, it.kind, off, change));
  // 変えられない項目（プリセットのまま）・効かない項目（Q5：薄く出し、理由を添える）
  const why = it.state === "fixed" ? "この基本では変えられません" : it.inactive;
  if (why) {
    const n = document.createElement("span");
    n.className = "why";
    n.textContent = why;
    row.append(n);
  }
  return row;
}

function numberInput(value: number, min: number, max: number, step: number, label: string, off: boolean): HTMLInputElement {
  const i = document.createElement("input");
  i.type = "number";
  Object.assign(i, { min: String(min), max: String(max), step: String(step), value: String(value), disabled: off });
  i.setAttribute("aria-label", label);
  return i;
}

function control(it: RuleItem, k: RuleKind, off: boolean, change: RuleChange): HTMLElement {
  switch (k.type) {
    case "bool": {
      const b = document.createElement("button");
      b.setAttribute("role", "switch");
      b.setAttribute("aria-checked", String(it.value === true));
      b.setAttribute("aria-label", it.title);
      b.textContent = it.value === true ? k.on : k.off;
      b.disabled = off;
      b.onclick = () => change(it.key, it.value !== true);
      return b;
    }
    case "enum": {
      const s = document.createElement("select");
      s.setAttribute("aria-label", it.title);
      s.append(...k.values.map((v) => new Option(v.text, v.value)));
      s.value = String(it.value);
      s.disabled = off;
      s.onchange = () => change(it.key, s.value);
      return s;
    }
    case "int":
    case "seconds": {
      const wrap = document.createElement("label");
      const i = k.type === "int" ? numberInput(Number(it.value), k.min, k.max, 1, it.title, off) : numberInput(Number(it.value), 0, k.max, 0.1, it.title, off);
      i.onchange = () => change(it.key, Number(i.value));
      wrap.append(i, k.type === "int" ? k.unit : "秒");
      return wrap;
    }
    case "per_rank": {
      const wrap = document.createElement("span");
      wrap.className = "perRank";
      const vs = Array.isArray(it.value) ? (it.value as number[]) : [];
      const inputs = vs.map((v, n) => numberInput(v, k.min, k.max, 1, `${it.title}（${n + 1} 位）`, off));
      for (const i of inputs) i.onchange = () => change(it.key, inputs.map((x) => Number(x.value)));
      wrap.append(...inputs, k.unit);
      return wrap;
    }
    case "set": {
      const wrap = document.createElement("span");
      wrap.className = "set";
      const now = Array.isArray(it.value) ? (it.value as unknown[]) : [];
      const boxes = k.values.map((v) => {
        const l = document.createElement("label");
        const c = document.createElement("input");
        c.type = "checkbox";
        c.value = v.value;
        c.checked = now.includes(v.value);
        c.disabled = off;
        l.append(c, v.text);
        return { l, c };
      });
      for (const { c } of boxes) c.onchange = () => change(it.key, boxes.filter((b) => b.c.checked).map((b) => b.c.value));
      wrap.append(...boxes.map((b) => b.l));
      return wrap;
    }
  }
}
