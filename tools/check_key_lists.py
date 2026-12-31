"""ルールのキーの一覧の写し 3 か所がそろっているかを、組み立てなしで確かめる（DEV_SETUP §6.2.3 の H2、オーナー 2026-12-15）。

1. mj-core の `rules::ADDED_KEYS`（crates/mj-core/src/rules.rs。キーと、足す前の動作の値〔JSON〕）
2. 牌譜サンプルの生成の `ADDED_KEYS`（docs/spec/samples/make_sample_log.py。キーと値〔Python の値〕）
3. mj-features のテストの、rules_ext に足したキーの一覧（crates/mj-features/tests/f10_rules_v1.rs の
   `every_play_item_is_in_rules_or_rules_ext_but_not_both` の `want`。列挙・集合は値ごと・牌ごとに同じキーが並ぶ）

4. 版 3 の rules_x3 の列の固定の一覧 `RULES_EXT_COLUMNS`（crates/mj-features/src/obs/rules_x3.rs。学習の持ち物で、ここは比べるだけ。
   オーナー 2026-12-19。列の名前は キー・キー[i]・キー=値）

確かめること：1 と 2 のキーと値が同じ順で同じ。1 のうちカタログ（crates/mj-core/src/catalog.rs）で play のキーが 3 に全部あり、
3 のキーは全部 1 にある。3 と 4 で、キーごとの列の数が同じ（4 に足し忘れると、cargo test の
obs_rules_x3 の the_list_covers_the_catalog_and_nothing_else が落ちる。その前にここで知らせる）。値の中身（rules_ext の次元・既定の値）は cargo test が確かめる（ここは写しの書き忘れを早く見つけるだけ）。
tools/check.sh が最初の方で回す。使い方：python -I tools/check_key_lists.py
"""
import ast
import json
import re
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
# キーは前からあり、値だけ足したもの（ADDED_KEYS には入らない。rules_ext では値ごとの one-hot が増えた）
NEW_VALUES = {"tiles.manzu"}  # ones_sevens_fi_ba（段 F1-1a）


def rust_added_keys(src: str) -> list[tuple[str, object]]:
    m = re.search(r"pub const ADDED_KEYS: &\[\(&str, &str\)\] = &\[(.*?)\n\];", src, re.S)
    if not m:
        raise SystemExit("rules.rs: ADDED_KEYS が見つからない")
    out = []
    for k, plain, raw in re.findall(r'\(\s*"([^"]+)",\s*(?:"((?:[^"\\]|\\.)*)"|r#"(.*?)"#)\s*,?\s*\)', m.group(1), re.S):
        v = raw if raw else bytes(plain, "utf-8").decode("unicode_escape")
        out.append((k, json.loads(v)))
    return out


def python_added_keys(src: str) -> list[tuple[str, object]]:
    for node in ast.parse(src).body:
        if isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id == "ADDED_KEYS" for t in node.targets):
            return [tuple(x) for x in ast.literal_eval(node.value)]
    raise SystemExit("make_sample_log.py: ADDED_KEYS が見つからない")


def features_want(src: str) -> list[str]:
    m = re.search(r"fn every_play_item_is_in_rules_or_rules_ext_but_not_both\(\).*?let mut want: Vec<String> = \[(.*?)\]", src, re.S)
    if not m:
        raise SystemExit("f10_rules_v1.rs: want の一覧が見つからない")
    body = re.sub(r"//[^\n]*", "", m.group(1))
    return [k.split("=")[0] for k in re.findall(r'"([^"]+)"', body)]


def features_want_counts(src: str) -> Counter:
    """3 の want のキーごとの数（列挙・集合は値ごとに同じキーが並ぶので、rules_ext の列の数と同じ）"""
    return Counter(features_want(src))


def ext_columns(src: str) -> list[tuple[str, str]]:
    m = re.search(r"pub const RULES_EXT_COLUMNS: &\[\(&str, f32\)\] = &\[(.*?)\n\];", src, re.S)
    if not m:
        raise SystemExit("rules_x3.rs: RULES_EXT_COLUMNS が見つからない")
    body = re.sub(r"//[^\n]*", "", m.group(1))
    return re.findall(r'\(\s*"([^"]+)",\s*([0-9.]+)\s*,?\s*\)', body)


def column_key(name: str) -> str:
    return re.split(r"[=\[]", name, maxsplit=1)[0]


def compare_ext_columns(want: Counter, cols: list[tuple[str, str]]) -> list[str]:
    bad = []
    names = [n for n, _ in cols]
    for n, c in Counter(names).items():
        if c > 1:
            bad.append(f"RULES_EXT_COLUMNS の {n} が {c} 回ある（名前は重ならない）")
    have = Counter(column_key(n) for n in names)
    where = "RULES_EXT_COLUMNS（crates/mj-features/src/obs/rules_x3.rs）"
    for k in sorted(set(want) | set(have)):
        w, h = want[k], have[k]
        if w == h:
            continue
        if h == 0:
            form = f"名前「{k}」" if w == 1 else f"名前「{k}=値」を {w} 列（値・牌ごと）"
            bad.append(f"{where} の末尾に、{form} と割る数を足す（真偽・列挙は 1、点は 10、点でない整数は 10。学習の持ち物なので学習に頼む）")
        elif w > h:
            bad.append(f"{where} の末尾に、{k} の足りない {w - h} 列（名前「{k}=値」と割る数）を足す（f10 の want は {w} 列、一覧は {h} 列）")
        elif w == 0:
            bad.append(f"{where} の {k} の列（{h} 列）が、f10_rules_v1.rs の want にない（ADDED_KEYS のキーか確かめる）")
        else:
            bad.append(f"{k} の列の数が違う：f10_rules_v1.rs の want は {w}、{where} は {h}（want の書き足し忘れか、一覧の余分な列。始まりの 95 列は書き換えない）")
    return bad


def catalog_play(src: str) -> set[str]:
    out = set()
    for blk in re.findall(r"Item \{(.*?)\n    \}", src, re.S):
        k = re.search(r'key: "([^"]+)"', blk)
        if k and re.search(r"\bplay: true", blk):
            out.add(k.group(1))
    return out


def not_observed(src: str) -> set[str]:
    """mj-features の obs.rs の NOT_OBSERVED（観測に入れない play の項目。新しい形の卓では AI を外すだけ。学習の持ち物、
    Q-対戦-8 の答え 2）"""
    m = re.search(r"pub const NOT_OBSERVED: &\[&str\] = &\[(.*?)\];", src, re.S)
    return set(re.findall(r'"([^"]+)"', m.group(1))) if m else set()


def missing_want(play: set[str], want: set[str], added, unobserved: set[str]) -> list[str]:
    """カタログで play の ADDED_KEYS の項目のうち、f10 の want にないもの（NOT_OBSERVED の項目は want に足さないので求めない：
    足すと RULES_EXT_COLUMNS の列も要り、観測が変わる。学習の頼み、2026-12-31 21:13）"""
    return sorted(i for i in play if added(i) and i not in want and i not in unobserved)


def main() -> int:
    rs = rust_added_keys((ROOT / "crates/mj-core/src/rules.rs").read_text(encoding="utf-8"))
    py = python_added_keys((ROOT / "docs/spec/samples/make_sample_log.py").read_text(encoding="utf-8"))
    f10 = (ROOT / "crates/mj-features/tests/f10_rules_v1.rs").read_text(encoding="utf-8")
    want = set(features_want(f10))
    play = catalog_play((ROOT / "crates/mj-core/src/catalog.rs").read_text(encoding="utf-8"))
    bad = []
    if rs != py:
        rk, pk = [k for k, _ in rs], [k for k, _ in py]
        for k in rk:
            if k not in pk:
                bad.append(f"make_sample_log.py の ADDED_KEYS に {k} がない（rules.rs にはある）")
        for k in pk:
            if k not in rk:
                bad.append(f"rules.rs の ADDED_KEYS に {k} がない（make_sample_log.py にはある）")
        for (k1, v1), (k2, v2) in zip(rs, py):
            if k1 == k2 and v1 != v2:
                bad.append(f"{k1} の値が違う：rules.rs {v1!r}、make_sample_log.py {v2!r}")
        if not bad:
            bad.append("rules.rs と make_sample_log.py の ADDED_KEYS の並びが違う")
    keys = {k for k, _ in rs}

    def added(item: str) -> bool:
        # カタログの項目は ADDED_KEYS のキーそのものか、その下（tiles.red_sevens.m・yaku.han.chanta_closed）
        return item in keys or item.rsplit(".", 1)[0] in keys

    obs = ROOT / "crates/mj-features/src/obs.rs"
    unobserved = not_observed(obs.read_text(encoding="utf-8")) if obs.exists() else set()
    for k in sorted(i for i in want if i in unobserved):
        bad.append(f"f10_rules_v1.rs の want の {k} は obs.rs の NOT_OBSERVED（観測に入れない）にもある")
    for k in missing_want(play, want, added, unobserved):
        bad.append(f"f10_rules_v1.rs の want に {k} がない（ADDED_KEYS のキーで、カタログで play）")
    for k in sorted(i for i in want if not added(i) and i not in NEW_VALUES):
        bad.append(f"f10_rules_v1.rs の want の {k} が rules.rs の ADDED_KEYS にない")
    x3 = ROOT / "crates/mj-features/src/obs/rules_x3.rs"
    cols = ext_columns(x3.read_text(encoding="utf-8")) if x3.exists() else None
    if cols is not None:
        bad += compare_ext_columns(features_want_counts(f10), cols)
    if bad:
        print("キーの一覧の写しがそろっていない（DEV_SETUP §6.2.3）：")
        for b in bad:
            print("  - " + b)
        return 1
    x3msg = f", RULES_EXT_COLUMNS {len(cols)} columns" if cols is not None else ", RULES_EXT_COLUMNS not in this tree"
    print(f"key lists OK: ADDED_KEYS {len(rs)} keys (rules.rs = make_sample_log.py), rules_ext want {len(want)} keys{x3msg}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
