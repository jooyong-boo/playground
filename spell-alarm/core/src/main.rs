#![cfg_attr(windows, windows_subsystem = "windows")] // 더블클릭해도 콘솔 창이 뜨지 않게
//! 맞춤법 판정 엔진 확인용 실행 파일 (2단계-1).
//! 하위 명령:
//!   prefilter                         표준입력 줄마다 거른 글을 출력
//!   secure <역할> <서브롤> <0|1>       읽지 않을 입력 칸이면 1
//!   kiwi <폴더> / correct <폴더>       엔진 하나씩 (비교용)
//!   probe                             1초마다 맨 앞 앱 입력 칸을 읽어 길이·앞 20자 출력 (확인용만)
//!   rewrite                           줄 "전\t후" 마다 바꿔 쓰기(1)·교정(0)
//!   judge --et5 <폴더> --kiwi <폴더>   줄마다 "판정(0|1)\t밀리초", 끝에 "rss_mb\t값"
//!   watch --stdin --et5 <폴더> --kiwi <폴더>   가짜 입력 칸으로 감시 규칙 확인 (tests/test_watch.py)
//!   fetch --manifest <파일> --dir <폴더>       모델 내려받기 확인
//!   (인자 없음)                       앱: 모델 내려받기 → (macOS) 권한 안내 → 감시·알림
//! 판정한 글은 알림이 난 문장만 이 컴퓨터의 history.tsv 에 남긴다(밖으로 보내지 않는다). 표준출력에는 판정·시간만.
#[cfg(target_os = "macos")]
mod ax;
#[cfg(any(target_os = "macos", windows))]
mod app;
mod et5;
mod fetch;
mod hint;
mod history;
mod kiwi;
mod modes;
#[cfg(target_os = "macos")]
mod overlay_mac;
#[cfg(windows)]
mod overlay_win;
#[cfg(target_os = "macos")]
mod permission;
mod rewrite;
mod prefilter;
mod study;
mod tray;
#[cfg(windows)]
mod uia;
mod watch;

use std::io::{BufRead, Write};
use std::process::ExitCode;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

type Res<T> = Result<T, Box<dyn std::error::Error>>;

/// 입력 칸을 읽는 간격. 판정은 watch::QUIET_MS 동안 글이 그대로일 때만 한다.
const POLL: Duration = Duration::from_millis(200);
const WARMUP: &str = "고마워 잘 받았어";

/// macOS 비밀번호 칸(역할 또는 서브롤) 또는 Windows UIA IsPassword 면 읽지 않는다.
pub(crate) fn is_secure(role: &str, subrole: &str, is_password: bool) -> bool {
    const SECURE: &str = "AXSecureTextField";
    role == SECURE || subrole == SECURE || is_password
}

fn arg(args: &[String], name: &str) -> Option<String> {
    args.iter().position(|a| a == name).and_then(|i| args.get(i + 1)).cloned()
}

#[cfg(windows)]
fn max_rss_mb() -> f64 {
    use windows::Win32::System::ProcessStatus::{GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS};
    use windows::Win32::System::Threading::GetCurrentProcess;
    let mut c = PROCESS_MEMORY_COUNTERS::default();
    let size = std::mem::size_of::<PROCESS_MEMORY_COUNTERS>() as u32;
    unsafe { GetProcessMemoryInfo(GetCurrentProcess(), &mut c, size) }.map_or(0.0, |_| c.PeakWorkingSetSize as f64 / 1024.0 / 1024.0)
}

#[cfg(unix)]
fn max_rss_mb() -> f64 {
    let mut usage: libc::rusage = unsafe { std::mem::zeroed() };
    unsafe { libc::getrusage(libc::RUSAGE_SELF, &mut usage) };
    let raw = usage.ru_maxrss as f64;
    if cfg!(target_os = "macos") { raw / 1024.0 / 1024.0 } else { raw / 1024.0 } // macOS 는 바이트, 그 밖은 KB
}

/// et5 그리디 OR Kiwi 판정 (bench/RESULT_v3.md 에서 고른 조합)
struct Checker {
    kiwi: kiwi::Kiwi,
    et5: et5::Et5,
    modes: modes::Modes,
}

impl Checker {
    fn load(et5_dir: &str, kiwi_dir: &str) -> Res<Self> {
        let mut checker = Self { kiwi: kiwi::Kiwi::load(kiwi_dir)?, et5: et5::Et5::load(et5_dir)?, modes: modes::Modes::default() };
        checker.check(WARMUP)?;
        Ok(checker)
    }

    fn from_args(args: &[String]) -> Res<Self> {
        let et5_dir = arg(args, "--et5").ok_or("--et5 폴더가 필요함")?;
        let kiwi_dir = arg(args, "--kiwi").ok_or("--kiwi 폴더가 필요함")?;
        let mut checker = Self::load(&et5_dir, &kiwi_dir)?;
        checker.modes = arg(args, "--modes").map_or_else(modes::Modes::default, |m| modes::Modes::parse(&m));
        Ok(checker)
    }

    fn check(&mut self, raw: &str) -> Res<bool> {
        if !self.modes.all() {
            return Ok(self.review(raw)?.is_some()); // 꺼진 종류가 있으면 지적 단위로 가른다
        }
        let text = prefilter::prefilter(raw);
        if text.is_empty() {
            return Ok(false);
        }
        Ok(self.kiwi.has_typo(&text)? || self.et5_fixes(&text)?.is_some())
    }

    /// et5 가 고친 (틀린 말, 고친 말). 그대로거나, 다른 말로 바꿔 썼거나(rewrite), 의심스러운 고침만 남으면 None
    fn et5_fixes(&mut self, text: &str) -> Res<Option<Vec<(String, String)>>> {
        let fixed = self.et5.correct(text)?;
        if prefilter::normalize(text) == prefilter::normalize(&fixed) || rewrite::is_rewrite(text, &fixed) {
            return Ok(None);
        }
        let items: Vec<_> = hint::changed(hint::word_diff(text, &fixed)).into_iter().filter(|(w, f)| !rewrite::doubtful(w, f)).collect();
        Ok((!items.is_empty()).then_some(items))
    }

    /// 오류면 Some(틀린 말 → 고친 말 목록), 아니면 None. et5 가 고친 어절을 먼저, 없으면 Kiwi 가 고친 형태.
    fn review(&mut self, raw: &str) -> Res<Option<Vec<(String, String)>>> {
        let text = prefilter::prefilter(raw);
        if text.is_empty() || prefilter::has_composing(&text) {
            return Ok(None); // 조합 중 낱자가 섞인 글은 판정하지 않는다
        }
        let items = if let Some(items) = self.et5_fixes(&text)? {
            items
        } else {
            let typos = self.kiwi.typos(&text)?;
            if typos.is_empty() {
                return Ok(None);
            }
            hint::kiwi_fixes(&text, &typos)
        };
        let items = self.modes.keep(hint::changed(items));
        Ok((!items.is_empty()).then_some(items))
    }

    /// 판정할 문장들 중 틀린 문장마다 (문장, 틀린 말 → 고친 말 목록)
    fn review_all(&mut self, sentences: &[String]) -> Res<hint::Found> {
        let mut found = Vec::new();
        for s in sentences {
            if let Some(items) = self.review(s)? {
                found.push((s.clone(), items));
            }
        }
        Ok(found)
    }
}

fn judge(args: &[String]) -> Res<()> {
    let mut checker = Checker::from_args(args)?;
    let mut check = |raw: &str| checker.check(raw);
    let mut out = std::io::stdout().lock();
    let (mut flags, mut ms) = (Vec::new(), Vec::new());
    for line in std::io::stdin().lock().lines() {
        let line = line?;
        let start = Instant::now();
        let flag = check(&line)?;
        let elapsed = start.elapsed().as_secs_f64() * 1000.0;
        writeln!(out, "{}\t{elapsed:.1}", u8::from(flag))?;
        flags.push(flag);
        ms.push(elapsed);
    }
    writeln!(out, "rss_mb\t{:.0}", max_rss_mb())?;
    // --expect <파일>: 다른 OS 에서 낸 0/1 판정과 비교해 요약한다 (Windows 확인용)
    if let Some(path) = arg(args, "--expect") {
        let expected: Vec<bool> = std::fs::read_to_string(path)?.lines().map(|l| l.trim() == "1").collect();
        let diff: Vec<usize> = (0..flags.len()).filter(|&i| expected.get(i) != Some(&flags[i])).map(|i| i + 1).collect();
        ms.sort_by(f64::total_cmp);
        let pick = |q: f64| ms.get(((ms.len() as f64 * q).ceil() as usize).saturating_sub(1)).copied().unwrap_or(0.0);
        eprintln!("문장 {}개 / 기준과 다른 판정 {}개 {:?}", flags.len(), diff.len(), diff);
        eprintln!("p50 {:.0}ms / p95 {:.0}ms / 최대 메모리 {:.0}MB", pick(0.5), pick(0.95), max_rss_mb());
    }
    Ok(())
}

const PREVIEW_CHARS: usize = 20;

#[cfg(target_os = "macos")]
fn probe() -> Result<(), Box<dyn std::error::Error>> {
    if !ax::is_trusted() {
        return Err("손쉬운 사용 권한이 없습니다. 시스템 설정 → 개인정보 보호 및 보안 → 손쉬운 사용에서 이 프로그램을 실행한 터미널 앱을 켜세요.".into());
    }
    loop {
        match ax::front_app() {
            None => println!("맨 앞 앱을 알 수 없음"),
            Some((pid, name)) => match ax::read_focused(pid) {
                Ok((role, value)) => {
                    let head: String = value.chars().take(PREVIEW_CHARS).collect();
                    println!("{name} {role} 길이={} 앞부분={head:?}", value.chars().count());
                }
                Err(why) => println!("{name}: {why}"),
            },
        }
        std::thread::sleep(std::time::Duration::from_secs(1));
    }
}

#[cfg(windows)]
fn probe() -> Result<(), Box<dyn std::error::Error>> {
    let uia = uia::Uia::new()?;
    loop {
        match uia.read_focused() {
            Ok((app, kind, value)) => {
                let head: String = value.chars().take(PREVIEW_CHARS).collect();
                println!("{app} {kind} 길이={} 앞부분={head:?}", value.chars().count());
            }
            Err(why) => println!("{why}"),
        }
        std::thread::sleep(std::time::Duration::from_secs(1));
    }
}

/// 표준입력 줄 "시각(ms)\t칸 키\t비밀번호(0|1)\t글" 로 감시 규칙을 돌린다. 출력에는 글을 쓰지 않는다.
fn watch_stdin(args: &[String]) -> Res<()> {
    let mut checker = Checker::from_args(args)?;
    let mut watcher = watch::Watcher::default();
    let mut shown: Option<hint::Shown> = None;
    let history_path = arg(args, "--history").map(PathBuf::from);
    let mut out = std::io::stdout().lock();
    for line in std::io::stdin().lock().lines() {
        let line = line?;
        let mut cols = line.splitn(4, '\t');
        let (Some(ms), Some(key), Some(secure), text) = (cols.next(), cols.next(), cols.next(), cols.next()) else {
            return Err("입력 줄 형식이 틀림 (시각\t칸 키\t비밀번호\t글)".into());
        };
        let now: u64 = ms.parse()?;
        let text = text.unwrap_or("").replace("\\n", "\n");
        let field = (!key.is_empty() && secure != "1").then_some((key, text.as_str()));
        if shown.as_ref().is_some_and(|h| h.expired(field)) {
            shown = None;
            writeln!(out, "숨김\t{now}")?;
        }
        let mut found = Vec::new();
        let judged = watcher.observe(now, field);
        for s in &judged {
            let items = checker.review(s)?;
            writeln!(out, "판정\t{now}\t{}", u8::from(items.is_some()))?;
            if let Some(items) = items {
                found.push((s.clone(), items));
            }
        }
        let mut saved = count(history_path.as_deref().and_then(Path::parent), judged.len(), found.len());
        if let Some((k, t)) = field
            && !found.is_empty()
            && !shown.as_ref().is_some_and(|h| h.covers(k, &found))
        {
            writeln!(out, "알림\t{now}")?;
            if let Some(path) = &history_path {
                saved &= record(path, k, &found);
            }
            shown = Some(hint::Shown::new(k, t, found));
        }
        warn_unsaved(saved);
    }
    Ok(())
}

/// study <기록 폴더> [--today YYYY-MM-DD] → 같은 폴더에 study.html
fn study_cmd(args: &[String]) -> Res<()> {
    let today = match arg(args, "--today") {
        Some(d) => chrono::NaiveDate::parse_from_str(&d, "%Y-%m-%d")?,
        None => chrono::Local::now().date_naive(),
    };
    println!("{}", study::write_html(Path::new(&args[2]), today)?.display());
    Ok(())
}

/// 판정한 문장 수·틀린 문장 수를 오늘 날짜에 더한다(숫자만).
/// 쓰기에 실패하면 false.
fn count(dir: Option<&Path>, judged: usize, wrong: usize) -> bool {
    match dir {
        Some(dir) if judged > 0 => study::add(dir, judged as u64, wrong as u64).is_ok(),
        _ => true,
    }
}

/// 알림이 난 문장들을 기록 파일에 남긴다. 실패해도 감시는 계속한다(오류에 글이 섞일 수 있어 내용은 쓰지 않는다).
/// 쓰기에 실패하면 false.
fn record(path: &Path, app: &str, found: &hint::Found) -> bool {
    let when = history::now();
    found.iter().all(|(s, items)| history::append(path, &when, app, s, items).is_ok())
}

/// 터미널 실행에서 기록 쓰기 실패를 알린다(앱은 메뉴 첫 줄로).
fn warn_unsaved(saved: bool) {
    if !saved {
        eprintln!("{}", tray::status_text(&tray::Status::Error(tray::SAVE_FAILED.into())));
    }
}

/// history-eval <기록 파일> --et5 .. --kiwi .. : 오탐→ok, 적용→wrong 평가 세트를 같은 폴더 history-eval.tsv 로 쓰고 다시 판정해 요약한다.
fn history_eval(args: &[String]) -> Res<()> {
    let path = PathBuf::from(args.get(2).ok_or("사용법: history-eval <기록 파일> --et5 <폴더> --kiwi <폴더>")?);
    let mut checker = Checker::from_args(args)?;
    let mut set = vec!["label\ttext".to_string()];
    let (mut fp, mut fp_still, mut hit, mut hit_still) = (0, 0, 0, 0);
    for row in history::rows(&path) {
        let (label, sentence) = match row[4].as_str() {
            "오탐" => ("ok", &row[2]),
            "적용" => ("wrong", &row[2]),
            _ => continue,
        };
        let flagged = checker.review(sentence)?.is_some();
        if label == "ok" {
            fp += 1;
            fp_still += usize::from(flagged);
        } else {
            hit += 1;
            hit_still += usize::from(flagged);
        }
        set.push(format!("{label}\t{sentence}"));
    }
    std::fs::write(path.with_file_name("history-eval.tsv"), set.join("\n") + "\n")?;
    println!("오탐 {fp}개 중 지금도 걸림 {fp_still}개");
    println!("적용 {hit}개 중 지금도 잡음 {hit_still}개");
    Ok(())
}

fn suggest_cmd(args: &[String]) -> Res<()> {
    let mut checker = Checker::from_args(args)?;
    for line in std::io::stdin().lock().lines() {
        let items = checker.review(&line?)?.unwrap_or_default();
        let joined: Vec<String> = items.iter().map(|(w, f)| format!("{w}→{f}")).collect();
        println!("{}", joined.join("\t"));
    }
    Ok(())
}

/// 표준입력 줄 "고치기 전\t고친 뒤" → 바꿔 쓰기면 1, 교정이면 0. 확인용 (tests/test_rewrite_filter.py).
fn rewrite_cmd() -> Res<()> {
    for line in std::io::stdin().lock().lines() {
        let line = line?;
        let (before, after) = line.split_once('\t').ok_or("입력 줄 형식이 틀림 (고치기 전\t고친 뒤)")?;
        println!("{}", u8::from(rewrite::is_rewrite(before, after)));
    }
    Ok(())
}

/// 표준입력 줄 "커서\t글\t틀린 말\t고친 말" → "시작\t길이\t바꾼 글" 또는 "-". 확인용.
fn apply_cmd() -> Res<()> {
    for line in std::io::stdin().lock().lines() {
        let line = line?;
        let [cursor, text, wrong, fixed] = line.splitn(4, '\t').collect::<Vec<_>>()[..] else {
            return Err("입력 줄 형식이 틀림 (커서\t글\t틀린 말\t고친 말)".into());
        };
        match hint::apply_fix(text, cursor.parse()?, wrong, fixed) {
            Some((start, len, out)) => println!("{start}\t{len}\t{out}"),
            None => println!("-"),
        }
    }
    Ok(())
}

/// 표준입력 줄 "바랄 글\t칸의 지금 글"(줄바꿈은 \\n) → 적용이 실제로 됐으면 1, 아니면 0. 확인용.
fn apply_check_cmd() -> Res<()> {
    for line in std::io::stdin().lock().lines() {
        let line = line?.replace("\\n", "\n");
        let (expected, now) = line.split_once('\t').ok_or("입력 줄 형식이 틀림 (바랄 글\t지금 글)")?;
        println!("{}", u8::from(hint::applied(expected, now)));
    }
    Ok(())
}

/// place <어절 x,y,w,h|-> <칸 x,y,w,h|-> <화면 x,y,w,h> <말풍선 폭> <높이> → "bubble x y" 또는 "border"
fn place_cmd(args: &[String]) -> Res<()> {
    let [_, _, word, field, screen, bw, bh] = args else { return Err("사용법: place <어절> <칸> <화면> <폭> <높이>".into()) };
    let screen = hint::Rect::parse(screen).ok_or("화면 좌표 형식이 틀림")?;
    match hint::place(hint::Rect::parse(word), hint::Rect::parse(field), screen, bw.parse()?, bh.parse()?) {
        Some((x, y)) => println!("bubble {} {}", x.round(), y.round()),
        None => println!("border"),
    }
    Ok(())
}

/// 이 프로그램의 조상 프로세스 pid 들(launchd 제외). 맨 앞 앱이 이 안에 있으면(터미널, VS Code 메인 앱 등)
/// 그 칸은 판정하지 않는다. ponytail: tmux·데몬형 터미널처럼 조상이 launchd 로 끊기면 못 뺀다.
#[cfg(unix)]
fn own_pids() -> Vec<u32> {
    let Ok(out) = std::process::Command::new("ps").args(["-A", "-o", "pid=,ppid="]).output() else { return Vec::new() };
    let table: Vec<(u32, u32)> = String::from_utf8_lossy(&out.stdout)
        .lines()
        .filter_map(|l| {
            let mut it = l.split_whitespace();
            Some((it.next()?.parse().ok()?, it.next()?.parse().ok()?))
        })
        .collect();
    let mut chain = Vec::new();
    let mut pid = std::process::id();
    while let Some(&(_, ppid)) = table.iter().find(|(p, _)| *p == pid) {
        if ppid <= 1 || chain.contains(&ppid) {
            break;
        }
        chain.push(ppid);
        pid = ppid;
    }
    chain
}

fn fetch_cmd(args: &[String]) -> Res<()> {
    let manifest = std::fs::read_to_string(arg(args, "--manifest").ok_or("--manifest 파일이 필요함")?)?;
    let dir = arg(args, "--dir").ok_or("--dir 폴더가 필요함")?;
    fetch::ensure(&fetch::parse(&manifest)?, Path::new(&dir), &mut |i, n, name| eprintln!("모델 내려받는 중 ({i}/{n}): {name}"))
}

/// macOS: ~/Library/Application Support/spell-alarm/models, Windows: %LOCALAPPDATA%\spell-alarm\models
fn models_dir() -> Res<PathBuf> {
    if let Ok(dir) = std::env::var("SPELL_ALARM_MODELS") {
        return Ok(PathBuf::from(dir)); // 개발용: 이미 받아 둔 모델 폴더
    }
    Ok(history::data_dir().ok_or("홈 폴더를 알 수 없음")?.join("models"))
}

/// 메뉴 글 확인용: `menu <기록 폴더> <날짜> [--off] [--status 상태]`, 상태는 loading·downloading:i/n/이름·permission·apply-failed·error:글
fn menu_cmd(args: &[String]) -> Res<()> {
    let on = !args.iter().any(|a| a == "--off");
    let status = match arg(args, "--status").as_deref() {
        None => if on { tray::Status::Watching } else { tray::Status::Paused },
        Some("loading") => tray::Status::Loading,
        Some("permission") => tray::Status::NeedPermission,
        Some("apply-failed") => tray::Status::ApplyFailed,
        Some(s) if s.starts_with("error:") => tray::Status::Error(s[6..].into()),
        Some(s) if s.starts_with("downloading:") => {
            let mut p = s[12..].splitn(3, '/');
            let (i, n, name) = (p.next(), p.next(), p.next());
            tray::Status::Downloading { i: i.ok_or("i")?.parse()?, n: n.ok_or("n")?.parse()?, name: name.unwrap_or_default().into() }
        }
        Some(s) => return Err(format!("알 수 없는 상태: {s}").into()),
    };
    // 시작 전 상태이거나 --start-failed 면 아직 시작하지 않은 것
    let before = matches!(status, tray::Status::Loading | tray::Status::Downloading { .. } | tray::Status::NeedPermission);
    let started = !before && !args.iter().any(|a| a == "--start-failed");
    let mut state = tray::State { on, status, started };
    let data = Path::new(&args[2]);
    let mut modes = modes::Modes::load(data);
    let mut slack_reply = modes::slack_reply(data);
    for event in arg(args, "--events").unwrap_or_default().split(',').filter(|e| !e.is_empty()) {
        state = match event {
            "toggle" => state.toggle(),
            "ready" => state.ready(),
            "judged" => state.judged(),
            "save-fail" => state.saved(false),
            "save-ok" => state.saved(true),
            "spelling" | "spacing" => {
                modes = tray::flip(modes, event == "spelling");
                modes.save(data)?;
                state
            }
            "slack-reply" => {
                slack_reply = !slack_reply;
                modes::save_slack_reply(data, slack_reply)?;
                state
            }
            _ => return Err(format!("알 수 없는 사건: {event}").into()),
        };
    }
    let score = study::score(data, &args[3]);
    tray::menu_items(state.on, modes, slack_reply, score, &state.status).iter().for_each(|(t, _)| println!("{t}"));
    Ok(())
}

/// 칸 키(macOS `pid/앱/역할`, Windows `앱/종류`)에서 앱 이름
fn app_name(key: &str) -> &str {
    key.rsplit('/').nth(1).unwrap_or(key)
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().collect();
    #[cfg(windows)]
    if args.len() > 1 {
        // 창 없는 실행 파일이라, 하위 명령을 명령 창에서 부르면 그 창에 출력을 붙인다
        let _ = unsafe { windows::Win32::System::Console::AttachConsole(windows::Win32::System::Console::ATTACH_PARENT_PROCESS) };
    }
    let result: Result<(), Box<dyn std::error::Error>> = match args.get(1).map(String::as_str) {
        Some("prefilter") => std::io::stdin().lock().lines().try_for_each(|l| {
            println!("{}", prefilter::prefilter(&l?));
            Ok(())
        }),
        Some("secure") if args.len() == 5 => {
            println!("{}", u8::from(is_secure(&args[2], &args[3], args[4] == "1")));
            Ok(())
        }
        Some("judge") => judge(&args),
        Some("probe") => probe(),
        Some("watch") if args.iter().any(|a| a == "--stdin") => watch_stdin(&args),
        Some("fetch") => fetch_cmd(&args),
        Some("suggest") => suggest_cmd(&args),
        Some("rewrite") => rewrite_cmd(),
        Some("kind") => std::io::stdin().lock().lines().try_for_each(|l| {
            let l = l?;
            let (w, f) = l.split_once('\t').ok_or("입력 줄 형식이 틀림 (틀린 말\t고친 말)")?;
            println!("{}", if modes::is_spacing(w, f) { "spacing" } else { "spelling" });
            Ok(())
        }),
        Some("place") => place_cmd(&args),
        Some("bubble") => {
            let items: Vec<(String, String)> = std::io::stdin()
                .lock()
                .lines()
                .map_while(Result::ok)
                .filter_map(|l| l.split_once('\t').map(|(w, f)| (w.to_string(), f.to_string())))
                .collect();
            println!("{}", hint::bubble_text(&items));
            Ok(())
        }
        Some("apply") => apply_cmd(),
        Some("apply-check") => apply_check_cmd(),
        Some("history") if args.len() == 6 && args[2] == "react" => history::react(Path::new(&args[3]), &args[4], &args[5]).map_err(Into::into),
        Some("history-eval") => history_eval(&args),
        Some("score") if args.len() == 4 => {
            println!("{}", study::score(Path::new(&args[2]), &args[3]).map_or("-".into(), |s| s.to_string()));
            Ok(())
        }
        Some("notes") if args.len() == 3 => {
            study::notes(Path::new(&args[2])).iter().for_each(|n| println!("{}\t{}\t{}\t{}", n.pair, n.count, n.last, n.example));
            Ok(())
        }
        Some("study") if args.len() >= 3 => study_cmd(&args),
        Some("menu") if args.len() >= 4 => menu_cmd(&args),
        Some("diff") => std::io::stdin().lock().lines().try_for_each(|l| {
            let l = l?;
            let (orig, fixed) = l.split_once('\t').ok_or("입력 줄 형식이 틀림 (원문\t교정문)")?;
            let items = hint::changed(hint::word_diff(orig, fixed));
            let joined: Vec<String> = items.iter().map(|(w, f)| format!("{w}→{f}")).collect();
            println!("{}", if joined.is_empty() { "-".into() } else { joined.join("\t") });
            Ok(())
        }),
        #[cfg(unix)]
        Some("is-own") => {
            let own = own_pids();
            args[2..].iter().for_each(|p| println!("{}", u8::from(p.parse().is_ok_and(|p: u32| own.contains(&p)))));
            Ok(())
        }
        #[cfg(any(target_os = "macos", windows))]
        None => app::run(),
        Some("kiwi") => kiwi::Kiwi::load(&args[2]).map_err(Into::into).and_then(|k| {
            std::io::stdin().lock().lines().try_for_each(|l| {
                println!("{}", u8::from(k.has_typo(&prefilter::prefilter(&l?))?));
                Ok(())
            })
        }),
        Some("correct") => et5::Et5::load(&args[2]).and_then(|mut e| {
            std::io::stdin().lock().lines().try_for_each(|l| {
                println!("{}", e.correct(&prefilter::prefilter(&l?))?);
                Ok(())
            })
        }),
        _ => Err("사용법: spell-core prefilter | secure <역할> <서브롤> <0|1> | judge --et5 <폴더> --kiwi <폴더>".into()),
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("오류: {e}");
            ExitCode::FAILURE
        }
    }
}
