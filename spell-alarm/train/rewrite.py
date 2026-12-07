"""교정이 아니라 다른 말로 바꿔 쓴 것인지: 공백을 뺀 자모열에서 바뀐 구간 하나가 MAX_SPAN 자모보다 길면 바꿔 쓰기."""
import unicodedata
from difflib import SequenceMatcher

MAX_SPAN = 2  # 됬→됐·몇일→며칠·금새→금세 는 1~2 자모, 확인할께요→알게요·뷁→즌 은 그보다 길다


def _jamo(text: str) -> str:
    return unicodedata.normalize("NFD", "".join(text.split()))


def is_rewrite(before: str, after: str) -> bool:
    a, b = _jamo(before.rstrip(".?! ")), _jamo(after.rstrip(".?! "))
    return any(tag != "equal" and max(i2 - i1, j2 - j1) > MAX_SPAN
               for tag, i1, i2, j1, j2 in SequenceMatcher(None, a, b, autojunk=False).get_opcodes())
