//! Windows 화면 표시: 포커스를 뺏지 않는(WS_EX_NOACTIVATE) 최상위 창.
//! 말풍선은 [적용]·[✕] 을 누를 수 있고, 화면 테두리는 클릭이 통과한다(WS_EX_TRANSPARENT).
//! 알림 영역 아이콘(Shell_NotifyIconW)과 그 메뉴도 여기서 만든다.
use crate::hint::{self, Action, Edge, Rect};
use crate::tray::Command;
use std::cell::RefCell;
use std::time::{Duration, Instant};
use windows::Win32::Foundation::{COLORREF, HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
use windows::Win32::Graphics::Gdi::{
    BeginPaint, CLEARTYPE_QUALITY, CLIP_DEFAULT_PRECIS, CreateFontW, CreateSolidBrush, DEFAULT_CHARSET, DT_CALCRECT, DT_LEFT,
    DT_NOPREFIX, DrawTextW, EndPaint, FW_BOLD, GetDC, GetMonitorInfoW, HFONT, InvalidateRect, MONITOR_DEFAULTTONEAREST,
    MONITOR_DEFAULTTOPRIMARY, MONITORINFO, MonitorFromPoint, MonitorFromRect, HMONITOR, OUT_DEFAULT_PRECIS, PAINTSTRUCT, ReleaseDC, SelectObject, SetBkMode,
    SetTextColor, TRANSPARENT,
};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::Shell::{ABE_LEFT, ABE_RIGHT, ABE_TOP, ABM_GETTASKBARPOS, APPBARDATA, NOTIFYICONIDENTIFIER, SHAppBarMessage, Shell_NotifyIconGetRect, NIF_ICON, NIF_MESSAGE, NIF_TIP, NIM_ADD, NIM_DELETE, NIM_MODIFY, NOTIFYICONDATAW, Shell_NotifyIconW};
use windows::Win32::UI::HiDpi::{DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2, SetProcessDpiAwarenessContext};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DispatchMessageW, HWND_TOPMOST, LWA_ALPHA, MA_NOACTIVATE, MSG, PM_REMOVE, PeekMessageW,
    RegisterClassW, SW_HIDE, SWP_NOACTIVATE, SWP_SHOWWINDOW, SetLayeredWindowAttributes, SetWindowPos, ShowWindow, TranslateMessage,
    WM_LBUTTONDOWN, WM_MOUSEACTIVATE, WM_PAINT, WNDCLASSW, WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST,
    WS_EX_TRANSPARENT, WS_POPUP, AppendMenuW, CreatePopupMenu, DestroyMenu, GetCursorPos, IDI_APPLICATION, LoadIconW, MF_GRAYED,
    MF_SEPARATOR, MF_STRING, SetForegroundWindow, GetSystemMetrics, HICON, IMAGE_ICON, LR_DEFAULTCOLOR, LoadImageW, SM_CXSMICON, SM_CYSMICON, TPM_NONOTIFY, TPM_RETURNCMD, TrackPopupMenu, WM_APP, WM_LBUTTONUP, WM_RBUTTONUP,
    PostMessageW, RegisterWindowMessageW, WINDOW_EX_STYLE, WM_NULL, WS_OVERLAPPED,
};
use windows::core::{PCWSTR, w};

const PAD: i32 = 10;
const ROW_GAP: i32 = 6;
const COL_GAP: i32 = 14;
const EDGE: i32 = 6;
const FONT_HEIGHT: i32 = -20;
const ALPHA: u8 = 240;
const TEXT_WHITE: COLORREF = COLORREF(0x00FF_FFFF);
const BUBBLE_BG: COLORREF = COLORREF(0x0026_2221); // BGR
const EDGE_RED: COLORREF = COLORREF(0x0026_26E6);
const BUTTON_BLUE: COLORREF = COLORREF(0x00FF_B873);
const CLOSE_GRAY: COLORREF = COLORREF(0x00B8_B3B3);
/// 알림 영역 아이콘을 누르면 오는 메시지
const WM_TRAY: u32 = WM_APP + 1;
const TRAY_ID: u32 = 1;
/// 메뉴 항목 번호는 0 이 "고르지 않음" 이라 1 부터
const FIRST_CMD: usize = 1;
/// exe 에 넣은 아이콘 번호(assets/icon.res, build.rs 가 링크)
const ICON_ID: usize = 1;

/// 말풍선에 그릴 글 조각: (자리, 글, 색, 누르면 할 일)
type Piece = (RECT, Vec<u16>, COLORREF, Option<Action>);

thread_local! {
    static PIECES: RefCell<Vec<Piece>> = const { RefCell::new(Vec::new()) };
    /// 실행 알림에 그릴 글 조각
    static NOTE: RefCell<Vec<Piece>> = const { RefCell::new(Vec::new()) };
    static CLICKED: RefCell<Option<Action>> = const { RefCell::new(None) };
    static FONT: RefCell<HFONT> = RefCell::new(HFONT::default());
    static MENU: RefCell<Vec<(String, Option<Command>)>> = const { RefCell::new(Vec::new()) };
    /// 알림 영역 아이콘 등록 정보(탐색기가 다시 뜨면 그대로 다시 등록한다)
    static ICON: RefCell<Option<NOTIFYICONDATAW>> = const { RefCell::new(None) };
    static TASKBAR_CREATED: RefCell<u32> = const { RefCell::new(0) };
}

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain([0]).collect()
}

/// 아이콘을 누르면 메뉴를 띄우고, 고른 항목을 CLICKED 에 넣는다.
extern "system" fn tray_proc(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    if msg != 0 && msg == TASKBAR_CREATED.with(|t| *t.borrow()) {
        // 탐색기가 다시 시작되면 아이콘이 사라지므로 다시 등록한다
        if let Some(data) = ICON.with(|i| *i.borrow()) {
            unsafe {
                let _ = Shell_NotifyIconW(NIM_ADD, &data);
            }
        }
        return LRESULT(0);
    }
    let event = (lp.0 & 0xFFFF) as u32;
    if msg != WM_TRAY || (event != WM_RBUTTONUP && event != WM_LBUTTONUP) {
        return unsafe { DefWindowProcW(hwnd, msg, wp, lp) };
    }
    let items = MENU.with(|m| m.borrow().clone());
    unsafe {
        let Ok(menu) = CreatePopupMenu() else { return LRESULT(0) };
        for (i, (text, cmd)) in items.iter().enumerate() {
            let flags = if cmd.is_some() { MF_STRING } else { MF_STRING | MF_GRAYED };
            let label = wide(text);
            let _ = AppendMenuW(menu, flags, FIRST_CMD + i, PCWSTR(label.as_ptr()));
            if i == 0 {
                let _ = AppendMenuW(menu, MF_SEPARATOR, 0, PCWSTR::null());
            }
        }
        let mut at = POINT::default();
        let _ = GetCursorPos(&mut at);
        let _ = SetForegroundWindow(hwnd); // 이렇게 해야 메뉴 바깥을 누르면 메뉴가 닫힌다
        let picked = TrackPopupMenu(menu, TPM_RETURNCMD | TPM_NONOTIFY, at.x, at.y, None, hwnd, None).0 as usize;
        let _ = PostMessageW(Some(hwnd), WM_NULL, WPARAM(0), LPARAM(0)); // 메뉴를 바로 다시 열 수 있게(TrackPopupMenu 문서)
        let _ = DestroyMenu(menu);
        let cmd = picked.checked_sub(FIRST_CMD).and_then(|i| items.get(i)).and_then(|(_, c)| *c);
        if let Some(c) = cmd {
            CLICKED.with(|k| *k.borrow_mut() = Some(Action::Menu(c)));
        }
    }
    LRESULT(0)
}

fn inside(r: &RECT, x: i32, y: i32) -> bool {
    x >= r.left - 4 && x <= r.right + 4 && y >= r.top - 3 && y <= r.bottom + 3
}

extern "system" fn bubble_proc(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    match msg {
        WM_MOUSEACTIVATE => LRESULT(MA_NOACTIVATE as isize), // 눌러도 원래 앱 칸에 포커스를 남긴다
        WM_LBUTTONDOWN => {
            let (x, y) = ((lp.0 & 0xFFFF) as i16 as i32, ((lp.0 >> 16) & 0xFFFF) as i16 as i32);
            let hit = PIECES.with(|p| p.borrow().iter().find(|(r, _, _, a)| a.is_some() && inside(r, x, y)).and_then(|(_, _, _, a)| *a));
            CLICKED.with(|c| *c.borrow_mut() = hit);
            LRESULT(0)
        }
        WM_PAINT => paint(hwnd, &PIECES),
        _ => unsafe { DefWindowProcW(hwnd, msg, wp, lp) },
    }
}

fn paint(hwnd: HWND, pieces: &'static std::thread::LocalKey<RefCell<Vec<Piece>>>) -> LRESULT {
    unsafe {
        let mut ps = PAINTSTRUCT::default();
        let hdc = BeginPaint(hwnd, &mut ps);
        SetBkMode(hdc, TRANSPARENT);
        FONT.with(|f| SelectObject(hdc, (*f.borrow()).into()));
        pieces.with(|p| {
            for (r, text, color, _) in p.borrow_mut().iter_mut() {
                SetTextColor(hdc, *color);
                let mut rc = *r;
                DrawTextW(hdc, text, &mut rc, DT_LEFT | DT_NOPREFIX);
            }
        });
        let _ = EndPaint(hwnd, &ps);
    }
    LRESULT(0)
}

extern "system" fn notice_proc(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    match msg {
        WM_PAINT => paint(hwnd, &NOTE),
        _ => unsafe { DefWindowProcW(hwnd, msg, wp, lp) },
    }
}

extern "system" fn plain_proc(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    unsafe { DefWindowProcW(hwnd, msg, wp, lp) }
}

type WndProc = extern "system" fn(HWND, u32, WPARAM, LPARAM) -> LRESULT;

fn make_window(class: PCWSTR, color: COLORREF, proc_: WndProc, clickable: bool) -> windows::core::Result<HWND> {
    unsafe {
        let instance = GetModuleHandleW(None)?;
        let wc = WNDCLASSW {
            lpfnWndProc: Some(proc_),
            hInstance: instance.into(),
            lpszClassName: class,
            hbrBackground: CreateSolidBrush(color),
            ..Default::default()
        };
        RegisterClassW(&wc);
        let ex = WS_EX_LAYERED | WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE;
        let ex = if clickable { ex } else { ex | WS_EX_TRANSPARENT };
        let hwnd = CreateWindowExW(ex, class, None, WS_POPUP, 0, 0, 10, 10, None, None, Some(instance.into()), None)?;
        SetLayeredWindowAttributes(hwnd, COLORREF(0), ALPHA, LWA_ALPHA)?;
        Ok(hwnd)
    }
}

/// 알림 영역 아이콘 메시지만 받는 숨은 창. 일반 창이어야 메뉴 바깥 클릭으로 메뉴가 닫히고,
/// 최상위 창이어야(메시지 전용 창 아님) 탐색기가 보내는 TaskbarCreated 를 받는다.
fn tray_window() -> windows::core::Result<HWND> {
    unsafe {
        let instance = GetModuleHandleW(None)?;
        let class = w!("SpellAlarmTray");
        let wc = WNDCLASSW { lpfnWndProc: Some(tray_proc), hInstance: instance.into(), lpszClassName: class, ..Default::default() };
        RegisterClassW(&wc);
        TASKBAR_CREATED.with(|t| *t.borrow_mut() = RegisterWindowMessageW(w!("TaskbarCreated")));
        CreateWindowExW(WINDOW_EX_STYLE(0), class, None, WS_OVERLAPPED, 0, 0, 0, 0, None, None, Some(instance.into()), None)
    }
}

fn monitor(x: i32, y: i32, primary: bool) -> Rect {
    let flag = if primary { MONITOR_DEFAULTTOPRIMARY } else { MONITOR_DEFAULTTONEAREST };
    work_area(unsafe { MonitorFromPoint(POINT { x, y }, flag) })
}

fn work_area(m: HMONITOR) -> Rect {
    let mut mi = MONITORINFO { cbSize: size_of::<MONITORINFO>() as u32, ..Default::default() };
    unsafe {
        let _ = GetMonitorInfoW(m, &mut mi);
    }
    rect(mi.rcWork)
}

fn rect(r: RECT) -> Rect {
    Rect { x: r.left as f64, y: r.top as f64, w: (r.right - r.left) as f64, h: (r.bottom - r.top) as f64 }
}

/// 실행 알림 자리: 작업 표시줄 방향·그 화면 작업 영역·알림 영역 아이콘 자리(숨은 칸이면 없음)로 정한다.
fn notice_spot(tray: HWND, w: f64, h: f64) -> (f64, f64) {
    let mut bar = APPBARDATA { cbSize: size_of::<APPBARDATA>() as u32, ..Default::default() };
    let found = unsafe { SHAppBarMessage(ABM_GETTASKBARPOS, &mut bar) } != 0;
    let edge = match bar.uEdge {
        _ if !found => Edge::Bottom,
        ABE_LEFT => Edge::Left,
        ABE_TOP => Edge::Top,
        ABE_RIGHT => Edge::Right,
        _ => Edge::Bottom,
    };
    let work = if found { work_area(unsafe { MonitorFromRect(&bar.rc, MONITOR_DEFAULTTOPRIMARY) }) } else { monitor(0, 0, true) };
    let id = NOTIFYICONIDENTIFIER { cbSize: size_of::<NOTIFYICONIDENTIFIER>() as u32, hWnd: tray, uID: TRAY_ID, ..Default::default() };
    let icon = unsafe { Shell_NotifyIconGetRect(&id) }.ok().filter(|r| r.right > r.left && r.bottom > r.top).map(rect);
    hint::notice_place(icon, work, edge, w, h)
}

fn put(hwnd: HWND, r: Rect) {
    unsafe {
        let _ = SetWindowPos(hwnd, Some(HWND_TOPMOST), r.x as i32, r.y as i32, r.w as i32, r.h as i32, SWP_NOACTIVATE | SWP_SHOWWINDOW);
        let _ = InvalidateRect(Some(hwnd), None, true);
    }
}

pub struct Overlay {
    bubble: HWND,
    edges: Vec<HWND>,
    tray: HWND,
    /// 실행 알림(클릭이 통과한다)
    notice: HWND,
}

impl Drop for Overlay {
    fn drop(&mut self) {
        let data = NOTIFYICONDATAW { cbSize: size_of::<NOTIFYICONDATAW>() as u32, hWnd: self.tray, uID: TRAY_ID, ..Default::default() };
        unsafe {
            let _ = Shell_NotifyIconW(NIM_DELETE, &data);
        }
    }
}

impl Overlay {
    pub fn new() -> windows::core::Result<Self> {
        unsafe {
            let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2); // UIA 좌표(실제 픽셀)와 맞춘다
            let font = CreateFontW(
                FONT_HEIGHT, 0, 0, 0, FW_BOLD.0 as i32, 0, 0, 0, DEFAULT_CHARSET, OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS,
                CLEARTYPE_QUALITY, 0, w!("Malgun Gothic"),
            );
            FONT.with(|f| *f.borrow_mut() = font);
        }
        let bubble = make_window(w!("SpellAlarmBubble"), BUBBLE_BG, bubble_proc, true)?;
        let edges = (0..4).map(|_| make_window(w!("SpellAlarmEdge"), EDGE_RED, plain_proc, false)).collect::<windows::core::Result<_>>()?;
        let tray = tray_window()?;
        let notice = make_window(w!("SpellAlarmNotice"), BUBBLE_BG, notice_proc, false)?;
        // 탐색기의 exe 아이콘과 같은 그림(작은 아이콘 크기로). 못 읽으면 시스템 기본 아이콘으로라도 띄운다
        let icon = unsafe {
            let (cx, cy) = (GetSystemMetrics(SM_CXSMICON), GetSystemMetrics(SM_CYSMICON));
            let own = LoadImageW(Some(GetModuleHandleW(None)?.into()), PCWSTR(ICON_ID as *const u16), IMAGE_ICON, cx, cy, LR_DEFAULTCOLOR);
            match own {
                Ok(h) => HICON(h.0),
                Err(_) => LoadIconW(None, IDI_APPLICATION)?,
            }
        };
        let data = NOTIFYICONDATAW {
            cbSize: size_of::<NOTIFYICONDATAW>() as u32,
            hWnd: tray,
            uID: TRAY_ID,
            uFlags: NIF_ICON | NIF_MESSAGE | NIF_TIP,
            uCallbackMessage: WM_TRAY,
            hIcon: icon,
            ..Default::default()
        };
        unsafe { Shell_NotifyIconW(NIM_ADD, &data).ok()? };
        ICON.with(|i| *i.borrow_mut() = Some(data));
        Ok(Self { bubble, edges, tray, notice })
    }

    /// 메뉴 글을 바꾸고, 아이콘에 마우스를 올리면 보이는 글(첫 줄 상태)을 맞춘다. warn 이면 앞에 `!`.
    pub fn set_menu(&self, items: &[(String, Option<Command>)], warn: bool) {
        if MENU.with(|m| *m.borrow() == items) {
            return;
        }
        MENU.with(|m| *m.borrow_mut() = items.to_vec());
        let status = items.first().map_or("", |(t, _)| t.as_str());
        let tip_text = format!("{}맞춤법 경고: {status}", if warn { "! " } else { "" });
        let mut data = NOTIFYICONDATAW { cbSize: size_of::<NOTIFYICONDATAW>() as u32, hWnd: self.tray, uID: TRAY_ID, uFlags: NIF_TIP, ..Default::default() };
        let tip: Vec<u16> = tip_text.encode_utf16().take(data.szTip.len() - 1).collect();
        data.szTip[..tip.len()].copy_from_slice(&tip);
        unsafe {
            let _ = Shell_NotifyIconW(NIM_MODIFY, &data);
        }
        ICON.with(|i| {
            if let Some(saved) = i.borrow_mut().as_mut() {
                saved.szTip = data.szTip;
            }
        });
    }

    fn measure(text: &str) -> (Vec<u16>, i32, i32) {
        let mut wide: Vec<u16> = text.encode_utf16().collect();
        unsafe {
            let hdc = GetDC(None);
            FONT.with(|f| SelectObject(hdc, (*f.borrow()).into()));
            let mut rc = RECT::default();
            DrawTextW(hdc, &mut wide, &mut rc, DT_CALCRECT | DT_LEFT | DT_NOPREFIX);
            ReleaseDC(None, hdc);
            (wide, rc.right, rc.bottom)
        }
    }

    /// 줄마다 `틀린 말 → 고친 말   적용`, 첫 줄 끝에 `오탐  ✕`. 말풍선 크기를 돌려준다.
    fn layout(items: &[(String, String)]) -> (f64, f64) {
        let rows: Vec<_> = hint::bubble_lines(items)
            .into_iter()
            .map(|(text, apply)| (Self::measure(&text), apply.map(|i| (Self::measure("적용"), i))))
            .collect();
        let close = Self::measure("✕");
        let false_alarm = Self::measure("오탐");
        let text_w = rows.iter().map(|((_, w, _), _)| *w).max().unwrap_or(0);
        let btn_w = rows.iter().filter_map(|(_, b)| b.as_ref().map(|((_, w, _), _)| *w)).max().unwrap_or(0);
        let row_h = rows.iter().map(|((_, _, h), _)| *h).max().unwrap_or(0).max(close.2);
        let btn_x = PAD + text_w + COL_GAP;
        let fa_x = btn_x + if btn_w > 0 { btn_w + COL_GAP } else { 0 };
        let close_x = fa_x + false_alarm.1 + COL_GAP;
        let n = rows.len() as i32;
        let (bw, bh) = (close_x + close.1 + PAD, 2 * PAD + n * row_h + (n - 1) * ROW_GAP);
        let at = |x: i32, y: i32, w: i32| RECT { left: x, top: y, right: x + w, bottom: y + row_h };
        let mut pieces: Vec<Piece> = Vec::new();
        for (k, ((text, w, _), button)) in rows.into_iter().enumerate() {
            let y = PAD + k as i32 * (row_h + ROW_GAP);
            pieces.push((at(PAD, y, w), text, TEXT_WHITE, None));
            if let Some(((b, bw_, _), i)) = button {
                pieces.push((at(btn_x, y, bw_), b, BUTTON_BLUE, Some(Action::Apply(i))));
            }
        }
        pieces.push((at(fa_x, PAD, false_alarm.1), false_alarm.0, CLOSE_GRAY, Some(Action::FalseAlarm)));
        pieces.push((at(close_x, PAD, close.1), close.0, CLOSE_GRAY, Some(Action::Close)));
        PIECES.with(|p| *p.borrow_mut() = pieces);
        (bw as f64, bh as f64)
    }

    /// 틀린 어절(없으면 입력 칸) 아래에 말풍선을, 둘 다 없으면 화면 테두리를 띄운다.
    pub fn show(&self, items: &[(String, String)], word: Option<Rect>, field: Option<Rect>) {
        self.hide();
        let (bw, bh) = Self::layout(items);
        let anchor = word.or(field);
        let screen = anchor.map_or_else(|| monitor(0, 0, true), |a| monitor(a.x as i32, a.y as i32, false));
        match hint::place(word, field, screen, bw, bh) {
            Some((x, y)) => put(self.bubble, Rect { x, y, w: bw, h: bh }),
            None => {
                let (s, e) = (screen, EDGE as f64);
                let rects = [
                    Rect { x: s.x, y: s.y, w: s.w, h: e },
                    Rect { x: s.x, y: s.y + s.h - e, w: s.w, h: e },
                    Rect { x: s.x, y: s.y, w: e, h: s.h },
                    Rect { x: s.x + s.w - e, y: s.y, w: e, h: s.h },
                ];
                self.edges.iter().zip(rects).for_each(|(&h, r)| put(h, r));
            }
        }
    }

    /// 실행 알림: 알림 영역 아이콘 옆(아이콘 자리를 모르면 작업 표시줄 쪽 모서리)에 줄들을 띄운다.
    pub fn notice(&self, lines: &[String]) {
        let rows: Vec<_> = lines.iter().map(|l| Self::measure(l)).collect();
        let row_h = rows.iter().map(|(_, _, h)| *h).max().unwrap_or(0);
        let w = rows.iter().map(|(_, w, _)| *w).max().unwrap_or(0) + 2 * PAD;
        let n = rows.len() as i32;
        let h = 2 * PAD + n * row_h + (n - 1).max(0) * ROW_GAP;
        let pieces = rows
            .into_iter()
            .enumerate()
            .map(|(k, (text, tw, _))| {
                let y = PAD + k as i32 * (row_h + ROW_GAP);
                (RECT { left: PAD, top: y, right: PAD + tw, bottom: y + row_h }, text, if k == 0 { TEXT_WHITE } else { CLOSE_GRAY }, None)
            })
            .collect();
        NOTE.with(|p| *p.borrow_mut() = pieces);
        let (x, y) = notice_spot(self.tray, w as f64, h as f64);
        put(self.notice, Rect { x, y, w: w as f64, h: h as f64 });
    }

    pub fn hide_notice(&self) {
        unsafe {
            let _ = ShowWindow(self.notice, SW_HIDE);
        }
    }

    pub fn hide(&self) {
        unsafe {
            let _ = ShowWindow(self.bubble, SW_HIDE);
            self.edges.iter().for_each(|&h| {
                let _ = ShowWindow(h, SW_HIDE);
            });
        }
    }

    /// 창 메시지를 처리하며 기다린다(감시 간격 동안). 말풍선의 [적용]·[✕] 을 누르면 바로 돌려준다.
    pub fn pump(&self, wait: Duration) -> Option<Action> {
        const STEP: Duration = Duration::from_millis(15);
        let deadline = Instant::now() + wait;
        while Instant::now() < deadline {
            unsafe {
                let mut msg = MSG::default();
                while PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
                    let _ = TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }
            }
            if let Some(a) = CLICKED.with(|c| c.borrow_mut().take()) {
                return Some(a);
            }
            std::thread::sleep(STEP);
        }
        None
    }
}
