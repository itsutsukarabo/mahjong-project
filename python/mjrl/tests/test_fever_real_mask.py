"""本物のフィーバーのプリセット（fever-sanma。立直の後の和了の強制・抜きでの昇格・フィーバーの人の自動の暗槓と抜きの 3 つのキーが true）の
mj-py の判断ポイント（CURRICULUM_V2 §16 の 2 の 4、2026-12-22）：

- 立直している人の `mask` に、ツモ・ロン・抜き（北と、北以外の抜きドラ）が立たない（和了は自動、抜きもしない）
- フィーバーに入った人の判断の行がない（`fever_x` の自分の席の「フィーバーに入った」が 1 の行がない）
- フィーバー中はだれにも判断ポイントがない（FEVER_RULES_PLAN §2 の表の 33：ほかの席はツモ切りだけ）

行動は合法手からの決まった選び方（立直・抜きを選べるときは選ぶ。フィーバーに入る局を増やすため）
"""

from __future__ import annotations

import numpy as np
import pytest

mj_py = pytest.importorskip("mj_py")

from mjrl import model as M  # noqa: E402

pytestmark = pytest.mark.skipif(not hasattr(mj_py, "wide_action_names"), reason="mj_py without the wide action names (rebuild mj-py)")


def test_riichi_and_fever_seats_have_no_win_or_nuki_choices_on_the_real_preset():
    env = mj_py.VecEnv(rules="fever-sanma", num_tables=16, seed=7, threads=1, obs_x=3)
    names = M.action_names_for(M.NUM_ACTIONS_WIDE)
    kinds = np.array([n.split(":")[0] for n in names])
    win_or_nuki = np.isin(kinds, ["tsumo", "ron", "kita"])
    prefer = np.isin(kinds, ["reach", "kita"])
    layout = {n: (o, d) for n, o, d in env.policy_layout}
    riichi_at = layout["self"][0] + 2
    fever_at = M.fever_x_offset("seats") + 2  # 自分の席（相対 0）の「フィーバーに入った」
    seats_at = layout["seats"][0]
    rows = riichi_rows = opp_riichi_rows = 0
    b = env.observe()
    for step in range(1200):
        n = len(b["decision_id"])
        if n == 0:
            if env.is_done:
                break
            b = env.step(b["decision_id"], np.zeros(0, np.int64))
            continue
        mask = b["mask"]
        riichi = b["policy"][:, riichi_at] == 1.0
        assert not (mask[riichi] & win_or_nuki).any(), "a riichi seat may win or pull by choice"
        assert (b["fever_x"][:, fever_at] == 0.0).all(), "a decision for the fever seat"
        # だれかがフィーバー中（相手の席の「フィーバーに入った」）の判断がない
        opp = [M.fever_x_offset("seats") + r * 11 + 2 for r in (1, 2)]
        assert not (b["fever_x"][:, opp] == 1.0).any(), "a decision while someone is in fever"
        rows += n
        riichi_rows += int(riichi.sum())
        # 立直している相手のいる卓の判断（`seats` の相対の席 1・2 の「立直」）：立直は起きているのに、その人の判断の行がほとんど出ない
        opp_riichi_rows += int((b["policy"][:, [seats_at + r * 7 + 3 for r in (1, 2)]] == 1.0).any(1).sum())
        acts = np.zeros(n, np.int64)
        for r in range(n):
            legal = np.nonzero(mask[r])[0]
            pick = legal[prefer[legal]]
            acts[r] = pick[0] if len(pick) else legal[(step + r) % len(legal)]
        b = env.step(b["decision_id"], acts)
    # 立直している人の判断は暗槓を選べる時だけ（ツモ切りは判断にならない）なので、立直者のいる卓の判断の方がずっと多い
    print(f"rows {rows} riichi rows {riichi_rows} rows with a riichi opponent {opp_riichi_rows}")
    assert rows > 1000 and opp_riichi_rows > 100, (rows, riichi_rows, opp_riichi_rows)
