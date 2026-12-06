// 対戦モードの局を進める側（docs/spec/GAME_PROTOCOL.md）。Worker の中で mj-wasm の GameSession を動かす。
// 画面へ送るのは GameSession.update の中身（人の席から見てよいものだけ）と、終わった後の全情報版の牌譜だけ。
// ルールは書かない（原則1）：選択肢も行動の確かめも、エンジン（mj-core）が行う。
import init, { GameSession } from "../pkg/mj_wasm.js";
import type { GameConfig, GameMessage, GameRequest, GameUpdate, SelfplayResult } from "./game-protocol";
import { type Observation, type Opponent, RuleBotOpponent } from "./opponent";

let ready: Promise<unknown> | null = null;
const post = (m: GameMessage) => (self as unknown as Worker).postMessage(m);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 今の対局（start のたびに作り直す。古い対局の続きは gen で止める） */
let session: GameSession | null = null;
let gen = 0;
/** 人の行動を待っている間の受け口 */
let humanWait: ((action: string) => void) | null = null;

type Pair = [number, string];

/** AI の表記の北抜き（ツモった北、D-148）を、人の表記に直す（selfplay で人の席を RuleBot が打つため） */
function asHuman(action: string, choices: string[]): string {
  if (action === "kita") return choices.includes("kita:tsumogiri") ? "kita:tsumogiri" : "kita";
  return action;
}

async function run(config: GameConfig, opponent: Opponent, botDelayMs: number, my: number): Promise<void> {
  session?.free();
  session = new GameSession(JSON.stringify(config));
  const s = session;
  let sent = 0;
  let lastBotStep = 0;
  for (;;) {
    if (my !== gen) return;
    const u = JSON.parse(s.update(sent)) as GameUpdate;
    sent += u.events.length;
    post({ type: "update", ...u });
    if (u.over) return;
    const opps = JSON.parse(s.opponents()) as [number, string[]][];
    const bots: Pair[] = await Promise.all(
      opps.map(async ([seat, choices]): Promise<Pair> => {
        const a = await opponent.choose({ seat, choices, observation: () => JSON.parse(s.observation(seat)) as Observation });
        return [seat, a];
      }),
    );
    if (my !== gen) return;
    // 相手の手番は最短 botDelayMs の間を置く（相手が全員見送るだけのときは置かない）
    if (u.choices === null && bots.some(([, a]) => a !== "pass")) {
      const wait = botDelayMs - (performance.now() - lastBotStep);
      if (wait > 0) await sleep(wait);
      if (my !== gen) return;
    }
    let actions: Pair[] = bots;
    for (;;) {
      if (u.choices !== null) {
        const human = await new Promise<string>((resolve) => {
          humanWait = resolve;
        });
        humanWait = null;
        if (my !== gen) return;
        actions = [...bots, [config.human_seat, human]];
      }
      try {
        s.act(JSON.stringify(actions));
        break;
      } catch (e) {
        if (u.choices === null) throw e;
        // 人の行動を拒んだ：何も変わっていないので、同じ選択肢のまま待ち直す
        post({ type: "rejected", action: actions.at(-1)![1], message: String(e) });
      }
    }
    lastBotStep = performance.now();
  }
}

/** テスト用：RuleBot 同士（人の席も RuleBot）で n 対局。止まらない・例外が出ないことを確かめる */
function selfplay(games: number, seed0: number): SelfplayResult {
  const out: SelfplayResult = { games: 0, events: 0, errors: [], ends: {} };
  for (let g = 0; g < games; g++) {
    const human = g % 3;
    const salt = (seed0 + g).toString(16).padStart(32, "0");
    const cfg: GameConfig = {
      seed: `0x${(seed0 + g).toString(16)}`,
      human_seat: human,
      salt,
      game_id: `selfplay-${seed0 + g}`,
      players: ["RuleBot", "RuleBot", "RuleBot"],
      engine_git: "selfplay",
    };
    const s = new GameSession(JSON.stringify(cfg));
    try {
      let sent = 0;
      for (let steps = 0; ; steps++) {
        if (steps > 2000) throw new Error("the game did not end in 2000 steps");
        const u = JSON.parse(s.update(sent)) as GameUpdate;
        sent += u.events.length;
        if (u.over) {
          for (const e of u.events) {
            if (e.type === "hora") out.ends.hora = (out.ends.hora ?? 0) + 1;
            if (e.type === "ryukyoku") out.ends[String(e.reason)] = (out.ends[String(e.reason)] ?? 0) + 1;
          }
          break;
        }
        const acts: Pair[] = (JSON.parse(s.opponents()) as [number, string[]][]).map(([seat]) => [seat, s.rulebot(seat)]);
        if (u.choices !== null) acts.push([human, asHuman(s.rulebot(human), u.choices)]);
        s.act(JSON.stringify(acts));
      }
      // 全情報版の牌譜も、終わった後に受け取れる
      out.events += s.finished_log().trim().split("\n").length;
      out.games++;
    } catch (e) {
      out.errors.push(`game ${g}: ${String(e)}`);
    } finally {
      s.free();
    }
  }
  return out;
}

self.onmessage = async (ev: MessageEvent<GameRequest>) => {
  const req = ev.data;
  try {
    ready ??= init();
    await ready;
    switch (req.op) {
      case "start": {
        const my = ++gen;
        humanWait = null;
        const opp: Opponent = new RuleBotOpponent((seat) => session!.rulebot(seat));
        run(req.config, opp, req.botDelayMs, my).catch((e: unknown) => post({ type: "error", message: String(e) }));
        break;
      }
      case "act":
        if (humanWait) humanWait(req.action);
        else post({ type: "rejected", action: req.action, message: "no decision is waiting for you" });
        break;
      case "log":
        if (!session) throw new Error("no game");
        post({ type: "log", text: session.finished_log() });
        break;
      case "selfplay":
        post({ type: "selfplay", result: selfplay(req.games, req.seed) });
        break;
    }
  } catch (e) {
    post({ type: "error", message: String(e) });
  }
};
