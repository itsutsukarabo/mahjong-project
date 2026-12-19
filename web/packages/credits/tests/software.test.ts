// プログラムの使用許諾（src/software.ts、docs/spec/ASSETS.md「プログラム」。オーナー 2026-12-15）：
// 一覧の版が今の依存と同じこと、全文の写しがあること、画面に束ねられる依存が一覧か「入らない」の表のどちらかにあること、
// WASM に入る Rust の crate の表が Cargo.lock と同じこと
import { existsSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
// @ts-expect-error 型のない .mjs（scripts/licenses.mjs と同じたどり方）
import { lockClosure } from "../scripts/lock.mjs";
import { CREDITS, SOFTWARE, softwareFor, softwareText } from "../src/index";

const here = dirname(fileURLToPath(import.meta.url));
const pkg = join(here, "..");
const web = join(pkg, "..", "..");
const repo = join(web, "..");
const lic = join(pkg, "licenses");
const json = (p: string) => JSON.parse(readFileSync(p, "utf8"));
const versions = json(join(lic, "versions.json")) as Record<string, string>;
const rust = json(join(lic, "rust-crates.json")) as { ship: { crate: string; license: string }[]; notShipped: { crate: string; why: string }[] };

/** 画面に束ねられないもの（依存をたどると出てくるが、vite が束ねたモジュールには出てこない。2026-12-15 に数えた、ASSETS.md「プログラム」） */
const NOT_BUNDLED: Record<string, string> = {
  ws: "配信のサーバー（server/）だけが使う。画面には入らない",
  "@types/node": "型だけ",
  "undici-types": "型だけ",
  "@babel/runtime": "standardized-audio-context の依存だが、束ねたモジュールに出てこない",
  "onnxruntime-common": "onnxruntime-web の dist に同じ作者のものとして入っている（ONNX Runtime の LICENSE）",
  flatbuffers: "onnxruntime-web の JS の dist には入らない（WASM の中の C++ 版は ThirdPartyNotices）",
  protobufjs: "onnxruntime-web の JS の dist には入らない（WASM の中の C++ 版は ThirdPartyNotices）",
  long: "protobufjs の依存（入らない）",
  "guid-typescript": "onnxruntime-web の JS の dist には入らない",
  platform: "onnxruntime-web の JS の dist には入らない",
};

function dirOf(name: string, from: string): string {
  const req = createRequire(join(from, "package.json"));
  try {
    return dirname(req.resolve(`${name}/package.json`));
  } catch {
    let d = dirname(req.resolve(name));
    while (!existsSync(join(d, "package.json")) || json(join(d, "package.json")).name !== name) d = dirname(d);
    return d;
  }
}

/** アプリの本番の依存を、ワークスペースのパッケージもたどって全部（外のパッケージの名前 → 版） */
function prodClosure(app: string): Map<string, string> {
  const out = new Map<string, string>();
  const seen = new Set<string>();
  const walk = (dir: string) => {
    if (seen.has(dir)) return;
    seen.add(dir);
    const p = json(join(dir, "package.json"));
    if (!p.name.startsWith("@mj/")) out.set(p.name, p.version);
    for (const name of [...Object.keys(p.dependencies ?? {}), ...Object.keys(p.optionalDependencies ?? {})]) {
      if (name.startsWith("@protobufjs/")) continue; // protobufjs の部品（protobufjs と同じ扱い）
      walk(dirOf(name, dir));
    }
  };
  walk(app);
  return out;
}

describe("software licences", () => {
  it("every program has its full licence text in licenses/, and the version is the one installed", () => {
    for (const s of SOFTWARE) {
      expect(s.files.length, s.id).toBeGreaterThan(0);
      for (const f of s.files) {
        const name = decodeURIComponent(f.url.split("?")[0]!.split("/").pop()!);
        const p = join(lic, name);
        expect(existsSync(p), `${s.id}: ${name}`).toBe(true);
        expect(statSync(p).size, `${s.id}: ${name}`).toBeGreaterThan(500);
        expect(readFileSync(p, "utf8"), `${s.id}: ${name}`).toMatch(/copyright|license|licence/i);
      }
    }
    const v = (id: string) => SOFTWARE.find((s) => s.id === id)!.version;
    const audio = join(web, "packages", "audio");
    const tone = dirOf("tone", audio);
    const sac = dirOf("standardized-audio-context", tone);
    expect(v("tone")).toBe(json(join(tone, "package.json")).version);
    expect(v("standardized-audio-context")).toBe(json(join(sac, "package.json")).version);
    expect(v("automation-events")).toBe(json(join(dirOf("automation-events", sac), "package.json")).version);
    expect(v("tslib")).toBe(json(join(dirOf("tslib", sac), "package.json")).version);
    expect(v("onnxruntime-web")).toBe(json(join(web, "packages", "engine", "package.json")).dependencies["onnxruntime-web"]);
    expect(v("electron")).toBe(json(join(web, "apps", "desktop", "package.json")).devDependencies.electron);
    expect(readFileSync(join(repo, "rust-toolchain.toml"), "utf8")).toContain(`channel = "${v("rust-std")}"`);
    // 写した全文の版も同じ（依存を上げたら scripts/licenses.mjs を回し直す）
    for (const id of ["tone", "standardized-audio-context", "automation-events", "tslib", "onnxruntime-web", "three", "electron"]) expect(versions[id], id).toBe(v(id));
    expect(versions["rust-std"]).toContain(`rustc ${v("rust-std")} `);
  });

  it("every outside package the screens depend on is either in the list or known not to be bundled", () => {
    const listed = new Set(SOFTWARE.map((s) => s.id));
    for (const app of ["replay", "stream"]) {
      for (const [name] of prodClosure(join(web, "apps", app))) {
        expect(listed.has(name) || name in NOT_BUNDLED, `${app}: ${name}`).toBe(true);
      }
      // 一覧にあるものは、入っている版も一覧の版と同じ（three.js は対戦が @mj/render-3d に足した後から、ここで確かめられる）
      for (const [name, version] of prodClosure(join(web, "apps", app))) {
        if (listed.has(name)) expect(version, `${app}: ${name}`).toBe(SOFTWARE.find((s) => s.id === name)!.version);
      }
    }
  });

  it("the Rust crates in the WASM match Cargo.lock: each one is either shipped (with its licence text) or known not to be", () => {
    const all = (lockClosure(readFileSync(join(repo, "Cargo.lock"), "utf8"), "mj-wasm") as string[]).filter((k) => !k.startsWith("mj-"));
    expect([...rust.ship.map((x) => x.crate), ...rust.notShipped.map((x) => x.crate)].sort()).toEqual(all);
    const text = readFileSync(join(lic, "LICENSES-rust-crates.txt"), "utf8");
    for (const c of rust.ship) expect(text, c.crate).toContain(`==== ${c.crate}（`);
    expect(SOFTWARE.find((s) => s.id === "rust-crates")!.name).toContain(`crate ${rust.ship.length} 個`);
  });

  it("each screen gets its own list, and the asset credits link to their licence texts", () => {
    expect(softwareFor("stream").map((s) => s.id)).toEqual(["tone", "standardized-audio-context", "automation-events", "tslib", "rust-crates", "rust-std"]);
    expect(softwareFor("desktop").map((s) => s.id)).toContain("electron");
    expect(softwareFor("game").map((s) => s.id)).toContain("onnxruntime-web");
    // three.js は対戦の 3D の卓だけ（対戦の画面と、それを包む PC のアプリ。牌譜再生・配信には入らない）
    expect(SOFTWARE.filter((s) => s.where.includes("game") && !s.where.includes("replay")).map((s) => s.id)).toEqual(["three"]);
    expect(softwareFor("desktop").map((s) => s.id)).toContain("three");
    expect(softwareText(SOFTWARE[0]!)).toBe("Tone.js 15.1.22（Yotam Mann、MIT）");
    // 素材の全文の写し（置き場の LICENSE.md・LICENSE.txt・OFL-NotoSansJP.txt）
    expect(CREDITS.map((c) => c.licenseUrl.split("?")[0]!.split("/").slice(-2).join("/"))).toEqual(["fluffy/LICENSE.md", "vcsl/LICENSE.txt", "vcsl/LICENSE.txt", "files/OFL-NotoSansJP.txt"]);
  });
});
