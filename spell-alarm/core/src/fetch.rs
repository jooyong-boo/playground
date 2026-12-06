//! 모델 내려받기. 목록(models.tsv 형식)의 파일이 없거나 SHA-256 이 다르면 임시 파일로 받아
//! 해시를 확인한 뒤 제자리로 옮긴다. 받기는 OS 기본 curl(macOS·Windows 10 1803+), 풀기는 tar 를 쓴다.
use sha2::{Digest, Sha256};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::process::{Child, Command};
use std::sync::Mutex;
use std::time::Duration;

/// 지금 내려받는 curl. 앱을 끌 때 cancel() 로 함께 끝낸다.
static CURL: Mutex<Option<Child>> = Mutex::new(None);
const CURL_POLL: Duration = Duration::from_millis(100);

pub const BUILTIN: &str = include_str!("../models.tsv");

type Res<T> = Result<T, Box<dyn std::error::Error>>;

pub struct Source {
    url: String,
    sha256: String,
    dest: String,
    /// tgz 면 (묶음 안 폴더, [(파일 이름, SHA-256)])
    unpack: Option<(String, Vec<(String, String)>)>,
}

/// 줄 형식: `file\t주소\tSHA\t놓을 곳` 또는 `tgz\t주소\tSHA\t놓을 폴더\t묶음 안 폴더\t이름=SHA,…`
pub fn parse(text: &str) -> Res<Vec<Source>> {
    let rows = text.lines().filter(|l| !l.trim().is_empty() && !l.starts_with('#'));
    rows.map(|line| {
        let c: Vec<&str> = line.split('\t').collect();
        let source = |unpack| Source { url: c[1].into(), sha256: c[2].into(), dest: c[3].into(), unpack };
        match (c[0], c.len()) {
            ("file", 4) => Ok(source(None)),
            ("tgz", 6) => {
                let files = c[5].split(',').map(|kv| kv.split_once('=').map(|(k, v)| (k.into(), v.into())));
                let files: Option<Vec<_>> = files.collect();
                Ok(source(Some((c[4].into(), files.ok_or("모델 목록의 파일 칸 형식이 틀림")?))))
            }
            _ => Err(format!("모델 목록 줄 형식이 틀림: {}", c[0]).into()),
        }
    })
    .collect()
}

fn sha256(path: &Path) -> io::Result<String> {
    let mut hasher = Sha256::new();
    let mut file = fs::File::open(path)?;
    let mut buf = vec![0u8; 1 << 20];
    loop {
        match io::Read::read(&mut file, &mut buf)? {
            0 => break,
            n => hasher.update(&buf[..n]),
        }
    }
    Ok(hasher.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

fn matches(path: &Path, expected: &str) -> bool {
    sha256(path).is_ok_and(|h| h == expected)
}

impl Source {
    fn is_ready(&self, dir: &Path) -> bool {
        match &self.unpack {
            None => matches(&dir.join(&self.dest), &self.sha256),
            Some((_, files)) => files.iter().all(|(name, sha)| matches(&dir.join(&self.dest).join(name), sha)),
        }
    }

    fn install(&self, dir: &Path, part: &Path) -> Res<()> {
        let child = quiet(Command::new("curl")).args(["-fL", "--progress-bar", "--connect-timeout", "15", "--speed-limit", "1024", "--speed-time", "30", "-o"]).arg(part).arg(&self.url).spawn()?;
        *CURL.lock().map_err(|_| "내려받기 잠금 오류")? = Some(child);
        let status = loop {
            let done = match CURL.lock().map_err(|_| "내려받기 잠금 오류")?.as_mut() {
                None => return Err("내려받기를 멈췄습니다".into()), // cancel() 이 가져감
                Some(c) => c.try_wait()?,
            };
            if let Some(status) = done {
                *CURL.lock().map_err(|_| "내려받기 잠금 오류")? = None;
                break status;
            }
            std::thread::sleep(CURL_POLL);
        };
        if !status.success() {
            return Err(format!("내려받기 실패 (curl 종료 코드 {:?})", status.code()).into());
        }
        if !matches(part, &self.sha256) {
            return Err("받은 파일의 SHA-256 이 맞지 않음".into());
        }
        let dest = dir.join(&self.dest);
        let Some((inner, files)) = &self.unpack else {
            fs::create_dir_all(dest.parent().unwrap_or(dir))?;
            return Ok(fs::rename(part, dest)?);
        };
        let unpack = dir.join(format!("{}.unpack", self.dest));
        let _ = fs::remove_dir_all(&unpack);
        fs::create_dir_all(&unpack)?;
        let result = (|| -> Res<()> {
            if !quiet(Command::new("tar")).arg("-xzf").arg(part).arg("-C").arg(&unpack).status()?.success() {
                return Err("묶음 풀기 실패".into());
            }
            let src = unpack.join(inner);
            if !files.iter().all(|(name, sha)| matches(&src.join(name), sha)) {
                return Err("풀린 파일의 SHA-256 이 맞지 않음".into());
            }
            let _ = fs::remove_dir_all(&dest);
            fs::rename(&src, &dest)?;
            Ok(())
        })();
        let _ = fs::remove_dir_all(&unpack);
        result
    }
}

/// Windows 창 없는 앱에서 콘솔 프로그램을 띄우면 새 콘솔 창이 뜨므로 막는다(CREATE_NO_WINDOW).
#[cfg(windows)]
fn quiet(mut cmd: Command) -> Command {
    std::os::windows::process::CommandExt::creation_flags(&mut cmd, 0x0800_0000);
    cmd
}

#[cfg(not(windows))]
fn quiet(cmd: Command) -> Command {
    cmd
}

/// 내려받던 curl 을 끝낸다(앱 종료 때). 남은 .part 는 다음 ensure 가 지운다.
/// ponytail: curl 을 띄운 직후·해시 확인·tar 푸는 중에 끄면 놓칠 수 있다(틈이 짧아 두었다).
pub fn cancel() {
    if let Some(mut child) = CURL.lock().ok().and_then(|mut c| c.take()) {
        let _ = child.kill();
        let _ = child.wait();
    }
}

/// 지난 실행에서 끊겨 남은 .part 파일·.unpack 폴더를 지운다. 못 지워도 시작은 막지 않는다(curl -o 가 덮어쓴다).
fn remove_leftovers(dir: &Path) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    for path in entries.flatten().map(|e| e.path()) {
        match path.extension().and_then(|e| e.to_str()) {
            Some("part") => drop(fs::remove_file(&path)),
            Some("unpack") => drop(fs::remove_dir_all(&path)),
            _ => {}
        }
    }
}

/// 빠졌거나 망가진 모델만 받는다. 실패하면 임시 파일을 지우고 오류를 돌려준다(다음 실행 때 다시 받는다).
/// `progress(i, n, 이름)` 은 받기 시작할 때마다 부른다(1부터).
pub fn ensure(sources: &[Source], dir: &Path, progress: &mut dyn FnMut(usize, usize, &str)) -> Res<()> {
    fs::create_dir_all(dir)?;
    remove_leftovers(dir);
    let missing: Vec<&Source> = sources.iter().filter(|s| !s.is_ready(dir)).collect();
    for (i, s) in missing.iter().enumerate() {
        progress(i + 1, missing.len(), &s.dest);
        let part: PathBuf = dir.join(format!("{}.part", s.dest.replace(['/', '\\'], "_")));
        let result = s.install(dir, &part);
        let _ = fs::remove_file(&part);
        result.map_err(|e| format!("{} 모델을 받지 못했습니다: {e}. 인터넷 연결을 확인하고 다시 실행하세요.", s.dest))?;
    }
    Ok(())
}
