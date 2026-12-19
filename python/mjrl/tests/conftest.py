"""テストでは GPU を使わない（D-138：GPU のメモリは学習・評価・配信も含めた全体で 13 GB 以下。オーナー 2026-12-17）。

push の検査は pytest を 3 本並べて回すので、GPU を使うと 1 回の検査で約 0.9 GB、2 つ重なると約 1.8 GB を学習と取り合う。
CI にも GPU はないので、これで手元の検査と CI が同じ条件になる。torch が GPU を数える前に隠す（テストが起動する子のプロセスにも効く）。
このファイルは pytest がこのフォルダを集めるときだけ読む。学習・測り・配信の生成には効かない。

GPU でしか確かめられないテスト（test_mjrl.py の test_resume_on_gpu）は、学習を起動する前に手で回す：
  MJ_TEST_GPU=1 pytest python/mjrl/tests/test_mjrl.py -k on_gpu
"""

import os

import pytest

if os.environ.get("MJ_TEST_GPU") != "1":
    os.environ["CUDA_VISIBLE_DEVICES"] = "-1"


@pytest.fixture(autouse=True)
def _keep_torch_threads():
    """テストの中で torch.set_num_threads を変える道具（predict_audit.audit_play・predict_monitor など）を呼んでも、後のテストの
    スレッドの数を変えない（2026-12-20：test_predict_v2 の audit_play の後だけ、D-147 の固定の値のテストが 1 スレッドの計算で落ちていた）"""
    import torch

    n = torch.get_num_threads()
    yield
    if torch.get_num_threads() != n:
        torch.set_num_threads(n)
