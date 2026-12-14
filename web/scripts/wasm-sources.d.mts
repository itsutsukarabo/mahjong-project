// wasm-sources.mjs の型（replay の tests/global-setup.ts・vitest から読むため）
export function crateDeps(root: string, name: string): string[];
export function wasmCrates(root: string): string[];
export function includedFiles(root: string, crateFiles: string[]): string[];
export function wasmSourceFiles(root: string): string[];
export function wasmSourcesPrint(root: string): { print: string; crates: string[]; files: number };
