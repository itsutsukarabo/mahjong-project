// 家の LAN で試す台本（deploy/lan.mjs）の、動かしてよいかの決め方
import { expect, it } from "vitest";
import { problems } from "../deploy/lan.mjs";

const net = (category: string) => ({ address: "192.168.0.5", alias: "Wi-Fi", category });
const rule = (action: string, ...profiles: string[]) => ({ name: "Node.js", action, profiles });
const why = (n: Parameters<typeof problems>[0], rs: Parameters<typeof problems>[1]) => problems(n, rs, "C:\\node.exe");

it("runs only on a private network whose firewall takes node on private networks and nowhere else", () => {
  expect(why(net("Private"), [rule("Allow", "Private")])).toEqual([]);
  expect(why(null, [])).toHaveLength(1);
  expect(why(net("Public"), [rule("Allow", "Private")])[0]).toContain("パブリック");
  for (const p of [["Private", "Public"], ["Any"]]) expect(why(net("Private"), [rule("Allow", ...p)]).join()).toContain("Set-NetFirewallRule -DisplayName 'Node.js' -Profile Private");
  expect(why(net("Private"), []).join()).toContain("New-NetFirewallRule");
  expect(why(net("Private"), [rule("Allow", "Public")])).toHaveLength(2);
  expect(why(net("Private"), [rule("Allow", "Private"), rule("Block", "Private")]).join()).toContain("断る規則");
});
