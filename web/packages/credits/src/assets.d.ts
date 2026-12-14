// Vite の ?url&no-inline（ファイルを dist/assets に写して URL を返す。小さくても埋め込まない）。使用許諾の全文に使う
declare module "*?url&no-inline" {
  const url: string;
  export default url;
}
