//! 교정이 아니라 다른 말로 바꿔 쓴 것인지 (train/rewrite.py 와 같은 판정).
//! 공백을 뺀 자모열에서 바뀐 구간 하나가 MAX_SPAN 자모보다 길면 바꿔 쓰기.

const MAX_SPAN: usize = 2; // 됬→됐·몇일→며칠·금새→금세 는 1~2 자모, 확인할께요→알게요·뷁→즌 은 그보다 길다

/// 한글 음절을 초·중·종성으로 푼다(한글은 유니코드 NFD 와 같다).
/// ponytail: 한글 외 결합 문자(é 등)는 풀지 않아 Python NFD 와 판정이 갈릴 수 있다. 한국어 채팅이라 무시
fn jamo(text: &str) -> Vec<char> {
    let trimmed = text.trim_end_matches(['.', '?', '!', ' ']);
    let mut out = Vec::new();
    for c in trimmed.chars().filter(|c| !c.is_whitespace()) {
        let s = c as u32;
        if !(0xAC00..=0xD7A3).contains(&s) {
            out.push(c);
            continue;
        }
        let i = s - 0xAC00;
        out.push(char::from_u32(0x1100 + i / 588).unwrap());
        out.push(char::from_u32(0x1161 + i % 588 / 28).unwrap());
        if i % 28 != 0 {
            out.push(char::from_u32(0x11A7 + i % 28).unwrap());
        }
    }
    out
}

/// 가장 긴 공통 구간 (a 시작, b 시작, 길이). 같은 길이면 a 에서 먼저 끝나는 것 (difflib.find_longest_match 와 같다)
fn longest(a: &[char], b: &[char]) -> (usize, usize, usize) {
    let (mut best, mut prev) = ((0, 0, 0), vec![0usize; b.len() + 1]);
    for i in 0..a.len() {
        let mut cur = vec![0usize; b.len() + 1];
        for j in 0..b.len() {
            if a[i] == b[j] {
                cur[j + 1] = prev[j] + 1;
                if cur[j + 1] > best.2 {
                    best = (i + 1 - cur[j + 1], j + 1 - cur[j + 1], cur[j + 1]);
                }
            }
        }
        prev = cur;
    }
    best
}

/// 같은 구간 사이에 남은 바뀐 구간 중 가장 긴 것 (difflib 의 opcodes 를 재귀로)
fn widest_change(a: &[char], b: &[char]) -> usize {
    let (i, j, k) = longest(a, b);
    if k == 0 {
        return a.len().max(b.len());
    }
    widest_change(&a[..i], &b[..j]).max(widest_change(&a[i + k..], &b[j + k..]))
}

pub fn is_rewrite(before: &str, after: &str) -> bool {
    widest_change(&jamo(before), &jamo(after)) > MAX_SPAN
}

/// 채팅에서 맞는 말인데 et5 가 자주 고치는 것 (bench/slack_fp.tsv). 묶인 어절은 어절마다 보고,
/// 모든 어절이 그대로(띄어쓰기만 다름)이거나 아래 의심 고침이고 하나라도 고쳤으면 의심.
/// ponytail: 의심 고침과 띄어쓰기만 묶이면 띄어쓰기 고침도 같이 버린다. 맞춤법 모드가 기본이라 무시
pub fn doubtful(wrong: &str, fixed: &str) -> bool {
    let words: Vec<Vec<char>> = wrong.split_whitespace().map(|w| w.chars().collect()).collect();
    let f: Vec<char> = fixed.chars().filter(|c| !c.is_whitespace()).collect();
    covers(&words, &f, false)
}

/// words 를 차례로 f 의 앞부분에 맞춘다. 각 어절은 그대로이거나 doubtful_word 여야 한다
fn covers(words: &[Vec<char>], f: &[char], changed: bool) -> bool {
    let Some((w, rest)) = words.split_first() else { return f.is_empty() && changed };
    (0..=f.len()).any(|k| {
        let same = f[..k] == w[..];
        (same || doubtful_word(w, &f[..k])) && covers(rest, &f[k..], changed || !same)
    })
}

/// 한 어절의 의심 고침: 끝 한 음절을 지움(작업에→작업, 단 그리고고→그리고 같은 되풀이 오타는 제외),
/// 끝의 데↔대·데요↔대요(못한데→못한대, 문맥 따라 둘 다 맞음), 구어체 니→너.
/// ponytail: 데↔대 는 인용(결혼한대)도 같이 놓친다. et5 가 문맥으로 못 가려 알려진 한계
fn doubtful_word(w: &[char], f: &[char]) -> bool {
    let drops_end = w.len() == f.len() + 1 && w.starts_with(f) && f.last().is_some_and(|c| Some(c) != w.last());
    let trim = |v: &[char]| v.strip_suffix(&['요']).unwrap_or(v).to_vec();
    let (w2, f2) = (trim(w), trim(f));
    let de_dae = w2.len() == f2.len()
        && !w2.is_empty()
        && w2[..w2.len() - 1] == f2[..f2.len() - 1]
        && matches!((w2.last(), f2.last()), (Some('데'), Some('대')) | (Some('대'), Some('데')));
    drops_end || de_dae || (w == ['니'] && f == ['너'])
}

#[cfg(test)]
mod tests {
    use super::{doubtful, is_rewrite};

    #[test]
    fn doubtful_fixes() {
        assert!(doubtful("작업에", "작업") && doubtful("못한데", "못 한대") && doubtful("니", "너"));
        assert!(!doubtful("됬을거야", "됐을거야") && !doubtful("않고쳐", "안고쳐") && !doubtful("모르는 데", "모르는데"));
        assert!(doubtful("온데요", "온대요") && doubtful("못한데 작업에", "못 한대 작업"));
        assert!(!doubtful("못한데 됬어", "못 한대 됐어") && !doubtful("할수있다", "할 수 있다"));
        // 되풀이 오타·묶인 어절은 진짜 오류일 수 있다
        assert!(!doubtful("그리고고", "그리고") && !doubtful("회의 했는데요요", "회의했는데요"));
    }

    #[test]
    fn rewrite_vs_fix() {
        assert!(is_rewrite("확인할께요", "알게요"));
        assert!(!is_rewrite("됬다고", "됐다고"));
    }
}
