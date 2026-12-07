from train.rewrite import is_rewrite

REWRITES = [("확인할께요", "알게요"), ("뷁이네", "즌이네"), ("않고쳐줘요", "안 하고 쳐줘요")]
FIXES = [("됬다고", "됐다고"), ("몇일 걸려", "며칠 걸려"), ("할꺼야", "할 거야"), ("금새", "금세"),
         ("결재했어", "결제했어"), ("가방을 매고", "가방을 메고"), ("할수있다", "할 수 있다"), ("있나요", "있나요?.")]


def test_rewrite_detector():
    assert all(is_rewrite(a, b) for a, b in REWRITES)
    assert not any(is_rewrite(a, b) for a, b in FIXES)
