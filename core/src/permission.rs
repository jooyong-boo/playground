//! macOS 손쉬운 사용 권한 안내. 시스템 권한 창 하나만 띄운다: 켤 앱(예: 터미널) 이름이 나오고,
//! [시스템 설정 열기] 를 누르면 그 앱이 이미 목록에 올라와 있다. 허용되면 감시를 시작한다.
use crate::ax;
use std::time::Duration;

pub fn wait_for_permission() -> Result<(), Box<dyn std::error::Error>> {
    if ax::is_trusted() {
        return Ok(());
    }
    eprintln!("입력 칸의 글을 읽으려면 '손쉬운 사용' 권한이 필요합니다.");
    eprintln!("화면에 뜬 권한 창에서 [시스템 설정 열기] 를 누르고, 목록에서 그 창에 나온 앱의 스위치를 켜 주세요.");
    eprintln!("켜면 자동으로 감시를 시작합니다.");
    ax::request_trust();
    while !ax::is_trusted() {
        std::thread::sleep(Duration::from_secs(1));
    }
    eprintln!("권한을 확인했습니다.");
    Ok(())
}
