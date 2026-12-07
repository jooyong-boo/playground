//! macOS 화면 표시: 포커스를 뺏지 않는 패널(말풍선·화면 테두리).
//! 말풍선의 [적용]·[오탐]·[✕] 만 눌리고, 눌러도 이 앱이 앞으로 나오지 않아(NonactivatingPanel) 원래 앱 칸에 포커스가 남는다.
//! 전체 화면 앱(Slack 등) 위에도 뜨도록 모든 Space·전체 화면 보조 창으로 둔다.
//! 메뉴 막대 아이콘(NSStatusItem)과 그 메뉴도 여기서 만든다.
use crate::hint::{self, Action, Rect};
use crate::tray::Command;
use objc2::rc::Retained;
use objc2::{AnyThread, MainThreadMarker, MainThreadOnly, define_class, msg_send, sel};
use objc2_app_kit::{
    NSImage, NSApplication, NSApplicationActivationPolicy, NSBackingStoreType, NSColor, NSEventMask, NSEventType, NSFont, NSMenu,
    NSMenuItem, NSPanel, NSScreen, NSStatusBar, NSStatusItem, NSStatusWindowLevel, NSTextField, NSWindowCollectionBehavior,
    NSWindowStyleMask,
};
use objc2_foundation::{NSData, NSDate, NSDefaultRunLoopMode, NSObject, NSPoint, NSRect, NSSize, NSString};
use std::cell::{Cell, RefCell};
use std::time::{Duration, Instant};

const PAD: f64 = 10.0;
const ROW_GAP: f64 = 6.0;
const COL_GAP: f64 = 14.0;
const EDGE: f64 = 6.0;
const FONT_SIZE: f64 = 15.0;
const VARIABLE_LENGTH: f64 = -1.0; // NSVariableStatusItemLength
/// 그림을 못 읽으면 대신 쓰는 글
const ICON: &str = "맞춤";
/// 메뉴 막대 아이콘(흑백 템플릿, 18pt @2x). scripts/make_icons.sh 로 만든다
const MENUBAR_PNG: &[u8] = include_bytes!("../../assets/menubar.png");
const MENUBAR_WARN_PNG: &[u8] = include_bytes!("../../assets/menubar-warn.png");
const MENUBAR_PT: f64 = 18.0;
/// 실행 알림을 화면 가장자리·아이콘에서 띄우는 거리
const NOTICE_GAP: f64 = 8.0;

thread_local! {
    /// 메뉴에서 누른 항목 번호(tag)
    static PICKED: Cell<Option<isize>> = const { Cell::new(None) };
}

define_class!(
    /// 메뉴 항목을 누르면 불리는 대상
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "SpellAlarmMenuTarget"]
    struct MenuTarget;

    impl MenuTarget {
        #[unsafe(method(clicked:))]
        fn clicked(&self, sender: &NSMenuItem) {
            PICKED.with(|p| p.set(Some(sender.tag())));
        }
    }
);

impl MenuTarget {
    fn new(mtm: MainThreadMarker) -> Retained<Self> {
        unsafe { msg_send![Self::alloc(mtm), init] }
    }
}

/// 메뉴 막대 아이콘과 지금 메뉴 글
struct Tray {
    item: Retained<NSStatusItem>,
    target: Retained<MenuTarget>,
    menu: RefCell<Vec<(String, Option<Command>)>>,
    warn: Cell<bool>,
    /// 보통·경고 아이콘
    icons: Option<(Retained<NSImage>, Retained<NSImage>)>,
}

/// 메뉴 막대용 템플릿 그림: 시스템이 라이트·다크에 맞춰 색을 칠한다
fn menubar_image(png: &[u8]) -> Option<Retained<NSImage>> {
    let image = NSImage::initWithData(NSImage::alloc(), &NSData::with_bytes(png))?;
    image.setSize(NSSize::new(MENUBAR_PT, MENUBAR_PT));
    image.setTemplate(true);
    Some(image)
}

pub struct Overlay {
    mtm: MainThreadMarker,
    app: Retained<NSApplication>,
    bubble: Retained<NSPanel>,
    edges: Vec<Retained<NSPanel>>,
    /// 지금 말풍선의 글 조각들과 누를 수 있는 자리(창 안 좌표, 왼쪽 아래 원점)
    labels: RefCell<Vec<Retained<NSTextField>>>,
    hits: RefCell<Vec<(NSRect, Action)>>,
    tray: Tray,
    /// 실행 알림(누를 수 없음)과 그 글
    notice: Retained<NSPanel>,
    notice_labels: RefCell<Vec<Retained<NSTextField>>>,
}

fn panel(mtm: MainThreadMarker, color: &NSColor, clickable: bool) -> Retained<NSPanel> {
    let frame = NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(10.0, 10.0));
    let w = NSPanel::initWithContentRect_styleMask_backing_defer(
        NSPanel::alloc(mtm),
        frame,
        NSWindowStyleMask::Borderless | NSWindowStyleMask::NonactivatingPanel,
        NSBackingStoreType::Buffered,
        false,
    );
    unsafe { w.setReleasedWhenClosed(false) };
    w.setHidesOnDeactivate(false); // 이 앱은 늘 비활성이라 끄지 않으면 바로 숨는다
    w.setOpaque(false);
    w.setBackgroundColor(Some(color));
    w.setIgnoresMouseEvents(!clickable);
    w.setHasShadow(true);
    w.setLevel(NSStatusWindowLevel);
    w.setCollectionBehavior(
        NSWindowCollectionBehavior::CanJoinAllSpaces
            | NSWindowCollectionBehavior::FullScreenAuxiliary
            | NSWindowCollectionBehavior::Stationary
            | NSWindowCollectionBehavior::IgnoresCycle,
    );
    w
}

fn label(mtm: MainThreadMarker, text: &str, color: &NSColor) -> Retained<NSTextField> {
    let l = NSTextField::labelWithString(&NSString::from_str(text), mtm);
    l.setFont(Some(&NSFont::boldSystemFontOfSize(FONT_SIZE)));
    l.setTextColor(Some(color));
    l
}

/// 맨 첫 화면(메뉴 막대 화면) 높이: 왼쪽 위 원점 좌표 ↔ AppKit 왼쪽 아래 원점 좌표 변환에 쓴다.
fn primary_height(mtm: MainThreadMarker) -> f64 {
    NSScreen::screens(mtm).firstObject().map_or(0.0, |s| s.frame().size.height)
}

fn to_ns(mtm: MainThreadMarker, r: Rect) -> NSRect {
    NSRect::new(NSPoint::new(r.x, primary_height(mtm) - r.y - r.h), NSSize::new(r.w, r.h))
}

fn screens(mtm: MainThreadMarker) -> Vec<Rect> {
    let h = primary_height(mtm);
    NSScreen::screens(mtm)
        .iter()
        .map(|s| {
            let f = s.frame();
            Rect { x: f.origin.x, y: h - f.origin.y - f.size.height, w: f.size.width, h: f.size.height }
        })
        .collect()
}

fn contains(r: NSRect, p: NSPoint) -> bool {
    p.x >= r.origin.x && p.x <= r.origin.x + r.size.width && p.y >= r.origin.y && p.y <= r.origin.y + r.size.height
}

impl Overlay {
    pub fn new() -> Result<Self, String> {
        let mtm = MainThreadMarker::new().ok_or("화면 표시는 주 스레드에서만 만들 수 있음")?;
        let app = NSApplication::sharedApplication(mtm);
        app.setActivationPolicy(NSApplicationActivationPolicy::Accessory); // Dock 아이콘 없이, 포커스를 가져가지 않게
        app.finishLaunching();
        let bubble = panel(mtm, &NSColor::colorWithSRGBRed_green_blue_alpha(0.13, 0.13, 0.15, 0.95), true);
        let red = NSColor::colorWithSRGBRed_green_blue_alpha(0.9, 0.15, 0.15, 0.9);
        let edges = (0..4).map(|_| panel(mtm, &red, false)).collect();
        let item = NSStatusBar::systemStatusBar().statusItemWithLength(VARIABLE_LENGTH);
        let icons = menubar_image(MENUBAR_PNG).zip(menubar_image(MENUBAR_WARN_PNG));
        let tray = Tray { item, target: MenuTarget::new(mtm), menu: RefCell::default(), warn: Cell::new(false), icons };
        let notice = panel(mtm, &NSColor::colorWithSRGBRed_green_blue_alpha(0.13, 0.13, 0.15, 0.95), false);
        let notice_labels = RefCell::default();
        Ok(Self { mtm, app, bubble, edges, labels: RefCell::default(), hits: RefCell::default(), tray, notice, notice_labels })
    }

    /// 메뉴 글이 바뀌었을 때만 메뉴를 다시 만든다. warn 이면 경고 점이 붙은 아이콘으로 바꾼다.
    pub fn set_menu(&self, items: &[(String, Option<Command>)], warn: bool) {
        let t = &self.tray;
        if warn != t.warn.get() || t.menu.borrow().is_empty() {
            t.warn.set(warn);
            if let Some(button) = t.item.button(self.mtm) {
                button.setToolTip(Some(&NSString::from_str("맞춤법 경고"))); // 그림만 있어서 이름을 붙여 둔다(VoiceOver·마우스 올림)
                match &t.icons {
                    Some((icon, warn_icon)) => button.setImage(Some(if warn { warn_icon } else { icon })),
                    None => button.setTitle(&NSString::from_str(if warn { "맞춤 !" } else { ICON })),
                }
            }
        }
        if *t.menu.borrow() == items {
            return;
        }
        let menu = NSMenu::new(self.mtm);
        menu.setAutoenablesItems(false);
        for (i, (text, cmd)) in items.iter().enumerate() {
            let entry = unsafe {
                NSMenuItem::initWithTitle_action_keyEquivalent(
                    NSMenuItem::alloc(self.mtm),
                    &NSString::from_str(text),
                    cmd.map(|_| sel!(clicked:)),
                    &NSString::new(),
                )
            };
            entry.setTag(i as isize);
            entry.setEnabled(cmd.is_some());
            if cmd.is_some() {
                unsafe { entry.setTarget(Some(&t.target)) };
            }
            menu.addItem(&entry);
            if i == 0 {
                menu.addItem(&NSMenuItem::separatorItem(self.mtm));
            }
        }
        t.item.setMenu(Some(&menu));
        *t.menu.borrow_mut() = items.to_vec();
    }

    /// 메뉴에서 누른 항목(메뉴가 닫힌 뒤 한 번만 돌려준다)
    fn picked(&self) -> Option<Action> {
        let i = PICKED.with(|p| p.take())?;
        self.tray.menu.borrow().get(i as usize).and_then(|(_, c)| *c).map(Action::Menu)
    }

    /// 줄마다 `틀린 말 → 고친 말   적용`, 첫 줄 끝에 `오탐  ✕`. 말풍선 크기를 돌려준다.
    fn layout(&self, items: &[(String, String)]) -> (f64, f64) {
        let mtm = self.mtm;
        let (white, blue, gray) = (
            NSColor::whiteColor(),
            NSColor::colorWithSRGBRed_green_blue_alpha(0.45, 0.72, 1.0, 1.0),
            NSColor::colorWithSRGBRed_green_blue_alpha(0.7, 0.7, 0.72, 1.0),
        );
        let lines = hint::bubble_lines(items);
        let rows: Vec<_> = lines
            .iter()
            .map(|(text, apply)| (label(mtm, text, &white), apply.map(|i| (label(mtm, "적용", &blue), i))))
            .collect();
        let close = label(mtm, "✕", &gray);
        let false_alarm = label(mtm, "오탐", &gray);
        let text_w = rows.iter().map(|(l, _)| l.fittingSize().width).fold(0.0, f64::max);
        let btn_w = rows.iter().filter_map(|(_, b)| b.as_ref().map(|(b, _)| b.fittingSize().width)).fold(0.0, f64::max);
        let row_h = rows.iter().map(|(l, _)| l.fittingSize().height).fold(close.fittingSize().height, f64::max);
        let (close_w, n) = (close.fittingSize().width, rows.len() as f64);
        let btn_x = PAD + text_w + COL_GAP;
        let fa_x = btn_x + if btn_w > 0.0 { btn_w + COL_GAP } else { 0.0 };
        let close_x = fa_x + false_alarm.fittingSize().width + COL_GAP;
        let (bw, bh) = (close_x + close_w + PAD, 2.0 * PAD + n * row_h + (n - 1.0) * ROW_GAP);
        let mut labels = Vec::new();
        let mut hits = Vec::new();
        let mut put = |l: Retained<NSTextField>, x: f64, y: f64, action: Option<Action>| {
            let frame = NSRect::new(NSPoint::new(x, y), l.fittingSize());
            l.setFrame(frame);
            if let Some(a) = action {
                // 누를 자리는 글자보다 조금 넓게
                hits.push((NSRect::new(NSPoint::new(x - 4.0, y - 3.0), NSSize::new(frame.size.width + 8.0, row_h + 6.0)), a));
            }
            labels.push(l);
        };
        for (k, (text, button)) in rows.into_iter().enumerate() {
            let y = bh - PAD - (k as f64 + 1.0) * row_h - k as f64 * ROW_GAP;
            put(text, PAD, y, None);
            if let Some((b, i)) = button {
                put(b, btn_x, y, Some(Action::Apply(i)));
            }
        }
        put(false_alarm, fa_x, bh - PAD - row_h, Some(Action::FalseAlarm));
        put(close, close_x, bh - PAD - row_h, Some(Action::Close));
        if let Some(view) = self.bubble.contentView() {
            self.labels.borrow().iter().for_each(|l| l.removeFromSuperview());
            labels.iter().for_each(|l| view.addSubview(l));
        }
        *self.labels.borrow_mut() = labels;
        *self.hits.borrow_mut() = hits;
        (bw, bh)
    }

    /// 틀린 어절(없으면 입력 칸) 아래에 말풍선을, 둘 다 없으면 화면 테두리를 띄운다.
    pub fn show(&self, items: &[(String, String)], word: Option<Rect>, field: Option<Rect>) {
        self.hide();
        let (bw, bh) = self.layout(items);
        let all = screens(self.mtm);
        let anchor = word.or(field);
        let screen = anchor
            .and_then(|a| all.iter().find(|s| a.x >= s.x && a.x < s.x + s.w && a.y >= s.y && a.y < s.y + s.h))
            .or(all.first())
            .copied();
        let Some(screen) = screen else { return };
        match hint::place(word, field, screen, bw, bh) {
            Some((x, y)) => {
                self.bubble.setFrame_display(to_ns(self.mtm, Rect { x, y, w: bw, h: bh }), true);
                self.bubble.orderFrontRegardless();
            }
            None => {
                let s = screen;
                let rects = [
                    Rect { x: s.x, y: s.y, w: s.w, h: EDGE },
                    Rect { x: s.x, y: s.y + s.h - EDGE, w: s.w, h: EDGE },
                    Rect { x: s.x, y: s.y, w: EDGE, h: s.h },
                    Rect { x: s.x + s.w - EDGE, y: s.y, w: EDGE, h: s.h },
                ];
                for (w, r) in self.edges.iter().zip(rects) {
                    w.setFrame_display(to_ns(self.mtm, r), true);
                    w.orderFrontRegardless();
                }
            }
        }
    }

    /// 실행 알림: 메뉴 막대 아이콘 바로 아래에 줄들을 띄운다(아이콘 자리를 모르면 화면 오른쪽 위).
    pub fn notice(&self, lines: &[String]) {
        let mtm = self.mtm;
        let (white, gray) = (NSColor::whiteColor(), NSColor::colorWithSRGBRed_green_blue_alpha(0.78, 0.78, 0.8, 1.0));
        let labels: Vec<_> = lines.iter().enumerate().map(|(i, t)| label(mtm, t, if i == 0 { &white } else { &gray })).collect();
        let row_h = labels.iter().map(|l| l.fittingSize().height).fold(0.0, f64::max);
        let n = labels.len() as f64;
        let w = labels.iter().map(|l| l.fittingSize().width).fold(0.0, f64::max) + 2.0 * PAD;
        let h = 2.0 * PAD + n * row_h + (n - 1.0).max(0.0) * ROW_GAP;
        for (k, l) in labels.iter().enumerate() {
            l.setFrame(NSRect::new(NSPoint::new(PAD, h - PAD - (k as f64 + 1.0) * row_h - k as f64 * ROW_GAP), l.fittingSize()));
        }
        if let Some(view) = self.notice.contentView() {
            self.notice_labels.borrow().iter().for_each(|l| l.removeFromSuperview());
            labels.iter().for_each(|l| view.addSubview(l));
        }
        *self.notice_labels.borrow_mut() = labels;
        let icon = self.tray.item.button(mtm).and_then(|b| b.window());
        let Some(area) = icon.as_ref().and_then(|w| w.screen()).or_else(|| NSScreen::mainScreen(mtm)).map(|s| s.visibleFrame()) else { return };
        let (left, right) = (area.origin.x + NOTICE_GAP, area.origin.x + area.size.width - w - NOTICE_GAP);
        let x = icon.map_or(right, |win| { let f = win.frame(); f.origin.x + f.size.width / 2.0 - w / 2.0 }).clamp(left, right.max(left));
        let y = area.origin.y + area.size.height - h - NOTICE_GAP;
        self.notice.setFrame_display(NSRect::new(NSPoint::new(x, y), NSSize::new(w, h)), true);
        self.notice.orderFrontRegardless();
    }

    pub fn hide_notice(&self) {
        self.notice.orderOut(None);
    }

    pub fn hide(&self) {
        self.bubble.orderOut(None);
        self.edges.iter().for_each(|w| w.orderOut(None));
    }

    /// 화면 이벤트를 처리하며 기다린다(감시 간격 동안). 말풍선의 [적용]·[✕] 을 누르면 바로 돌려준다.
    pub fn pump(&self, wait: Duration) -> Option<Action> {
        let deadline = Instant::now() + wait;
        while let Some(left) = deadline.checked_duration_since(Instant::now()) {
            let until = NSDate::dateWithTimeIntervalSinceNow(left.as_secs_f64());
            let mode = unsafe { NSDefaultRunLoopMode };
            // 메뉴 동작이 이벤트 없이 늦게 와도 기다림이 끝날 때 돌려준다
            let Some(event) = self.app.nextEventMatchingMask_untilDate_inMode_dequeue(NSEventMask::Any, Some(&until), mode, true) else {
                return self.picked();
            };
            if event.r#type() == NSEventType::LeftMouseDown && event.windowNumber() == self.bubble.windowNumber() {
                let p = event.locationInWindow();
                if let Some(&(_, a)) = self.hits.borrow().iter().find(|(r, _)| contains(*r, p)) {
                    return Some(a);
                }
                continue; // 말풍선 빈 곳: 아무것도 안 함
            }
            self.app.sendEvent(&event); // 메뉴 막대 아이콘을 누르면 메뉴가 닫힐 때까지 여기서 돈다
            if let Some(a) = self.picked() {
                return Some(a);
            }
        }
        self.picked()
    }
}
