//! et5 교정 모델 그리디 디코딩 (bench/engines.py Et5.correct, beams=1).
use ort::session::{Session, builder::AutoDevicePolicy};
use ort::value::Tensor;
use tokenizers::Tokenizer;

const PREFIX: &str = "맞춤법을 고쳐주세요: ";
const MAX_NEW_TOKENS: usize = 64;
const EOS_ID: i64 = 1;
const DECODER_START_ID: i64 = 0;

type Res<T> = Result<T, Box<dyn std::error::Error>>;

pub struct Et5 {
    tokenizer: Tokenizer,
    encoder: Session,
    decoder: Session,
}

impl Et5 {
    pub fn load(dir: &str) -> Res<Self> {
        let env = ort::init().build()?;
        // ort 기본값(효율 우선)은 CPU 밖 장치로 나눠 보내 CPU 전용 융합 최적화가 빠지고 교정 결과가 Python 과 달라진다

        Ok(Self {
            tokenizer: Tokenizer::from_file(format!("{dir}/tokenizer.json")).map_err(|e| e.to_string())?,
            encoder: Session::builder(&env)?.with_auto_device(AutoDevicePolicy::PreferCPU)?.commit_from_file(format!("{dir}/onnx/encoder_model_quantized.onnx"))?,
            // ponytail: 과거 키·값 캐시 없는 디코더. 느리면 decoder_with_past 로 바꾼다
            decoder: Session::builder(&env)?.with_auto_device(AutoDevicePolicy::PreferCPU)?.commit_from_file(format!("{dir}/onnx/decoder_model_quantized.onnx"))?,
        })
    }

    pub fn correct(&mut self, text: &str) -> Res<String> {
        let ids: Vec<i64> = self.tokenizer.encode(format!("{PREFIX}{text}"), true).map_err(|e| e.to_string())?.get_ids().iter().map(|&i| i as i64).collect();
        let n = ids.len();
        let mask = vec![1i64; n];
        let enc = self.encoder.run(ort::inputs![
            "input_ids" => Tensor::from_array(([1usize, n], ids))?,
            "attention_mask" => Tensor::from_array(([1usize, n], mask.clone()))?,
        ])?;
        let (hshape, hidden) = enc[0].try_extract_tensor::<f32>()?;
        let hshape: Vec<usize> = hshape.iter().map(|&d| d as usize).collect();
        let hidden = hidden.to_vec();
        drop(enc);

        let mut seq = vec![DECODER_START_ID];
        for _ in 0..MAX_NEW_TOKENS {
            let out = self.decoder.run(ort::inputs![
                "input_ids" => Tensor::from_array(([1usize, seq.len()], seq.clone()))?,
                "encoder_hidden_states" => Tensor::from_array((hshape.clone(), hidden.clone()))?,
                "encoder_attention_mask" => Tensor::from_array(([1usize, n], mask.clone()))?,
            ])?;
            let (shape, logits) = out["logits"].try_extract_tensor::<f32>()?;
            let vocab = shape[2] as usize;
            let last = &logits[logits.len() - vocab..];
            let next = last.iter().enumerate().fold(0, |best, (i, &v)| if v > last[best] { i } else { best }) as i64;
            seq.push(next);
            if next == EOS_ID {
                break;
            }
        }
        let out: Vec<u32> = seq[1..].iter().filter(|&&t| t != EOS_ID).map(|&t| t as u32).collect();
        Ok(self.tokenizer.decode(&out, true).map_err(|e| e.to_string())?)
    }
}
