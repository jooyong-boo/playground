//! macOS 화면 표시: 포커스를 뺏지 않는 패널(말풍선·화면 테두리).
//! 말풍선의 [적용]·[✕] 만 눌리고, 눌러도 이 앱이 앞으로 나오지 않아(NonactivatingPanel) 원래 앱 칸에 포커스가 남는다.
//! 전체 화면 앱(Slack 등) 위에도 뜨도록 모든 Space·전체 화면 보조 창으로 둔다.
use crate::hint::{self, Action, Rect};
use objc2::rc::Retained;
use objc2::{MainThreadMarker, MainThreadOnly};
use objc2_app_kit::{
    NSApplication, NSApplicationActivationPolicy, NSBackingStoreType, NSColor, NSEventMask, NSEventType, NSFont, NSPanel,
    NSScreen, NSStatusWindowLevel, NSTextField, NSWindowCollectionBehavior, NSWindowStyleMask,
};
use objc2_foundation::{NSDate, NSDefaultRunLoopMode, NSPoint, NSRect, NSSize, NSString};
use std::cell::RefCell;
use std::time::{Duration, Instant};

const PAD: f64 = 10.0;
const ROW_GAP: f64 = 6.0;
const COL_GAP: f64 = 14.0;
const EDGE: f64 = 6.0;
const FONT_SIZE: f64 = 15.0;

pub struct Overlay {
    mtm: MainThreadMarker,
    app: Retained<NSApplication>,
    bubble: Retained<NSPanel>,
    edges: Vec<Retained<NSPanel>>,
    /// 지금 말풍선의 글 조각들과 누를 수 있는 자리(창 안 좌표, 왼쪽 아래 원점)
    labels: RefCell<Vec<Retained<NSTextField>>>,
    hits: RefCell<Vec<(NSRect, Action)>>,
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
        Ok(Self { mtm, app, bubble, edges, labels: RefCell::default(), hits: RefCell::default() })
    }

    /// 줄마다 `틀린 말 → 고친 말   적용`, 첫 줄 끝에 `✕`. 말풍선 크기를 돌려준다.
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
        let text_w = rows.iter().map(|(l, _)| l.fittingSize().width).fold(0.0, f64::max);
        let btn_w = rows.iter().filter_map(|(_, b)| b.as_ref().map(|(b, _)| b.fittingSize().width)).fold(0.0, f64::max);
        let row_h = rows.iter().map(|(l, _)| l.fittingSize().height).fold(close.fittingSize().height, f64::max);
        let (close_w, n) = (close.fittingSize().width, rows.len() as f64);
        let btn_x = PAD + text_w + COL_GAP;
        let close_x = btn_x + if btn_w > 0.0 { btn_w + COL_GAP } else { 0.0 };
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
            let event = self.app.nextEventMatchingMask_untilDate_inMode_dequeue(NSEventMask::Any, Some(&until), mode, true)?;
            if event.r#type() == NSEventType::LeftMouseDown && event.windowNumber() == self.bubble.windowNumber() {
                let p = event.locationInWindow();
                if let Some(&(_, a)) = self.hits.borrow().iter().find(|(r, _)| contains(*r, p)) {
                    return Some(a);
                }
                continue; // 말풍선 빈 곳: 아무것도 안 함
            }
            self.app.sendEvent(&event);
        }
        None
    }
}
