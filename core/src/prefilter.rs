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

pub fn prefilter(text: &str) -> String {
    let mut text = text.replace('\u{a0}', " ");
    for pattern in PATTERNS.iter() {
        text = pattern.replace_all(&text, " ").into_owned();
    }
    let text: String = text.chars().map(|c| if is_emoji(c) { ' ' } else { c }).collect();
    text.split_whitespace().collect::<Vec<_>>().join(" ")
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
