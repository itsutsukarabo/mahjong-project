// wasm-sources.mjs の型（replay の tests/global-setup.ts・vitest から読むため）
export function crateDeps(root: string, name: string): string[];
export function wasmCrates(root: string): string[];
export function includedFiles(root: string, crateFiles: string[]): string[];
export function wasmSourceFiles(root: string): string[];
export function wasmSourcesPrint(root: string): { print: string; crates: string[]; files: number };
export function wasmSourcePaths(root: string): string[];
/** run：git を呼ぶ関数（出力か、失敗なら null）。渡さなければ本物の git */
export type GitRun = (root: string, args: string[]) => string | null;
export function wasmSourcesCommit(root: string, run?: GitRun): { commit: string | null; dirty: boolean };
