// 3D の卓（GAME_UI §10.3.7 の D1b）の前の確かめ：このブラウザ（手元は --disable-gpu、CI の ubuntu は引数なし）で WebGL が描けるか。
// 描けない所でも落とさず、結果を記録に残す（test.info().annotations と標準出力の「webgl: …」の 1 行）。描ける所では、
// 三角形を 1 つ描いて真ん中の色を読み、赤（255,0,0,255）であることを確かめる。画素を見る 3D のテストは、ここが描けない所では理由を書いて飛ばす（D1b の案 d）
import { expect, test } from "./guard";
import { onFailure } from "./game-actions";

test.use(onFailure);

test.beforeEach(({}, info) => {
  test.skip(info.project.name !== "pc", "PC の横画面で確かめる");
});

interface Probe {
  kind: "webgl2" | "webgl" | null;
  renderer: string | null;
  pixel: number[] | null;
  maxTexture: number | null;
}

test("3D: whether WebGL can draw in this browser (recorded; a triangle reads back red where it can)", async ({ page, browser }) => {
  await page.setContent("<body></body>");
  const r = await page.evaluate((): Probe => {
    const c = document.createElement("canvas");
    c.width = 64;
    c.height = 64;
    document.body.append(c);
    for (const kind of ["webgl2", "webgl"] as const) {
      const gl = c.getContext(kind, { preserveDrawingBuffer: true }) as WebGLRenderingContext | null;
      if (!gl) continue;
      const dbg = gl.getExtension("WEBGL_debug_renderer_info");
      const renderer = String(dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
      const sh = (t: number, src: string) => {
        const s = gl.createShader(t)!;
        gl.shaderSource(s, src);
        gl.compileShader(s);
        return s;
      };
      const p = gl.createProgram()!;
      gl.attachShader(p, sh(gl.VERTEX_SHADER, "attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}"));
      gl.attachShader(p, sh(gl.FRAGMENT_SHADER, "precision mediump float;void main(){gl_FragColor=vec4(1.,0.,0.,1.);}"));
      gl.linkProgram(p);
      gl.useProgram(p);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.clearColor(0, 0, 1, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      const px = new Uint8Array(4);
      gl.readPixels(32, 32, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      return { kind, renderer, pixel: [...px], maxTexture: Number(gl.getParameter(gl.MAX_TEXTURE_SIZE)) };
    }
    return { kind: null, renderer: null, pixel: null, maxTexture: null };
  });
  const line = `webgl: ${JSON.stringify({ ci: !!process.env.CI, browser: browser.version(), ...r })}`;
  console.log(line);
  test.info().annotations.push({ type: "webgl", description: line });
  if (r.kind !== null) {
    expect(r.pixel).toEqual([255, 0, 0, 255]);
    expect(r.maxTexture).toBeGreaterThanOrEqual(2048);
  }
});
