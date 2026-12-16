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
    static kCFTypeDictionaryKeyCallBacks: u8;
    static kCFTypeDictionaryValueCallBacks: u8;
    fn CFDictionaryCreate(alloc: CFRef, keys: *const CFRef, values: *const CFRef, n: isize, kcb: *const u8, vcb: *const u8) -> CFRef;
}

#[link(name = "ApplicationServices", kind = "framework")]
unsafe extern "C" {
    fn AXIsProcessTrusted() -> u8;
    static kAXTrustedCheckOptionPrompt: CFRef;
    fn AXIsProcessTrustedWithOptions(options: CFRef) -> u8;
    fn AXUIElementCreateApplication(pid: i32) -> CFRef;
    fn AXUIElementCreateSystemWide() -> CFRef;
    fn AXUIElementGetPid(el: CFRef, pid: *mut i32) -> i32;
    fn AXUIElementCopyAttributeValue(el: CFRef, attr: CFRef, out: *mut CFRef) -> i32;
    fn AXUIElementSetAttributeValue(el: CFRef, attr: CFRef, value: CFRef) -> i32;
    fn CGWindowListCopyWindowInfo(option: u32, relative_to: u32) -> CFRef;
    fn AXValueCreate(kind: u32, value: *const c_void) -> CFRef;
    fn AXValueGetValue(value: CFRef, kind: u32, out: *mut c_void) -> u8;
    fn CGEventCreateKeyboardEvent(source: CFRef, keycode: u16, down: bool) -> CFRef;
    fn CGEventKeyboardSetUnicodeString(event: CFRef, len: usize, chars: *const u16);
    fn CGEventPost(tap: u32, event: CFRef);
    fn AXUIElementCopyParameterizedAttributeValue(el: CFRef, attr: CFRef, param: CFRef, out: *mut CFRef) -> i32;
}

const UTF8: u32 = 0x0800_0100;
const NUMBER_SINT64: isize = 4;
const ON_SCREEN_ONLY: u32 = 1;
const EXCLUDE_DESKTOP: u32 = 16;
const NORMAL_WINDOW_LAYER: i64 = 0;
const AX_VALUE_CGPOINT: u32 = 1;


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

/// 시스템에 권한을 요청한다: 손쉬운 사용 목록에 앱이 (꺼진 채로) 올라오고 시스템 권한 창이 뜬다.
pub fn request_trust() {
    unsafe {
        let keys = [kAXTrustedCheckOptionPrompt];
        let values = [kCFBooleanTrue];
        let options = Owned(CFDictionaryCreate(
            std::ptr::null(),
            keys.as_ptr(),
            values.as_ptr(),
            1,
            &raw const kCFTypeDictionaryKeyCallBacks,
            &raw const kCFTypeDictionaryValueCallBacks,
        ));
        AXIsProcessTrustedWithOptions(options.0);
    }
}

/// 맨 앞 앱 (pid, 이름). 시스템이 아는 입력 중인 앱(AXFocusedApplication)을 먼저 쓰고,
/// 못 얻으면 창 겹침 순서로 찾는다(NSWorkspace 는 이벤트 루프 없이는 처음 값에 멈춘다).
pub fn front_app() -> Option<(i32, String)> {
    focused_app().or_else(front_window_app)
}

fn focused_app() -> Option<(i32, String)> {
    let system = Owned(unsafe { AXUIElementCreateSystemWide() });
    let app = attr(system.0, "AXFocusedApplication");
    let mut pid = 0;
    if app.0.is_null() || unsafe { AXUIElementGetPid(app.0, &mut pid) } != 0 {
        return None;
    }
    let name = to_string(attr(app.0, "AXTitle").0).unwrap_or_default();
    Some((pid, name))
}

fn front_window_app() -> Option<(i32, String)> {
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

/// 감시용 스냅숏: 맨 앞 앱 입력 칸의 (pid, 칸 키, 글). 칸이 없거나 비밀번호 칸이면 None.
pub fn snapshot() -> Option<(i32, String, String)> {
    let (pid, name) = front_app()?;
    let (role, value) = read_focused(pid).ok()?;
    Some((pid, format!("{pid}/{name}/{role}"), value))
}

#[repr(C)]
#[derive(Default)]
struct Point {
    x: f64,
    y: f64,
}

#[repr(C)]
#[derive(Default)]
struct Size {
    w: f64,
    h: f64,
}

#[repr(C)]
#[derive(Default)]
struct CgRect {
    origin: Point,
    size: Size,
}

#[repr(C)]
#[derive(Default)]
struct CfRange {
    location: isize,
    length: isize,
}

const AX_VALUE_CGSIZE: u32 = 2;
const AX_VALUE_CGRECT: u32 = 3;
const AX_VALUE_CFRANGE: u32 = 4;

fn ax_value<T: Default>(v: &Owned, kind: u32) -> Option<T> {
    let mut out = T::default();
    (!v.0.is_null() && unsafe { AXValueGetValue(v.0, kind, (&raw mut out).cast()) } != 0).then_some(out)
}

fn nonzero(x: f64, y: f64, w: f64, h: f64) -> Option<crate::hint::Rect> {
    (w > 0.0 && h > 0.0).then_some(crate::hint::Rect { x, y, w, h })
}

/// 맨 앞 앱 입력 칸에서 needle(틀린 어절)의 화면 영역과 입력 칸 영역. 못 얻으면 None.
/// 위치를 셀 때만 글을 쓰고 어디에도 남기지 않는다.
pub fn locate(pid: i32, needle: &str) -> (Option<crate::hint::Rect>, Option<crate::hint::Rect>) {
    let Ok((_, value)) = read_focused(pid) else { return (None, None) };
    let app = Owned(unsafe { AXUIElementCreateApplication(pid) });
    let el = attr(app.0, "AXFocusedUIElement");
    if el.0.is_null() {
        return (None, None);
    }
    let field = ax_value::<Point>(&attr(el.0, "AXPosition"), AX_VALUE_CGPOINT)
        .zip(ax_value::<Size>(&attr(el.0, "AXSize"), AX_VALUE_CGSIZE))
        .and_then(|(p, s)| nonzero(p.x, p.y, s.w, s.h));
    let word = value.rfind(needle).and_then(|i| {
        let range = CfRange { location: value[..i].encode_utf16().count() as isize, length: needle.encode_utf16().count() as isize };
        let range = Owned(unsafe { AXValueCreate(AX_VALUE_CFRANGE, (&raw const range).cast()) });
        let mut out: CFRef = std::ptr::null();
        let key = cfstr("AXBoundsForRange");
        if unsafe { AXUIElementCopyParameterizedAttributeValue(el.0, key.0, range.0, &mut out) } != 0 {
            return None;
        }
        let r = ax_value::<CgRect>(&Owned(out), AX_VALUE_CGRECT)?;
        nonzero(r.origin.x, r.origin.y, r.size.w, r.size.h)
    });
    (word, field)
}

const HID_EVENT_TAP: u32 = 0;
/// 한 번의 키 이벤트에 실을 수 있는 글자 수(UTF-16)
const TYPE_CHUNK: usize = 20;
/// 바꾼 뒤 앱이 글을 반영(또는 되돌림)할 때까지 기다리는 시간
const SETTLE: std::time::Duration = std::time::Duration::from_millis(250);

fn set_attr(el: CFRef, name: &str, value: CFRef) -> bool {
    unsafe { AXUIElementSetAttributeValue(el, cfstr(name).0, value) == 0 }
}

/// 선택한 자리에 글자를 키 입력으로 친다(접근성으로 글을 못 바꾸는 앱용). 맨 앞 앱으로 간다.
fn type_text(text: &str) {
    let units: Vec<u16> = text.encode_utf16().collect();
    for chunk in units.chunks(TYPE_CHUNK) {
        for down in [true, false] {
            let ev = Owned(unsafe { CGEventCreateKeyboardEvent(std::ptr::null(), 0, down) });
            if ev.0.is_null() {
                return;
            }
            unsafe {
                CGEventKeyboardSetUnicodeString(ev.0, chunk.len(), chunk.as_ptr());
                CGEventPost(HID_EVENT_TAP, ev.0);
            }
        }
    }
}

/// [적용]: 맨 앞 앱 입력 칸에서 커서 앞쪽 가장 가까운 wrong 을 fixed 로 바꾼다.
/// 틀린 어절을 선택한 뒤 AXSelectedText 로 바꾸고, 앱이 받아들이지 않으면 다시 선택해 키 입력으로 친다.
/// 어느 쪽이든 칸 글이 실제로 바랄 글이 됐을 때만 true. 글은 바꿀 때만 쓰고 어디에도 남기지 않는다.
pub fn apply_fix(pid: i32, wrong: &str, fixed: &str) -> bool {
    let Ok((_, value)) = read_focused(pid) else { return false };
    let app = Owned(unsafe { AXUIElementCreateApplication(pid) });
    let el = attr(app.0, "AXFocusedUIElement");
    if el.0.is_null() {
        return false;
    }
    let cursor = ax_value::<CfRange>(&attr(el.0, "AXSelectedTextRange"), AX_VALUE_CFRANGE)
        .map_or(usize::MAX, |r| (r.location + r.length) as usize);
    let Some((start, len, expected)) = crate::hint::apply_fix(&value, cursor, wrong, fixed) else { return false };
    let range = CfRange { location: start as isize, length: len as isize };
    let range = Owned(unsafe { AXValueCreate(AX_VALUE_CFRANGE, (&raw const range).cast()) });
    let select = || set_attr(el.0, "AXSelectedTextRange", range.0);
    let now = || {
        std::thread::sleep(SETTLE);
        read_focused(pid).ok().map(|(_, now)| now)
    };
    if !select() {
        return false; // 선택을 못 하면 엉뚱한 자리에 칠 수 있어 그만둔다
    }
    if set_attr(el.0, "AXSelectedText", cfstr(fixed).0) {
        match now() {
            Some(now) if crate::hint::applied(&expected, &now) => return true,
            Some(now) if now == value => {} // 받아들인 척만 했거나 앱이 되돌림 → 키 입력으로
            _ => return false,              // 다르게 바뀌었거나 다시 못 읽음: 또 치면 글이 겹칠 수 있다
        }
        if !select() {
            return false;
        }
    }
    type_text(fixed);
    now().is_some_and(|now| crate::hint::applied(&expected, &now))
}

