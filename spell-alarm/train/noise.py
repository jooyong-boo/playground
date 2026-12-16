"""맞는 문장에 규칙 오타를 넣어 (틀린 문장, 원문) 쌍을 만든다. 문장마다 원문 그대로 두기 쌍도 넣는다."""
import random
import re

HANGUL_BASE, JONG_COUNT, RIEUL = 0xAC00, 28, 8


def _has_rieul(ch: str) -> bool:
    code = ord(ch) - HANGUL_BASE
    return 0 <= code < 11172 and code % JONG_COUNT == RIEUL


def _ge_to_kke(m: re.Match) -> str:
    return m.group(1) + "께" if _has_rieul(m.group(1)) else m.group(0)


# (바른 표기 패턴, 틀린 표기) — 구어체에서 자주 틀리는 것
RULES: list[tuple[re.Pattern, object]] = [(re.compile(p), r) for p, r in [
    ("돼", "되"), ("됐", "됬"), ("며칠", "몇일"), ("어떡", "어떻"), ("웬", "왠"), ("거예요", "거에요"),
    (r"안 (?=[가-힣])", "않 "), (r"(?<=지 )않", "안"), (r"되(?=[는고지면서])", "돼"), ("금세", "금새"),
    ("어이없", "어의없"), ("설거지", "설겆이"), ("역할", "역활"), ("오랜만", "오랫만"), ("희한", "희안"),
    ("굳이", "구지"), ("일부러", "일부로"), ("로서", "로써"),
]] + [(re.compile(r"([가-힣])게(?=요|$| )"), _ge_to_kke)]


def corruptions(sentence: str) -> list[str]:
    out = []
    for pat, repl in RULES:
        wrong = pat.sub(repl, sentence, count=1)
        if wrong != sentence:
            out.append(wrong)
    return out


def make_pairs(sentences: list[str], seed: int) -> list[tuple[str, str]]:
    rng = random.Random(seed)
    pairs = []
    for s in sentences:
        pairs.append((s, s))
        if options := corruptions(s):
            pairs.append((rng.choice(options), s))
    return pairs
