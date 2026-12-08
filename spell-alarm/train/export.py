"""학습한 HF 모델을 spell-core 가 읽는 형태(onnx/{encoder,decoder}_model_quantized.onnx + tokenizer.json)로 내보낸다.

실행: uv run --group train python -m train.export
"""
import shutil
import tempfile
from pathlib import Path

from train import evaluate, finetune

OPSET = 17


def export(hf_dir: Path = finetune.HF_OUT, out: Path = evaluate.FT_DIR) -> None:
    import torch
    from onnxruntime.quantization import QuantType, quantize_dynamic
    from transformers import T5ForConditionalGeneration

    model = T5ForConditionalGeneration.from_pretrained(hf_dir).eval().requires_grad_(False)

    class Encoder(torch.nn.Module):
        def __init__(self):
            super().__init__()
            self.m = model  # 가중치를 상수가 아닌 모듈 매개변수로 내보내게 붙여 둔다

        def forward(self, input_ids, attention_mask):
            return self.m.encoder(input_ids=input_ids, attention_mask=attention_mask).last_hidden_state

    class Decoder(torch.nn.Module):  # 키·값 캐시 없는 디코더(원본 ONNX 와 같은 입출력 이름)
        def __init__(self):
            super().__init__()
            self.m = model

        def forward(self, input_ids, encoder_hidden_states, encoder_attention_mask):
            return self.m(encoder_outputs=(encoder_hidden_states,), attention_mask=encoder_attention_mask,
                         decoder_input_ids=input_ids).logits

    ids = torch.ones(1, 8, dtype=torch.long)
    hidden = torch.zeros(1, 8, model.config.d_model)
    (out / "onnx").mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp, torch.no_grad():
        enc, dec = Path(tmp) / "encoder.onnx", Path(tmp) / "decoder.onnx"
        torch.onnx.export(Encoder(), (ids, ids), enc, input_names=["input_ids", "attention_mask"],
                          output_names=["last_hidden_state"], opset_version=OPSET, dynamo=False,
                          dynamic_axes={"input_ids": {0: "b", 1: "s"}, "attention_mask": {0: "b", 1: "s"},
                                        "last_hidden_state": {0: "b", 1: "s"}})
        torch.onnx.export(Decoder(), (ids[:, :1], hidden, ids), dec,
                          input_names=["input_ids", "encoder_hidden_states", "encoder_attention_mask"],
                          output_names=["logits"], opset_version=OPSET, dynamo=False,
                          dynamic_axes={"input_ids": {0: "b", 1: "t"}, "encoder_hidden_states": {0: "b", 1: "s"},
                                        "encoder_attention_mask": {0: "b", 1: "s"}, "logits": {0: "b", 1: "t"}})
        for src, name in [(enc, "encoder"), (dec, "decoder")]:
            quantize_dynamic(src, out / "onnx" / f"{name}_model_quantized.onnx", weight_type=QuantType.QInt8)
    # 토크나이저는 학습으로 바뀌지 않는다. 원본 ONNX 폴더의 것을 그대로 쓴다(j5ng 토크나이저와 id 가 같음을 확인함)
    shutil.copy(evaluate.ORIG_DIR / "tokenizer.json", out / "tokenizer.json")
    shutil.copy(hf_dir / "train.tsv", out / "train.tsv")  # AI Hub 쌍(train_aihub.tsv)은 옮기지 않는다
    (out / "NOTICE.txt").write_text(NOTICE, encoding="utf-8")


NOTICE = """이 모델은 j5ng/et5-typos-corrector(Apache-2.0)를 더 학습한 것이다.
학습에 AI 허브(aihub.or.kr)의 「인터페이스(자판/음성)별 고빈도 오류 교정 데이터」, 「자연어 분석 후처리용 과교정 검증 데이터」를 썼다.
이 데이터는 과학기술정보통신부와 한국지능정보사회진흥원의 「지능정보산업 인프라 조성」 사업의 일환으로 구축되었다.
"""


if __name__ == "__main__":
    export()
    print(f"내보냄: {evaluate.FT_DIR}")
