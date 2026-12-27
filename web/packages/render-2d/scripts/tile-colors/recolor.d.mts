// recolor.mjs の型（render-2d の tests から読むため。中身は recolor.mjs）
export type ColorName = "Red" | "Silver" | "Gold" | "Rainbow";
export interface TileColorSet {
  body: string[];
  keep: string[];
}
export interface Paint {
  tag: string;
  id: string | null;
  inDefs: boolean;
  where: "style" | "attr" | "style-element" | "use";
  prop: string;
  value: string;
  color: string | null;
}
export const KINDS: string[];
export const KIND_JA: Record<string, string>;
export const COLORS: ColorName[];
export const COLOR_JA: Record<ColorName, string>;
export const PAINTS: Record<ColorName, { type: "solid"; color: string } | { type: "flow"; stops: [number, string][] }>;
export const FRAME: { base: number; inset: [number, number]; rings: [number, number][] };
export const PAINT_PROPS: string[];
export function normColor(v: string): string | null;
export function svgPaints(text: string): Paint[];
export function problems(text: string, set: TileColorSet, opts?: { frame?: boolean }): string[];
export function doubleFramePath(vb: { x: number; y: number; width: number; height: number }): string;
export function addDoubleFrame(s: SVGSVGElement, color: string): SVGPathElement;
export function recolorSvg(text: string, set: TileColorSet, color: ColorName, opts?: { frame?: boolean }): string;
