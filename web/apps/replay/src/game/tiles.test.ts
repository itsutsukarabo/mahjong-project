import { describe, expect, it } from "vitest";
import { tileLabel } from "@mj/table-model";
import { plain } from "./tiles";

describe("the tiles of log v0.7 (LOG_FORMAT 3)", () => {
  it("names", () => {
    expect(["Fm", "Bm", "Pp", "7mn", "7pn", "7sn", "7pr", "5sr", "3m", "N"].map(tileLabel)).toEqual(["フィ萬", "バ萬", "白ポッチ", "虹7萬", "虹7筒", "虹7索", "赤7筒", "赤5索", "3萬", "北"]);
  });
  it("the plain tile of the same kind", () => {
    expect(["Fm", "Bm", "Pp", "7mn", "7pr", "5sr", "3m", "N", "?"].map(plain)).toEqual(["3m", "5m", "P", "7m", "7p", "5s", "3m", "N", "?"]);
  });
});
