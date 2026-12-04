"""입력 중인 칸의 값을 접근성 API로 읽는 확인 스크립트 (1단계 T1, 버리는 코드).

실행: uv run python -m spikes.ax_probe
터미널 앱에 '손쉬운 사용' 권한이 있어야 한다. 값 앞 20자 출력은 이 확인 스크립트에만 허용한다.
"""

import time

from AppKit import NSRunningApplication
from Quartz import (
    CGWindowListCopyWindowInfo,
    kCGNullWindowID,
    kCGWindowListExcludeDesktopElements,
    kCGWindowListOptionOnScreenOnly,
)
from ApplicationServices import (
    AXIsProcessTrusted,
    AXUIElementCopyAttributeValue,
    AXUIElementCreateApplication,
    AXUIElementSetAttributeValue,
)

SECURE_ROLE = "AXSecureTextField"
ELECTRON_FLAG = "AXManualAccessibility"
CHROME_FLAG = "AXEnhancedUserInterface"
CHROMIUM_BUNDLES = {"com.google.Chrome"}
PREVIEW_CHARS = 20


def focused_result(
    bundle_id: str, role: str | None, value: str | None, subrole: str | None = None
) -> tuple[str, str, str] | None:
    """비밀번호 칸은 보통 역할은 AXTextField, 서브롤이 AXSecureTextField 로 온다. 둘 다 본다."""
    if SECURE_ROLE in (role, subrole) or not isinstance(value, str):
        return None
    return (bundle_id, role, value)


def _attr(element, name: str):
    err, value = AXUIElementCopyAttributeValue(element, name, None)
    return value if err == 0 else None


def enable_accessibility(pid: int, bundle_id: str) -> None:
    """Electron(Slack 등)·Chrome 은 요청해야 접근성 트리를 연다."""
    app = AXUIElementCreateApplication(pid)
    flag = CHROME_FLAG if bundle_id in CHROMIUM_BUNDLES else ELECTRON_FLAG
    AXUIElementSetAttributeValue(app, flag, True)


NORMAL_WINDOW_LAYER = 0


def front_app() -> tuple[int, str, str] | None:
    """맨 앞 앱 (pid, bundle id, 이름).

    NSWorkspace.frontmostApplication 은 이벤트 루프 없는 스크립트에서 처음 값에 멈추고,
    시스템 전체 AX 의 AXFocusedApplication 은 이 맥에서 -25204 로 실패해 창 순서로 찾는다.
    """
    options = kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements
    windows = CGWindowListCopyWindowInfo(options, kCGNullWindowID) or []
    pid = next((w["kCGWindowOwnerPID"] for w in windows if w.get("kCGWindowLayer") == NORMAL_WINDOW_LAYER), None)
    if pid is None:
        return None
    running = NSRunningApplication.runningApplicationWithProcessIdentifier_(pid)
    if running is None:
        return None
    return pid, str(running.bundleIdentifier() or ""), str(running.localizedName() or "")


def read_focused(pid: int, bundle_id: str) -> tuple[tuple[str, str, str] | None, str]:
    """(결과, 실패 단계). 실패 단계는 진단용이고 글 내용은 담지 않는다."""
    enable_accessibility(pid, bundle_id)
    element = _attr(AXUIElementCreateApplication(pid), "AXFocusedUIElement")
    if element is None:
        return None, "포커스 요소 없음"
    role, subrole = _attr(element, "AXRole"), _attr(element, "AXSubrole")
    result = focused_result(bundle_id, role, _attr(element, "AXValue"), subrole)
    if result is None:
        return None, f"값 없음 또는 비밀번호 칸 (role={role}, subrole={subrole})"
    return result, ""


def read_focused_text() -> tuple[str, str, str] | None:
    app = front_app()
    return read_focused(*app[:2])[0] if app else None


def main() -> None:
    if not AXIsProcessTrusted():
        print("손쉬운 사용 권한이 없습니다. 시스템 설정 → 개인정보 보호 및 보안 → 손쉬운 사용에서 터미널 앱을 켜세요.")
        return
    while True:
        app = front_app()
        if app is None:
            print("맨 앞 앱을 알 수 없음")
        else:
            pid, bundle_id, name = app
            got, why = read_focused(pid, bundle_id)
            if got is None:
                print(f"{name}: {why}")
            else:
                print(f"{name} {got[1]} 길이={len(got[2])} 앞부분={got[2][:PREVIEW_CHARS]!r}")
        time.sleep(1)


if __name__ == "__main__":
    main()
