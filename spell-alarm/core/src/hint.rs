//! 말풍선 규칙: 고칠 말 계산, 표시 위치, 내용, 수명. 화면에 그리는 일은 overlay_* 가 한다.
use crate::prefilter::{normalize, prefilter};

const GAP: f64 = 4.0;
const MAX_ITEMS: usize = 3;

/// 화면 좌표(왼쪽 위 원점, 아래로 갈수록 y 증가)
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

impl Rect {
    pub fn parse(s: &str) -> Option<Self> {
        let v: Vec<f64> = s.split(',').map(|p| p.trim().parse().ok()).collect::<Option<_>>()?;
        (v.len() == 4).then(|| Self { x: v[0], y: v[1], w: v[2], h: v[3] })
    }

}

/// 원문과 et5 교정 결과를 문장부호를 뺀 어절 단위로 맞춰 보고, 달라진 구간마다 (틀린 말, 고친 말).
pub fn word_diff(orig: &str, fixed: &str) -> Vec<(String, String)> {
    let (a, b) = (normalize(orig), normalize(fixed));
    let a: Vec<&str> = a.split(' ').filter(|w| !w.is_empty()).collect();
    let b: Vec<&str> = b.split(' ').filter(|w| !w.is_empty()).collect();
    // 최장 공통 부분열 표 (문장은 짧다: et5 최대 64토큰)
    let mut lcs = vec![vec![0usize; b.len() + 1]; a.len() + 1];
    for i in (0..a.len()).rev() {
        for j in (0..b.len()).rev() {
            lcs[i][j] = if a[i] == b[j] { lcs[i + 1][j + 1] + 1 } else { lcs[i + 1][j].max(lcs[i][j + 1]) };
        }
    }
    let (mut i, mut j, mut out) = (0, 0, Vec::new());
    let (mut wa, mut wb): (Vec<&str>, Vec<&str>) = (Vec::new(), Vec::new());
    let mut flush = |wa: &mut Vec<&str>, wb: &mut Vec<&str>| {
        if !wa.is_empty() {
            out.push((wa.join(" "), wb.join(" ")));
        }
        wa.clear();
        wb.clear();
    };
    while i < a.len() || j < b.len() {
        if i < a.len() && j < b.len() && a[i] == b[j] {
            flush(&mut wa, &mut wb);
            i += 1;
            j += 1;
        } else if j < b.len() && (i == a.len() || lcs[i][j + 1] >= lcs[i + 1][j]) {
            wb.push(b[j]);
            j += 1;
        } else {
            wa.push(a[i]);
            i += 1;
        }
    }
    flush(&mut wa, &mut wb);
    out
}

/// 바뀐 게 없는 항목(같은 글, 낱자끼리만 바뀜)을 뺀다.
pub fn changed(items: Vec<(String, String)>) -> Vec<(String, String)> {
    // 낱자로만 된 어절은 양쪽에서 빼고 비교한다(word_diff 가 이웃 어절과 한 항목으로 묶을 수 있음)
    let strip = |s: &str| s.split(' ').filter(|w| !w.chars().all(crate::prefilter::is_jamo)).collect::<Vec<_>>().join(" ");
    items
        .into_iter()
        .map(|(w, f)| (strip(&w), strip(&f)))
        .filter(|(w, f)| !w.is_empty() && w != f)
        .collect()
}

/// Kiwi 가 고친 형태소(UTF-16 위치·길이·형태)를 원래 어절에 끼워 (틀린 어절, 고친 어절).
/// 같은 자리를 여러 형태소로 고친 경우(예: 되+어)는 형태를 이어 붙여 한 번만 끼운다.
pub fn kiwi_fixes(text: &str, typos: &[(usize, usize, String)]) -> Vec<(String, String)> {
    let units: Vec<u16> = text.encode_utf16().collect();
    let mut out = Vec::new();
    let mut start = 0;
    for (k, &u) in units.iter().chain(std::iter::once(&(' ' as u16))).enumerate() {
        if u != ' ' as u16 {
            continue;
        }
        let word = &units[start..k];
        let mut spans: Vec<(usize, usize, String)> = Vec::new(); // 어절 안 위치 기준, 같은 자리는 합친다
        for (pos, len, form) in typos.iter().filter(|(p, _, _)| *p >= start && *p < k) {
            match spans.last_mut() {
                Some(last) if last.0 == pos - start => last.2.push_str(form),
                _ => spans.push((pos - start, *len, form.clone())),
            }
        }
        let mut fixed = word.to_vec();
        for (s, len, form) in spans.iter().rev() {
            let e = (s + len).min(fixed.len());
            fixed.splice((*s).min(e)..e, form.encode_utf16());
        }
        if !spans.is_empty() && fixed != word {
            out.push((String::from_utf16_lossy(word), String::from_utf16_lossy(&fixed)));
        }
        start = k + 1;
    }
    out
}

/// [적용]: 커서(UTF-16) 앞쪽에서 가장 가까운 틀린 말(앞에 없으면 첫 자리)을 고친 말로 바꾼다.
/// Some((시작, 길이, 바꾼 글)) — 위치·길이는 UTF-16 단위. 틀린 말이 없으면 None.
pub fn apply_fix(text: &str, cursor: usize, wrong: &str, fixed: &str) -> Option<(usize, usize, String)> {
    let units: Vec<u16> = text.encode_utf16().collect();
    let needle: Vec<u16> = wrong.encode_utf16().collect();
    if needle.is_empty() || needle.len() > units.len() {
        return None;
    }
    let hits: Vec<usize> = (0..=units.len() - needle.len()).filter(|&i| units[i..].starts_with(&needle)).collect();
    let start = hits.iter().rev().find(|&&i| i <= cursor).or(hits.first()).copied()?;
    let mut out = units[..start].to_vec();
    out.extend(fixed.encode_utf16());
    out.extend(&units[start + needle.len()..]);
    Some((start, needle.len(), String::from_utf16_lossy(&out)))
}

/// 말풍선 줄: (글, 그 줄의 [적용] 이 고칠 항목 번호). 최대 3개 + `외 N개`.
pub fn bubble_lines(items: &[(String, String)]) -> Vec<(String, Option<usize>)> {
    if items.is_empty() {
        return vec![("맞춤법을 확인해 보세요".into(), None)];
    }
    let mut lines: Vec<_> = items.iter().take(MAX_ITEMS).enumerate().map(|(i, (w, f))| (format!("{w} → {f}"), Some(i))).collect();
    if items.len() > MAX_ITEMS {
        lines.push((format!("외 {}개", items.len() - MAX_ITEMS), None));
    }
    lines
}

pub fn bubble_text(items: &[(String, String)]) -> String {
    bubble_lines(items).into_iter().map(|(l, _)| l).collect::<Vec<_>>().join("\n")
}

/// 말풍선에서 누른 것
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Action {
    Close,
    Apply(usize),
    /// 이 말풍선은 잘못 잡은 것(기록에 `오탐`)
    FalseAlarm,
    /// 메뉴 막대·알림 영역 아이콘 메뉴에서 고른 것
    Menu(crate::tray::Command),
}

/// 작업 표시줄이 붙은 화면 쪽
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Edge {
    Left,
    Top,
    Right,
    Bottom,
}

/// 실행 알림을 작업 영역 가장자리에서 띄우는 거리
pub const NOTICE_GAP: f64 = 12.0;

/// Windows 실행 알림 자리(왼쪽 위). 아이콘이 보이면 그 아이콘 옆 작업 영역 안쪽 가장자리에,
/// 모르면(숨은 아이콘 칸) 작업 표시줄 쪽 알림 영역 모서리에. 작업 영역 밖으로 넘치지 않는다.
pub fn notice_place(icon: Option<Rect>, work: Rect, edge: Edge, w: f64, h: f64) -> (f64, f64) {
    let (left, top) = (work.x + NOTICE_GAP, work.y + NOTICE_GAP);
    let (right, bottom) = (work.x + work.w - w - NOTICE_GAP, work.y + work.h - h - NOTICE_GAP);
    let (x, y) = match (edge, icon) {
        (Edge::Bottom, Some(r)) => (r.x + r.w / 2.0 - w / 2.0, bottom),
        (Edge::Top, Some(r)) => (r.x + r.w / 2.0 - w / 2.0, top),
        (Edge::Left, Some(r)) => (left, r.y + r.h / 2.0 - h / 2.0),
        (Edge::Right, Some(r)) => (right, r.y + r.h / 2.0 - h / 2.0),
        (Edge::Bottom | Edge::Right, None) => (right, bottom),
        (Edge::Top, None) => (right, top),
        (Edge::Left, None) => (left, bottom),
    };
    (x.clamp(left, right.max(left)), y.clamp(top, bottom.max(top)))
}

/// 말풍선 왼쪽 위 좌표. None 이면 화면 테두리로 알린다.
pub fn place(word: Option<Rect>, field: Option<Rect>, screen: Rect, bw: f64, bh: f64) -> Option<(f64, f64)> {
    let anchor = word.or(field)?;
    let x = anchor.x.min(screen.x + screen.w - bw).max(screen.x);
    let below = anchor.y + anchor.h + GAP;
    let y = if below + bh <= screen.y + screen.h { below } else { (anchor.y - GAP - bh).max(screen.y) };
    Some((x, y))
}

/// 띄운 말풍선. [X] 를 누르거나, 다른 칸·칸 없음으로 바뀌거나, 틀린 말이 그 칸 글에서 모두 없어지면 숨긴다.
/// 틀린 말을 못 뽑았으면(Kiwi 만 잡고 고칠 말이 없음) 그 칸 글이 바뀔 때 숨긴다.
/// 틀린 문장마다 (문장, 틀린 말 → 고친 말 목록)
pub type Found = Vec<(String, Vec<(String, String)>)>;

pub struct Shown {
    pub key: String,
    pub text: String,
    pub items: Vec<(String, String)>,
    /// 항목마다 그 항목이 나온 문장(기록 파일의 반응을 적을 때 쓴다)
    pub srcs: Vec<String>,
}

impl Shown {
    pub fn new(key: &str, text: &str, found: Found) -> Self {
        let (mut items, mut srcs) = (Vec::new(), Vec::new());
        for (sentence, its) in found {
            srcs.extend(std::iter::repeat_n(sentence, its.len()));
            items.extend(its);
        }
        Self { key: key.into(), text: text.into(), items, srcs }
    }

    pub fn expired(&self, field: Option<(&str, &str)>) -> bool {
        let Some((_, text)) = field.filter(|(k, _)| *k == self.key) else { return true };
        if self.items.is_empty() {
            return text != self.text;
        }
        // 고칠 말은 거르고 문장부호를 뺀 글에서 뽑았으니 같은 방식으로 맞춘 글에서 찾는다
        let plain = normalize(&prefilter(text));
        !self.items.iter().any(|(w, _)| plain.contains(&normalize(w)))
    }

    /// 같은 칸에서 새로 잡은 틀린 말이 모두 이미 보이는 것이면(하나를 [적용] 한 뒤 남은 것 등) 다시 알리지 않는다.
    pub fn covers(&self, key: &str, found: &Found) -> bool {
        key == self.key && found.iter().flat_map(|(_, its)| its).all(|i| self.items.contains(i))
    }

    /// i 번째 항목을 빼고 그 항목의 문장을 돌려준다.
    pub fn take(&mut self, i: usize) -> Option<((String, String), String)> {
        (i < self.items.len()).then(|| (self.items.remove(i), self.srcs.remove(i)))
    }

    /// 보이는 항목들의 문장(중복 없이)
    pub fn sentences(&self) -> Vec<String> {
        let mut out: Vec<String> = Vec::new();
        for s in &self.srcs {
            if !out.contains(s) {
                out.push(s.clone());
            }
        }
        out
    }
}
