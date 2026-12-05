//! 판정 기록(history.tsv): 알림이 난 문장만 이 컴퓨터 안에 남긴다. 밖으로 보내지 않는다.
//! 줄 형식: 시각 \t 앱 \t 문장 \t 틀린말→고친말(탭 대신 ` / `) \t 반응(적용|닫음|오탐|빈칸)
use std::path::{Path, PathBuf};

const MAX_ROWS: usize = 1000;
const COLS: usize = 5;

fn clean(s: &str) -> String {
    s.replace(['\t', '\n', '\r'], " ")
}

pub fn now() -> String {
    chrono::Local::now().format("%Y-%m-%d %H:%M:%S").to_string()
}

fn read(path: &Path) -> Vec<Vec<String>> {
    std::fs::read_to_string(path)
        .unwrap_or_default()
        .lines()
        .map(|l| {
            let mut cols: Vec<String> = l.split('\t').map(String::from).collect();
            cols.resize(COLS, String::new());
            cols
        })
        .collect()
}

fn write(path: &Path, rows: &[Vec<String>]) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let start = rows.len().saturating_sub(MAX_ROWS);
    let body: String = rows[start..].iter().map(|r| r.join("\t") + "\n").collect();
    std::fs::write(path, body)
}

/// 알림이 난 문장 한 줄을 붙인다(최근 1000줄만 남김).
pub fn append(path: &Path, when: &str, app: &str, sentence: &str, items: &[(String, String)]) -> std::io::Result<()> {
    let mut rows = read(path);
    let pairs: Vec<String> = items.iter().map(|(w, f)| format!("{w}→{f}")).collect();
    rows.push(vec![clean(when), clean(app), clean(sentence), clean(&pairs.join(" / ")), String::new()]);
    write(path, &rows)
}

/// 그 문장의 마지막 줄 반응을 적는다. `닫음` 은 이미 적은 반응을 덮지 않는다.
pub fn react(path: &Path, sentence: &str, reaction: &str) -> std::io::Result<()> {
    let mut rows = read(path);
    let sentence = clean(sentence);
    if let Some(row) = rows.iter_mut().rev().find(|r| r[2] == sentence) {
        if reaction != "닫음" || row[4].is_empty() {
            row[4] = reaction.into();
        }
        write(path, &rows)?;
    }
    Ok(())
}

/// (반응, 문장) 목록: history-eval·공부 노트용
pub fn rows(path: &Path) -> Vec<Vec<String>> {
    read(path)
}

/// 기록 폴더: macOS ~/Library/Application Support/spell-alarm, Windows %LOCALAPPDATA%\spell-alarm
pub fn data_dir() -> Option<PathBuf> {
    let base = if cfg!(windows) {
        PathBuf::from(std::env::var("LOCALAPPDATA").ok()?)
    } else {
        PathBuf::from(std::env::var("HOME").ok()?).join("Library/Application Support")
    };
    Some(base.join("spell-alarm"))
}
