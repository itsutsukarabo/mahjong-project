// survey.mjs の型（render-2d の tests から読むため）
export function survey(dir: string): {
  files: string[];
  colors: { color: string; tiles: string[]; body: Record<string, number>; defsOnly: boolean; defsTiles: string[] }[];
  odd: { file: string; tag: string; id: string | null; inDefs: boolean; prop: string; value: string }[];
};
