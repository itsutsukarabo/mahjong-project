// 牌ごとの状態（GAME_UI §9.19-5）：画面は意味だけを渡し、見せ方はここ（2D の卓を描く側）が決める。色だけに頼らない：
// 選べない＝暗くする、選んでいる＝8px 浮かせて輪郭、鳴かれる＝太い輪郭と小さな三角（弱い明滅）。選べる＝そのまま（固定レイアウトでは下の線を光らせる）。
// どれも牌の置き場所（まわりの牌の位置）を変えない。見た目の CSS は style.ts の [data-state]
export type TileState = "selectable" | "dimmed" | "selected" | "callable";
/** 牌のキー（@mj/table-model の placeKey）→ 状態 */
export type TileStates = Record<string, TileState>;

/** 描いてある牌の状態を付け直す（描き直さずに、選ぶモードの出入りや選び直しで使える）。{} で全部消す。付けた牌の数を返す */
export function applyStates(root: HTMLElement, states: TileStates): number {
  let count = 0;
  for (const e of root.querySelectorAll<HTMLElement>("[data-key]")) {
    const st = states[e.dataset.key!];
    const slot = e.closest<HTMLElement>(".slot");
    for (const x of slot ? [e, slot] : [e]) {
      if (st) x.dataset.state = st;
      else delete x.dataset.state;
    }
    if (st) count++;
  }
  return count;
}
