//! 판정 전 거르기. bench/prefilter.py 와 같은 규칙.
use regex::Regex;
use std::sync::LazyLock;
use unicode_general_category::{GeneralCategory, get_general_category};

static PATTERNS: LazyLock<[Regex; 3]> = LazyLock::new(|| {
    [
        Regex::new(r"https?://\S+").unwrap(),
        Regex::new(r"`[^`]*`").unwrap(),
        Regex::new(r"@\S+(?:\s+[A-Za-z][A-Za-z.'-]*)*").unwrap(),
    ]
});

fn is_emoji(ch: char) -> bool {
    ch == '\u{200d}' || ch == '\u{fe0f}' || get_general_category(ch) == GeneralCategory::OtherSymbol
}

/// 한글 자모 낱자(조합 중 글자·ㅇㅇ·ㅋㅋ 등)
pub fn is_jamo(c: char) -> bool {
    matches!(c as u32, 0x1100..=0x11FF | 0x3130..=0x318F | 0xA960..=0xA97F | 0xD7B0..=0xD7FF)
}

/// 낱자와 다른 글자가 한 어절에 섞여 있으면(`수ㅗㅇ동`, `ㅊ처리하고`) 입력기가 조합 중인 글을 읽은 것이다.
pub fn has_composing(text: &str) -> bool {
    text.split_whitespace().any(|w| w.chars().any(is_jamo) && !w.chars().all(is_jamo))
}

pub fn prefilter(text: &str) -> String {
    let mut text = text.replace('\u{a0}', " ");
    for pattern in PATTERNS.iter() {
        text = pattern.replace_all(&text, " ").into_owned();
    }
    let text: String = text.chars().map(|c| if is_emoji(c) { ' ' } else { c }).collect();
    // 낱자로만 된 어절(ㅇㅇ·ㅋㅋㅋ·ㅠㅠ)은 맞춤법과 무관하다
    text.split_whitespace().filter(|w| !w.chars().all(is_jamo)).collect::<Vec<_>>().join(" ")
}

/// 문장부호를 지우고 공백을 하나로 모은다 (bench/engines.py normalize).
pub fn normalize(text: &str) -> String {
    use GeneralCategory::*;
    let kept: String = text
        .chars()
        .filter(|&c| {
            !matches!(
                get_general_category(c),
                ConnectorPunctuation | DashPunctuation | OpenPunctuation | ClosePunctuation
                    | InitialPunctuation | FinalPunctuation | OtherPunctuation
            )
        })
        .collect();
    kept.split_whitespace().collect::<Vec<_>>().join(" ")
}
