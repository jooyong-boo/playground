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
mod kiwi;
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

/// 창 흔들기: 가로 이동량(px)과 한 번 움직인 뒤 기다리는 시간
pub(crate) const SHAKE_DX: [i32; 7] = [-12, 12, -9, 9, -5, 5, 0];
pub(crate) const SHAKE_STEP: Duration = Duration::from_millis(30);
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

    /// 판정할 문장들 중 오류가 하나라도 있으면 true
    fn any_error(&mut self, sentences: &[String]) -> Res<bool> {
        let mut found = false;
        for s in sentences {
            found |= self.check(s)?;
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
        let fresh = watcher.observe(now, field);
        let mut found = false;
        for s in &fresh {
            let flag = checker.check(s)?;
            writeln!(out, "판정\t{now}\t{}", u8::from(flag))?;
            found |= flag;
        }
        if found {
            writeln!(out, "알림\t{now}")?;
        }
    }
    Ok(())
}

fn fetch_cmd(args: &[String]) -> Res<()> {
    let manifest = std::fs::read_to_string(arg(args, "--manifest").ok_or("--manifest 파일이 필요함")?)?;
    let dir = arg(args, "--dir").ok_or("--dir 폴더가 필요함")?;
    fetch::ensure(&fetch::parse(&manifest)?, Path::new(&dir))
}

/// macOS: ~/Library/Application Support/spell-alarm/models, Windows: %LOCALAPPDATA%\spell-alarm\models
fn models_dir() -> Res<PathBuf> {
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
    #[cfg(windows)]
    let uia = uia::Uia::new()?;
    let mut watcher = watch::Watcher::default();
    let start = Instant::now();
    eprintln!("감시 중입니다. 맞춤법이 틀리면 경고음과 함께 창이 흔들립니다. 끝내려면 이 창을 닫거나 Ctrl+C 를 누르세요.");
    loop {
        let now = start.elapsed().as_millis() as u64;
        #[cfg(target_os = "macos")]
        let (snap, alert) = match ax::snapshot() {
            Some((pid, key, text)) => (Some((key, text)), Some(move || ax::alert(pid))),
            None => (None, None),
        };
        #[cfg(windows)]
        let (snap, alert) = (uia.snapshot(), Some(uia::alert));
        let fresh = watcher.observe(now, snap.as_ref().map(|(k, t)| (k.as_str(), t.as_str())));
        match checker.any_error(&fresh) {
            Ok(true) => alert.into_iter().for_each(|a| a()),
            Ok(false) => {}
            Err(_) => eprintln!("판정 중 오류가 나서 이번 문장은 건너뜁니다."), // 오류 내용에 글이 섞일 수 있어 쓰지 않는다
        }
        std::thread::sleep(POLL);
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
