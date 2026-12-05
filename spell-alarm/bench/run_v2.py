"""100문장 시험 세트로 hunspell·et5·로컬 LLM 을 비교해 bench/RESULT_v2.md 로 남긴다.

실행: uv run python -m bench.run_v2
LLM 은 llama-server 를 GPU 사용(-ngl 99)과 CPU 만(-ngl 0)으로 각각 띄워 잰다.
"""

import csv
import json
import subprocess
import time
import urllib.request
from pathlib import Path

from huggingface_hub import hf_hub_download

from bench import engines
from bench.llm import yes_probability
from bench.prefilter import prefilter
from bench.run import summarize, timed

FIXTURES = Path(__file__).parent / "fixtures_v2.tsv"
RESULT = Path(__file__).parent / "RESULT_v2.md"
PORT = 8091
SERVER_URL = f"http://127.0.0.1:{PORT}"
YES_THRESHOLD = 0.5
N_PROBS = 10
CONTEXT_SIZE = 1024
GPU_LAYERS = {"GPU": 99, "CPU만": 0}
LLM_MODELS = {
    "LLM 4B (Qwen3.5-4B Q4_K_M)": ("unsloth/Qwen3.5-4B-GGUF", "Qwen3.5-4B-Q4_K_M.gguf"),
    "LLM 9B (Qwen3.5-9B Q4_K_M)": ("unsloth/Qwen3.5-9B-GGUF", "Qwen3.5-9B-Q4_K_M.gguf"),
}
QUESTION = (
    "다음 문장에 맞춤법, 띄어쓰기, 비슷한 말을 잘못 쓴 오류가 있으면 '예', 없으면 '아니요'로만 답하세요. "
    "반말, 구어체, 문장부호 생략, 영어 단어는 오류가 아닙니다.\n문장: {text}"
)
# Qwen 채팅 형식. 빈 think 블록으로 생각 단계를 건너뛴다.
PROMPT = "<|im_start|>user\n{question}<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n"


def load_fixtures() -> list[dict[str, str]]:
    with FIXTURES.open(encoding="utf-8") as f:
        return list(csv.DictReader(f, delimiter="\t"))


class LlamaServer:
    """모델 하나를 띄우고 문장마다 '예' 확률을 묻는다."""

    def __init__(self, model_path: str, gpu_layers: int):
        self.proc = subprocess.Popen(
            ["llama-server", "-m", model_path, "--port", str(PORT), "-ngl", str(gpu_layers), "-c", str(CONTEXT_SIZE)],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        self._wait_ready()

    def _wait_ready(self, timeout_s: float = 300) -> None:
        deadline = time.time() + timeout_s
        while time.time() < deadline:
            if self.proc.poll() is not None:
                raise RuntimeError(f"llama-server 가 종료됨 (코드 {self.proc.returncode})")
            try:
                with urllib.request.urlopen(f"{SERVER_URL}/health", timeout=2) as r:
                    if r.status == 200:
                        return
            except OSError:
                time.sleep(1)
        self.close()
        raise RuntimeError("llama-server 가 준비되지 않음")

    def ask(self, text: str) -> dict:
        body = {
            "prompt": PROMPT.format(question=QUESTION.format(text=prefilter(text))),
            "n_predict": 1,
            "n_probs": N_PROBS,
            "temperature": 0,
            "cache_prompt": False,
        }
        req = urllib.request.Request(
            f"{SERVER_URL}/completion", data=json.dumps(body).encode(), headers={"Content-Type": "application/json"}
        )
        with urllib.request.urlopen(req, timeout=60) as r:
            return json.load(r)

    def check(self, text: str) -> bool:
        if not prefilter(text):
            return False  # et5_check 와 같게: 거르고 남은 글이 없으면 판정하지 않는다
        return yes_probability(self.ask(text)) >= YES_THRESHOLD

    def rss_mb(self) -> float:
        out = subprocess.run(["ps", "-o", "rss=", "-p", str(self.proc.pid)], capture_output=True, text=True).stdout
        return int(out.strip() or 0) / 1024

    def close(self) -> None:
        self.proc.terminate()
        self.proc.wait()


def run_engine(check, fixtures) -> tuple[list[bool], list[float]]:
    check(fixtures[0]["text"])  # 워밍업
    pairs = [timed(check, r["text"]) for r in fixtures]
    return [flag for flag, _ in pairs], [ms for _, ms in pairs]


def stats(fixtures, flags: list[bool], ms: list[float], context_idx: list[int]) -> dict[str, float]:
    s = summarize([(r["label"], f, m) for r, f, m in zip(fixtures, flags, ms)])
    s["context"] = sum(flags[i] for i in context_idx) / len(context_idx)
    return s


def main() -> None:
    fixtures = load_fixtures()
    hun_flags, hun_ms = run_engine(engines.hunspell_check, fixtures)
    context_idx = [i for i, r in enumerate(fixtures) if r["label"] == "wrong" and not hun_flags[i]]

    # 엔진 이름 → {"flags", "ms": {모드: 지연 목록}, "rss"}
    results = {"hunspell": {"flags": hun_flags, "ms": {"CPU만": hun_ms}, "rss": 0.0}}
    et5_flags, et5_ms = run_engine(engines.et5_check, fixtures)
    results["et5"] = {"flags": et5_flags, "ms": {"CPU만": et5_ms}, "rss": 0.0}
    for name, (repo, filename) in LLM_MODELS.items():
        path = hf_hub_download(repo, filename)
        entry = {"ms": {}, "rss": 0.0}
        for mode, layers in GPU_LAYERS.items():
            server = LlamaServer(path, layers)  # 준비 실패 시 스스로 종료한다
            try:
                flags, ms = run_engine(server.check, fixtures)
                entry["ms"][mode] = ms
                entry["rss"] = max(entry["rss"], server.rss_mb())
                entry[f"flags_{mode}"] = flags
            finally:
                server.close()
        entry["flags"] = entry["flags_CPU만"]  # 관문은 CPU 만 기준
        entry["gpu_cpu_diff"] = sum(a != b for a, b in zip(entry["flags_GPU"], entry["flags_CPU만"]))
        results[name] = entry

    for name in [n for n in results if n != "hunspell"]:
        ai = results[name]
        results[f"hunspell OR {name}"] = {
            "flags": [h or a for h, a in zip(hun_flags, ai["flags"])],
            "ms": {mode: [h + a for h, a in zip(hun_ms, ms)] for mode, ms in ai["ms"].items()},
            "rss": ai["rss"],
        }
    write_report(fixtures, results, context_idx)


def write_report(fixtures, results, context_idx) -> None:
    lines = [
        "# 로컬 AI 평가 결과 (100문장)",
        "",
        "## 관문 판정",
        "",
        "(작성 전)",
        "",
        "## 엔진별 결과",
        "",
        f"문맥 오류 = hunspell 이 못 잡은 wrong 문장 {len(context_idx)}개. LLM 은 '예' 확률 {YES_THRESHOLD} 이상을 오류로 본다.",
        "hunspell·et5 는 CPU 로만 돈다. 메모리는 LLM 의 경우 llama-server 프로세스 RSS(측정 시점 값).",
        "",
        "| 엔진 | 문맥 오류 탐지율 | 전체 탐지율 | 오탐률 | p50 GPU(ms) | p95 GPU(ms) | p50 CPU만(ms) | p95 CPU만(ms) | 메모리(MB) |",
        "|---|---|---|---|---|---|---|---|---|",
    ]
    for name, r in results.items():
        cpu = stats(fixtures, r["flags"], r["ms"]["CPU만"], context_idx)
        gpu = stats(fixtures, r["flags"], r["ms"]["GPU"], context_idx) if "GPU" in r["ms"] else None
        g50, g95 = (f"{gpu['p50']:.0f}", f"{gpu['p95']:.0f}") if gpu else ("—", "—")
        rss = f"{r['rss']:.0f}" if r["rss"] else "1단계 RESULT.md 참고"
        if r.get("gpu_cpu_diff"):
            name = f"{name} (GPU·CPU 판정 다름 {r['gpu_cpu_diff']}문장)"
        lines.append(
            f"| {name} | {cpu['context']:.0%} | {cpu['detect']:.0%} | {cpu['false_pos']:.0%} | {g50} | {g95} "
            f"| {cpu['p50']:.0f} | {cpu['p95']:.0f} | {rss} |"
        )
    lines += ["", "## 쓴 모델", ""]
    lines.append("- et5: `hueyjeong/et5-typos-corrector-onnx-q8` (ONNX INT8), https://huggingface.co/hueyjeong/et5-typos-corrector-onnx-q8")
    for name, (repo, filename) in LLM_MODELS.items():
        lines.append(f"- {name}: `{repo}` / `{filename}`, https://huggingface.co/{repo}")
    names = list(results)
    lines += ["", "## 문장별 판정 (O = 오류로 판정)", "", "| 문장 | 정답 | " + " | ".join(names) + " |"]
    lines.append("|---|---|" + "---|" * len(names))
    for i, row in enumerate(fixtures):
        marks = " | ".join("O" if results[n]["flags"][i] else "" for n in names)
        lines.append(f"| {row['text']} | {row['label']} | {marks} |")
    RESULT.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print("\n".join(lines[6 : 13 + len(results)]))


if __name__ == "__main__":
    main()
