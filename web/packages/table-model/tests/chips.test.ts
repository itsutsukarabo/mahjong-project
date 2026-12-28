// 結果の窓に出す、その局の祝儀（src/index.ts の endChips、オーナー 2026-12-28）：窓は和了・流局の行で出るが、chips は kyoku_end の卓にだけある
import { describe, expect, it } from "vitest";
import type { Chips, TableView } from "@mj/log-types";
import { endChips } from "../src/index";

const CHIPS: Chips = { deltas: [4, -2, -2], items: [{ seat: 0, kind: "aka", count: 1 }, { seat: 0, kind: "ura", count: 1 }] };
const st = (event_type: string, more: Partial<TableView> = {}): TableView =>
  ({ event_type, result: null, ...more }) as unknown as TableView;
const HORA = { horas: [{} as never], ryukyoku: null };

describe("endChips", () => {
  it("gives the kyoku_end chips to the window of the result that ends the kyoku, and to the kyoku_end state itself", () => {
    const states = [st("kyoku_start"), st("dahai"), st("hora", { result: HORA }), st("kyoku_end", { result: HORA, chips: CHIPS })];
    expect(endChips(states, 2)).toEqual(CHIPS);
    expect(endChips(states, 3)).toEqual(CHIPS);
    // 結果の窓のない行には返さない
    expect(endChips(states, 0)).toBeNull();
    expect(endChips(states, 1)).toBeNull();
  });

  it("gives them to both windows of a double ron, and to a ryukyoku", () => {
    const two = { horas: [{} as never, {} as never], ryukyoku: null };
    const ron = [st("dahai"), st("hora", { result: HORA }), st("hora", { result: two }), st("kyoku_end", { result: two, chips: CHIPS })];
    expect(endChips(ron, 1)).toEqual(CHIPS);
    expect(endChips(ron, 2)).toEqual(CHIPS);
    const ryu = { horas: [], ryukyoku: {} as never };
    expect(endChips([st("dahai"), st("ryukyoku", { result: ryu }), st("kyoku_end", { result: ryu, chips: CHIPS })], 1)).toEqual(CHIPS);
  });

  it("gives nothing to a win in the middle of a kyoku that goes on (fever), to a kyoku not yet over, or to a log without chips", () => {
    const fever = [st("hora", { result: HORA }), st("tsumo"), st("dahai"), st("hora", { result: HORA }), st("kyoku_end", { result: HORA, chips: CHIPS })];
    expect(endChips(fever, 0)).toBeNull();
    expect(endChips(fever, 3)).toEqual(CHIPS);
    expect(endChips([st("dahai"), st("hora", { result: HORA })], 1)).toBeNull();
    expect(endChips([st("hora", { result: HORA }), st("kyoku_end", { result: HORA })], 0)).toBeNull();
  });
});
