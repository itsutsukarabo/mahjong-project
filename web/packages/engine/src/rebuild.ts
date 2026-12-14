// 落ちたときの記録から全情報版の牌譜を作り直す（GAME_UI §9.23 の案 A、GAME_PROTOCOL §5 の rebuild）。Worker（game-worker.ts）が動かす。
// 対局と同じ進め方（game-loop.ts の runGame）を、待ちと時計なしで行う：相手は同じ打ち手（RuleBot・同じモデル。抽選の乱数は種・席・判断の番号で
// 決まる）、人の席は記録の答え。人の答えの確かめも局を進める側と同じ（選択肢にない・エンジンが拒んだ答えは飛ばし、時間切れはエンジンの
// 時間切れの行動）。使った時間は牌譜に入らないので数えない。ルールは書かない（原則1）。
import type { CrashRecord, CrashReply, GameUpdate, RebuildResult } from "./game-protocol";
import { chooseAll, type Engine } from "./game-loop";
import type { Opponent } from "./opponent";

/** 作り直しに使うエンジンの口（mj-wasm の GameSession） */
export interface RebuildEngine extends Pick<Engine, "update" | "opponents" | "observation" | "sample_unit" | "act" | "nuki_next" | "timeout_action" | "position"> {
  rulebot(seat: number): string;
  nuki_all(): string;
  nuki_tiles(tiles: string): string;
  is_over(): boolean;
  finished_log(): string;
  /** game_start に代わりの打ち手の印 standin を足した牌譜（mj-wasm の finished_log_with_standin） */
  finished_log_with_standin(standin: string): string;
}

/** 代わりの打ち手の名前（牌譜の game_start.standin.by） */
export const STANDIN = "RuleBot";

/** AI の表記の北抜き（ツモった北）を人の表記に直す（代わりの打ち手が人の席を打つため。game-worker の asHuman と同じ） */
function asHuman(action: string, choices: string[]): string {
  if (action === "kita") return choices.includes("kita:tsumogiri") ? "kita:tsumogiri" : "kita";
  return action;
}

const STEP_LIMIT = 20_000;

/**
 * 記録の答えで最後まで（記録が途中で終わっていれば、その後は代わりの打ち手 = RuleBot が人の席を打って）進め、全情報版の牌譜を返す。
 * check：牌譜の検査（mj-wasm の check_full_log。例外なら通らなかった）
 */
export async function rebuild(record: CrashRecord, s: RebuildEngine, opponent: (seat: number) => Opponent, check: (jsonl: string) => string): Promise<RebuildResult> {
  if (record.format !== "mj-crash/1") throw new Error(`not a crash record (format ${String(record.format)})`);
  const human = record.config.human_seat;
  const byDecision = new Map<number, CrashReply[]>();
  for (const r of record.replies) {
    const l = byDecision.get(r.d) ?? [];
    l.push(r);
    byDecision.set(r.d, l);
  }
  let used = 0;
  let skipped = 0;
  let standin: [number, number] | null = null;
  let standinDecision: number | null = null;
  const seat: Record<string, unknown>[] = [];
  for (let steps = 0; ; steps++) {
    if (steps > STEP_LIMIT) throw new Error(`the game did not end in ${STEP_LIMIT} steps`);
    const u = JSON.parse(s.update(seat.length)) as GameUpdate;
    seat.push(...u.events);
    if (u.over || s.is_over()) break;
    const bots = await chooseAll(s, opponent);
    if (u.choices === null) {
      // 人の判断がない（相手だけの判断・全抜きの途中）：全抜きの続きはエンジンの予定のまま
      const next = s.nuki_next();
      s.act(JSON.stringify(next === undefined ? bots : [...bots, [human, next]]));
      continue;
    }
    const choices = u.choices;
    const tries = standin ? [] : (byDecision.get(u.decision!) ?? []);
    // 時間切れになった判断は、その前に送った答えも拒まれている（局を進める側が待つのをやめた後に届く）
    const timedOut = tries.some((r) => "timeout" in r);
    let done = false;
    if (timedOut) {
      skipped += tries.length - 1;
      s.act(JSON.stringify([...bots, [human, s.timeout_action()!]]));
      used++;
      done = true;
    } else {
      for (const r of tries) {
        if (done) {
          skipped++;
          continue;
        }
        try {
          let action: string;
          if ("nuki" in r) action = r.nuki === "all" ? s.nuki_all() : s.nuki_tiles(JSON.stringify(r.nuki));
          else if ("a" in r) action = r.a;
          else continue;
          if (!choices.includes(action)) throw new Error(`${action} is not a choice`);
          s.act(JSON.stringify([...bots, [human, action]]));
          used++;
          done = true;
        } catch {
          skipped++;
        }
      }
    }
    if (done) continue;
    // 記録の答えが尽きた（ここで落ちた）：この後は代わりの打ち手が人の席を打つ
    if (!standin) {
      standin = (JSON.parse(s.position()) as [number, number] | null) ?? [0, 0];
      standinDecision = u.decision;
    }
    s.act(JSON.stringify([...bots, [human, asHuman(s.rulebot(human), choices)]]));
  }
  // 代わりの打ち手が打った牌譜には、game_start に印を入れる（学習・分析で本物の対局と混ざらないため。LOG_FORMAT §4.1 の注）
  const log = standin ? s.finished_log_with_standin(JSON.stringify({ seat: human, from_decision: standinDecision, after: standin, by: STANDIN })) : s.finished_log();
  let mismatch: number | null = null;
  for (let i = 0; i < record.lines.length; i++) {
    if (i >= seat.length || JSON.stringify(seat[i]) !== JSON.stringify(record.lines[i])) {
      mismatch = i;
      break;
    }
  }
  let result: RebuildResult["check"];
  try {
    result = { ok: true, ...(JSON.parse(check(log)) as { events: number; kyoku: number; decisions: number }) };
  } catch (e) {
    result = { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
  return { log, complete: standin === null, standin_from: standin, used, skipped, lines_match: mismatch === null, lines_mismatch_at: mismatch, check: result };
}
