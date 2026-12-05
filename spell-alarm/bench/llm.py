"""llama-server 에 '맞춤법 오류가 있나' 를 묻고 '예' 확률을 읽는다."""

import math

YES_TOKENS = {"예", "네", "yes", "Yes"}


def yes_probability(response: dict) -> float:
    """첫 생성 토큰 후보 중 '예' 계열(앞 공백 무시)의 확률을 합한다.

    build 12359 는 post_sampling_probs 를 안 보내면 top_logprobs[].logprob(원 로짓 softmax)를 준다.
    post_sampling_probs 는 temperature 0 에서 확률이 0/1 로 뭉개져 쓰지 않는다.
    """
    candidates = response.get("completion_probabilities") or [{}]
    return sum(math.exp(c["logprob"]) for c in candidates[0].get("top_logprobs", []) if c["token"].strip() in YES_TOKENS)
