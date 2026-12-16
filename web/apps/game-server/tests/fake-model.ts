// 学習したモデルの代わり（CI には本物がない。git にも入れない）：決まった重みで手を選ぶだけの小さな ONNX を、その場で書く。
// 読み込み・確かめ・推論の道は本物と同じ。強さはない
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { action_name, model_check } from "@mj/engine/wasm";

const ACTIONS = 325;
type Part = number[] | Uint8Array;
const varint = (n: number): number[] => (n < 128 ? [n] : [(n % 128) | 128, ...varint(Math.floor(n / 128))]);
const int = (field: number, n: number): Part => [...varint(field * 8), ...varint(n)];
const sub = (field: number, ...parts: Part[]): Part => {
  const b = Buffer.concat(parts.map((p) => Uint8Array.from(p)));
  return [...varint(field * 8 + 2), ...varint(b.length), ...b];
};
const text = (field: number, s: string): Part => sub(field, Buffer.from(s));

const FLOAT = 1;
const BOOL = 9;
/** ValueInfoProto：名前・型・形（batch は名前の次元） */
const value = (field: number, name: string, type: number, dim: number): Part => sub(field, text(1, name), sub(2, sub(1, int(1, type), sub(2, sub(1, text(2, "batch")), sub(1, int(1, dim))))));
const node = (op: string, inputs: string[], out: string, ...attr: Part[]): Part => sub(1, ...inputs.map((x) => text(1, x)), text(2, out), text(4, op), ...attr);

/** logits ＝ 使える行動（mask）× 重み。和了・抜き・立直を先に、ほかは番号から決まるでたらめな重み */
function onnx(): Uint8Array {
  const w = Float32Array.from({ length: ACTIONS }, (_, i) => {
    const a = action_name(i);
    return /^(tsumo|ron)$/.test(a) ? 9 : a.startsWith("kita") ? 8 : a.startsWith("reach") ? 7 : 1 + ((i * 7919) % 997) / 997;
  });
  const graph = sub(
    7,
    node("Cast", ["mask"], "m", sub(5, text(1, "to"), int(3, FLOAT), int(20, 2))),
    node("Mul", ["m", "w"], "logits"),
    text(2, "fake"),
    sub(5, int(1, ACTIONS), int(2, FLOAT), text(8, "w"), sub(9, new Uint8Array(w.buffer))),
    value(11, "policy", FLOAT, 441),
    value(11, "mask", BOOL, ACTIONS),
    value(12, "logits", FLOAT, ACTIONS),
  );
  return Uint8Array.from([...int(1, 8), ...graph, ...sub(8, int(2, 18))]);
}

/** dir の下に 1 つ書く。length：学んだ対局の形。返すのはモデルの id。先に WASM を読んでおく（action_name） */
export function writeFakeModel(dir: string, length: "single" | "hanchan", update = 1, folder: string = length): string {
  const { engine } = JSON.parse(model_check("{}", length, "tenhou-sanma")) as { engine: { actions_sha256: string; rule_feature_keys_sha256: string; policy_dim: number; max_events: number } };
  const bytes = onnx();
  const experiment = `fake-${length}`;
  mkdirSync(join(dir, folder), { recursive: true });
  writeFileSync(join(dir, folder, "model.onnx"), bytes);
  writeFileSync(
    join(dir, folder, "manifest.json"),
    JSON.stringify({
      format: "mj-onnx-policy/1",
      experiment,
      update,
      rules: { preset: "tenhou-sanma", overrides: `[table]\nlength = '${length}'`, length },
      reward: { spec: "tenhou-sanma-7dan+" },
      observation: { policy_dim: engine.policy_dim, rule_feature_keys_sha256: engine.rule_feature_keys_sha256, max_events: engine.max_events },
      inputs: [
        { name: "policy", dtype: "float32", shape: ["batch", engine.policy_dim] },
        { name: "mask", dtype: "bool", shape: ["batch", ACTIONS] },
      ],
      outputs: [{ name: "logits" }],
      actions: { count: ACTIONS, names_sha256: engine.actions_sha256 },
      onnx: { sha256: createHash("sha256").update(bytes).digest("hex") },
      fixture: { rows_file: "rows.json" },
    }),
  );
  return `${experiment}@u${update}`;
}
