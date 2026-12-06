// Vite の ?url の読み込み（ファイルを写して、その URL を返す）。onnxruntime-web の WASM のファイルに使う
declare module "*?url" {
  const url: string;
  export default url;
}
