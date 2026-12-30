// 友人戦の画面のテストで、テストがサーバーの役をする（routeWebSocket）。中身が一番多い形（GAME_UI §9.25）と、
// エンジンで打った対局の update（game-reach.spec.ts・game-totals.spec.ts が使う）
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { Page, WebSocketRoute } from "@playwright/test";
import { initSync, rules_full, TableSession } from "@mj/engine/wasm";
import type { RoomRules, StatsRow, StatsTab } from "@mj/engine/online";
import { plainTabKey, tabKey } from "@mj/engine/stats-key";
import { expect } from "./guard";

export const LONG = "とても長い名前のメンバーさん１２"; // 16 字
export const FORMS = [
  ["tenhou-sanma", "single"],
  ["tenhou-sanma", "hanchan"],
  ["fever-sanma", "single"],
  ["tenhou-yonma", "hanchan"],
] as const;
export const ROOM = "ABCDEFGHJKLMNPQR";
/** 終わった対局・成績のタブのルール（サーバーが残す形）：フィーバー三麻は詳細設定がないので edits は空（長さを入れると rules_full が断る） */
export const formRules = (base: RoomRules["base"], length: string): RoomRules => ({ base, edits: base === "fever-sanma" ? {} : { "table.length": length } });
/** 部屋のルール（第24版の {base, edits}）と、room に載る全部の値の要る所だけ（長さ・持ち時間） */
export const roomRules = (base: string, length: string, time: { enabled: boolean; per_action: number; reserve: number }) => ({
  rules: { base, edits: { "table.length": length, "time.enabled": time.enabled, "time.per_action": time.per_action, "time.reserve": time.reserve } },
  rules_full: { table: { length }, time },
  models: [],
});
export const KEY = "k".repeat(43);

/** 成績のタブ（サーバーと同じ鍵：エンジンの rules_full と stats-key.ts の tabKey。S1-h）。length は rules の table.length、chips は chips.enabled */
export async function tabOf(rules: RoomRules, rows: Omit<StatsRow, "chips_total">[], chipsTotal: (r: Omit<StatsRow, "chips_total">) => number | null = () => 0): Promise<StatsTab> {
  initSync({ module: readFileSync(createRequire(import.meta.url).resolve("@mj/engine/wasm-file")) });
  let full: { table: { length: StatsTab["length"] }; chips: { enabled: boolean } };
  try {
    full = JSON.parse(rules_full(rules.base, JSON.stringify(rules.edits))) as typeof full;
  } catch {
    // 詳細設定のないルール（フィーバー三麻）はサーバーと同じ鍵
    return { key: plainTabKey(rules.base), rules, length: "single", chips: false, rows: rows.map((r) => ({ ...r, chips_total: 0 })) };
  }
  return { key: await tabKey(rules.base, full), rules, length: full.table.length, chips: full.chips.enabled, rows: rows.map((r) => ({ ...r, chips_total: chipsTotal(r) })) };
}

/** テストがサーバーの役をする：hello に答え、部屋を作る・入るに entered・room を返し、stats に成績を返す（既定は中身が一番多い形。o で替える） */
export async function fakeServer(page: Page, o: { tabs?: StatsTab[]; room?: Record<string, unknown> } = {}): Promise<{ ws: () => WebSocketRoute }> {
  let route: WebSocketRoute | null = null;
  const members = Array.from({ length: 12 }, (_, i) => ({ member: i, name: i === 0 ? "あなた" : `${LONG.slice(0, 14)}${String(i).padStart(2, "0")}`, connected: i % 3 !== 2 }));
  const seats = [
    { seat: 0, kind: "human", member: 0, name: "あなた", connected: true, standin: false },
    { seat: 1, kind: "human", member: 1, name: members[1]!.name, connected: true, standin: false },
    { seat: 2, kind: "ai", member: null, name: null, connected: true, standin: false },
    { seat: 3, kind: "open", member: null, name: null, connected: false, standin: false },
  ];
  const games = Array.from({ length: 20 }, (_, i) => ({ game_id: `g${String(i).padStart(4, "0")}-0123456789abcdef`, rules: formRules(FORMS[i % 4]![0], FORMS[i % 4]![1]), ended_at: new Date(Date.UTC(2026, 11, 26, 3, i)).toISOString(), end: i % 5 === 4 ? "stopped" : "finished", log: i % 7 !== 6 }));
  const room = { ...{ type: "room", code: ROOM, host: 0, members, seats, state: "waiting", games, ...roomRules("tenhou-yonma", "hanchan", { enabled: true, per_action: 5, reserve: 10 }) }, ...o.room };
  const tabs: StatsTab[] =
    o.tabs ??
    (await Promise.all(
      FORMS.map(([rules, length]) =>
        tabOf(
          formRules(rules, length),
          members.map((m) => ({ member: m.member, name: m.name, games: 120, ranks: Array.from({ length: rules === "tenhou-yonma" ? 4 : 3 }, () => 30), mean_rank: 2.5, mean_score: -12345.5, total_score: -1481460, standin_games: 3 })),
        ),
      ),
    ));
  await page.routeWebSocket(/\/ws$/, (ws) => {
    route = ws;
    ws.onMessage((raw) => {
      const m = JSON.parse(String(raw)) as { type: string; protocol?: number; screen?: string };
      if (m.type === "hello") ws.send(JSON.stringify({ type: "hello", protocol: m.protocol, screen: m.screen, models: [] }));
      else if (m.type === "create" || m.type === "enter" || m.type === "rejoin") {
        ws.send(JSON.stringify({ type: "entered", room: ROOM, member: 0, member_key: KEY }));
        ws.send(JSON.stringify({ type: "seated", seat: 0, seat_key: KEY }));
        ws.send(JSON.stringify(room));
      } else if (m.type === "stats") ws.send(JSON.stringify({ type: "stats", tabs }));
    });
  });
  return { ws: () => route! };
}

/** 四麻の半荘を、エンジンで最後まで打つ（席 0 が人の席。どの席も RuleBot の手）。席 0 に見える、始めから終わりまでの update */
export function finishedYonma(): Record<string, unknown> {
  initSync({ module: readFileSync(createRequire(import.meta.url).resolve("@mj/engine/wasm-file")) });
  const s = new TableSession(JSON.stringify({ rules: "tenhou-yonma", seed: "0x7", salt: "0".repeat(32), game_id: "reach-end", players: ["あなた", LONG, "AI", LONG], engine_git: "test", length: "hanchan", time: null }), new Uint8Array([0]));
  try {
    for (let i = 0; !s.is_over(); i++) {
      if (i > 20_000) throw new Error("the game did not end");
      // 人の席（0）も RuleBot の手で打つ
      const seats = [...(JSON.parse(s.humans()) as [number, string[]][]), ...(JSON.parse(s.opponents()) as [number, string[]][])];
      s.act(JSON.stringify(seats.map(([x]): [number, string] => [x, s.rulebot(x)])));
    }
    const u = JSON.parse(s.update(0, 0)) as Record<string, unknown>;
    expect(u.over).toBe(true);
    return u;
  } finally {
    s.free();
  }
}

