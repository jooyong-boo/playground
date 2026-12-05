//! macOS 손쉬운 사용 권한 안내. 시스템 권한 창 하나만 띄운다: 켤 앱(spell-alarm) 이름이 나오고,
//! [시스템 설정 열기] 를 누르면 그 앱이 이미 목록에 올라와 있다. 안내 글은 메뉴 첫 줄로 보인다.
use crate::ax;

/// 권한이 생길 때까지 `wait()`(메뉴·화면 이벤트 처리)를 되풀이한다. `wait` 가 false(종료)면 false.
pub fn wait_for_permission(mut wait: impl FnMut() -> bool) -> bool {
    if ax::is_trusted() {
        return true;
    }
    ax::request_trust();
    while !ax::is_trusted() {
        if !wait() {
            return false;
        }
    }
    true
}
