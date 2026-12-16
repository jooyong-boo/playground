"""ET5 파인튜닝(train/) 완료 조건. 모델이 필요한 테스트는 학습·내보내기를 마친 models/et5-ft 를 쓴다."""

import hashlib
import json
import subprocess
from pathlib import Path

import pytest

from tests.test_rewrite_filter import _judge
from train import aihub, data, evaluate, finetune, noise

ROOT = Path(__file__).parent.parent
CORE = ROOT / "core"
BIN = CORE / "target" / "release" / "spell-core"


def test_manifest_rejects_disallowed_license(tmp_path, monkeypatch):
    """[task:et5-finetune:T-01] 허용 목록 밖 라이선스 데이터는 내려받기 전에 거부하고, 실제 목록은 허용 라이선스뿐이다."""
    bad = tmp_path / "manifest.json"
    bad.write_text(json.dumps([{"name": "x", "url": "https://example.com/x.csv", "license": "CC-BY-NC-4.0",
                                "format": "csv", "fields": ["a"]}]), encoding="utf-8")
    monkeypatch.setattr(data, "fetch_rows", lambda entry: pytest.fail("거부할 데이터를 내려받음"))
    with pytest.raises(data.LicenseError):
        data.sentence_pool(bad)
    entries = data.load_manifest(data.MANIFEST)
    assert entries and all(e["license"].lower() in data.ALLOWED_LICENSES for e in entries)
    assert all(e["name"] and e["url"] for e in entries)
    assert finetune.BASE_MODEL == "j5ng/et5-typos-corrector"


def test_noise_pairs_are_deterministic():
    """[task:et5-finetune:T-02] 규칙 오타를 넣은 (틀린 문장, 원문) 쌍을 만들고, 같은 시드면 같은 결과다."""
    sentences = ["그건 해도 돼요", "내일 확인할게요", "며칠 걸려요", "어제 다 끝났어요", "그거 어떡해"]
    a = noise.make_pairs(sentences, seed=7)
    assert a == noise.make_pairs(sentences, seed=7)
    assert all(tgt in sentences for _, tgt in a)
    wrong = {tgt: src for src, tgt in a if src != tgt}
    assert wrong["그건 해도 돼요"] == "그건 해도 되요"
    assert wrong["내일 확인할게요"] == "내일 확인할께요"
    assert wrong["며칠 걸려요"] == "몇일 걸려요"
    assert wrong["그거 어떡해"] == "그거 어떻해"
    assert "어제 다 끝났어요" not in wrong  # 넣을 규칙이 없으면 원문 그대로 두기 예시만
    assert ("어제 다 끝났어요", "어제 다 끝났어요") in a


def _spell_core(et5_dir: Path, text: str) -> str:
    subprocess.run(["cargo", "build", "--release", "-q"], cwd=CORE, check=True)
    out = subprocess.run([str(BIN), "suggest", "--et5", str(et5_dir), "--kiwi", str(evaluate.KIWI_DIR)],
                         input=text + "\n", capture_output=True, text=True, timeout=120)
    assert out.returncode == 0, out.stderr
    return out.stdout


def test_exported_model_runs_in_spell_core():
    """[task:et5-finetune:T-03] 내보낸 INT8 ONNX 폴더를 spell-core suggest 가 코드 수정 없이 읽고 교정한다."""
    assert (evaluate.FT_DIR / "onnx" / "encoder_model_quantized.onnx").is_file()
    assert (evaluate.FT_DIR / "onnx" / "decoder_model_quantized.onnx").is_file()
    assert "됐" in _spell_core(evaluate.FT_DIR, "어제 회의 됬다고 했잖아")


def test_holdout_false_positives_drop():
    """[task:et5-finetune:T-04] 학습에 안 쓴 맞는 구어체 500문장에서 새 모델 오탐률이 원본보다 낮다."""
    holdout = data.read_holdout()
    assert len(holdout) == 500
    trained = {l.split("\t")[1] for l in (evaluate.FT_DIR / "train.tsv").read_text(encoding="utf-8").splitlines()}
    assert not set(holdout) & trained
    before = evaluate.false_positive_rate(evaluate.ORIG_DIR, holdout)
    after = evaluate.false_positive_rate(evaluate.FT_DIR, holdout)
    assert after < before, (before, after)


def test_bench_gate_holds():
    """[task:et5-finetune:T-05] 기존 100문장 벤치에서 문맥·전체 탐지율이 원본 이상이고 오탐 ≤2%."""
    before = evaluate.bench_scores(evaluate.ORIG_DIR)
    after = evaluate.bench_scores(evaluate.FT_DIR)
    assert after["context"] >= before["context"], (before, after)
    assert after["total"] >= before["total"], (before, after)
    assert after["false_positive"] <= 0.02, after


def _digest(folder: Path) -> dict[str, str]:
    return {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted((folder / "onnx").glob("*_quantized.onnx"))}


def test_original_model_kept_and_switchable():
    """[task:et5-finetune:T-06] 원래 models/et5 는 받은 그대로 남고, 새 모델은 et5-ft 에 따로 있으며 SPELL_ET5 로 고른다."""
    assert evaluate.FT_DIR != evaluate.ORIG_DIR and evaluate.FT_DIR.parent == evaluate.ORIG_DIR.parent
    original = Path(evaluate.hf_original_dir())
    assert _digest(evaluate.ORIG_DIR) and _digest(evaluate.ORIG_DIR) == {
        k: v for k, v in _digest(original).items() if k in _digest(evaluate.ORIG_DIR)}
    assert _digest(evaluate.FT_DIR) != _digest(evaluate.ORIG_DIR)
    out = subprocess.run(["cargo", "test", "-q", "et5_dir"], cwd=CORE, capture_output=True, text=True)
    assert out.returncode == 0 and "1 passed" in out.stdout, out.stdout + out.stderr


def test_holdout_beats_filter_baseline():
    """[task:et5-finetune:T-08] 보류 세트를 spell-core judge 로 잴 때 새 모델 오탐률이 원본+거름망(18.8%)보다 낮다."""
    holdout = data.read_holdout()
    rate = sum(_judge(holdout, evaluate.FT_DIR)) / len(holdout)
    assert rate < 0.188, rate


def test_bench_beats_filter_baseline():
    """[task:et5-finetune:T-09] spell-core judge 벤치: 새 모델 오탐 0%, 문맥 ≥68%, 전체 ≥76%."""
    wrong, ok, context = evaluate._fixtures()
    flagged = dict(zip(wrong + ok, _judge(wrong + ok, evaluate.FT_DIR)))
    assert not any(flagged[s] for s in ok)
    assert sum(flagged[s] for s in context) / len(context) >= 0.68
    assert sum(flagged[s] for s in wrong) / len(wrong) >= 0.76


def test_aihub_terms_kept():
    """[task:et5-finetune:T-10] AI Hub 데이터는 라이선스 aihub 목록으로 읽고, 모델 폴더엔 원문 없이 출처 표시만 있다."""
    entries = data.load_manifest(aihub.MANIFEST)
    assert entries and all(e["license"] == "aihub" for e in entries)
    used = {l.split("\t")[0] for l in (finetune.HF_OUT / "train_aihub.tsv").read_text(encoding="utf-8").splitlines()}
    assert used
    # 모델 폴더의 글 파일 줄·칸에 AI Hub 문장이 그대로 들어 있지 않다 (짧은 문장이 설명문 일부와 겹치는 건 원문 제공이 아니다)
    cells = {c for p in evaluate.FT_DIR.glob("*") if p.is_file() and p.suffix in {".tsv", ".txt", ".md"}
             for line in p.read_text(encoding="utf-8").splitlines() for c in line.split("\t")}
    assert not used & cells
    assert "한국지능정보사회진흥원" in (evaluate.FT_DIR / "NOTICE.txt").read_text(encoding="utf-8")
