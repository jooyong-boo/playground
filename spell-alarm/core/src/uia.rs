//! Windows UI Automation 으로 포커스된 입력 칸을 읽는다 (macOS ax.rs 와 같은 역할).
use windows::Win32::Foundation::CloseHandle;
use windows::Win32::System::Com::{CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx};
use windows::Win32::System::Threading::{OpenProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW};
use windows::Win32::UI::Accessibility::{
    CUIAutomation, IUIAutomation, IUIAutomationTextPattern, IUIAutomationValuePattern, UIA_TextPatternId, UIA_ValuePatternId,
};
use windows::core::PWSTR;

pub struct Uia(IUIAutomation);

impl Uia {
    pub fn new() -> windows::core::Result<Self> {
        unsafe {
            CoInitializeEx(None, COINIT_MULTITHREADED).ok()?;
            Ok(Self(CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER)?))
        }
    }

    /// Ok((앱 이름, 칸 종류, 값)) 또는 Err(실패 단계). 실패 단계에는 글 내용을 담지 않는다.
    pub fn read_focused(&self) -> Result<(String, String, String), String> {
        unsafe {
            let el = self.0.GetFocusedElement().map_err(|_| "포커스 요소 없음".to_string())?;
            let app = process_name(el.CurrentProcessId().unwrap_or(0));
            let kind = el.CurrentLocalizedControlType().map(|b| String::from_utf16_lossy(&b)).unwrap_or_default();
            let is_password = el.CurrentIsPassword().map(|b| b.as_bool()).unwrap_or(true);
            if crate::is_secure("", "", is_password) {
                return Err(format!("{app}: 비밀번호 칸이라 읽지 않음"));
            }
            // 한 줄 칸은 ValuePattern, 여러 줄 편집기(Slack·Chrome contenteditable 등)는 TextPattern 으로 읽힌다
            let value = el
                .GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
                .and_then(|p| p.CurrentValue())
                .map(|b| String::from_utf16_lossy(&b))
                .ok()
                .filter(|v| !v.is_empty())
                .or_else(|| {
                    el.GetCurrentPatternAs::<IUIAutomationTextPattern>(UIA_TextPatternId)
                        .and_then(|p| p.DocumentRange())
                        .and_then(|r| r.GetText(-1))
                        .map(|b| String::from_utf16_lossy(&b))
                        .ok()
                });
            value.map(|v| (app.clone(), kind.clone(), v)).ok_or(format!("{app}: 값 없음 (종류={kind})"))
        }
    }
}

/// 콘솔(이 프로그램이 도는 창)은 판정하지 않는다: 자기 안내 문장을 판정해 알리는 일 방지
const CONSOLE_HOSTS: [&str; 5] = ["conhost.exe", "OpenConsole.exe", "WindowsTerminal.exe", "cmd.exe", "powershell.exe"];

impl Uia {
    /// 감시용 스냅숏: (칸 키, 글). 칸이 없거나 비밀번호 칸·콘솔이면 None.
    pub fn snapshot(&self) -> Option<(String, String)> {
        let (app, kind, value) = self.read_focused().ok()?;
        if CONSOLE_HOSTS.iter().any(|h| h.eq_ignore_ascii_case(&app)) {
            return None;
        }
        Some((format!("{app}/{kind}"), value))
    }

    /// 포커스된 입력 칸에서 needle(틀린 어절)의 화면 영역과 입력 칸 영역. 못 얻으면 None.
    pub fn locate(&self, needle: &str) -> (Option<crate::hint::Rect>, Option<crate::hint::Rect>) {
        use windows::Win32::System::Ole::{SafeArrayAccessData, SafeArrayDestroy, SafeArrayGetUBound, SafeArrayUnaccessData};
        let rect = |x: f64, y: f64, w: f64, h: f64| (w > 0.0 && h > 0.0).then_some(crate::hint::Rect { x, y, w, h });
        unsafe {
            let Ok(el) = self.0.GetFocusedElement() else { return (None, None) };
            if el.CurrentIsPassword().map(|b| b.as_bool()).unwrap_or(true) {
                return (None, None);
            }
            let field = el.CurrentBoundingRectangle().ok().and_then(|r| {
                rect(r.left as f64, r.top as f64, (r.right - r.left) as f64, (r.bottom - r.top) as f64)
            });
            let word = (|| {
                let range = el
                    .GetCurrentPatternAs::<IUIAutomationTextPattern>(UIA_TextPatternId)
                    .ok()?
                    .DocumentRange()
                    .ok()?
                    .FindText(&windows::core::BSTR::from(needle), true, false)
                    .ok()?;
                let arr = range.GetBoundingRectangles().ok()?;
                let n = SafeArrayGetUBound(arr, 1).map_or(0, |u| u + 1) as usize;
                let mut data: *mut core::ffi::c_void = std::ptr::null_mut();
                let first = if n >= 4 && SafeArrayAccessData(arr, &mut data).is_ok() {
                    let v = std::slice::from_raw_parts(data as *const f64, 4);
                    let r = rect(v[0], v[1], v[2], v[3]);
                    let _ = SafeArrayUnaccessData(arr);
                    r
                } else {
                    None
                };
                let _ = SafeArrayDestroy(arr);
                first
            })();
            (word, field)
        }
    }

    /// [적용]: 포커스 칸에서 커서 앞쪽 가장 가까운 wrong(앞에 없으면 첫 자리)을 선택하고 fixed 를 키 입력으로 친다.
    /// 글은 바꿀 때만 쓰고 어디에도 남기지 않는다.
    pub fn apply_fix(&self, wrong: &str, fixed: &str) -> bool {
        use windows::Win32::UI::Accessibility::{TextPatternRangeEndpoint_End, TextPatternRangeEndpoint_Start};
        let needle = windows::core::BSTR::from(wrong);
        let found = unsafe {
            (|| {
                let el = self.0.GetFocusedElement().ok()?;
                if el.CurrentIsPassword().map(|b| b.as_bool()).unwrap_or(true) {
                    return None;
                }
                let doc = el.GetCurrentPatternAs::<IUIAutomationTextPattern>(UIA_TextPatternId).ok()?.DocumentRange().ok()?;
                let caret = el
                    .GetCurrentPatternAs::<IUIAutomationTextPattern>(UIA_TextPatternId)
                    .ok()?
                    .GetSelection()
                    .ok()
                    .and_then(|s| s.GetElement(0).ok());
                let before = caret.and_then(|c| {
                    let r = doc.Clone().ok()?;
                    r.MoveEndpointByRange(TextPatternRangeEndpoint_End, &c, TextPatternRangeEndpoint_Start).ok()?;
                    r.FindText(&needle, true, false).ok()
                });
                before.or_else(|| doc.FindText(&needle, false, false).ok())
            })()
        };
        let (Some(range), Some(before)) = (found, self.focused_text()) else { return false };
        if unsafe { range.Select() }.is_err() {
            return false; // 선택을 못 하면 엉뚱한 자리에 칠 수 있어 그만둔다
        }
        type_text(fixed);
        std::thread::sleep(SETTLE);
        // 칸 글이 실제로 틀린 말 하나만 고친 말로 바뀌었을 때만 적용으로 친다
        self.focused_text().is_some_and(|after| crate::hint::replaced_one(&before, &after, wrong, fixed))
    }

    /// 포커스 칸의 글 전체(TextPattern). 비밀번호 칸이거나 못 읽으면 None.
    fn focused_text(&self) -> Option<String> {
        unsafe {
            let el = self.0.GetFocusedElement().ok()?;
            if el.CurrentIsPassword().map(|b| b.as_bool()).unwrap_or(true) {
                return None;
            }
            let text = el.GetCurrentPatternAs::<IUIAutomationTextPattern>(UIA_TextPatternId).ok()?.DocumentRange().ok()?.GetText(-1).ok()?;
            Some(String::from_utf16_lossy(&text))
        }
    }
}

/// 키 입력을 친 뒤 앱이 글을 반영할 때까지 기다리는 시간
const SETTLE: std::time::Duration = std::time::Duration::from_millis(250);

/// 선택한 자리에 글자를 유니코드 키 입력으로 친다(포커스 칸으로 간다).
fn type_text(text: &str) {
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP, KEYEVENTF_UNICODE, SendInput, VIRTUAL_KEY,
    };
    let key = |unit: u16, up: bool| INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: VIRTUAL_KEY(0),
                wScan: unit,
                dwFlags: if up { KEYEVENTF_UNICODE | KEYEVENTF_KEYUP } else { KEYEVENTF_UNICODE },
                ..Default::default()
            },
        },
    };
    let inputs: Vec<INPUT> = text.encode_utf16().flat_map(|u| [key(u, false), key(u, true)]).collect();
    unsafe { SendInput(&inputs, size_of::<INPUT>() as i32) };
}

fn process_name(pid: i32) -> String {
    unsafe {
        let Ok(h) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid as u32) else { return "?".into() };
        let mut buf = [0u16; 260];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(h, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut len).is_ok();
        let _ = CloseHandle(h);
        if !ok {
            return "?".into();
        }
        let path = String::from_utf16_lossy(&buf[..len as usize]);
        path.rsplit('\\').next().unwrap_or("?").to_string()
    }
}

