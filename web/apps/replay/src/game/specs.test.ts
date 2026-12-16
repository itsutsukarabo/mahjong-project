import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";

const dir = new URL("../../tests/", import.meta.url);

it("every game spec keeps the trace and the picture of a failed test (so that a red CI can be explained from its record)", () => {
  const specs = readdirSync(dir).filter((f) => /^game.*\.spec\.ts$/.test(f));
  expect(specs.length).toBeGreaterThan(10);
  expect(specs.filter((f) => !readFileSync(new URL(f, dir), "utf8").includes("\ntest.use(onFailure);\n"))).toEqual([]);
});
