//! macOS 접근성 API 로 맨 앞 앱의 입력 칸을 읽는다 (spikes/ax_probe.py 이식, 추가 크레이트 없이 직접 연결).
use std::ffi::{CString, c_char, c_void};

type CFRef = *const c_void;

#[link(name = "CoreFoundation", kind = "framework")]
unsafe extern "C" {
    static kCFBooleanTrue: CFRef;
    fn CFStringCreateWithCString(alloc: CFRef, s: *const c_char, encoding: u32) -> CFRef;
    fn CFStringGetLength(s: CFRef) -> isize;
    fn CFStringGetMaximumSizeForEncoding(len: isize, encoding: u32) -> isize;
    fn CFStringGetCString(s: CFRef, buf: *mut c_char, size: isize, encoding: u32) -> u8;
    fn CFStringGetTypeID() -> usize;
    fn CFGetTypeID(r: CFRef) -> usize;
    fn CFRelease(r: CFRef);
    fn CFArrayGetCount(a: CFRef) -> isize;
    fn CFArrayGetValueAtIndex(a: CFRef, i: isize) -> CFRef;
    fn CFDictionaryGetValue(d: CFRef, key: CFRef) -> CFRef;
    fn CFNumberGetValue(n: CFRef, kind: isize, out: *mut i64) -> u8;
}

#[link(name = "ApplicationServices", kind = "framework")]
unsafe extern "C" {
    fn AXIsProcessTrusted() -> u8;
    fn AXUIElementCreateApplication(pid: i32) -> CFRef;
    fn AXUIElementCopyAttributeValue(el: CFRef, attr: CFRef, out: *mut CFRef) -> i32;
    fn AXUIElementSetAttributeValue(el: CFRef, attr: CFRef, value: CFRef) -> i32;
    fn CGWindowListCopyWindowInfo(option: u32, relative_to: u32) -> CFRef;
}

const UTF8: u32 = 0x0800_0100;
const NUMBER_SINT64: isize = 4;
const ON_SCREEN_ONLY: u32 = 1;
const EXCLUDE_DESKTOP: u32 = 16;
const NORMAL_WINDOW_LAYER: i64 = 0;

/// 만든 CF 객체를 다 쓰면 놓는다.
struct Owned(CFRef);
impl Drop for Owned {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe { CFRelease(self.0) }
        }
    }
}

fn cfstr(s: &str) -> Owned {
    let c = CString::new(s).unwrap();
    Owned(unsafe { CFStringCreateWithCString(std::ptr::null(), c.as_ptr(), UTF8) })
}

fn to_string(r: CFRef) -> Option<String> {
    if r.is_null() || unsafe { CFGetTypeID(r) != CFStringGetTypeID() } {
        return None;
    }
    let size = unsafe { CFStringGetMaximumSizeForEncoding(CFStringGetLength(r), UTF8) } + 1;
    let mut buf = vec![0u8; size as usize];
    if unsafe { CFStringGetCString(r, buf.as_mut_ptr().cast(), size, UTF8) } == 0 {
        return None;
    }
    let end = buf.iter().position(|&b| b == 0).unwrap_or(buf.len());
    String::from_utf8(buf[..end].to_vec()).ok()
}

fn number(dict: CFRef, key: &str) -> Option<i64> {
    let v = unsafe { CFDictionaryGetValue(dict, cfstr(key).0) };
    let mut out = 0i64;
    (!v.is_null() && unsafe { CFNumberGetValue(v, NUMBER_SINT64, &mut out) } != 0).then_some(out)
}

fn attr(el: CFRef, name: &str) -> Owned {
    let mut out: CFRef = std::ptr::null();
    if unsafe { AXUIElementCopyAttributeValue(el, cfstr(name).0, &mut out) } != 0 {
        out = std::ptr::null();
    }
    Owned(out)
}

pub fn is_trusted() -> bool {
    unsafe { AXIsProcessTrusted() != 0 }
}

/// 맨 앞 앱 (pid, 이름). NSWorkspace 는 이벤트 루프 없이는 처음 값에 멈춰 창 순서로 찾는다.
pub fn front_app() -> Option<(i32, String)> {
    let windows = Owned(unsafe { CGWindowListCopyWindowInfo(ON_SCREEN_ONLY | EXCLUDE_DESKTOP, 0) });
    if windows.0.is_null() {
        return None;
    }
    (0..unsafe { CFArrayGetCount(windows.0) }).find_map(|i| {
        let w = unsafe { CFArrayGetValueAtIndex(windows.0, i) };
        (number(w, "kCGWindowLayer")? == NORMAL_WINDOW_LAYER).then(|| {
            let pid = number(w, "kCGWindowOwnerPID")? as i32;
            let name = to_string(unsafe { CFDictionaryGetValue(w, cfstr("kCGWindowOwnerName").0) }).unwrap_or_default();
            Some((pid, name))
        })?
    })
}

fn is_chrome(pid: i32) -> bool {
    let mut buf = vec![0u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
    let n = unsafe { libc::proc_pidpath(pid, buf.as_mut_ptr().cast(), buf.len() as u32) };
    n > 0 && String::from_utf8_lossy(&buf[..n as usize]).contains("/Google Chrome.app/")
}

/// Ok(역할, 값) 또는 Err(실패 단계). 실패 단계에는 글 내용을 담지 않는다.
pub fn read_focused(pid: i32) -> Result<(String, String), String> {
    let app = Owned(unsafe { AXUIElementCreateApplication(pid) });
    // Electron(Slack 등)·Chrome 은 요청해야 접근성 트리를 연다
    let flag = if is_chrome(pid) { "AXEnhancedUserInterface" } else { "AXManualAccessibility" };
    unsafe { AXUIElementSetAttributeValue(app.0, cfstr(flag).0, kCFBooleanTrue) };
    let el = attr(app.0, "AXFocusedUIElement");
    if el.0.is_null() {
        return Err("포커스 요소 없음".into());
    }
    let role = to_string(attr(el.0, "AXRole").0).unwrap_or_default();
    let subrole = to_string(attr(el.0, "AXSubrole").0).unwrap_or_default();
    if crate::is_secure(&role, &subrole, false) {
        return Err(format!("비밀번호 칸이라 읽지 않음 (role={role}, subrole={subrole})"));
    }
    to_string(attr(el.0, "AXValue").0).map(|value| (role.clone(), value)).ok_or(format!("값 없음 (role={role}, subrole={subrole})"))
}
