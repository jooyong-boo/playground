//! 맞춤법 판정 엔진 확인용 실행 파일 (2단계-1).
//! 하위 명령:
//!   prefilter                         표준입력 줄마다 거른 글을 출력
//!   secure <역할> <서브롤> <0|1>       읽지 않을 입력 칸이면 1
//!   kiwi <폴더> / correct <폴더>       엔진 하나씩 (비교용)
//!   probe                             1초마다 맨 앞 앱 입력 칸을 읽어 길이·앞 20자 출력 (확인용만)
//!   judge --et5 <폴더> --kiwi <폴더>   줄마다 "판정(0|1)\t밀리초", 끝에 "rss_mb\t값"
//! 판정한 글은 어디에도 저장하지 않는다(표준출력에는 판정·시간만).
#[cfg(target_os = "macos")]
mod ax;
mod et5;
mod kiwi;
mod prefilter;
#[cfg(windows)]
mod uia;

use std::io::{BufRead, Write};
use std::process::ExitCode;
use std::time::Instant;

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

fn judge(args: &[String]) -> Result<(), Box<dyn std::error::Error>> {
    let et5_dir = arg(args, "--et5").ok_or("--et5 폴더가 필요함")?;
    let kiwi_dir = arg(args, "--kiwi").ok_or("--kiwi 폴더가 필요함")?;
    let kiwi = kiwi::Kiwi::load(&kiwi_dir)?;
    let mut et5 = et5::Et5::load(&et5_dir)?;
    let mut check = |raw: &str| -> Result<bool, Box<dyn std::error::Error>> {
        let text = prefilter::prefilter(raw);
        if text.is_empty() {
            return Ok(false);
        }
        Ok(kiwi.has_typo(&text)? || prefilter::normalize(&text) != prefilter::normalize(&et5.correct(&text)?))
    };
    check("고마워 잘 받았어")?; // 워밍업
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
