"""판정 전에 맞춤법과 무관한 부분(URL·이모지·코드·멘션)을 지운다."""

import re
import unicodedata

URL = re.compile(r"https?://\S+")
CODE = re.compile(r"`[^`]*`")
# Slack 멘션은 '@표시이름 영문이름' 처럼 들어온다 (spikes/AX_RESULT.md). 뒤에 붙은 영문 단어까지 지운다.
MENTION = re.compile(r"@\S+(?:\s+[A-Za-z][A-Za-z.'-]*)*")
EMOJI_JOINERS = {"‍", "️"}


def _is_emoji(ch: str) -> bool:
    return ch in EMOJI_JOINERS or unicodedata.category(ch) == "So"


def prefilter(text: str) -> str:
    text = text.replace("\xa0", " ")
    for pattern in (URL, CODE, MENTION):
        text = pattern.sub(" ", text)
    text = "".join(" " if _is_emoji(ch) else ch for ch in text)
    return " ".join(text.split())
