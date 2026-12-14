// タイトルの隅の版（GAME_UI §9.23）：「画面 <コミット>・エンジン <コミット>」。どちらも 7 桁、作ったときに未コミットの変更があれば「+」
export function versionText(screen: string | null | undefined, engine: { sources_commit?: string | null; dirty?: boolean } | null | undefined): string {
  const e = engine?.sources_commit ? `${engine.sources_commit.slice(0, 7)}${engine.dirty ? "+" : ""}` : "—";
  return `画面 ${screen || "—"}・エンジン ${e}`;
}
