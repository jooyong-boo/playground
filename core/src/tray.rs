//! 메뉴 막대(macOS)·알림 영역(Windows) 아이콘의 메뉴 글. 화면 코드 없이 글만 만든다(tests/test_app.py).

/// 메뉴 첫 줄에 보이는 지금 상태
#[derive(Clone, Debug, PartialEq)]
pub enum Status {
    Loading,
    Downloading { i: usize, n: usize, name: String },
    NeedPermission,
    Watching,
    Paused,
    ApplyFailed,
    Error(String),
}

/// 메뉴 항목 번호(첫 줄 상태 글은 누를 수 없다)
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Command {
    Toggle,
    Study,
    Folder,
    Quit,
}

pub fn status_text(s: &Status) -> String {
    match s {
        Status::Loading => "모델을 불러오는 중…".into(),
        Status::Downloading { i, n, .. } => format!("모델 내려받는 중 ({i}/{n})"),
        Status::NeedPermission => "손쉬운 사용 권한이 필요합니다 (시스템 설정에서 spell-alarm 켜기)".into(),
        Status::Watching => "감시 중".into(),
        Status::Paused => "감시 꺼짐".into(),
        Status::ApplyFailed => "이 칸에서는 글을 바꾸지 못했습니다. 직접 고쳐 주세요.".into(),
        Status::Error(why) => format!("오류: {why}"),
    }
}

pub fn score_text(score: Option<i64>) -> String {
    score.map_or("오늘 점수: 아직 없음".into(), |s| format!("오늘 점수: {s}점"))
}

/// (글, 누르면 할 일). 첫 줄은 상태 글.
pub fn menu_items(on: bool, score: Option<i64>, s: &Status) -> Vec<(String, Option<Command>)> {
    vec![
        (status_text(s), None),
        ((if on { "감시 끄기" } else { "감시 켜기" }).into(), Some(Command::Toggle)),
        (score_text(score), None),
        ("공부 노트 열기".into(), Some(Command::Study)),
        ("기록 폴더 열기".into(), Some(Command::Folder)),
        ("종료".into(), Some(Command::Quit)),
    ]
}
