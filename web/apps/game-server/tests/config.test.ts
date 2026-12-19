// 設定（src/config.ts）と、秘密を git に入れない作り（.gitignore・.env.example）
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { loadConfig, parseEnvFile } from "../src/config.ts";

const here = new URL("..", import.meta.url);
const read = (p: string) => readFileSync(new URL(p, here), "utf8");

describe("config", () => {
  it("reads .env lines (comments, quotes) and lets environment variables win", () => {
    expect(parseEnvFile("# c\nMJ_GS_PORT=9000\n\nMJ_GS_HOST_PASSWORD=\"abc\"\r\n")).toEqual({ MJ_GS_PORT: "9000", MJ_GS_HOST_PASSWORD: "abc" });
    expect(loadConfig({ MJ_GS_PORT: "9001" }, null)).toEqual({ host: "127.0.0.1", port: 9001, hostPassword: "", roomIdleMs: 1440 * 60_000, origin: null, pages: null, models: null, logs: null, rooms: null, selfOnly: false });
  });
  it("never listens on every address, on Tailscale or on a public address, whatever the password", () => {
    for (const h of ["0.0.0.0", "::", "100.92.1.8", "172.15.0.1", "172.32.0.1", "8.8.8.8", "192.168.0.5.example.com", "169.254.1.1"]) expect(() => loadConfig({ MJ_GS_HOST: h, MJ_GS_HOST_PASSWORD: "x".repeat(16) }, null), h).toThrow(/this PC only/);
  });
  it("one address of the home LAN: needs the password, takes only its own page", () => {
    const lan = { MJ_GS_HOST: "192.168.0.5", MJ_GS_HOST_PASSWORD: "x".repeat(16) };
    expect(() => loadConfig({ ...lan, MJ_GS_HOST_PASSWORD: "x".repeat(15) }, null)).toThrow(/16/);
    expect(() => loadConfig({ ...lan, MJ_GS_ORIGIN: "https://example.com" }, null)).toThrow(/MJ_GS_ORIGIN/);
    expect(() => loadConfig({ ...lan, MJ_GS_PORT: "0" }, null)).toThrow(/MJ_GS_PORT/);
    expect(loadConfig(lan, null)).toMatchObject({ host: "192.168.0.5", origin: "http://192.168.0.5:8800" });
    for (const h of ["10.0.0.2", "172.16.0.1", "172.31.255.1"]) expect(loadConfig({ ...lan, MJ_GS_HOST: h }, null).host).toBe(h);
  });
  it("opens to the internet only with a host password of 16+ characters", () => {
    const origin = "https://example.com";
    expect(() => loadConfig({ MJ_GS_ORIGIN: origin }, null)).toThrow(/MJ_GS_HOST_PASSWORD/);
    expect(() => loadConfig({ MJ_GS_ORIGIN: origin, MJ_GS_HOST_PASSWORD: "x".repeat(15) }, null)).toThrow(/16/);
    expect(loadConfig({ MJ_GS_ORIGIN: origin, MJ_GS_HOST_PASSWORD: "x".repeat(16) }, null).origin).toBe(origin);
  });
  it("refuses an origin that no browser would send", () => {
    for (const o of ["http://example.com", "https://example.com/", "https://example.com/game.html", "example.com", "https://Example.com", "null"]) expect(() => loadConfig({ MJ_GS_ORIGIN: o, MJ_GS_HOST_PASSWORD: "x".repeat(16) }, null), o).toThrow(/MJ_GS_ORIGIN/);
  });
  it("refuses a bad port", () => {
    expect(() => loadConfig({ MJ_GS_PORT: "70000" }, null)).toThrow(/port/);
  });
});

describe("secrets stay out of git (the repository is public)", () => {
  it(".gitignore covers .env, keys and certificates, and keeps .env.example", () => {
    const g = read(".gitignore");
    for (const p of [".env", ".env.*", "!.env.example", "*.pem", "*.key", "*.crt", "secrets/", "data/"]) expect(g.split("\n")).toContain(p);
  });
  it(".env.example names every setting loadConfig reads and holds no secret value", () => {
    const ex = parseEnvFile(read(".env.example"));
    const used = [...read("src/config.ts").matchAll(/get\("(MJ_GS_[A-Z_]+)"\)/g)].map((m) => m[1]);
    expect(Object.keys(ex).sort()).toEqual([...new Set(used)].sort());
    for (const k of ["MJ_GS_HOST_PASSWORD", "MJ_GS_ORIGIN"]) expect(ex[k]).toBe("");
  });
  it("git tracks no .env, key or certificate under web/apps/game-server", () => {
    let files: string[];
    try {
      files = execFileSync("git", ["ls-files", "."], { cwd: here, encoding: "utf8" }).split("\n").filter(Boolean);
    } catch {
      return; // git のない所（包んだ版など）では見ない
    }
    expect(files.filter((f) => /(^|\/)\.env($|\.(?!example$))|\.(pem|key|crt)$|(^|\/)secrets\//.test(f))).toEqual([]);
  });
});
