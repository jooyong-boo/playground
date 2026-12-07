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

/// 기록 파일(stats.tsv·history.tsv) 쓰기 실패 글
pub const SAVE_FAILED: &str = "기록 파일에 쓰지 못했습니다";

/// 켜기/끄기와 상태 글. started 는 시작(내려받기·권한·불러오기)이 끝났는지.
#[derive(Clone, Debug, PartialEq)]
pub struct State {
    pub on: bool,
    pub status: Status,
    pub started: bool,
}

fn idle(on: bool) -> Status {
    if on { Status::Watching } else { Status::Paused }
}

impl State {
    /// [감시 켜기/끄기]. 시작 뒤면 오류·[적용] 실패 글도 지우고 감시 상태 글로, 시작 전이면 상태 글은 그대로 둔다.
    pub fn toggle(&self) -> Self {
        let on = !self.on;
        let status = if self.started { idle(on) } else { self.status.clone() };
        Self { on, status, started: self.started }
    }

    /// 시작 끝: 그동안 누른 켜기/끄기를 상태 글에 반영한다.
    pub fn ready(&self) -> Self {
        Self { on: self.on, status: idle(self.on), started: true }
    }

    fn with(&self, status: Status) -> Self {
        Self { status, ..self.clone() }
    }

    fn save_failed(&self) -> bool {
        matches!(&self.status, Status::Error(why) if why == SAVE_FAILED)
    }

    /// 문장을 판정함: 판정 오류 글은 지운다. 기록 실패 글은 기록이 다시 써질 때까지 남긴다.
    pub fn judged(&self) -> Self {
        match self.status {
            Status::Error(_) if !self.save_failed() => self.ready(),
            _ => self.clone(),
        }
    }

    /// 기록 파일 쓰기 결과
    pub fn saved(&self, ok: bool) -> Self {
        match (ok, self.save_failed()) {
            (false, _) => self.with(Status::Error(SAVE_FAILED.into())),
            (true, true) => self.ready(),
            (true, false) => self.clone(),
        }
    }
}

/// 실행 알림 말풍선이 떠 있는 시간
pub const NOTICE_MS: u64 = 5000;

/// 실행 알림 말풍선 글.
pub enum Notice<'a> {
    /// 실행 직후: 지금 상태(내려받기·불러오기·권한)와 함께
    Launch(&'a Status),
    /// 시작 끝. 감시가 켜져 있는지
    Ready(bool),
    /// 시작 실패
    Failed(&'a Status),
}

pub fn notice_lines(n: Notice) -> Vec<String> {
    match n {
        Notice::Launch(s) => vec!["맞춤법 경고를 켰어요".into(), status_text(s)],
        Notice::Ready(true) => vec!["감시를 시작했어요".into(), "입력 칸에서 틀린 문장을 치면 그 아래에 고칠 말을 알려 드려요".into()],
        Notice::Ready(false) => {
            let place = if cfg!(windows) { "알림 영역" } else { "메뉴 막대" };
            vec!["준비가 끝났어요 (감시 꺼짐)".into(), format!("{place} 아이콘에서 [감시 켜기] 를 누르면 시작해요")]
        }
        Notice::Failed(s) => vec!["맞춤법 경고를 시작하지 못했어요".into(), status_text(s)],
    }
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
