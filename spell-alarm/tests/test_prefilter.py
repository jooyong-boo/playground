from bench.engines import et5_check
from bench.prefilter import prefilter


def test_prefilter_removes_non_spelling_parts():
    """[task:spell-alarm-ai-eval:T-04] URL·이모지·코드·멘션(+뒤 영문)을 지우고 \\xa0 를 공백으로 바꾼다."""
    assert prefilter("https://github.com 여기 들어가 봐") == "여기 들어가 봐"
    assert prefilter("고마워 🙏") == "고마워"
    assert prefilter("`npm install` 다시 해 봐") == "다시 해 봐"
    assert prefilter("@홍길동 Gildong 이거 봐 주세요") == "이거 봐 주세요"
    assert prefilter("@boo 확인 부탁해") == "확인 부탁해"
    assert prefilter("사파리\xa0입력창") == "사파리 입력창"


def test_et5_uses_prefilter():
    """[task:spell-alarm-ai-eval:T-05] et5 는 거른 글로 판정해 URL·이모지 문장을 오류로 보지 않는다."""
    assert et5_check("https://github.com 여기 들어가 봐") is False
    assert et5_check("고마워 🙏") is False
