// 録音の表（src/files.ts）と、置いてある録音が同じ（足りない・余る録音がない）
import { describe, expect, it } from "vitest";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { BGM_FILES, SE_FILES } from "../src/files";

const stems = (urls: string[]) => urls.map((u) => decodeURIComponent(u).split("/").pop()!.split("?")[0]!).sort();
const onDisk = (d: string) => readdirSync(fileURLToPath(new URL(`../sounds/${d}/vcsl/`, import.meta.url))).filter((f) => f.endsWith(".ogg")).sort();

describe("recordings", () => {
  it("every recording on disk is used once, with the name of its note", () => {
    expect(stems([...Object.values(BGM_FILES.piano), ...Object.values(BGM_FILES.glock), BGM_FILES.kick, BGM_FILES.snare, BGM_FILES.hat])).toEqual(onDisk("bgm"));
    expect(stems([SE_FILES.wood, SE_FILES.log, ...Object.values(SE_FILES.chimes)])).toEqual(onDisk("se"));
    const named = (t: Record<string, string>, p: string) => Object.entries(t).forEach(([n, u]) => expect(stems([u])[0]).toBe(`${p}_${n.replace("#", "s")}.ogg`));
    named(BGM_FILES.piano, "piano");
    named(BGM_FILES.glock, "glock");
    named(SE_FILES.chimes, "chime");
  });
});
