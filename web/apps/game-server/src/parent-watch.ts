// 親がいなくなったら止まる（2026-12-27、オーナーの頼み）：テストが起動したサーバーは、テストが途中で強く止められても残らないように。
// lan.mjs の start は親から離して起動する（オーナーが起動したサーバーは、オーナーが止めるまで動く）ので、テストのプロセスが
// 後始末の前に止められると、サーバーだけが残っていた（GAME_UI §10.2.16 の「テストのサーバーを残さない」）。
// 環境変数 MJ_GS_PARENT_PID を渡した時だけ見る（テストだけが渡す。本物の LAN の試しでは渡さない）

/** そのプロセスがいるか（いても止める権限がない時は EPERM：いる） */
export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** pid を everyMs ごとに見て、いなくなったら 1 回だけ gone を呼ぶ。止める関数を返す。pid が数でなければ何もしない */
export function watchParent(pid: number, gone: () => void, everyMs = 1000): () => void {
  if (!Number.isInteger(pid) || pid <= 0) return () => {};
  const t = setInterval(() => {
    if (alive(pid)) return;
    clearInterval(t);
    gone();
  }, everyMs);
  t.unref();
  return () => clearInterval(t);
}
