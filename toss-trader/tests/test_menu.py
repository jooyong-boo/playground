from conftest import Clock, set_limits
from toss_trader.telegram_bot import Menu


def _buttons(reply) -> list[tuple[str, str]]:
    return [button for row in reply[1] for button in row]


def _datas(reply) -> list[str]:
    return [data for _, data in _buttons(reply)]


def test_menu_shows_buttons_only_to_owner(store, client):
    """[task:toss-trader:T-27] /menu·/start 를 보내면 [한도]·[규칙]·[감시 재개] 버튼이 오고, 허용 chat 이 아니면 답하지 않는다."""
    menu = Menu(store, client, 777)
    for command in ("/menu", "/start"):
        reply = menu.command(command, 777)
        labels = " ".join(label for label, _ in _buttons(reply))
        assert "한도" in labels and "규칙" in labels and "재개" in labels
        assert menu.command(command, 999) is None
    assert menu.command("/limits", 777) is None  # 메뉴 명령이 아니면 기존 명령 처리로 넘긴다
    assert menu.press("m:limits", 999) is None


def test_limit_changed_by_buttons(store, client):
    """[task:toss-trader:T-28] [한도]에서 한도를 골라 숫자만 보내면 같은 검증으로 바뀌고, 잘못된 값·[취소]·5분 경과·다른 chat 은 값을 바꾸지 않는다."""
    clock = Clock(1_000)
    menu = Menu(store, client, 777, now=clock)
    set_limits(store, per_order_krw=1000)
    before = store.limits()

    listing = menu.press("m:limits", 777)
    limit_buttons = {data: label for label, data in _buttons(listing) if data.startswith("lim:")}
    assert len(limit_buttons) == 5
    assert "1,000" in limit_buttons["lim:per_order_krw"]

    prompt = menu.press("lim:per_order_krw", 777)
    assert "숫자" in prompt[0] and "lim:cancel" in _datas(prompt)
    assert "양수" in menu.text("abc", 777)[0]
    assert "양수" in menu.text("-5", 777)[0]
    assert menu.text("5", 999) is None  # 다른 chat
    assert store.limits() == before
    assert "500,000" in menu.text("500,000", 777)[0]
    assert store.limits()["per_order_krw"] == "500000"
    assert menu.text("700000", 777) is None  # 바꾼 뒤에는 대기가 끝난다

    menu.press("lim:daily_total_krw", 777)
    menu.press("lim:cancel", 777)
    assert menu.text("5", 777) is None

    menu.press("lim:daily_total_krw", 777)
    clock.t += 301
    assert menu.text("5", 777) is None
    assert store.limits()["daily_total_krw"] == before["daily_total_krw"]


def test_rule_off_by_button(store, client):
    """[task:toss-trader:T-29] [규칙]은 대기·켜짐 규칙만 보여 주고 규칙마다 [끄기] 버튼으로 끈다. 켜는 버튼은 없다."""
    def add(state):
        rule_id = store.rule_add(symbol="NVDA", op=">=", price="1", side="BUY", quantity="1")
        store.rule_set_state(rule_id, state)
        return rule_id

    active, pending, off = add("active"), add("pending"), add("off")
    menu = Menu(store, client, 777)
    listing = menu.press("m:rules", 777)
    datas = _datas(listing)
    assert f"roff:{active}" in datas and f"roff:{pending}" in datas and f"roff:{off}" not in datas
    assert not any(d.startswith("ra:") for d in datas)

    assert menu.press(f"roff:{pending}", 999) is None
    assert store.rule_get(pending)["state"] == "pending"
    assert "껐" in menu.press(f"roff:{active}", 777)[0]
    assert store.rule_get(active)["state"] == "off"
