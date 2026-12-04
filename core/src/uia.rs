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

impl Uia {
    /// 감시용 스냅숏: (칸 키, 글). 칸이 없거나 비밀번호 칸이면 None.
    pub fn snapshot(&self) -> Option<(String, String)> {
        let (app, kind, value) = self.read_focused().ok()?;
        Some((format!("{app}/{kind}"), value))
    }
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

/// 경고음 1회 + 맨 앞 창을 좌우로 흔든 뒤 제자리로 돌린다.
pub fn alert() {
    use windows::Win32::Foundation::RECT;
    use windows::Win32::System::Diagnostics::Debug::MessageBeep;
    use windows::Win32::UI::WindowsAndMessaging::{
        GetForegroundWindow, GetWindowRect, MB_ICONWARNING, SWP_NOACTIVATE, SWP_NOSIZE, SWP_NOZORDER, SetWindowPos,
    };
    unsafe {
        let _ = MessageBeep(MB_ICONWARNING);
        let hwnd = GetForegroundWindow();
        let mut r = RECT::default();
        if hwnd.is_invalid() || GetWindowRect(hwnd, &mut r).is_err() {
            return;
        }
        for dx in crate::SHAKE_DX {
            let _ = SetWindowPos(hwnd, None, r.left + dx, r.top, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
            std::thread::sleep(crate::SHAKE_STEP);
        }
    }
}
