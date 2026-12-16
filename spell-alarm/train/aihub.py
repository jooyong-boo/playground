"""AI Hub 교정 데이터(aihub_manifest.json)에서 학습 쌍을 뽑는다. 내려받은 zip 을 풀지 않고 읽는다.
본 AI데이터는 한국지능정보사회진흥원의 사업 결과로 구축되었다. 원문은 이 맥 밖으로 내보내지 않는다."""
import json
import random
import re
import zipfile
from pathlib import Path

from train import data
from train.rewrite import is_rewrite

MANIFEST = Path(__file__).parent / "aihub_manifest.json"
DIR = data.CACHE.parent / "aihub" / "x"
PUNCT = re.compile(r"[^\w\s]")
LATIN = re.compile(r"[A-Za-z]+")


def _norm(s: str) -> str:
    return " ".join(PUNCT.sub("", s).split())


def usable_fix(err: str, cor: str) -> bool:
    """교정 쌍으로 쓸지: 바꿔 쓰기·영문 바뀜·띄어쓰기만 고침·같음은 뺀다."""
    if not (data.MIN_LEN <= len(cor) <= data.MAX_LEN and data.HANGUL.search(cor)):
        return False
    a, b = _norm(err), _norm(cor)
    return (a != b and a.replace(" ", "") != b.replace(" ", "")
            and LATIN.findall(err) == LATIN.findall(cor) and not is_rewrite(err, cor))


def _rows(entry: dict):
    for z in sorted(DIR.glob(entry["path"])):
        zf = zipfile.ZipFile(z, metadata_encoding="cp949")  # zip 안 파일 이름이 CP949
        for name in zf.namelist():
            d = json.loads(zf.read(name).decode("utf-8-sig"))
            if entry["format"] == "gec":  # 71560: 파일 하나에 data 목록
                yield from ((r["annotation"]["err_sentence"], r["annotation"]["cor_sentence"]) for r in d["data"])
            else:  # 71477: 파일 하나에 문장 하나
                yield d["ko"], d["corrected"]


def fix_pairs(limit: int, exclude: set[str]) -> list[tuple[str, str]]:
    """목록의 각 묶음에서 고르게 limit 개까지 (틀린 문장, 고친 문장). 끝 문장부호는 뗀다(학습 때 TARGET_END 를 붙인다)."""
    entries = data.load_manifest(MANIFEST)
    per = limit // len(entries)
    out = []
    for e in entries:
        rows = [(a.strip(), b.strip().rstrip(".")) for a, b in _rows(e) if usable_fix(a.strip(), b.strip())]
        rows = [(a, b) for a, b in dict.fromkeys(rows) if a not in exclude and b not in exclude]
        random.Random(data.SEED).shuffle(rows)
        out += rows[:per]
    return out
