// つなぎに来た頁の出どころ（Origin）の確かめ（GAME_UI §10.2.15）。ブラウザは、頁が開いた WebSocket に必ず Origin を付け、頁からは変えられない。
// これで、よその頁を開いた友人のブラウザから、この対局のサーバーへ勝手につながせられない。
// ブラウザでない道具は Origin を好きに書けるので、守りの本体は合言葉・招待の符号・席の鍵のまま
const LOCAL = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** allowed：外に出すときの URL（https://名前）か、家の LAN の URL。null なら手元だけの形で、この PC の頁（番号は問わない）と、Origin のない道具を通す */
export function originOk(origin: string | undefined, allowed: string | null): boolean {
  if (allowed !== null) return origin === allowed;
  if (origin === undefined) return true;
  try {
    const u = new URL(origin);
    return u.protocol === "http:" && LOCAL.has(u.hostname);
  } catch {
    return false;
  }
}
