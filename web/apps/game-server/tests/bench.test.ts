// 受け口の測り（bench/online.mjs、GAME_SERVER_GUIDE §2.10）が、今の版でサーバーにつながること
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ONLINE_PROTOCOL } from "@mj/engine/online";

describe("bench/online.mjs", () => {
  it("says the current ONLINE_PROTOCOL in hello (it was fixed at 17, and the server refused it with reload the page)", async () => {
    const bench = fileURLToPath(new URL("../bench/online.mjs", import.meta.url));
    const { stdout } = await promisify(execFile)(process.execPath, [bench], { encoding: "utf8", env: { ...process.env, MJ_BENCH_SHOW_PROTOCOL: "1" } });
    expect(stdout.trim()).toBe(`protocol ${ONLINE_PROTOCOL}`);
  });
});
