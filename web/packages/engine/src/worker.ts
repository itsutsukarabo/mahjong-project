// Worker の中で mj-wasm を読み込み、牌譜の再生を行う（メインスレッドを止めない。docs/03_FRONTEND.md）。
import init, { Replay, parse_annotations, predict_truth } from "../pkg/mj_wasm.js";
import type { Request, Response } from "./protocol";

let ready: Promise<unknown> | null = null;
let replay: Replay | null = null;
/** 読み込んだ牌譜の本文（予測の確認で、本当の値をエンジンで出し直すのに使う） */
let logText: string | null = null;

self.onmessage = async (ev: MessageEvent<Request>) => {
  const req = ev.data;
  const reply = (r: Response) => (self as unknown as Worker).postMessage(r);
  try {
    ready ??= init();
    await ready;
    switch (req.op) {
      case "load":
        replay?.free();
        replay = new Replay(req.text);
        logText = req.text;
        reply({ id: req.id, ok: true, json: replay.meta() });
        break;
      case "kyoku_states":
        if (!replay) throw new Error("no log loaded");
        reply({ id: req.id, ok: true, json: replay.kyoku_states(req.kyoku_idx) });
        break;
      case "drawn_uses":
        if (!replay) throw new Error("no log loaded");
        reply({ id: req.id, ok: true, json: replay.drawn_uses(req.kyoku_idx) });
        break;
      case "predict_truth":
        if (logText === null) throw new Error("no log loaded");
        reply({ id: req.id, ok: true, json: predict_truth(logText, JSON.stringify(req.keys)) });
        break;
      case "annotations":
        reply({ id: req.id, ok: true, json: parse_annotations(req.text) });
        break;
    }
  } catch (e) {
    reply({ id: req.id, ok: false, error: String(e) });
  }
};
