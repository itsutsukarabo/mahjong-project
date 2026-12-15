// 長い測りの Chrome（scripts/raw-chrome.mjs）が、届いた通信の中身を控え続けないこと（STREAM_UI §3.10、2026-12-16）。
// Playwright の Network.enable では、1 局ごとに数 MB がレンダラーに残り、配信の画面のメモリの増えに見えていた
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, expect, test } from "@playwright/test";
// @ts-expect-error 型のない台本（.mjs）
import { openRawChrome } from "../scripts/raw-chrome.mjs";

test("the soak's Chrome does not keep the bodies of finished requests (with Network.enable it would)", async ({}, info) => {
  test.skip(info.project.name !== "stream", "画面の大きさに関わらない");
  test.setTimeout(90_000);
  const server = createServer((req, res) => {
    if (req.url === "/") return res.setHeader("content-type", "text/html").end("<!doctype html><title>t</title>");
    res.setHeader("content-type", "text/plain").end(`${req.url}${"x".repeat(1_000_000)}`);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const udd = mkdtempSync(join(tmpdir(), "mj-rawchrome-"));
  const chrome = await openRawChrome({ executablePath: chromium.executablePath(), udd });
  try {
    await chrome.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
    await chrome.waitFor(() => document.title === "t");
    const load = async () => {
      await chrome.evaluate(async () => {
        for (let i = 0; i < 30; i++) await (await fetch(`/b${Math.random()}`, { cache: "no-store" })).text();
      });
      await chrome.evaluate(() => (window as unknown as { gc: () => void }).gc());
      return (await chrome.breakdown()).buffer;
    };
    const first = await load();
    const off = await load();
    expect(off - first).toBeLessThan(10);
    // 比べ：控える測り方（Playwright と同じ）なら、同じ 30 MB がそのまま残る（内訳の値が本当に見えていることの確かめも兼ねる）
    await chrome.send("Network.enable");
    expect((await load()) - off).toBeGreaterThan(20);
    expect(chrome.errors).toEqual([]);
  } finally {
    await chrome.close();
    server.close();
    rmSync(udd, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }
});
