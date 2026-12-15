// 版の入れ替えの台本（deploy/release.mjs）：にせのサーバー（current の指す版の名前を返す）で
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { install, releases, rollback } from "../deploy/release.mjs";

let top: string;
let running: string | null;
let playing: number;
let broken: Set<string>;
let restarts: number;
const env = () => ({
  root: join(top, "opt"),
  restart: () => {
    restarts++;
    const id = basename(readlinkSync(join(top, "opt", "current")));
    running = broken.has(id) ? null : id;
    playing = 0;
  },
  status: async () => (running ? { release: running, playing } : null),
  log: () => {},
  waitMs: 300,
});
const id = (n: number) => `20261216-000${n}-abcdef${n}`;
function pack(name: string, inside = name): { file: string; sha256: string } {
  const d = mkdtempSync(join(top, "p-"));
  mkdirSync(join(d, name));
  writeFileSync(join(d, name, "release.json"), JSON.stringify({ id: inside }));
  execFileSync("tar", ["-czf", "x.tar.gz", name], { cwd: d });
  const file = join(d, "x.tar.gz");
  return { file, sha256: createHash("sha256").update(readFileSync(file)).digest("hex") };
}
const put = (n: number, force = false) => {
  const p = pack(id(n));
  return install(env(), p.file, { sha256: p.sha256, force });
};
const now = () => basename(readlinkSync(join(top, "opt", "current")));

beforeEach(() => {
  top = mkdtempSync(join(tmpdir(), "mj-rel-"));
  [running, playing, broken, restarts] = [null, 0, new Set(), 0];
});
afterEach(() => rmSync(top, { recursive: true, force: true }));

it("installs, switches, keeps three releases and removes only its own older ones", async () => {
  mkdirSync(join(top, "opt", "releases", "notes"), { recursive: true });
  for (const n of [1, 2, 3, 4]) await put(n);
  expect([running, now(), releases(env())]).toEqual([id(4), id(4), [id(2), id(3), id(4)]]);
  expect(readdirSync(join(top, "opt", "releases")).sort()).toEqual([id(2), id(3), id(4), "notes"]);
});

it("does not touch a running game unless forced", async () => {
  await put(1);
  playing = 2;
  await expect(put(2)).rejects.toThrow(/2 卓/);
  expect([now(), restarts, releases(env())]).toEqual([id(1), 1, [id(1)]]);
  await put(2, true);
  expect(running).toBe(id(2));
  playing = 1;
  await expect(rollback(env())).rejects.toThrow(/対局の途中/);
});

it("goes back by itself when the new release does not come up", async () => {
  await put(1);
  broken.add(id(2));
  await expect(put(2)).rejects.toThrow(`${id(2)} が動かないので ${id(1)} に戻しました`);
  expect([running, now()]).toEqual([id(1), id(1)]);
});

it("rolls back to the release before, and says when there is none", async () => {
  await put(1);
  await put(2);
  expect(await rollback(env())).toBe(id(1));
  expect(running).toBe(id(1));
  await expect(rollback(env())).rejects.toThrow(/前の版がありません/);
});

it("refuses a damaged file, another kind of file and the same release twice, leaving nothing behind", async () => {
  await put(1);
  const p = pack(id(2));
  await expect(install(env(), p.file, { sha256: "0".repeat(64) })).rejects.toThrow(/sha256/);
  const q = pack("other");
  await expect(install(env(), q.file, { sha256: q.sha256 })).rejects.toThrow(/版のファイルではありません/);
  const r = pack(id(3), id(4));
  await expect(install(env(), r.file, { sha256: r.sha256 })).rejects.toThrow(/版のファイルではありません/);
  await expect(put(1)).rejects.toThrow(/もう置いてあります/);
  expect(readdirSync(join(top, "opt", "releases"))).toEqual([id(1)]);
  expect([running, restarts, existsSync(join(top, "opt", "current.next"))]).toEqual([id(1), 1, false]);
});
