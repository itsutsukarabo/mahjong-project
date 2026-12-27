// 一覧の画像（catalog.mjs）と見分けやすさの確かめ（check.mjs）で、ブラウザの中で牌を描く部品。import を持たない（data: の URL で読み込む）。
// 描き方は画面と同じ形の写し：src/atlas.ts の drawFluffyFace（座標 60 × 80、面 (1,1)〜(59,74)、模様は面の内側 6%・5%）、
// 側面とふちの色は src/tile-art.ts の TILE_STYLE の side・edge。画面のほうを変えたら、ここも合わせる。
export const SIDE = "#c9c1ad";
export const EDGE = "#8f8774";
/** 配信の画面で一番小さく出る大きさ（1280×720 で測った：河 28×38・他家の手牌 23×31〔横向きを立てたもの〕・判断カードの牌 13×17）。画面と同じく一枚絵の 32 の段から縮める */
export const SMALL = [[28, 38], [23, 31], [13, 17]];
export const LEVEL = 32;

/** SVG の中身を画像にする */
export async function svgImage(text) {
  const i = new Image();
  i.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}`;
  await i.decode();
  return i;
}

/** 牌を 1 枚描く（表の地 front の上に模様 sym） */
export function drawFace(ctx, front, sym, x, y, w, h) {
  const sx = w / 60;
  const sy = h / 80;
  const r = 7 * sx;
  ctx.fillStyle = SIDE;
  ctx.beginPath();
  ctx.roundRect(x + sx, y + sy, 58 * sx, 78 * sy, r);
  ctx.fill();
  const fx = x + sx;
  const fy = y + sy;
  const fw = 58 * sx;
  const fh = 73 * sy;
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(fx, fy, fw, fh, r);
  ctx.clip();
  ctx.drawImage(front, fx, fy, fw, fh);
  const ix = fw * 0.06;
  const iy = fh * 0.05;
  if (sym) ctx.drawImage(sym, fx + ix, fy + iy, fw - 2 * ix, fh - 2 * iy);
  ctx.restore();
  ctx.strokeStyle = EDGE;
  ctx.lineWidth = Math.max(1, 1.2 * sx);
  ctx.beginPath();
  ctx.roundRect(fx, fy, fw, fh, r);
  ctx.stroke();
}

/** 牌を w × h の canvas に描く。level を渡すと、画面と同じく幅 level の一枚絵に描いてから縮める */
export function tileCanvas(front, sym, w, h, level = 0) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  if (!level) {
    drawFace(c.getContext("2d"), front, sym, 0, 0, w, h);
    return c;
  }
  const a = document.createElement("canvas");
  a.width = level;
  a.height = Math.round((level * 80) / 60);
  drawFace(a.getContext("2d"), front, sym, 0, 0, a.width, a.height);
  const g = c.getContext("2d");
  g.imageSmoothingQuality = "high";
  g.drawImage(a, 0, 0, w, h);
  return c;
}
