"""혼동어 증류(train/distill.py) 완료 조건."""
from pathlib import Path

import pytest

from train import distill

PAIRS = [{"a": "다르다", "b": "틀리다", "url": "https://x", "a_example": "", "b_example": ""},
         {"a": "부치다", "b": "붙이다", "url": "https://x", "a_example": "", "b_example": ""}]


@pytest.fixture(scope="module")
def swapper():
    return distill.Swapper(PAIRS)


def test_confusables_have_sources():
    """[task:et5-distill:T-01] 혼동어 목록은 짝마다 출처 URL 이 있고, 벤치를 보고 고르지 않았다는 기록이 있다."""
    rows = distill.load_confusables()
    assert len(rows) >= 30
    assert all(r["url"].startswith("http") and r["a"] and r["b"] for r in rows)
    note = (distill.HERE / "confusables.md").read_text(encoding="utf-8")
    assert "fixtures_v2" in note and "출처" in note


def test_testset_disjoint_from_training():
    """[task:et5-distill:T-02] 시험 세트(틀린 150·맞게 쓴 150·출처 예문 42)의 문장은 학습 묶음(해시 버킷)과 겹치지 않는다."""
    rows = distill.read_testset()
    kinds = {k: [r for r in rows if r["kind"] == k] for k in ("wrong", "right", "hand")}
    assert len(kinds["wrong"]) == 150 and len(kinds["right"]) == 150 and len(kinds["hand"]) == 42
    assert all(distill.is_test_sentence(r["tgt"]) for r in kinds["wrong"] + kinds["right"])
    assert all(r["src"] != r["tgt"] for r in kinds["wrong"] + kinds["hand"])
    assert all(r["src"] == r["tgt"] for r in kinds["right"])
    examples = {e for p in distill.load_confusables() for e in (p["a_example"], p["b_example"])}
    assert all(r["tgt"] in examples for r in kinds["hand"])


def test_keep_examples_skip_eval_sentences():
    """[task:et5-distill:T-02] 선생이 만든 그대로 두기 예문은 시험 버킷·벤치·보류 문장과 겹치면 학습에서 빠진다."""
    banned = {distill.norm("결재 올렸어요 확인 부탁드려요").replace(" ", "")}
    gen = ["1. 부장님께 결재 올렸어요\t2) 결재 올렸어요 확인 부탁드려요!\t- 오늘 결재 받아야 해요", "오늘 결재 받아야 해요"]
    got = distill.keep_candidates(gen, banned)
    assert "부장님께 결재 올렸어요" in got and got.count("오늘 결재 받아야 해요") <= 1
    assert not any("확인 부탁" in s for s in got)
    assert not any(distill.is_test_sentence(s) for s in got)


def test_swaps_conjugate_and_are_deterministic(swapper):
    """[task:et5-distill:T-03] 혼동어를 활용형까지 맞춰 바꾸고, 같은 시드면 같은 결과를 낸다."""
    assert ("너랑 나랑 생각이 틀려", 0) in swapper.swaps("너랑 나랑 생각이 달라")
    assert ("소포를 붙였어", 1) in swapper.swaps("소포를 부쳤어")
    assert swapper.swaps("오늘 점심 뭐 먹지") == []
    sents = ["생각이 달라", "답이 틀렸어", "소포를 부쳤어", "벽에 종이를 붙였어", "이건 다른 문제야"]
    assert distill.pick(swapper, sents, 4, seed=3) == distill.pick(swapper, sents, 4, seed=3)
    assert all(w != s for w, s, _ in distill.pick(swapper, sents, 4, seed=3))


def test_teacher_filter_keeps_only_restored_pairs():
    """[task:et5-distill:T-03] 선생님이 원문으로 되돌린 쌍만 학습 데이터에 남는다(문장부호·공백 차이는 같은 것으로 본다)."""
    pairs = [("생각이 틀려", "생각이 달라"), ("소포를 붙였어", "소포를 부쳤어"), ("답이 달라", "답이 틀려")]
    fake = {"생각이 틀려": "생각이 달라.", "소포를 붙였어": "소포를 붙였어", "답이 달라": "답이  틀려"}
    assert distill.teacher_filter(pairs, lambda xs: [fake[x] for x in xs]) == [pairs[0], pairs[2]]


def test_distilled_model_runs_in_spell_core():
    """[task:et5-distill:T-04] 새 모델은 models/et5-distill 에 있고 spell-core suggest 가 코드 수정 없이 읽는다."""
    from train import eval_distill
    d = eval_distill.DISTILL_DIR
    assert (d / "onnx" / "encoder_model_quantized.onnx").is_file() and (d / "onnx" / "decoder_model_quantized.onnx").is_file()
    assert any("됐" in f for _, f in eval_distill.suggest(d, ["어제 회의 됬다고 했잖아"])[0])


def test_confusion_set_improves():
    """[task:et5-distill:T-05] 혼동어 틀린 문장 정답대로 고침이 원본보다 20%p 이상 높고, 맞게 쓴 문장 오탐(띄어쓰기만 바꾼 지적 빼고)은 5% 이하."""
    from train import eval_distill, evaluate
    before, after = eval_distill.scores(evaluate.ORIG_DIR), eval_distill.scores(eval_distill.DISTILL_DIR)
    assert after["wrong"] >= before["wrong"] + 0.20, (before, after)
    assert after["right_fp_spell"] <= 0.05, after


def test_holdout_and_bench_hold():
    """[task:et5-distill:T-06] 보류 500 오탐(judge) < 18.8%, 벤치 오탐 0%·문맥 ≥68%·전체 ≥76%."""
    from train import eval_distill
    s = eval_distill.scores(eval_distill.DISTILL_DIR)
    assert s["holdout_fp"] < 0.188, s
    assert s["bench_fp"] == 0 and s["context"] >= 0.68 and s["total"] >= 0.76, s


def test_result_table_written():
    """[task:et5-distill:T-07] 결과표(원본/새 모델/Gemma 4 31B)와 출처 예문 42 결과가 RESULT_distill.md 에 있다."""
    from train import eval_distill
    text = eval_distill.RESULT.read_text(encoding="utf-8")
    assert all(k in text for k in ("원본 et5", "증류 et5-distill", "Gemma 4 31B", "출처 예문 42"))
