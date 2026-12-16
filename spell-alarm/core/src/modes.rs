//! 맞춤법·띄어쓰기 지적을 따로 켜고 끄기. 설정은 기록 폴더의 modes.txt ("spelling,spacing" 처럼 켠 것만).
use std::path::Path;

pub const FILE: &str = "modes.txt";
/// 슬랙 봇이 방에 답글을 달지("on"), 기록만 할지("off"·없음). 봇(local_bot.py)이 메시지마다 읽는다
pub const SLACK_REPLY_FILE: &str = "slack-reply.txt";

pub fn slack_reply(dir: &Path) -> bool {
    std::fs::read_to_string(dir.join(SLACK_REPLY_FILE)).is_ok_and(|s| s.trim() == "on")
}

pub fn save_slack_reply(dir: &Path, on: bool) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    std::fs::write(dir.join(SLACK_REPLY_FILE), if on { "on\n" } else { "off\n" })
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Modes {
    pub spelling: bool,
    pub spacing: bool,
}

impl Default for Modes {
    fn default() -> Self {
        Self { spelling: true, spacing: true }
    }
}

/// 공백만 다르면 띄어쓰기 지적
pub fn is_spacing(wrong: &str, fixed: &str) -> bool {
    let bare = |s: &str| s.split_whitespace().collect::<String>();
    bare(wrong) == bare(fixed)
}

/// 이웃 어절을 묶은 지적(할수있다 됬다→할 수 있다 됐다)을 공백 뺀 글자 수가 같으면 어절마다 나눈다
fn split(wrong: &str, fixed: &str) -> Vec<(String, String)> {
    let chars: Vec<char> = fixed.chars().collect();
    if wrong.split_whitespace().count() < 2 || wrong.chars().filter(|c| !c.is_whitespace()).count() != chars.iter().filter(|c| !c.is_whitespace()).count() {
        return vec![(wrong.into(), fixed.into())];
    }
    let (mut out, mut i) = (Vec::new(), 0);
    for word in wrong.split_whitespace() {
        while i < chars.len() && chars[i].is_whitespace() {
            i += 1;
        }
        let (start, mut left) = (i, word.chars().count());
        while left > 0 {
            left -= usize::from(!chars[i].is_whitespace());
            i += 1;
        }
        let part: String = chars[start..i].iter().collect();
        if part != word {
            out.push((word.to_string(), part));
        }
    }
    out
}

/// 고친 말 글자를 틀린 말의 띄어쓰기대로 다시 놓는다. 공백 뺀 글자 수가 다르면 그대로
fn respace(wrong: &str, fixed: &str) -> String {
    let mut chars = fixed.chars().filter(|c| !c.is_whitespace());
    if wrong.chars().filter(|c| !c.is_whitespace()).count() != fixed.chars().filter(|c| !c.is_whitespace()).count() {
        return fixed.into();
    }
    wrong.chars().map(|c| if c.is_whitespace() { c } else { chars.next().unwrap_or(c) }).collect()
}

impl Modes {
    pub fn parse(s: &str) -> Self {
        let on: Vec<&str> = s.split(',').map(str::trim).collect();
        Self { spelling: on.contains(&"spelling"), spacing: on.contains(&"spacing") }
    }

    pub fn as_str(&self) -> String {
        [("spelling", self.spelling), ("spacing", self.spacing)].iter().filter(|(_, on)| *on).map(|(n, _)| *n).collect::<Vec<_>>().join(",")
    }

    pub fn all(&self) -> bool {
        self.spelling && self.spacing
    }

    /// 켜진 종류의 지적만 남긴다
    pub fn keep(&self, items: Vec<(String, String)>) -> Vec<(String, String)> {
        if self.all() {
            return items;
        }
        let items = items.into_iter().flat_map(|(w, f)| split(&w, &f));
        let kept = items.filter(|(w, f)| if is_spacing(w, f) { self.spacing } else { self.spelling });
        // 띄어쓰기를 끄면 맞춤법 지적의 띄어쓰기는 원문대로 둔다(됬을거야→됐을 거야 → 됐을거야)
        kept.map(|(w, f)| if self.spacing { (w, f) } else { let f = respace(&w, &f); (w, f) }).collect()
    }

    pub fn load(dir: &Path) -> Self {
        std::fs::read_to_string(dir.join(FILE)).map(|s| Self::parse(&s)).unwrap_or_default()
    }

    pub fn save(&self, dir: &Path) -> std::io::Result<()> {
        std::fs::create_dir_all(dir)?;
        std::fs::write(dir.join(FILE), self.as_str() + "\n")
    }
}
