// 配る画面に入るプログラムの使用許諾（docs/spec/ASSETS.md「プログラム」。オーナー 2026-12-15）。
// 全文は licenses/ に写してある（scripts/licenses.mjs が作る。字体の files/OFL-NotoSansJP.txt と同じ形）。
// licenseUrl は Vite が dist/assets に写したファイルの URL（ネットにつながらない Electron のアプリでも開ける）。
// （?url&no-inline：小さいファイルも data: の URL にせず、ファイルとして写す。data: の URL はリンクから開けない）
// tests/software.test.ts が、版（package.json・Cargo.lock）と、画面に束ねられるパッケージ（依存のたどり）と突き合わせる

import licCopyrightRustLibrary from "../licenses/COPYRIGHT-rust-library.html?url&no-inline";
import licLicenseAutomationEvents from "../licenses/LICENSE-automation-events.txt?url&no-inline";
import licLicenseElectron from "../licenses/LICENSE-electron.txt?url&no-inline";
import licLicenseOnnxruntime from "../licenses/LICENSE-onnxruntime.txt?url&no-inline";
import licLicenseStandardizedAudioContext from "../licenses/LICENSE-standardized-audio-context.txt?url&no-inline";
import licLicenseThree from "../licenses/LICENSE-three.txt?url&no-inline";
import licLicenseTone from "../licenses/LICENSE-tone.txt?url&no-inline";
import licLicenseTslib from "../licenses/LICENSE-tslib.txt?url&no-inline";
import licLicensesRustCrates from "../licenses/LICENSES-rust-crates.txt?url&no-inline";
import licThirdpartynoticesOnnxruntime from "../licenses/ThirdPartyNotices-onnxruntime.txt?url&no-inline";

/** どの画面に入るか */
export type Where = "stream" | "replay" | "game" | "desktop";

export interface Software {
  id: string;
  name: string;
  version: string;
  author: string;
  license: string;
  /** 配布元 */
  url: string;
  /** 何に使っているか */
  use: string;
  where: Where[];
  /** 使用許諾の全文（licenses/ のファイル） */
  files: { label: string; url: string }[];
}

export const SOFTWARE: Software[] = [
  {
    id: "tone",
    name: "Tone.js",
    version: "15.1.22",
    author: "Yotam Mann",
    license: "MIT",
    url: "https://github.com/Tonejs/Tone.js",
    use: "BGM・効果音を鳴らす",
    where: ["stream", "replay", "game", "desktop"],
    files: [{ label: "LICENSE", url: licLicenseTone }],
  },
  {
    id: "standardized-audio-context",
    name: "standardized-audio-context",
    version: "25.3.77",
    author: "Christoph Guttandin",
    license: "MIT",
    url: "https://github.com/chrisguttandin/standardized-audio-context",
    use: "BGM・効果音を鳴らす（Tone.js の中で使う）",
    where: ["stream", "replay", "game", "desktop"],
    files: [{ label: "LICENSE", url: licLicenseStandardizedAudioContext }],
  },
  {
    id: "automation-events",
    name: "automation-events",
    version: "7.1.19",
    author: "Christoph Guttandin",
    license: "MIT",
    url: "https://github.com/chrisguttandin/automation-events",
    use: "BGM・効果音を鳴らす（Tone.js の中で使う）",
    where: ["stream", "replay", "game", "desktop"],
    files: [{ label: "LICENSE", url: licLicenseAutomationEvents }],
  },
  {
    id: "tslib",
    name: "tslib",
    version: "2.9.1",
    author: "Microsoft Corporation",
    license: "0BSD",
    url: "https://github.com/microsoft/tslib",
    use: "BGM・効果音を鳴らす（Tone.js の中で使う）",
    where: ["stream", "replay", "game", "desktop"],
    files: [{ label: "LICENSE", url: licLicenseTslib }],
  },
  {
    id: "onnxruntime-web",
    name: "ONNX Runtime Web（onnxruntime-web）",
    version: "1.31.1",
    author: "Microsoft Corporation",
    license: "MIT（中に入っているほかのプログラムは ThirdPartyNotices のとおり）",
    url: "https://github.com/microsoft/onnxruntime",
    use: "対戦の相手の AI（学習したモデル）の推論",
    where: ["replay", "game", "desktop"],
    files: [
      { label: "LICENSE", url: licLicenseOnnxruntime },
      { label: "ThirdPartyNotices", url: licThirdpartynoticesOnnxruntime },
    ],
  },
  {
    id: "three",
    name: "three.js",
    version: "0.187.0",
    author: "three.js authors",
    license: "MIT",
    url: "https://github.com/mrdoob/three.js",
    use: "対戦の 3D の卓を描く",
    where: ["game", "desktop"],
    files: [{ label: "LICENSE", url: licLicenseThree }],
  },
  {
    id: "rust-crates",
    name: "Rust のライブラリ（mj-wasm に入る crate 33 個：serde・serde_json・toml・sha2・wasm-bindgen など）",
    version: "Cargo.lock のとおり",
    author: "各 crate の作者",
    license: "MIT・Apache-2.0・Zlib・Unlicense・BSD-2-Clause・Unicode-3.0（crate ごとに LICENSES-rust-crates.txt）",
    url: "https://crates.io/",
    use: "ルールのエンジン（WASM）",
    where: ["stream", "replay", "game", "desktop"],
    files: [{ label: "使用許諾の全文（crate ごと）", url: licLicensesRustCrates }],
  },
  {
    id: "rust-std",
    name: "Rust の標準ライブラリ",
    version: "1.100.0",
    author: "The Rust Project Developers",
    license: "MIT OR Apache-2.0（一部は COPYRIGHT のとおり）",
    url: "https://www.rust-lang.org/",
    use: "ルールのエンジン（WASM）",
    where: ["stream", "replay", "game", "desktop"],
    files: [{ label: "COPYRIGHT", url: licCopyrightRustLibrary }],
  },
  {
    id: "electron",
    name: "Electron（Chromium・Node.js を含む）",
    version: "45.7.0",
    author: "Electron contributors・GitHub Inc.",
    license: "MIT（Chromium などは LICENSES.chromium.html のとおり）",
    url: "https://github.com/electron/electron",
    use: "PC のアプリの窓",
    where: ["desktop"],
    files: [{ label: "LICENSE", url: licLicenseElectron }],
  },
];

/** その画面に入るものだけ */
export const softwareFor = (w: Where): Software[] => SOFTWARE.filter((s) => s.where.includes(w));

/** 1 行の表記（「Tone.js 15.1.22（Yotam Mann、MIT）」） */
export const softwareText = (s: Software): string => `${s.name} ${s.version}（${s.author}、${s.license}）`;

/** Chromium の使用許諾の全文は、包んだアプリの実行ファイルの横に Electron が置く（scripts/pack.mjs が Electron の一式を写す） */
export const CHROMIUM_LICENSES_FILE = "LICENSES.chromium.html";
