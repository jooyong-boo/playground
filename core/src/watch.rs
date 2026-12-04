//! 감시 규칙: 언제 판정할지(입력이 멈춘 뒤), 무엇을 판정할지(아직 안 본 문장만).
//! 글은 메모리에만 둔다. 파일·출력으로 내보내지 않는다.
use std::collections::VecDeque;

pub const QUIET_MS: u64 = 800;
const SEEN_CAP: usize = 200;

#[derive(Default)]
pub struct Watcher {
    last: Option<(String, String)>, // (입력 칸 키, 글)
    changed_at: Option<u64>,        // 판정 대기 중이면 마지막으로 바뀐 시각
    seen: VecDeque<String>,
}

/// 줄마다 거르기(URL·코드·멘션·이모지)를 먼저 한 뒤 문장으로 나눈다. URL 속 `.` 로 쪼개지지 않게 한다.
pub fn sentences(text: &str) -> Vec<String> {
    let lines = text.lines().map(crate::prefilter::prefilter);
    lines.flat_map(|line| line.split(['.', '?', '!']).map(|s| s.trim().to_string()).collect::<Vec<_>>()).filter(|s| !s.is_empty()).collect()
}

impl Watcher {
    /// 지금 시각의 입력 칸 상태(None = 칸 없음·비밀번호 칸)를 받아 이번에 판정할 문장들을 돌려준다.
    pub fn observe(&mut self, now_ms: u64, field: Option<(&str, &str)>) -> Vec<String> {
        let Some((key, text)) = field else {
            self.last = None;
            self.changed_at = None;
            return Vec::new();
        };
        if self.last.as_ref().is_none_or(|(k, t)| k != key || t != text) {
            // 칸이 바뀌어도 여기로 온다: 이전 칸의 대기 판정은 버려진다
            self.last = Some((key.to_string(), text.to_string()));
            self.changed_at = Some(now_ms);
            return Vec::new();
        }
        match self.changed_at {
            Some(t) if now_ms.saturating_sub(t) >= QUIET_MS => self.changed_at = None,
            _ => return Vec::new(),
        }
        // 뒤쪽 SEEN_CAP 문장만 본다: 지금 글의 문장이 기억에서 밀려나 다시 판정·알림되는 일을 막는다
        let all = sentences(text);
        let mut fresh = Vec::new();
        for s in &all[all.len().saturating_sub(SEEN_CAP)..] {
            if self.seen.contains(s) {
                continue;
            }
            if self.seen.len() == SEEN_CAP {
                self.seen.pop_front();
            }
            self.seen.push_back(s.clone());
            fresh.push(s.clone());
        }
        fresh
    }
}
