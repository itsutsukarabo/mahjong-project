import { describe, expect, it } from "vitest";
import type { Hora } from "@mj/log-types";
import { horaPayments } from "../src/payments";

const hora = (actor: number, target: number, points: number, deltas: number[], pao?: number): Hora => ({
  actor, target, pai: "1m", hand: { tehai: [], melds: [] }, yaku: [], han: 3, fu: 30, yakuman: 0,
  points, ura_indicators: [], deltas, scores: [], ...(pao === undefined ? {} : { pao }),
});

// 値はすべて試験用の牌譜（web/apps/replay/public/fixtures）の hora から
describe("horaPayments", () => {
  it("writes a dealer tsumo as N all (sanma, kyotaku split off)", () => {
    const p = horaPayments(hora(0, 0, 12000, [13000, -6000, -6000]), 0); // rulebot k0
    expect(p).toMatchObject({ text: "6,000オール", honba: 0, kyotaku: 1000 });
  });
  it("writes a non-dealer tsumo as child・dealer with tsumo-son (sanma)", () => {
    expect(horaPayments(hora(0, 0, 6000, [8000, -4000, -2000]), 1)).toMatchObject({ text: "2,000・4,000", honba: 0, kyotaku: 2000 }); // rulebot k3
    expect(horaPayments(hora(1, 1, 6000, [-3000, 9000, -5000]), 2)).toMatchObject({ text: "2,000・4,000", honba: 2000, kyotaku: 1000 }); // rulebot k6 (2本場)
  });
  it("handles yonma tsumo with honba", () => {
    expect(horaPayments(hora(3, 3, 11700, [-4000, -4000, -4000, 13000]), 3)).toMatchObject({ text: "3,900オール", honba: 300, kyotaku: 1000 }); // yonma k11
    expect(horaPayments(hora(2, 2, 5200, [-1300, -2600, 6200, -1300]), 1)).toMatchObject({ text: "1,300・2,600", honba: 0, kyotaku: 1000 }); // yonma k8
  });
  it("splits honba and kyotaku off a ron but writes no tsumo text", () => {
    expect(horaPayments(hora(2, 0, 12000, [-14000, 0, 17000]), 0)).toMatchObject({ text: null, honba: 2000, kyotaku: 3000 }); // rulebot k2
  });
  it("falls back to the per-seat list for pao or uneven values", () => {
    const pao = horaPayments(hora(1, 1, 24000, [-24000, 24000, 0], 0), 2);
    expect(pao.text).toBeNull();
    expect(pao.paid).toEqual([{ seat: 0, amount: 24000 }]);
    expect(horaPayments(hora(0, 0, 6000, [6000, -3000, -2000, -1000]), 0).text).toBeNull();
  });
});
