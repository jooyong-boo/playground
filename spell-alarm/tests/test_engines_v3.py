from bench.engines import et5_beam_check, kiwi_check

NOT_ERRORS = ["https://github.com 여기 들어가 봐", "고마워 🙏"]


def test_kiwi_check():
    """[task:spell-alarm-ai-eval2:T-01] Kiwi 는 메고(→매고)를 잡고, 결재·URL·이모지 문장은 오류가 아니다."""
    assert kiwi_check("넥타이를 메고 출근했어") is True
    assert kiwi_check("부장님께 결재 올렸어요") is False
    assert all(kiwi_check(t) is False for t in NOT_ERRORS)


def test_et5_beam_check():
    """[task:spell-alarm-ai-eval2:T-02] et5 빔5 는 됬다고 를 잡고, 거른 URL·이모지 문장은 오류가 아니다."""
    assert et5_beam_check("됬다고 했잖아") is True
    assert all(et5_beam_check(t) is False for t in NOT_ERRORS)
