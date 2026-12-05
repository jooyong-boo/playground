import math

import pytest

from bench.llm import yes_probability


def test_yes_probability_sums_yes_tokens():
    """[task:spell-alarm-ai-eval:T-06] '예' 계열 토큰 확률을 합하고, 없으면 0 이다.

    llama-server build 12359 기본 응답: completion_probabilities[0].top_logprobs[].{token, logprob}
    """
    with_yes = {"completion_probabilities": [{"top_logprobs": [
        {"id": 150199, "token": "예", "logprob": math.log(0.6)},
        {"id": 92312, "token": " 예", "logprob": math.log(0.1)},
        {"id": 1, "token": "아니요", "logprob": math.log(0.3)},
    ]}]}
    without_yes = {"completion_probabilities": [{"top_logprobs": [
        {"id": 1, "token": "아니요", "logprob": math.log(0.9)},
        {"id": 2, "token": "아니", "logprob": math.log(0.1)},
    ]}]}
    assert yes_probability(with_yes) == pytest.approx(0.7)
    assert yes_probability(without_yes) == 0.0
