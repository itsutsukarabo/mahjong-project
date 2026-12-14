// 牌譜の席の名前を、実験と更新に分ける（GAME_UI §9.14-10）。分けるところだけを共通にし、どう呼ぶか（「最新の AI」「AI（s3c u150）」）は画面ごと

export interface ModelName {
  /** 実験の名前（過去の相手の席は pool） */
  run: string;
  /** 更新の番号（頭の 0 は落とす） */
  update: number;
  /** 抽選で選ぶ相手か（対戦の名前の末尾の「（抽選）」） */
  sample: boolean;
}

const SAMPLE = "（抽選）";

/** `<実験>@u<更新>`（例 s3c@u150・pool@u00100・s3c@u150（抽選））を分ける。その形でなければ null（RuleBot・人・知らない名前） */
export function parseModelName(raw: string): ModelName | null {
  const sample = raw.endsWith(SAMPLE);
  const m = /^(.+)@u(\d+)$/.exec(sample ? raw.slice(0, -SAMPLE.length) : raw);
  return m ? { run: m[1]!, update: Number(m[2]), sample } : null;
}

/**
 * 決めた見せ方（GAME_UI §8.6-5、2026-12-13 オーナー）：「AI（s3c u150）」、抽選なら「AI（s3c u150・抽選）」。
 * `hideRun` が真を返す実験の名前は書かない（配信の今の実験・過去の相手：「AI（u560）」）。分けられない名前（RuleBot・人）は null。
 * 「最新の」「過去の」などの言い足しは画面ごと（配信のカードの見出しだけ、§8.6-5）
 */
export function modelLabel(raw: string, hideRun: (run: string) => boolean = () => false): string | null {
  const m = parseModelName(raw);
  if (!m) return null;
  return `AI（${hideRun(m.run) ? "" : `${m.run} `}u${m.update}${m.sample ? "・抽選" : ""}）`;
}
