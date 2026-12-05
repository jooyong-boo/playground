//! 맞춤법 판정 엔진 확인용 실행 파일 (2단계-1).
//! 하위 명령:
//!   prefilter                         표준입력 줄마다 거른 글을 출력
//!   secure <역할> <서브롤> <0|1>       읽지 않을 입력 칸이면 1
//!   kiwi <폴더> / correct <폴더>       엔진 하나씩 (비교용)
//!   probe                             1초마다 맨 앞 앱 입력 칸을 읽어 길이·앞 20자 출력 (확인용만)
//!   judge --et5 <폴더> --kiwi <폴더>   줄마다 "판정(0|1)\t밀리초", 끝에 "rss_mb\t값"
//!   watch --stdin --et5 <폴더> --kiwi <폴더>   가짜 입력 칸으로 감시 규칙 확인 (tests/test_watch.py)
//!   fetch --manifest <파일> --dir <폴더>       모델 내려받기 확인
//!   (인자 없음)                       앱: 모델 내려받기 → (macOS) 권한 안내 → 감시·알림
//! 판정한 글은 어디에도 저장하지 않는다(표준출력에는 판정·시간만).
#[cfg(target_os = "macos")]
mod ax;
mod et5;
mod fetch;
mod hint;
mod kiwi;
#[cfg(target_os = "macos")]
mod overlay_mac;
#[cfg(windows)]
mod overlay_win;
#[cfg(target_os = "macos")]
mod permission;
mod prefilter;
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
}

impl Checker {
    fn load(et5_dir: &str, kiwi_dir: &str) -> Res<Self> {
        let mut checker = Self { kiwi: kiwi::Kiwi::load(kiwi_dir)?, et5: et5::Et5::load(et5_dir)? };
        checker.check(WARMUP)?;
        Ok(checker)
    }

    fn from_args(args: &[String]) -> Res<Self> {
        let et5_dir = arg(args, "--et5").ok_or("--et5 폴더가 필요함")?;
        let kiwi_dir = arg(args, "--kiwi").ok_or("--kiwi 폴더가 필요함")?;
        Self::load(&et5_dir, &kiwi_dir)
    }

    fn check(&mut self, raw: &str) -> Res<bool> {
        let text = prefilter::prefilter(raw);
        if text.is_empty() {
            return Ok(false);
        }
        Ok(self.kiwi.has_typo(&text)? || prefilter::normalize(&text) != prefilter::normalize(&self.et5.correct(&text)?))
    }

    /// 오류면 Some(틀린 말 → 고친 말 목록), 아니면 None. et5 가 고친 어절을 먼저, 없으면 Kiwi 가 고친 형태.
    fn review(&mut self, raw: &str) -> Res<Option<Vec<(String, String)>>> {
        let text = prefilter::prefilter(raw);
        if text.is_empty() {
            return Ok(None);
        }
        let fixed = self.et5.correct(&text)?;
        if prefilter::normalize(&text) != prefilter::normalize(&fixed) {
            return Ok(Some(hint::word_diff(&text, &fixed)));
        }
        let typos = self.kiwi.typos(&text)?;
        Ok((!typos.is_empty()).then(|| hint::kiwi_fixes(&text, &typos)))
    }

    /// 판정할 문장들 중 오류가 있으면 Some(모든 틀린 말 → 고친 말)
    fn review_all(&mut self, sentences: &[String]) -> Res<Option<Vec<(String, String)>>> {
        let mut found: Option<Vec<(String, String)>> = None;
        for s in sentences {
            if let Some(items) = self.review(s)? {
                found.get_or_insert_with(Vec::new).extend(items);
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
        let mut found: Option<Vec<(String, String)>> = None;
        for s in &watcher.observe(now, field) {
            let items = checker.review(s)?;
            writeln!(out, "판정\t{now}\t{}", u8::from(items.is_some()))?;
            if let Some(items) = items {
                found.get_or_insert_with(Vec::new).extend(items);
            }
        }
        if let Some(items) = found
            && let Some((k, t)) = field
            && !shown.as_ref().is_some_and(|h| h.covers(k, &items))
        {
            writeln!(out, "알림\t{now}")?;
            shown = Some(hint::Shown { key: k.into(), text: t.into(), items });
        }
    }
    Ok(())
}

/// 표준입력 문장마다 "틀린말→고친말" 을 탭으로 이어 출력 (맞으면 빈 줄). 확인용.
fn suggest_cmd(args: &[String]) -> Res<()> {
    let mut checker = Checker::from_args(args)?;
    for line in std::io::stdin().lock().lines() {
        let items = checker.review(&line?)?.unwrap_or_default();
        let joined: Vec<String> = items.iter().map(|(w, f)| format!("{w}→{f}")).collect();
        println!("{}", joined.join("\t"));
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
    fetch::ensure(&fetch::parse(&manifest)?, Path::new(&dir))
}

/// macOS: ~/Library/Application Support/spell-alarm/models, Windows: %LOCALAPPDATA%\spell-alarm\models
fn models_dir() -> Res<PathBuf> {
    if let Ok(dir) = std::env::var("SPELL_ALARM_MODELS") {
        return Ok(PathBuf::from(dir)); // 개발용: 이미 받아 둔 모델 폴더
    }
    let base = if cfg!(windows) {
        PathBuf::from(std::env::var("LOCALAPPDATA")?)
    } else {
        PathBuf::from(std::env::var("HOME")?).join("Library/Application Support")
    };
    Ok(base.join("spell-alarm").join("models"))
}

fn run_app() -> Res<()> {
    let dir = models_dir()?;
    fetch::ensure(&fetch::parse(fetch::BUILTIN)?, &dir)?;
    #[cfg(target_os = "macos")]
    permission::wait_for_permission()?;
    eprintln!("모델을 불러오는 중…");
    let mut checker = Checker::load(&dir.join("et5").to_string_lossy(), &dir.join("kiwi").to_string_lossy())?;
    #[cfg(target_os = "macos")]
    let (overlay, own) = (overlay_mac::Overlay::new()?, own_pids());
    #[cfg(windows)]
    let (overlay, uia) = (overlay_win::Overlay::new()?, uia::Uia::new()?);
    let mut watcher = watch::Watcher::default();
    let mut shown: Option<hint::Shown> = None;
    let start = Instant::now();
    eprintln!("감시 중입니다. 맞춤법이 틀리면 경고음과 함께 틀린 곳 아래에 고칠 말을 띄웁니다. 끝내려면 이 창을 닫거나 Ctrl+C 를 누르세요.");
    loop {
        let now = start.elapsed().as_millis() as u64;
        #[cfg(target_os = "macos")]
        let snap = ax::snapshot().filter(|(pid, _, _)| !own.contains(&(*pid as u32)));
        #[cfg(target_os = "macos")]
        let (pid, field) = (snap.as_ref().map(|s| s.0), snap.as_ref().map(|(_, k, t)| (k.as_str(), t.as_str())));
        #[cfg(windows)]
        let snap = uia.snapshot();
        #[cfg(windows)]
        let field = snap.as_ref().map(|(k, t)| (k.as_str(), t.as_str()));
        if shown.as_ref().is_some_and(|h| h.expired(field)) {
            overlay.hide();
            shown = None;
        }
        // 말풍선을 틀린 어절(첫 항목) 아래에 띄운다
        let show = |items: &[(String, String)]| {
            let needle = items.first().map(|(w, _)| w.as_str()).unwrap_or_default();
            #[cfg(target_os = "macos")]
            let (word, area) = pid.map_or((None, None), |p| ax::locate(p, needle));
            #[cfg(windows)]
            let (word, area) = uia.locate(needle);
            overlay.show(items, word, area);
        };
        match checker.review_all(&watcher.observe(now, field)) {
            Ok(Some(items)) if field.is_some_and(|(k, _)| !shown.as_ref().is_some_and(|h| h.covers(k, &items))) => {
                #[cfg(target_os = "macos")]
                ax::beep();
                #[cfg(windows)]
                uia::beep();
                show(&items);
                shown = field.map(|(k, t)| hint::Shown { key: k.into(), text: t.into(), items });
            }
            Ok(_) => {}
            Err(_) => eprintln!("판정 중 오류가 나서 이번 문장은 건너뜁니다."), // 오류 내용에 글이 섞일 수 있어 쓰지 않는다
        }
        match overlay.pump(POLL) {
            Some(hint::Action::Apply(i)) if shown.as_ref().is_some_and(|h| i < h.items.len()) => {
                let Some(h) = shown.as_mut() else { continue };
                let (wrong, fixed) = h.items.remove(i);
                #[cfg(target_os = "macos")]
                let done = pid.is_some_and(|p| ax::apply_fix(p, &wrong, &fixed));
                #[cfg(windows)]
                let done = uia.apply_fix(&wrong, &fixed);
                if !done {
                    eprintln!("이 칸에서는 글을 바꾸지 못했습니다. 직접 고쳐 주세요.");
                }
                if h.items.is_empty() {
                    overlay.hide();
                    shown = None;
                } else {
                    show(&h.items);
                }
            }
            Some(_) => {
                overlay.hide();
                shown = None;
            }
            None => {}
        }
    }
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().collect();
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
        #[cfg(unix)]
        Some("is-own") => {
            let own = own_pids();
            args[2..].iter().for_each(|p| println!("{}", u8::from(p.parse().is_ok_and(|p: u32| own.contains(&p)))));
            Ok(())
        }
        None => run_app(),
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
