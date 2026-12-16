//! 터미널 없이 도는 앱: 메뉴 막대(macOS)·알림 영역(Windows) 아이콘을 먼저 띄우고,
//! 모델 내려받기 → (macOS) 권한 대기 → 감시·알림. 안내 글은 모두 메뉴 첫 줄(tray::Status)로 보인다.
use crate::hint::{self, Action};
use crate::tray::{self, Command, State, Status};
use crate::{Checker, POLL, Res, app_name, count, fetch, history, models_dir, record, study};
#[cfg(target_os = "macos")]
use crate::{ax, own_pids, overlay_mac::Overlay, permission};
#[cfg(windows)]
use crate::{overlay_win::Overlay, uia};
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::time::{Duration, Instant};

/// 내려받기·권한을 기다리는 동안 화면 이벤트를 처리하는 간격
const WAIT: Duration = Duration::from_millis(300);

/// 아이콘·메뉴 상태
struct Shell {
    ui: Overlay,
    data: PathBuf,
    state: State,
    modes: crate::modes::Modes,
    slack_reply: bool,
}

impl Shell {
    fn set(&mut self, status: Status) {
        self.state = State { status, ..self.state.clone() };
        self.refresh();
    }

    fn refresh(&self) {
        let today = chrono::Local::now().format("%Y-%m-%d").to_string();
        let score = study::score(&self.data, &today);
        let s = &self.state;
        let warn = matches!(s.status, Status::NeedPermission | Status::ApplyFailed | Status::Error(_));
        self.ui.set_menu(&tray::menu_items(s.on, self.modes, self.slack_reply, score, &s.status), warn);
    }

    fn open(&mut self, path: &Path) {
        #[cfg(target_os = "macos")]
        let opened = std::process::Command::new("open").arg(path).spawn();
        #[cfg(windows)]
        let opened = std::process::Command::new("explorer").arg(path).spawn();
        if opened.is_err() {
            self.set(Status::Error(format!("{} 을 열지 못했습니다", path.display())));
        }
    }

    /// 화면 이벤트를 처리한다. 메뉴의 켜기/끄기·열기는 여기서 처리하고, 말풍선 버튼과 [종료] 는 돌려준다.
    fn pump(&mut self, wait: Duration) -> Option<Action> {
        match self.ui.pump(wait)? {
            Action::Menu(Command::Toggle) => {
                self.state = self.state.toggle();
                self.refresh();
                None
            }
            Action::Menu(c @ (Command::Spelling | Command::Spacing)) => {
                self.modes = tray::flip(self.modes, c == Command::Spelling);
                if self.modes.save(&self.data).is_err() {
                    self.state = self.state.saved(false);
                }
                self.refresh();
                None
            }
            Action::Menu(Command::SlackReply) => {
                self.slack_reply = !self.slack_reply;
                if crate::modes::save_slack_reply(&self.data, self.slack_reply).is_err() {
                    self.state = self.state.saved(false);
                }
                self.refresh();
                None
            }
            Action::Menu(Command::Study) => {
                match study::write_html(&self.data, chrono::Local::now().date_naive()) {
                    Ok(page) => self.open(&page),
                    Err(_) => self.set(Status::Error("공부 노트를 만들지 못했습니다".into())),
                }
                None
            }
            Action::Menu(Command::Folder) => {
                let _ = std::fs::create_dir_all(&self.data);
                let data = self.data.clone();
                self.open(&data);
                None
            }
            other => Some(other),
        }
    }

    /// 아무것도 못 하는 상태(시작 실패)에서 [종료] 를 누를 때까지 메뉴만 살려 둔다.
    fn idle_until_quit(&mut self) {
        while !matches!(self.pump(WAIT), Some(Action::Menu(Command::Quit))) {}
    }
}

enum Fetch {
    Progress(usize, usize, String),
    Done(Result<(), String>),
}

/// 모델을 다른 스레드에서 받으며 진행을 메뉴 첫 줄에 보인다. [종료] 를 누르면 false.
fn download(shell: &mut Shell, dir: &Path) -> Res<bool> {
    let sources = fetch::parse(fetch::BUILTIN)?;
    let (tx, rx) = mpsc::channel();
    let dir = dir.to_path_buf();
    std::thread::spawn(move || {
        let progress = tx.clone();
        let mut report = |i, n, name: &str| {
            let _ = progress.send(Fetch::Progress(i, n, name.to_string()));
        };
        let result = fetch::ensure(&sources, &dir, &mut report).map_err(|e| e.to_string());
        let _ = tx.send(Fetch::Done(result));
    });
    loop {
        while let Ok(msg) = rx.try_recv() {
            match msg {
                Fetch::Progress(i, n, name) => shell.set(Status::Downloading { i, n, name }),
                Fetch::Done(result) => return result.map(|()| true).map_err(Into::into),
            }
        }
        if matches!(shell.pump(WAIT), Some(Action::Menu(Command::Quit))) {
            return Ok(false);
        }
    }
}

pub fn run() -> Res<()> {
    let ui = Overlay::new()?;
    let data = history::data_dir().ok_or("홈 폴더를 알 수 없음")?;
    let modes = crate::modes::Modes::load(&data);
    let slack_reply = crate::modes::slack_reply(&data);
    let mut shell = Shell { ui, data, state: State { on: true, status: Status::Loading, started: false }, modes, slack_reply };
    shell.refresh();
    let result = match start(&mut shell) {
        Ok(Some(engine)) => watch(&mut shell, engine),
        Ok(None) => Ok(()),
        Err(e) => {
            shell.set(Status::Error(e.to_string()));
            shell.idle_until_quit();
            Ok(())
        }
    };
    fetch::cancel(); // 내려받는 중에 [종료] 했으면 curl 도 끝낸다
    result
}

/// 감시에 쓰는 것: 판정기와 (Windows) UI Automation
struct Engine {
    checker: Checker,
    #[cfg(windows)]
    uia: uia::Uia,
}

/// 내려받기 → 권한 → 모델 불러오기. [종료] 를 누르면 None.
fn start(shell: &mut Shell) -> Res<Option<Engine>> {
    let dir = models_dir()?;
    if !download(shell, &dir)? {
        return Ok(None);
    }
    #[cfg(target_os = "macos")]
    {
        let mut quit = false;
        let trusted = permission::wait_for_permission(|| {
            shell.set(Status::NeedPermission);
            quit = matches!(shell.pump(WAIT), Some(Action::Menu(Command::Quit)));
            !quit
        });
        if !trusted {
            return Ok(None);
        }
    }
    shell.set(Status::Loading);
    shell.pump(Duration::from_millis(50)); // 메뉴 막대 글을 그리게 한 번 돌린다
    let et5 = et5_dir(&dir, std::env::var_os(ET5_ENV));
    let checker = Checker::load(&et5.to_string_lossy(), &dir.join("kiwi").to_string_lossy())?;
    let engine = Engine {
        checker,
        #[cfg(windows)]
        uia: uia::Uia::new()?,
    };
    shell.state = shell.state.ready(); // 시작 중에 누른 켜기/끄기를 반영
    shell.refresh();
    Ok(Some(engine))
}

fn watch(shell: &mut Shell, engine: Engine) -> Res<()> {
    #[cfg(target_os = "macos")]
    let own = own_pids();
    #[cfg(windows)]
    let uia = engine.uia;
    let mut checker = engine.checker;
    let mut watcher = crate::watch::Watcher::default();
    let mut shown: Option<hint::Shown> = None;
    let history_path = shell.data.join("history.tsv");
    let start = Instant::now();
    loop {
        let now = start.elapsed().as_millis() as u64;
        #[cfg(target_os = "macos")]
        let snap = shell.state.on.then(ax::snapshot).flatten().filter(|(pid, _, _)| !own.contains(&(*pid as u32)));
        #[cfg(target_os = "macos")]
        let (pid, field) = (snap.as_ref().map(|s| s.0), snap.as_ref().map(|(_, k, t)| (k.as_str(), t.as_str())));
        #[cfg(windows)]
        let snap = shell.state.on.then(|| uia.snapshot()).flatten();
        #[cfg(windows)]
        let field = snap.as_ref().map(|(k, t)| (k.as_str(), t.as_str()));
        if shown.as_ref().is_some_and(|h| h.expired(field)) {
            shell.ui.hide();
            shown = None;
        }
        // 말풍선을 틀린 어절(첫 항목) 아래에 띄운다
        let show = |ui: &Overlay, items: &[(String, String)]| {
            let needle = items.first().map(|(w, _)| w.as_str()).unwrap_or_default();
            #[cfg(target_os = "macos")]
            let (word, area) = pid.map_or((None, None), |p| ax::locate(p, needle));
            #[cfg(windows)]
            let (word, area) = uia.locate(needle);
            ui.show(items, word, area);
        };
        checker.modes = shell.modes; // 메뉴에서 바꾼 지적 종류를 바로 따른다
        let judged = watcher.observe(now, field);
        let result = checker.review_all(&judged);
        if let Ok(found) = &result {
            if !count(Some(&shell.data), judged.len(), found.len()) {
                shell.state = shell.state.saved(false);
            }
            if !judged.is_empty() {
                shell.state = shell.state.judged();
                shell.refresh(); // 오늘 점수
            }
        }
        match result {
            Ok(found) if !found.is_empty() && field.is_some_and(|(k, _)| !shown.as_ref().is_some_and(|h| h.covers(k, &found))) => {
                let Some((k, t)) = field else { continue };
                shell.state = shell.state.saved(record(&history_path, app_name(k), &found));
                shell.refresh();
                let h = hint::Shown::new(k, t, found);
                show(&shell.ui, &h.items);
                shown = Some(h);
                if shell.state.status == Status::ApplyFailed {
                    shell.set(Status::Watching);
                }
            }
            Ok(_) => {}
            // 오류 내용에 글이 섞일 수 있어 쓰지 않는다
            Err(_) => shell.set(Status::Error("판정 중 오류가 나서 이번 문장은 건너뛰었습니다".into())),
        }
        let react = |sentence: &str, reaction: &str| {
            let _ = history::react(&history_path, sentence, reaction);
        };
        match (shell.pump(POLL), shown.as_mut()) {
            (Some(Action::Menu(Command::Quit)), _) => return Ok(()),
            (Some(Action::Apply(i)), Some(h)) => {
                let Some(((wrong, fixed), sentence)) = h.take(i) else { continue };
                #[cfg(target_os = "macos")]
                let done = pid.is_some_and(|p| ax::apply_fix(p, &wrong, &fixed));
                #[cfg(windows)]
                let done = uia.apply_fix(&wrong, &fixed);
                if done {
                    react(&sentence, "적용");
                } else {
                    shell.set(Status::ApplyFailed);
                }
                if h.items.is_empty() {
                    shell.ui.hide();
                    shown = None;
                } else {
                    show(&shell.ui, &h.items);
                }
            }
            (Some(action), Some(h)) => {
                let reaction = if action == Action::FalseAlarm { "오탐" } else { "닫음" };
                h.sentences().iter().for_each(|s| react(s, reaction));
                shell.ui.hide();
                shown = None;
            }
            (Some(_), None) => shell.ui.hide(),
            (None, _) => {}
        }
    }
}

/// 교정 모델 폴더 이름을 고르는 환경 변수(예: `SPELL_ET5=et5-ft` 면 다시 학습한 모델). 없으면 받은 그대로의 et5
const ET5_ENV: &str = "SPELL_ET5";

fn et5_dir(models: &Path, choice: Option<std::ffi::OsString>) -> PathBuf {
    models.join(choice.unwrap_or_else(|| "et5".into()))
}

#[cfg(test)]
mod et5_dir_tests {
    use super::*;

    #[test]
    fn et5_dir_follows_setting() {
        let m = Path::new("/m");
        assert_eq!(et5_dir(m, None), m.join("et5"));
        assert_eq!(et5_dir(m, Some("et5-ft".into())), m.join("et5-ft"));
    }
}
