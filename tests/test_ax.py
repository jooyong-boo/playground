from spikes.ax_probe import focused_result


def test_secure_field_is_skipped():
    """[task:spell-alarm-phase1:T-02] 비밀번호 칸은 None, 일반 칸은 (bundle id, 역할, 값)을 그대로 돌려준다."""
    assert focused_result("com.google.Chrome", "AXSecureTextField", "pw1234") is None
    assert focused_result("com.google.Chrome", "AXTextField", "pw1234", subrole="AXSecureTextField") is None
    assert focused_result("com.tinyspeck.slackmacgap", "AXTextArea", "안녕 😀 @boo\n둘째 줄") == (
        "com.tinyspeck.slackmacgap",
        "AXTextArea",
        "안녕 😀 @boo\n둘째 줄",
    )
    assert focused_result("com.apple.Notes", "AXTextArea", None) is None
