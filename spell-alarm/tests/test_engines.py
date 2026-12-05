from bench.engines import et5_check, hunspell_check


def test_hunspell_known_typo():
    """[task:spell-alarm-phase1:T-06] 맞춤뻡이 틀렸습니다 는 오류, 오늘 회의는 세 시야 는 통과."""
    assert hunspell_check("맞춤뻡이 틀렸습니다") is True
    assert hunspell_check("오늘 회의는 세 시야") is False


def test_et5_typo_and_punct():
    """[task:spell-alarm-phase1:T-07] 됬다고 했잖아 는 오류, 문장부호만 다른 교정은 오류가 아니다."""
    assert et5_check("됬다고 했잖아") is True
    assert et5_check("밥 먹었어", correct=lambda t: "밥 먹었어.") is False
    assert et5_check("밥 먹었어?", correct=lambda t: "밥, 먹었어") is False
