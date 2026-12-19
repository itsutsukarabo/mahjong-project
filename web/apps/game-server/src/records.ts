// 対局の記録をサーバーに残す（GAME_UI §10.2.20）：対局ごとに 1 つのフォルダ <game_id>/ に、全情報版の牌譜・考えた時間の記録・info.json。
// - 牌山と全員の手牌が入るので、だれにも送らない・配るフォルダの外に置く（取り出すのは SSH で入ったオーナーだけ）
// - .tmp- の付いたフォルダに書き切ってから名前を変える。途中で落ちても、正式な名前のフォルダには書きかけがない
// - 消すのは、自分が書いた形のものだけ（名前の形・info.json の番号・中のファイルの名前を見る）。知らないものは残して知らせる
// - 書けなくても対局は止めない（知らせて、/status の数に出す）
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, open, readFile, rename, rmdir, unlink } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { GameRules } from "@mj/engine/game-protocol";
import type { Length } from "./rooms.ts";

/** 保つ日数。友人への知らせの文（replay の game.html）にも同じ数がある */
export const KEEP_DAYS = 30;
/** 合わせた大きさの上限。超えたら古い順に消す */
export const MAX_BYTES = 300_000_000;
const DAY_MS = 86_400_000;

/**
 * 終わり方。finished のほかは途中まで：abandoned ＝ 人が全員切れた、model_error ＝ AI が打てない、leak ＝ 送る前の確かめが止めた、
 * error ＝ そのほかの例外、server_stopped ＝ サーバーを止めた
 */
export type GameEnd = "finished" | "abandoned" | "model_error" | "leak" | "error" | "server_stopped";
export interface GameRecord {
  game_id: string;
  rules: GameRules;
  length: Length;
  started_at: string;
  ended_at: string;
  end: GameEnd;
  /** 全情報版の牌譜（エンジンが出せなければ null） */
  log: string | null;
  timing: string;
}

/** 記録の名前の形（これに合う番号のほかは、道を作らない） */
export const ID = /^online-\d{14}-[0-9a-f]{8}$/;
const TMP = ".tmp-";
const INFO = "info.json";
const names = (id: string) => ({ log: `${id}.mjlog.jsonl`, timing: `${id}.timing.jsonl` });

/** まだない道でも、ある所までの記号リンクをたどった本当の道 */
export function real(p: string): string {
  const up: string[] = [];
  let at = resolve(p);
  while (!existsSync(at) && dirname(at) !== at) {
    up.unshift(at.slice(dirname(at).length).replace(/^[\\/]/, ""));
    at = dirname(at);
  }
  return join(realpathSync(at), ...up);
}

/** b が a と同じか、a の中か */
export function within(a: string, b: string): boolean {
  const r = relative(a, b);
  return r === "" || (!isAbsolute(r) && r !== ".." && !r.startsWith(`..${sep}`));
}

export interface RecordsOptions {
  release: string;
  /** 配る画面のフォルダ（記録の置き場所と重なっていれば断る） */
  pages: string | null;
  log: (line: string) => void;
  clock?: () => number;
  maxBytes?: number;
}

export class Records {
  /** 置いてあるもの：番号 → 終わった時刻と大きさ */
  private readonly kept = new Map<string, { at: number; bytes: number }>();
  /** 書いている途中の対局（牌譜があるもの） */
  private readonly pending = new Set<string>();
  private queue: Promise<void> = Promise.resolve();
  private saved = 0;
  private failed = 0;
  private readonly dir: string;
  private readonly o: Required<RecordsOptions>;

  /** 置き場所を用意して、あるものを調べる。書けない・配るフォルダと重なっているなら例外（起動しない） */
  constructor(dir: string, o: RecordsOptions) {
    this.o = { ...o, clock: o.clock ?? Date.now, maxBytes: o.maxBytes ?? MAX_BYTES };
    const at = real(dir);
    if (o.pages !== null) {
      const pages = real(o.pages);
      if (within(pages, at) || within(at, pages)) throw new Error(`MJ_GS_LOGS ${dir} overlaps MJ_GS_PAGES ${o.pages}: the records hold every hand and must stay outside the folder that is served`);
    }
    this.dir = at;
    try {
      mkdirSync(at, { recursive: true, mode: 0o700 });
      writeFileSync(join(at, ".write-test"), "", { mode: 0o600 });
      rmSync(join(at, ".write-test"));
    } catch (e) {
      throw new Error(`MJ_GS_LOGS ${dir} cannot be written: ${code(e)}`);
    }
    for (const e of readdirSync(at, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      if (e.name.startsWith(TMP) && ID.test(e.name.slice(TMP.length))) this.add(() => this.empty(e.name, e.name.slice(TMP.length)));
      else if (ID.test(e.name)) this.look(e.name);
    }
    this.sweep();
  }

  summary(): { games: number; mb: number; saved: number; failed: number } {
    return { games: this.kept.size, mb: Math.round(this.total() / 1e5) / 10, saved: this.saved, failed: this.failed };
  }

  /** 書き終える（片付けも）まで待つ */
  idle(): Promise<void> {
    return this.queue;
  }

  save(g: GameRecord): void {
    if (g.log !== null && ID.test(g.game_id)) this.pending.add(g.game_id);
    this.add(async () => {
      try {
        await this.write(g);
        this.saved++;
      } catch (e) {
        this.failed++;
        this.o.log(`record of ${g.game_id} not saved: ${code(e)}`);
        await this.empty(TMP + g.game_id, g.game_id).catch(() => {});
      } finally {
        this.pending.delete(g.game_id);
      }
    });
    this.sweep();
  }

  /** 全情報版の牌譜が残っている（か、書いている途中）か。② の一覧の「牌譜なし」に使う */
  has(id: string): boolean {
    if (!ID.test(id)) return false;
    return this.pending.has(id) || (this.kept.has(id) && existsSync(join(this.dir, id, names(id).log)));
  }

  /**
   * 全情報版の牌譜を読む（② の一覧の対局：GAME_UI §10.2.21 の案 B）。書いている途中なら書き終わるまで待つ。
   * 番号が記録の名前の形でなければ道を作らずに null（記録のフォルダの外は読まない）。なければ null。
   * だれに渡してよいか（その部屋のメンバーが、その部屋の一覧にある番号を頼んだか）は、呼ぶ側（hub.ts）が決める
   */
  async read(id: string): Promise<string | null> {
    if (!ID.test(id)) return null;
    await this.idle();
    if (!this.kept.has(id)) return null;
    const at = join(this.dir, id, names(id).log);
    if (!within(this.dir, at)) return null;
    try {
      return await readFile(at, "utf8");
    } catch {
      return null;
    }
  }

  /** 日数を過ぎたものと、上限を超えた分を、古い順に消す */
  sweep(): void {
    this.add(async () => {
      for (const [id, x] of [...this.kept].sort((a, b) => a[1].at - b[1].at || (a[0] < b[0] ? -1 : 1))) {
        if (this.o.clock() - x.at < KEEP_DAYS * DAY_MS && this.total() <= this.o.maxBytes) break;
        this.kept.delete(id);
        if (!existsSync(join(this.dir, id))) continue; // オーナーがもう消した
        if (!this.ours(id, id)) {
          this.o.log(`record ${id} is not as this server wrote it: left alone`);
          continue;
        }
        // 途中で落ちても続きを消せるように、先に名前を変える
        await rename(join(this.dir, id), join(this.dir, TMP + id));
        await this.empty(TMP + id, id);
      }
    });
  }

  private add(f: () => Promise<unknown>): void {
    this.queue = this.queue.then(f).then(
      () => {},
      (e) => this.o.log(`records: ${code(e)}`),
    );
  }

  private total(): number {
    let n = 0;
    for (const x of this.kept.values()) n += x.bytes;
    return n;
  }

  private async write(g: GameRecord): Promise<void> {
    if (!ID.test(g.game_id)) throw new Error("bad game_id");
    const f = names(g.game_id);
    const { log, timing, ...info } = g;
    const files: [string, string][] = [[f.timing, timing], [INFO, `${JSON.stringify({ format: "mj-online-game/1", release: this.o.release, ...info })}\n`]];
    if (log !== null) files.unshift([f.log, log]);
    const tmp = join(this.dir, TMP + g.game_id);
    await mkdir(tmp, { mode: 0o700 });
    for (const [name, text] of files) {
      const h = await open(join(tmp, name), "wx", 0o600);
      try {
        await h.writeFile(text);
        await h.sync();
      } finally {
        await h.close();
      }
    }
    await rename(tmp, join(this.dir, g.game_id));
    this.kept.set(g.game_id, { at: Date.parse(g.ended_at), bytes: files.reduce((n, [, t]) => n + Buffer.byteLength(t), 0) });
  }

  /** あるフォルダを数に入れる（このサーバーが書いた形のものだけ） */
  private look(id: string): void {
    const files = this.ours(id, id);
    if (!files) return this.o.log(`record ${id} is not as this server wrote it: left alone`);
    const at = Date.parse((JSON.parse(readFileSync(join(this.dir, id, INFO), "utf8")) as { ended_at: string }).ended_at);
    this.kept.set(id, { at, bytes: files.reduce((n, f) => n + lstatSync(join(this.dir, id, f)).size, 0) });
  }

  /** このサーバーが書いた形なら、中のファイルの名前。違えば null */
  private ours(folder: string, id: string): string[] | null {
    const files = this.known(folder, id);
    if (!files?.includes(INFO)) return null;
    try {
      const i = JSON.parse(readFileSync(join(this.dir, folder, INFO), "utf8")) as { game_id?: unknown; ended_at?: unknown };
      return i.game_id === id && Number.isFinite(Date.parse(String(i.ended_at))) ? files : null;
    } catch {
      return null;
    }
  }

  /** 本物のフォルダで、中が決めた名前のふつうのファイルだけなら、その名前 */
  private known(folder: string, id: string): string[] | null {
    const at = join(this.dir, folder);
    if (!lstatSync(at).isDirectory()) return null;
    const ok = new Set([INFO, ...Object.values(names(id))]);
    const all = readdirSync(at, { withFileTypes: true });
    return all.every((e) => e.isFile() && ok.has(e.name)) ? all.map((e) => e.name) : null;
  }

  /** 書きかけ・消しかけのフォルダを片付ける */
  private async empty(folder: string, id: string): Promise<void> {
    if (!existsSync(join(this.dir, folder))) return;
    const files = this.known(folder, id);
    if (!files) return this.o.log(`${folder} is not as this server wrote it: left alone`);
    for (const f of files) await unlink(join(this.dir, folder, f));
    await rmdir(join(this.dir, folder));
  }
}

/** 記録に出すのは、道や中身を含まない短いわけだけ */
const code = (e: unknown) => (e as NodeJS.ErrnoException).code ?? (e instanceof Error ? e.message : String(e));
