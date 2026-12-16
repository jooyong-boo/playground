"""혼동어 증류: 맞는 문장의 혼동어를 짝으로 바꿔 (틀린 문장, 원문) 쌍을 만들고, 선생님(로컬 Gemma)이 원문으로 되돌린 쌍만 남긴다.

목록(confusables.tsv)은 국립국어원 등 외부 출처에서 모았다. 시험 세트(distill_test.tsv)는 학습에 쓰지 않는 문장 묶음에서만 만든다.
실행: uv run python -m train.distill testset   → distill_test.tsv 를 만든다(이미 있으면 그대로 둔다)
"""
import csv
import random
import re
import sys
import zlib
from pathlib import Path

HERE = Path(__file__).parent
CONFUSABLES = HERE / "confusables.tsv"
TESTSET = HERE / "distill_test.tsv"
TEST_BUCKET = 10  # 문장 해시 % 10 == 0 이면 시험용. 학습에는 절대 쓰지 않는다
N_WRONG, N_RIGHT, N_HAND = 150, 150, 42  # 출처 예문은 84개 중 Gemma 검수 통과분 42
SEED = 42
PARTICLES = {"로서", "로써", "으로서", "으로써"}


def is_test_sentence(s: str) -> bool:
    return zlib.crc32(s.encode("utf-8")) % TEST_BUCKET == 0


def load_confusables(path: Path = CONFUSABLES) -> list[dict]:
    with path.open(encoding="utf-8") as f:
        rows = list(csv.DictReader(f, delimiter="\t"))
    for r in rows:
        if not (r.get("a") and r.get("b") and str(r.get("url", "")).startswith("http")):
            raise ValueError(f"출처·짝이 빠진 줄: {r}")
    return rows


def _kiwi():
    from kiwipiepy import Kiwi
    return Kiwi()


class Swapper:
    """혼동어 짝을 형태소 단위로 바꾼다(활용형은 Kiwi 가 다시 맞춘다: 달라→틀려, 다른→틀린)."""

    def __init__(self, pairs: list[dict], kiwi=None):
        self.kiwi = kiwi or _kiwi()
        self.seqs = []  # (짝 번호, 바꿀 형태소들, 넣을 형태소들)
        for i, p in enumerate(pairs):
            if "(" in p["a"] + p["b"]:
                continue  # 괄호 꼴(-(으)러, 그럼으로(써))은 바꿔 넣으면 글이 깨진다
            words = [(p["a"], p["b"])]
            if p["a"] in PARTICLES and not p["a"].startswith("으"):
                words.append(("으" + p["a"], "으" + p["b"]))  # 받침 뒤 꼴(으로서)도
            for wa, wb in words:
                a, b = self._seq(wa), self._seq(wb)
                if a and b and a != b:
                    self.seqs += [(i, a, b), (i, b, a)]

    def _seq(self, word: str) -> tuple:
        """기본형 → 형태소들. 조사(로서)·어미(-든지)는 혼자 두면 잘못 갈라져 앞말을 붙여 분석한 뒤 뗀다."""
        word = word.strip()
        lead = "하" if word.startswith("-") else ("학생" if word in PARTICLES else "")
        toks = [(t.form, t.tag) for t in self.kiwi.tokenize(lead + word.lstrip("-"))]
        if lead:
            toks = toks[1:]
        if word.endswith("다") and toks and toks[-1][0] == "다" and toks[-1][1].startswith("E"):
            toks = toks[:-1]  # 기본형 어미는 뺀다
        return tuple(toks)

    def swaps(self, sentence: str) -> list[tuple[str, int]]:
        """(틀리게 바꾼 문장, 짝 번호) 목록. 바꾼 어절만 다시 합치고 나머지 글은 그대로 둔다."""
        toks = self.kiwi.tokenize(sentence)
        out = []
        for idx, src, dst in self.seqs:
            n = len(src)
            for k in range(len(toks) - n + 1):
                window = toks[k:k + n]
                if any(t.form != f or t.tag[0] != g[0] for t, (f, g) in zip(window, src)):
                    continue
                start, end = window[0].start, window[-1].start + window[-1].len
                lo = sentence.rfind(" ", 0, start) + 1
                hi = sentence.find(" ", end)
                hi = len(sentence) if hi < 0 else hi
                ids = [j for j, t in enumerate(toks) if t.start >= lo and t.start < hi]  # 바꾸는 어절의 형태소들
                new = ([(toks[j].form, toks[j].tag) for j in ids if j < k] + list(dst)
                       + [(toks[j].form, toks[j].tag) for j in ids if j >= k + n])  # 줄어든 활용(쳤=치+었)도 위치 대신 순서로
                wrong = sentence[:lo] + self.kiwi.join(new) + sentence[hi:]
                if wrong != sentence:
                    out.append((wrong, idx))
        return out


def pick(swapper: Swapper, sentences: list[str], n: int, seed: int = SEED) -> list[tuple[str, str, int]]:
    """짝마다 고르게 n 개의 (틀린 문장, 원문, 짝 번호). 같은 시드면 같은 결과."""
    rng = random.Random(seed)
    by_pair: dict[int, list[tuple[str, str]]] = {}
    for s in sentences:
        for wrong, idx in swapper.swaps(s):
            by_pair.setdefault(idx, []).append((wrong, s))
    for v in by_pair.values():
        rng.shuffle(v)
    out, used = [], set()
    while len(out) < n and any(by_pair.values()):
        for idx in sorted(by_pair):
            while by_pair[idx]:
                wrong, s = by_pair[idx].pop()
                if s not in used:
                    used.add(s)
                    out.append((wrong, s, idx))
                    break
            if len(out) >= n:
                break
    return out


def norm(s: str) -> str:
    return re.sub(r"[\s.,?!~…]+", " ", s).strip()


def teacher_filter(pairs: list[tuple[str, str]], correct) -> list[tuple[str, str]]:
    """선생님(correct: 문장들 → 교정문들)이 틀린 문장을 원문으로 되돌린 쌍만 남긴다."""
    fixed = correct([w for w, _ in pairs])
    return [(w, r) for (w, r), f in zip(pairs, fixed) if norm(f) == norm(r)]


def mlx_correct(sentences: list[str], model_dir: Path | None = None, work: Path | None = None, mode: str = "") -> list[str]:
    """로컬 MLX LLM 교정(train/gemma_correct.py). work 의 출력 파일에 이어 쓴다."""
    import os
    import subprocess
    import tempfile
    work = work or Path(tempfile.mkdtemp())
    src, dst = work / "in.txt", work / "out.txt"
    src.write_text("".join(s.replace("\n", " ") + "\n" for s in sentences), encoding="utf-8")
    env = {**os.environ, **({"TEACHER_MODEL": str(model_dir)} if model_dir else {})}
    subprocess.run(["uv", "run", "--no-project", "--with", "mlx-lm", "python", str(HERE / "gemma_correct.py"), str(src), str(dst), mode],
                   check=True, env=env)
    return dst.read_text(encoding="utf-8").splitlines()


def build_testset(pool: list[str], confusables: list[dict], swapper: Swapper, correct=None) -> list[dict]:
    """correct(문장들 → 교정문들)가 있으면 검수한다: 틀린 문장은 원문으로 되돌린 것만, 맞게 쓴 문장은 고치지 않은 것만 남긴다."""
    check = correct or (lambda xs: None)
    test = [s for s in pool if is_test_sentence(s)]
    wrong = pick(swapper, test, N_WRONG * 3)
    used = {s for _, s, _ in wrong}
    right_cands = [s for s in test if s not in used and swapper.swaps(s)]
    random.Random(SEED).shuffle(right_cands)
    right_cands = right_cands[:N_RIGHT * 3]
    examples = [e for p in confusables for e in (p["a_example"], p["b_example"]) if e]
    hand = pick(swapper, examples, N_HAND * 3, seed=SEED + 1)
    out = check([w for w, _, _ in wrong] + right_cands + [w for w, _, _ in hand])
    if out is not None:
        ow, orr, oh = out[:len(wrong)], out[len(wrong):len(wrong) + len(right_cands)], out[len(wrong) + len(right_cands):]
        wrong = [x for x, f in zip(wrong, ow) if norm(f) == norm(x[1])]
        right_cands = [x for x, f in zip(right_cands, orr) if norm(f) == norm(x)]
        hand = [x for x, f in zip(hand, oh) if norm(f) == norm(x[1])]
    label = lambda i: confusables[i]["a"] + "/" + confusables[i]["b"]  # noqa: E731
    return ([{"kind": "wrong", "src": w, "tgt": s, "pair": label(i)} for w, s, i in pick_rows(wrong, N_WRONG)]
            + [{"kind": "right", "src": s, "tgt": s, "pair": ""} for s in right_cands[:N_RIGHT]]
            + [{"kind": "hand", "src": w, "tgt": s, "pair": label(i)} for w, s, i in pick_rows(hand, N_HAND)])


def pick_rows(rows: list[tuple[str, str, int]], n: int) -> list[tuple[str, str, int]]:
    """짝마다 돌아가며 n 개(pick 이 이미 섞어 둔 순서를 지킨다)."""
    by: dict[int, list] = {}
    for r in rows:
        by.setdefault(r[2], []).append(r)
    out = []
    while len(out) < n and any(by.values()):
        for i in sorted(by):
            if by[i] and len(out) < n:
                out.append(by[i].pop(0))
    return out


def read_testset(path: Path = TESTSET) -> list[dict]:
    with path.open(encoding="utf-8") as f:
        return list(csv.DictReader(f, delimiter="\t"))


def write_testset(rows: list[dict], path: Path = TESTSET) -> None:
    with path.open("w", encoding="utf-8", newline="") as f:
        w = csv.DictWriter(f, fieldnames=["kind", "src", "tgt", "pair"], delimiter="\t", lineterminator="\n")
        w.writeheader()
        w.writerows(rows)


DISTILL_CANDS = 30000  # 선생에게 검수받을 (틀린, 원문) 후보 수. Gemma 26B 0.35초 × 3만 ≈ 3시간


def _paths():
    from train import data
    work = data.CACHE.parent / "distill"
    work.mkdir(parents=True, exist_ok=True)
    return work, data.CACHE.parent / "et5-distill-hf", Path.home() / "Library/Application Support/spell-alarm/models/et5-distill"


def train_pool() -> list[str]:
    """학습에 쓸 맞는 문장: 보류 세트·시험 버킷은 뺀다."""
    from train import data
    holdout = set(data.read_holdout())
    return [s for s in data.sentence_pool() if s not in holdout and not is_test_sentence(s)]


def prepare_teacher() -> None:
    work, _, _ = _paths()
    confusables = load_confusables()
    cands = pick(Swapper(confusables), train_pool(), DISTILL_CANDS)
    (work / "cands.tsv").write_text("".join(f"{w}\t{s}\n" for w, s, _ in cands), encoding="utf-8")
    (work / "teacher_in.txt").write_text("".join(f"{w}\n" for w, _, _ in cands), encoding="utf-8")
    print(f"후보 {len(cands)}개 → {work / 'teacher_in.txt'}")


KEEP_PER_WORD = 15
KEEP_PROMPT = """회사 슬랙에 올릴 법한 짧은 메시지 {n}개를 써라. 모두 '{word}'를 '{meaning}'이라는 뜻으로 맞게 써야 한다.
'{other}'({other_meaning})와 헷갈리기 쉬운 말이니 뜻을 정확히 지켜라. 구어체로, 한 줄에 메시지 하나씩, 번호·설명 없이 메시지만 써라."""


def keep_prompts(confusables: list[dict]) -> list[str]:
    return [KEEP_PROMPT.format(n=KEEP_PER_WORD, word=p[x], meaning=p[f"{x}_meaning"], other=p[y], other_meaning=p[f"{y}_meaning"])
            for p in confusables for x, y in (("a", "b"), ("b", "a"))]


def keep_candidates(generated: list[str], banned: set[str]) -> list[str]:
    """선생이 만든 예문 줄(탭으로 이음)에서 번호를 떼고, 시험 버킷·보류·벤치 문장과 겹치는 것은 뺀다.
    banned 는 공백을 뺀 norm. 8자 이상이면 포함 관계도 겹침으로 본다."""
    out = []
    for line in generated:
        for s in line.split("\t"):
            s = re.sub(r"^\s*(\d+[.)]|[-*•])\s*", "", s).strip().strip('"')
            n = norm(s).replace(" ", "")
            clash = any(b == n or (min(len(b), len(n)) >= 8 and (b in n or n in b)) for b in banned)
            if s and not is_test_sentence(s) and not clash and s not in out:
                out.append(s)
    return out


def prepare_keep() -> None:
    """혼동어마다 그 뜻으로 맞게 쓴 예문을 선생이 쓰고, 선생 교정에서 그대로 남은 문장만 keep.txt 에 둔다."""
    from train import data, evaluate
    work, _, _ = _paths()
    wrong, ok, context = evaluate._fixtures()
    banned = {norm(s).replace(" ", "") for s in [*wrong, *ok, *context, *data.read_holdout(), *(r["src"] for r in read_testset()), *(r["tgt"] for r in read_testset())]}
    gen_dir, check_dir = work / "keep-gen", work / "keep-check"
    gen_dir.mkdir(exist_ok=True)
    check_dir.mkdir(exist_ok=True)
    cands = keep_candidates(mlx_correct(keep_prompts(load_confusables()), work=gen_dir, mode="raw"), banned)
    checked = mlx_correct(cands, work=check_dir)
    kept = [s for s, f in zip(cands, checked) if norm(f) == norm(s)]
    (work / "keep.txt").write_text("".join(s + "\n" for s in kept), encoding="utf-8")
    print(f"예문 {len(cands)}개 중 선생이 고치지 않은 {len(kept)}개 → {work / 'keep.txt'}")


def prepare_keep_swaps() -> None:
    """keep.txt 예문의 혼동어를 짝으로 바꾼 틀린 꼴 중 선생이 되돌린 것만 keep_swaps.tsv 에 둔다.
    5차(그대로 두기만 787개)는 모델이 전반적으로 덜 고치게 돼 벤치 전체 78→72%. 고치기 쌍으로 균형을 맞춘다."""
    work, _, _ = _paths()
    keep = (work / "keep.txt").read_text(encoding="utf-8").splitlines()
    cands = [(w, s) for w, s, _ in pick(Swapper(load_confusables()), keep, len(keep))]
    check_dir = work / "keep-swap-check"
    check_dir.mkdir(exist_ok=True)
    kept = teacher_filter(cands, lambda xs: mlx_correct(xs, work=check_dir))
    (work / "keep_swaps.tsv").write_text("".join(f"{w}\t{s}\n" for w, s in kept), encoding="utf-8")
    print(f"바꾼 꼴 {len(cands)}개 중 선생이 되돌린 {len(kept)}개 → {work / 'keep_swaps.tsv'}")


def distill_pairs() -> list[tuple[str, str]]:
    """선생이 원문으로 되돌린 혼동어 쌍 + 그 원문(혼동어를 맞게 쓴 문장) 그대로 두기 쌍."""
    work, _, _ = _paths()
    cands = [tuple(l.split("\t")) for l in (work / "cands.tsv").read_text(encoding="utf-8").splitlines()]
    taught = (work / "teacher_out.txt").read_text(encoding="utf-8").splitlines()
    assert len(taught) == len(cands), f"선생 교정이 덜 끝남 {len(taught)}/{len(cands)}"
    kept = teacher_filter(cands, lambda xs: taught)
    keep = work / "keep.txt"  # 5차: 말뭉치에 드문 쪽(결재 등)을 맞게 쓴 선생 예문. 없으면 4차와 같다
    extra = [(s, s) for s in keep.read_text(encoding="utf-8").splitlines()] if keep.exists() else []
    swaps = work / "keep_swaps.tsv"  # 6차: 그 예문의 틀린 꼴 → 예문(그대로 두기만 넣으면 덜 고치게 된다)
    extra += [tuple(l.split("\t")) for l in swaps.read_text(encoding="utf-8").splitlines()] if swaps.exists() else []
    return kept + [(r, r) for _, r in kept] + extra  # 같은 문장의 맞게 쓴 꼴은 그대로 두기(틀린 꼴과 짝을 이뤄 차이만 배우게)


def train_and_export(steps: int | None) -> None:
    from train import data, export, finetune, noise
    _, hf_out, out = _paths()
    # 일반 오타 쌍의 정답은 원본 et5 교정문(철자 지식을 지킨다). 다만 공백을 넣기만 한 교정은 원문으로 되돌린다:
    # 1차(교정문 그대로) 보류 오탐 20.0%, 2차(원문만) 7.2%·벤치 전체 56%, 3차(띄어쓰기만 바꾼 것 모두 원문) 13.2%·68%
    sentences = finetune.chosen_sentences()
    taught = finetune.teacher_outputs(sentences)
    goal = {}
    for s in sentences:
        g = finetune.target(s, taught[s])
        spacing_only = "".join(g.split()) == "".join(s.split())
        goal[s] = s if spacing_only and len(g.split()) > len(s.split()) else g  # 공백을 넣기만 한 교정(복합어 쪼개기 등)만 원문으로
    own = [(src, goal[s]) for src, s in noise.make_pairs(sentences, seed=data.SEED) if not is_test_sentence(s)]
    mine = distill_pairs()
    pairs = own + mine
    random.Random(SEED).shuffle(pairs)
    print(f"쌍 {len(pairs)}개 (혼동어 {len(mine)}개 중 고칠 쌍 {sum(s != t for s, t in mine)}개)", flush=True)
    finetune.HF_OUT, finetune.CKPT = hf_out, hf_out.parent / "et5-distill-ckpt"
    finetune.train(pairs, steps)
    (hf_out / "train.tsv").write_text("".join(f"{s}\t{t}\n" for s, t in pairs), encoding="utf-8")
    export.export(hf_out, out)


if __name__ == "__main__":
    from train import data
    cmd = sys.argv[1] if len(sys.argv) > 1 else ""
    if cmd == "teacher":
        prepare_teacher()
    elif cmd == "keep":
        prepare_keep()
    elif cmd == "keep-swaps":
        prepare_keep_swaps()
    elif cmd == "train":
        train_and_export(int(sys.argv[2]) if len(sys.argv) > 2 else None)
    elif cmd == "testset":
        if TESTSET.exists():
            sys.exit(f"{TESTSET} 가 이미 있다(시험 세트는 한 번 만들고 고정한다)")
        confusables = load_confusables()
        holdout = set(data.read_holdout())
        pool = [s for s in data.sentence_pool() if s not in holdout]
        judge_model = Path.home() / "Library/Application Support/story-chat-test/quality-02/dense"  # Gemma 4 31B(가장 정확한 선생)로 검수
        work = Path(data.CACHE.parent / "distill-testset")
        work.mkdir(parents=True, exist_ok=True)
        rows = build_testset(pool, confusables, Swapper(confusables), lambda xs: mlx_correct(xs, judge_model, work))
        write_testset(rows)
        print({k: sum(r["kind"] == k for r in rows) for k in ("wrong", "right", "hand")})
    else:
        sys.exit("사용법: python -m train.distill testset | teacher | train [스텝]")
