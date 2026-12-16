"""맞춤법 판정 엔진 (1단계 벤치마크용, 버리는 코드)."""

import re
import subprocess
import unicodedata
from functools import cache
from glob import glob
from pathlib import Path

import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer

from bench.prefilter import prefilter
from train.rewrite import is_rewrite

DICT_PATH = Path.home() / ".cache/spell-alarm/dict/ko"
MODEL_GLOB = str(Path.home() / ".cache/huggingface/hub/models--hueyjeong--et5-typos-corrector-onnx-q8/snapshots/*")
ENCODER_GLOB = MODEL_GLOB + "/onnx/encoder_model_quantized.onnx"
ET5_PREFIX = "맞춤법을 고쳐주세요: "  # 원본 모델 카드의 입력 형식
ET5_MAX_NEW_TOKENS = 64
EOS_ID = 1  # generation_config.json
DECODER_START_ID = 0

HANGUL_WORD = re.compile(r"^[가-힣ㄱ-ㅎㅏ-ㅣ]+$")


def korean_words(text: str) -> list[str]:
    """앞뒤 문장부호를 떼고 한글로만 된 단어만 남긴다. 영어·URL·멘션·이모지는 빠진다."""
    words = (w.strip("\"'.,!?~…()[]{}<>“”‘’·:;") for w in text.split())
    return [w for w in words if HANGUL_WORD.match(w)]


class Hunspell:
    """`hunspell -a` 프로세스 하나를 열어 두고 줄 단위로 묻는다 (파이썬 바인딩은 빌드 실패)."""

    def __init__(self, dict_path: Path = DICT_PATH):
        self.proc = subprocess.Popen(
            ["hunspell", "-a", "-i", "utf-8", "-d", str(dict_path)],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            text=True,
            encoding="utf-8",
        )
        self.proc.stdout.readline()  # 버전 안내 줄

    def misspelled(self, words: list[str]) -> list[str]:
        if not words:
            return []
        self.proc.stdin.write("^" + " ".join(words) + "\n")  # ^ : 줄을 명령이 아닌 글로 읽게 한다
        self.proc.stdin.flush()
        bad = []
        while (line := self.proc.stdout.readline().rstrip("\n")) != "":
            if line[0] in "&#":
                bad.append(line.split()[1])
        return bad


@cache
def _hunspell() -> Hunspell:
    return Hunspell()


def hunspell_check(text: str) -> bool:
    return bool(_hunspell().misspelled(korean_words(text)))


class Et5:
    """et5 교정 모델. 인코더 1회 + 디코더 그리디 반복 (원본 카드는 빔 5, 속도 때문에 그리디)."""

    def __init__(self, root: str | None = None):
        root = root or glob(MODEL_GLOB)[0]
        self.tokenizer = Tokenizer.from_file(f"{root}/tokenizer.json")
        self.encoder = ort.InferenceSession(f"{root}/onnx/encoder_model_quantized.onnx")
        # ponytail: 과거 키·값 캐시 없는 디코더라 토큰마다 전체를 다시 계산. 느리면 decoder_with_past 로 바꾼다
        self.decoder = ort.InferenceSession(f"{root}/onnx/decoder_model_quantized.onnx")

    def correct(self, text: str, beams: int = 1) -> str:
        """beams=1 이면 그리디. 그 이상이면 빔 탐색(길이 정규화 점수 = 로그확률 합 / 길이)."""
        ids = np.array([self.tokenizer.encode(ET5_PREFIX + text).ids], dtype=np.int64)
        mask = np.ones_like(ids)
        hidden = self.encoder.run(None, {"input_ids": ids, "attention_mask": mask})[0]
        alive = [([DECODER_START_ID], 0.0)]
        done: list[tuple[list[int], float]] = []
        for _ in range(ET5_MAX_NEW_TOKENS):
            logits = self.decoder.run(
                ["logits"],
                {
                    "input_ids": np.array([seq for seq, _ in alive], dtype=np.int64),
                    "encoder_hidden_states": np.repeat(hidden, len(alive), axis=0),
                    "encoder_attention_mask": np.repeat(mask, len(alive), axis=0),
                },
            )[0][:, -1]
            logp = logits - np.log(np.exp(logits - logits.max(-1, keepdims=True)).sum(-1, keepdims=True)) - logits.max(-1, keepdims=True)
            candidates = []
            for (seq, score), row in zip(alive, logp):
                for tok in np.argsort(row)[-beams:]:
                    candidates.append((seq + [int(tok)], score + float(row[tok])))
            candidates.sort(key=lambda c: c[1], reverse=True)
            alive = []
            for seq, score in candidates:
                (done if seq[-1] == EOS_ID else alive).append((seq, score))
                if len(alive) == beams:
                    break
            if len(done) >= beams or not alive:
                break
        finished = done or alive
        best = max(finished, key=lambda c: c[1] / len(c[0]))[0]
        return self.tokenizer.decode([t for t in best[1:] if t != EOS_ID], skip_special_tokens=True)


@cache
def _et5() -> Et5:
    return Et5()


def normalize(text: str) -> str:
    """문장부호를 지우고 공백을 하나로 모은다. 띄어쓰기 차이는 오류로 남긴다."""
    no_punct = "".join(c for c in text if not unicodedata.category(c).startswith("P"))
    return " ".join(no_punct.split())


def et5_check(text: str, correct=None, drop_rewrites: bool = True) -> bool:
    """거른 글을 교정해 보고, 문장부호를 뺀 결과가 다르면 오류. 다른 말로 바꿔 쓴 교정은 버린다(spell-core 와 같다).
    b855d89 부터 기본으로 거름망을 거치므로 bench/run*.py 의 et5 행은 그 전 RESULT*.md 와 숫자가 다를 수 있다."""
    text = prefilter(text)
    if not text:
        return False
    fixed = (correct or _et5().correct)(text)
    return normalize(text) != normalize(fixed) and not (drop_rewrites and is_rewrite(text, fixed))


KIWI_TYPOS = "basic"  # 기본 오타 후보표만 쓴다 (시험 세트 맞춤 방지, .harness/tasks/spell-alarm-ai-eval2.md)


@cache
def _kiwi():
    from kiwipiepy import Kiwi

    return Kiwi()


def kiwi_check(text: str) -> bool:
    """오타 후보표·문맥 언어모델로 고친 형태소(typo_cost > 0)가 있으면 오류."""
    text = prefilter(text)
    if not text:
        return False
    return any(t.typo_cost > 0 for t in _kiwi().tokenize(text, typos=KIWI_TYPOS))


ET5_BEAMS = 5  # 원본 모델 카드의 num_beams


def et5_beam_check(text: str) -> bool:
    return et5_check(text, correct=lambda t: _et5().correct(t, beams=ET5_BEAMS))
