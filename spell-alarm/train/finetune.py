"""원본 et5 교정 모델을, 원본 자신의 교정 결과(바꿔 쓰기만 원문으로 되돌림)와 규칙 오타 쌍으로 짧게 더 학습한다.

실행: uv run --group train python -m train.finetune [--steps N]   → HF_OUT 에 저장, 이어서 python -m train.export
"""
import argparse
import random
import shutil
import time
from pathlib import Path

from train import aihub, data, noise
from train.rewrite import is_rewrite

BASE_MODEL = "j5ng/et5-typos-corrector"
PREFIX = "맞춤법을 고쳐주세요: "  # 원본 모델 카드의 입력 형식
HF_OUT = data.CACHE.parent / "et5-ft-hf"
CKPT = data.CACHE.parent / "et5-ft-ckpt"  # 중간 저장. 끝나면 지운다
CKPT_EVERY = 500
TEACHER = data.CACHE.parent / "teacher.tsv"
TEACHER_BATCH = 64
MAX_LEN = 64
BATCH = 32
LR = 3e-5  # 원래 교정 실력을 덜 잊게 작게
CLEAN_PER_NOISY = 1  # 오타 쌍 하나에 그대로 두기만 있는 문장 몇 개를 섞을지
AIHUB_FIXES = 20000  # AI Hub 교정 쌍 수. 같은 수만큼 고친 문장 그대로 두기 쌍을 더한다
TARGET_END = "."  # 원본 모델은 답 끝에 늘 마침표를 붙인다(판정은 문장부호를 빼고 비교). 형식을 바꿔 가르치지 않게 맞춘다


def chosen_sentences() -> list[str]:
    holdout = set(data.read_holdout())
    pool = [s for s in data.sentence_pool() if s not in holdout]
    noisy = [s for s in pool if noise.corruptions(s)]
    clean = [s for s in pool if not noise.corruptions(s)]
    random.Random(data.SEED).shuffle(clean)
    return noisy + clean[: len(noisy) * CLEAN_PER_NOISY]


def teacher_outputs(sentences: list[str]) -> dict[str, str]:
    """원본 모델(선생)의 교정 결과. 오래 걸려 TEACHER 파일에 이어 쓰며 모은다."""
    import torch
    from transformers import AutoTokenizer, T5ForConditionalGeneration

    done = dict(l.split("\t", 1) for l in TEACHER.read_text(encoding="utf-8").splitlines()) if TEACHER.is_file() else {}
    todo = [s for s in dict.fromkeys(sentences) if s not in done]
    if todo:
        device = "mps" if torch.backends.mps.is_available() else "cpu"
        tok = AutoTokenizer.from_pretrained(BASE_MODEL)
        model = T5ForConditionalGeneration.from_pretrained(BASE_MODEL).to(device).eval()
        with TEACHER.open("a", encoding="utf-8") as f, torch.no_grad():
            for i in range(0, len(todo), TEACHER_BATCH):
                batch = todo[i:i + TEACHER_BATCH]
                enc = tok([PREFIX + s for s in batch], max_length=MAX_LEN, truncation=True, padding=True, return_tensors="pt").to(device)
                out = tok.batch_decode(model.generate(**enc, max_new_tokens=MAX_LEN, num_beams=1), skip_special_tokens=True)
                for s, o in zip(batch, out):
                    o = " ".join(o.split())
                    done[s] = o
                    f.write(f"{s}\t{o}\n")
                f.flush()
                print(f"선생 {min(i + TEACHER_BATCH, len(todo))}/{len(todo)}", flush=True)
    return done


def target(sentence: str, taught: str) -> str:
    """선생이 고친 문장을 정답으로 하되, 다른 말로 바꿔 쓴 것이면 원문을 정답으로(그 버릇만 잊게)."""
    fixed = taught.rstrip(".")  # 학습 때 TARGET_END 를 다시 붙인다
    return sentence if not fixed or is_rewrite(sentence, fixed) else fixed


def training_pairs() -> list[tuple[str, str]]:
    sentences = chosen_sentences()
    taught = teacher_outputs(sentences)
    goal = {s: target(s, taught[s]) for s in sentences}
    pairs = [(src, goal[s]) for src, s in noise.make_pairs(sentences, seed=data.SEED)]
    random.Random(data.SEED).shuffle(pairs)
    return pairs


def aihub_pairs() -> list[tuple[str, str]]:
    """AI Hub 교정 쌍 + 그 고친 문장을 그대로 두는 쌍. 보류 세트·벤치 문장은 뺀다."""
    exclude = set(data.read_holdout()) | set(data.bench_sentences())
    fixes = aihub.fix_pairs(AIHUB_FIXES, exclude)
    return fixes + [(cor, cor) for _, cor in fixes]


def train(pairs: list[tuple[str, str]], max_steps: int | None) -> None:
    import torch
    from transformers import AutoTokenizer, T5ForConditionalGeneration

    device = "mps" if torch.backends.mps.is_available() else "cpu"
    tok = AutoTokenizer.from_pretrained(BASE_MODEL)
    done = int((CKPT / "step").read_text()) if (CKPT / "step").is_file() else 0
    model = T5ForConditionalGeneration.from_pretrained(CKPT if done else BASE_MODEL).to(device).train()
    # ponytail: 이어 할 때 옵티마이저 상태는 새로 시작한다(저장하면 2GB 더). 손실이 튀면 상태도 저장
    opt = torch.optim.AdamW(model.parameters(), lr=LR)
    steps = len(pairs) // BATCH if max_steps is None else min(max_steps, len(pairs) // BATCH)
    if done:
        print(f"중간 저장에서 이어 함: {done}스텝부터", flush=True)
    start = time.time()
    for step in range(done, steps):
        batch = pairs[step * BATCH:(step + 1) * BATCH]
        enc = tok([PREFIX + s for s, _ in batch], max_length=MAX_LEN, truncation=True, padding=True, return_tensors="pt")
        labels = tok([t + TARGET_END for _, t in batch], max_length=MAX_LEN, truncation=True, padding=True, return_tensors="pt").input_ids
        labels[labels == tok.pad_token_id] = -100
        loss = model(**{k: v.to(device) for k, v in enc.items()}, labels=labels.to(device)).loss
        loss.backward()
        opt.step()
        opt.zero_grad()
        if step % 100 == 0 or step == steps - 1:
            print(f"step {step + 1}/{steps} loss {loss.item():.4f} {time.time() - start:.0f}s", flush=True)
        if (step + 1) % CKPT_EVERY == 0 and step + 1 < steps:
            model.save_pretrained(CKPT)
            (CKPT / "step").write_text(str(step + 1))
    HF_OUT.mkdir(parents=True, exist_ok=True)
    model.save_pretrained(HF_OUT)
    tok.save_pretrained(HF_OUT)
    shutil.rmtree(CKPT, ignore_errors=True)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--steps", type=int)
    args = ap.parse_args()
    own, hub = training_pairs(), aihub_pairs()
    pairs = own + hub
    random.Random(data.SEED).shuffle(pairs)
    print(f"쌍 {len(pairs)}개 (AI Hub {len(hub)}개, 원문과 정답이 다른 쌍 {sum(s != t for s, t in pairs)}개)", flush=True)
    HF_OUT.mkdir(parents=True, exist_ok=True)
    (HF_OUT / "train.tsv").write_text("".join(f"{s}\t{t}\n" for s, t in own), encoding="utf-8")
    # AI Hub 원문은 이 맥 안(HF_OUT)에만 둔다. export 는 train.tsv 만 모델 폴더로 옮긴다
    (HF_OUT / "train_aihub.tsv").write_text("".join(f"{s}\t{t}\n" for s, t in hub), encoding="utf-8")
    train(pairs, args.steps)
