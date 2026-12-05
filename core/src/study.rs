//! 공부 노트와 일일 점수. stats.tsv(날짜·판정 수·틀린 수, 숫자만)와 history.tsv 로 만든다. 이 컴퓨터 안에서만 쓴다.
use crate::history;
use std::collections::BTreeMap;
use std::path::Path;

const DAYS: i64 = 14;

fn read_stats(path: &Path) -> BTreeMap<String, (u64, u64)> {
    std::fs::read_to_string(path)
        .unwrap_or_default()
        .lines()
        .filter_map(|l| {
            let mut c = l.split('\t');
            Some((c.next()?.to_string(), (c.next()?.parse().ok()?, c.next()?.parse().ok()?)))
        })
        .collect()
}

/// 오늘 판정한 문장 수·틀린 문장 수를 더한다(글은 남기지 않는다).
pub fn add(dir: &Path, judged: u64, wrong: u64) -> std::io::Result<()> {
    let path = dir.join("stats.tsv");
    let mut stats = read_stats(&path);
    let e = stats.entry(chrono::Local::now().format("%Y-%m-%d").to_string()).or_default();
    *e = (e.0 + judged, e.1 + wrong);
    std::fs::create_dir_all(dir)?;
    std::fs::write(path, stats.iter().map(|(d, (j, w))| format!("{d}\t{j}\t{w}\n")).collect::<String>())
}

/// 그날 점수 = 100 × (1 − (틀린 수 − 오탐 수) ÷ 판정 수). 판정이 없으면 None.
pub fn score(dir: &Path, date: &str) -> Option<i64> {
    let (judged, wrong) = *read_stats(&dir.join("stats.tsv")).get(date)?;
    if judged == 0 {
        return None;
    }
    let false_alarms = history::rows(&dir.join("history.tsv")).iter().filter(|r| r[0].starts_with(date) && r[4] == "오탐").count() as u64;
    let wrong = wrong.saturating_sub(false_alarms).min(judged);
    Some((100.0 * (1.0 - wrong as f64 / judged as f64)).round() as i64)
}

pub struct Note {
    pub pair: String,
    pub count: usize,
    pub applied: usize,
    pub last: String,
    pub example: String,
}

/// 틀린 말→고친 말 짝: 많이 틀린 순, 같으면 [적용] 이 많은 순. 오탐 줄은 뺀다. 예문은 가장 최근 문장.
pub fn notes(dir: &Path) -> Vec<Note> {
    let mut out: Vec<Note> = Vec::new();
    for r in history::rows(&dir.join("history.tsv")).iter().filter(|r| r[4] != "오탐") {
        let date = r[0].split(' ').next().unwrap_or_default().to_string();
        for pair in r[3].split(" / ").filter(|p| !p.is_empty()) {
            let i = out.iter().position(|n| n.pair == pair).unwrap_or_else(|| {
                out.push(Note { pair: pair.into(), count: 0, applied: 0, last: String::new(), example: String::new() });
                out.len() - 1
            });
            let n = &mut out[i];
            n.count += 1;
            n.applied += usize::from(r[4] == "적용");
            if date >= n.last {
                n.last.clone_from(&date);
                n.example.clone_from(&r[2]);
            }
        }
    }
    out.sort_by_key(|n| std::cmp::Reverse((n.count, n.applied)));
    out
}

fn esc(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

/// study.html 한 파일(외부 파일·네트워크 없음): 최근 14일 점수 막대 + 틀린 말 표.
pub fn write_html(dir: &Path, today: chrono::NaiveDate) -> std::io::Result<std::path::PathBuf> {
    let days: String = (0..DAYS)
        .rev()
        .map(|back| {
            let d = (today - chrono::Duration::days(back)).format("%Y-%m-%d").to_string();
            let (h, label) = score(dir, &d).map_or((0, "-".to_string()), |s| (s, s.to_string()));
            format!(r#"<div class="day"><div class="bar" style="height:{h}%"></div><b>{label}</b><span>{}</span></div>"#, &d[5..])
        })
        .collect();
    let rows: String = notes(dir)
        .iter()
        .map(|n| {
            let (w, f) = n.pair.split_once('→').unwrap_or((&n.pair, ""));
            format!(
                "<tr><td class=w>{}</td><td class=f>{}</td><td>{}</td><td>{}</td><td class=ex>{}</td></tr>",
                esc(w), esc(f), n.count, esc(&n.last), esc(&n.example)
            )
        })
        .collect();
    let html = format!(
        r#"<!doctype html><html lang="ko"><meta charset="utf-8"><title>맞춤법 공부 노트</title>
<style>body{{font-family:-apple-system,"Malgun Gothic",sans-serif;max-width:860px;margin:32px auto;padding:0 16px;color:#222}}
h1{{font-size:22px}}h2{{font-size:17px;margin-top:32px}}.days{{display:flex;gap:6px;align-items:flex-end;height:170px;border-bottom:1px solid #ddd}}
.day{{flex:1;display:flex;flex-direction:column;justify-content:flex-end;align-items:center;height:100%;font-size:12px}}
.bar{{width:70%;background:#4a8fe7;border-radius:3px 3px 0 0;min-height:1px}}.day b{{margin-top:4px}}.day span{{color:#888}}
table{{border-collapse:collapse;width:100%}}td,th{{border-bottom:1px solid #eee;padding:8px;text-align:left}}
.w{{color:#c0392b;text-decoration:line-through}}.f{{color:#1e8449;font-weight:600}}.ex{{color:#555}}</style>
<h1>맞춤법 공부 노트</h1><h2>최근 14일 점수</h2><div class="days">{days}</div>
<h2>자주 틀린 말</h2><table><tr><th>틀린 말</th><th>바른 말</th><th>횟수</th><th>마지막</th><th>내가 쓴 문장</th></tr>{rows}</table></html>
"#
    );
    let path = dir.join("study.html");
    std::fs::write(&path, html)?;
    Ok(path)
}
