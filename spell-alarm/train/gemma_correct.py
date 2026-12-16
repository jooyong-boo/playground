"""선생님 교정: 로컬 MLX LLM(기본 Gemma 4 26B-A4B)이 문장마다 교정문을 쓴다. 학습 데이터 검수용(앱·봇은 쓰지 않는다).
실행: uv run --no-project --with mlx-lm python train/gemma_correct.py <입력 줄 파일> <출력 줄 파일>
셋째 인자 raw 를 주면 입력 줄을 그대로 프롬프트로 쓰고, 답의 여러 줄을 탭으로 이어 한 줄에 쓴다(예문 만들기용).
모델 폴더는 TEACHER_MODEL 로 바꾼다. 출력 파일이 있으면 이어서 쓴다(중간에 끊겨도 처음부터 다시 하지 않게).
"""
import os
import sys
from pathlib import Path

from mlx_lm import generate, load

DEFAULT_MODEL = Path.home() / "Library/Application Support/story-chat-test/quality-02/gemma"
PROMPT = """다음은 회사 슬랙에 올라온 메시지다. 한글 맞춤법·표준어 규정·띄어쓰기 규정에 어긋난 곳만 고쳐 메시지 전체를 다시 써라.
- 잘못 쓴 단어(소리나 모양이 비슷해 헷갈리는 말을 문맥에 맞지 않게 쓴 것 포함)와 철자, 규정에 어긋난 띄어쓰기만 고친다.
- 말투·어미·구어체·줄임말·이모티콘·문장부호·어순·단어 선택은 바꾸지 않는다. 규정상 붙여 써도 되는 것은 그대로 둔다.
- 고유명사·영어·숫자는 그대로 둔다.
- 고칠 곳이 없으면 원문을 그대로 쓴다.
- 고친 메시지 한 줄만 출력하고 설명은 쓰지 않는다.

메시지: {text}"""


def main(src: str, dst: str, mode: str = "") -> None:
    model, tok = load(os.environ.get("TEACHER_MODEL", str(DEFAULT_MODEL)))
    lines = Path(src).read_text(encoding="utf-8").splitlines()
    done = Path(dst).read_text(encoding="utf-8").splitlines() if Path(dst).exists() else []
    with open(dst, "a", encoding="utf-8") as out:
        for i, text in enumerate(lines[len(done):], start=len(done)):
            content = text if mode == "raw" else PROMPT.format(text=text)
            prompt = tok.apply_chat_template([{"role": "user", "content": content}],
                                             add_generation_prompt=True, tokenize=False, enable_thinking=False)
            fixed = generate(model, tok, prompt=prompt, max_tokens=600 if mode == "raw" else 200, verbose=False).strip()
            if mode == "raw":
                out.write("\t".join(l.strip() for l in fixed.splitlines() if l.strip()) + "\n")
            else:
                out.write((fixed.splitlines()[0].strip() if fixed else text) + "\n")
            out.flush()
            if i % 500 == 0:
                print(i, len(lines), text, "=>", fixed, flush=True)


if __name__ == "__main__":
    main(*sys.argv[1:4])
