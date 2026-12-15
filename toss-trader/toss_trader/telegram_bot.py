"""텔레그램: 알림 송신과 사람만 누를 수 있는 확인 버튼·한도 명령."""
import time
from decimal import Decimal, InvalidOperation
from typing import Protocol

from telegram import InlineKeyboardButton, InlineKeyboardMarkup


class Notifier(Protocol):
    async def send(self, text: str, buttons: list[tuple[str, str]] | None = None) -> None: ...


class TelegramNotifier:
    def __init__(self, bot, chat_id: int):
        self.bot = bot
        self.chat_id = chat_id

    async def send(self, text: str, buttons: list[tuple[str, str]] | None = None) -> None:
        markup = InlineKeyboardMarkup([[InlineKeyboardButton(label, callback_data=data) for label, data in buttons]]) if buttons else None
        await self.bot.send_message(chat_id=self.chat_id, text=text, reply_markup=markup)


STATE_REPLIES = {
    "submitted": "✅ 주문이 접수됐습니다.",
    "blocked": "⛔ 한도에 걸려 주문하지 않았습니다.",
    "rejected": "⛔ 토스가 주문을 거절했습니다.",
    "unknown": "⚠️ 주문 결과를 알 수 없습니다. 토스 앱에서 확인해 주세요.",
    "expired": "⌛ 10분이 지나 만료된 요청입니다. 다시 요청해 주세요.",
    "already-handled": "이미 처리된 요청입니다.",
    "not-found": "요청을 찾지 못했습니다.",
    "cancelled": "취소했습니다.",
    "ignored": "",
}


def _parse_id(data: str) -> int | None:
    _, _, raw = data.partition(":")
    return int(raw) if raw.isdigit() else None


async def handle_callback(data: str, chat_id: int, orders, store) -> str:
    """텔레그램 인라인 버튼. ok/no: 주문 확인·취소, ra/rn: 규칙 활성화·거절."""
    target = _parse_id(data)
    if target is None:
        return ""
    kind = data.split(":", 1)[0]
    if kind == "ok":
        state = await orders.confirm(target, chat_id)
    elif kind == "no":
        state = await orders.cancel_request(target, chat_id)
    elif kind in ("ra", "rn"):
        if chat_id != orders.allowed_chat_id:
            return ""
        new_state = "active" if kind == "ra" else "off"
        changed = store.rule_set_state(target, new_state, from_states=("pending",))
        if not changed:
            return "이미 처리된 규칙입니다."
        return f"규칙 #{target} 을(를) 켰습니다. 조건이 맞으면 확인 없이 주문합니다." if kind == "ra" else f"규칙 #{target} 을(를) 거절했습니다."
    else:
        return ""
    return STATE_REPLIES.get(state, state)


def _limits_text(store) -> str:
    from .orders import LIMIT_LABELS, LIMIT_NAMES

    limits = store.limits()
    lines = [f"{name} = {limits.get(name, '미설정')}  ({LIMIT_LABELS[name]})" for name in LIMIT_NAMES]
    missing = [n for n in LIMIT_NAMES if n not in limits]
    footer = "\n⚠️ 미설정 한도가 있어 모든 주문이 막혀 있습니다." if missing else ""
    return "현재 한도\n" + "\n".join(lines) + footer + "\n바꾸기: /setlimit <이름> <값>"


BAD_LIMIT = "한도는 양수여야 합니다(매수 횟수는 정수)."


def _parse_limit(name: str, raw: str) -> Decimal | None:
    try:
        value = Decimal(raw.strip().replace(",", ""))
    except InvalidOperation:
        return None
    if not value.is_finite() or value <= 0 or (name == "per_symbol_daily_buys" and value != value.to_integral_value()):
        return None
    return value


def _set_limit(store, args: list[str]) -> str:
    from .orders import LIMIT_NAMES

    if len(args) != 2:
        return "사용법: /setlimit <이름> <값>"
    name, raw = args
    if name not in LIMIT_NAMES:
        return f"모르는 한도 이름입니다: {name}\n가능: {', '.join(LIMIT_NAMES)}"
    value = _parse_limit(name, raw)
    if value is None:
        return BAD_LIMIT
    store.limit_set(name, format(value, "f"))
    return f"{name} = {format(value, 'f')} 로 바꿨습니다."


def _rules_text(store) -> str:
    rules = [r for r in store.rule_list() if r["state"] in ("pending", "active")]
    if not rules:
        return "켜져 있거나 대기 중인 규칙이 없습니다."
    return "\n".join(f"#{r['id']} [{r['state']}] {r['symbol']} {r['op']} {r['price']} → {r['side']} "
                     f"{r['amount_krw'] or ''}{'원' if r['amount_krw'] else (r['quantity'] or '') + '주'}" for r in rules)


async def handle_command(text: str, chat_id: int, store, client, allowed_chat_id: int) -> str:
    """텔레그램 명령. 한도는 여기(사람)에서만 바꾼다."""
    if chat_id != allowed_chat_id:
        return ""
    command, *args = text.strip().split()
    command = command.split("@", 1)[0]
    if command == "/limits":
        return _limits_text(store)
    if command == "/setlimit":
        return _set_limit(store, args)
    if command == "/resume":
        client.unblock()
        return "감시·주문을 다시 시작합니다. 다시 막히면 IP 등록을 확인해 주세요."
    if command == "/rules":
        return _rules_text(store)
    if command == "/ruleoff" and args and args[0].isdigit():
        changed = store.rule_set_state(int(args[0]), "off", from_states=("pending", "active"))
        return f"규칙 #{args[0]} 을(를) 껐습니다." if changed else "켜진 규칙이 아닙니다."
    return "명령: /menu(버튼), /limits, /setlimit <이름> <값>, /rules, /ruleoff <번호>, /resume"


Reply = tuple[str, list[list[tuple[str, str]]]]


MENU_COMMANDS = ("/menu", "/start")
MENU_PREFIXES = ("m:", "lim:", "roff:", "ca:", "cr:")
TOGGLES = {"m:ai": ("ai_enabled", "🧠 AI 매매", "AI 매매를 켰습니다. 한도 안에서 확인 없이 주문합니다.", "AI 매매를 껐습니다."),
           "m:day": ("day_mode", "⚡ 단타 모드", "단타 모드를 켰습니다(5분마다 판단).", "단타 모드를 껐습니다(스윙 주기로 돌아감).")}
INPUT_TTL_SECONDS = 300


class Menu:
    """버튼 메뉴. 명령어 대신 누르고 숫자만 보낸다. 허용 chat 하나만 쓰므로 입력 대기는 하나만 둔다."""

    def __init__(self, store, client, allowed_chat_id: int, now=time.time):
        self.store = store
        self.client = client
        self.allowed_chat_id = allowed_chat_id
        self.now = now
        self._waiting: tuple[str, float] | None = None  # (한도 이름, 마감 시각)

    def command(self, text: str, chat_id: int) -> Reply | None:
        if chat_id != self.allowed_chat_id or text.strip().split("@", 1)[0] not in MENU_COMMANDS:
            return None
        toggles = [(f"{label}: {'켜짐' if self.store.flag(key) else '꺼짐'}", data) for data, (key, label, _, _) in TOGGLES.items()]
        return "무엇을 할까요?", [[("💰 한도", "m:limits"), ("🤖 규칙", "m:rules"), ("▶️ 감시 재개", "m:resume")], toggles]

    def press(self, data: str, chat_id: int) -> Reply | None:
        from .orders import LIMIT_LABELS, LIMIT_NAMES

        if chat_id != self.allowed_chat_id:
            return None
        kind, _, arg = data.partition(":")
        if data == "m:limits":
            limits = self.store.limits()
            rows = [[(f"{LIMIT_LABELS[n]}: {format(Decimal(limits[n]), ',') if n in limits else '미설정'}", f"lim:{n}")] for n in LIMIT_NAMES]
            return "바꿀 한도를 고르세요.", rows
        if data == "m:rules":
            rules = [r for r in self.store.rule_list() if r["state"] in ("pending", "active")]
            return _rules_text(self.store), [[(f"🛑 #{r['id']} 끄기", f"roff:{r['id']}")] for r in rules]
        if data == "m:resume":
            self.client.unblock()
            return "감시·주문을 다시 시작합니다. 다시 막히면 IP 등록을 확인해 주세요.", []
        if data in TOGGLES:
            key, _, on_text, off_text = TOGGLES[data]
            turn_on = not self.store.flag(key)
            self.store.setting_set(key, "1" if turn_on else "0")
            return (on_text if turn_on else off_text), []
        if kind in ("ca", "cr") and arg.isdigit():
            if not self.store.candidate_decide(int(arg), kind == "ca", self.now()):
                return "이미 처리된 후보입니다.", []
            symbol = self.store.candidate_get(int(arg))["symbol"]
            return (f"{symbol} 을(를) AI 매수 대상으로 승인했습니다." if kind == "ca"
                    else f"{symbol} 후보를 거절했습니다(30일 동안 다시 올리지 않음)."), []
        if data == "lim:cancel":
            self._waiting = None
            return "입력을 취소했습니다.", []
        if kind == "lim" and arg in LIMIT_NAMES:
            self._waiting = (arg, self.now() + INPUT_TTL_SECONDS)
            return f"{LIMIT_LABELS[arg]} 새 값을 숫자로 보내 주세요(5분 안에).", [[("취소", "lim:cancel")]]
        if kind == "roff" and arg.isdigit():
            changed = self.store.rule_set_state(int(arg), "off", from_states=("pending", "active"))
            return (f"규칙 #{arg} 을(를) 껐습니다." if changed else "켜진 규칙이 아닙니다."), []
        return None

    def text(self, text: str, chat_id: int) -> Reply | None:
        """한도 입력 대기 중에 온 숫자. 대기가 없거나 끝났으면 무시한다."""
        from .orders import LIMIT_LABELS

        if chat_id != self.allowed_chat_id or self._waiting is None:
            return None
        name, deadline = self._waiting
        if self.now() > deadline:
            self._waiting = None
            return None
        value = _parse_limit(name, text)
        if value is None:
            return BAD_LIMIT + " 다시 보내 주세요.", [[("취소", "lim:cancel")]]
        self.store.limit_set(name, format(value, "f"))
        self._waiting = None
        return f"{LIMIT_LABELS[name]} = {format(value, ',')} 로 바꿨습니다.", []


def register_handlers(app, orders, store, client, allowed_chat_id: int) -> None:
    """python-telegram-bot Application 에 버튼·명령 처리기를 단다. 허용 chat 외에는 답하지 않는다."""
    from telegram import Update
    from telegram.ext import CallbackQueryHandler, ContextTypes, MessageHandler, filters

    menu = Menu(store, client, allowed_chat_id)

    async def send(message, reply: Reply | None) -> None:
        if reply:
            text, rows = reply
            markup = InlineKeyboardMarkup([[InlineKeyboardButton(l, callback_data=d) for l, d in row] for row in rows]) if rows else None
            await message.reply_text(text, reply_markup=markup)

    async def on_button(update: Update, _: ContextTypes.DEFAULT_TYPE) -> None:
        query = update.callback_query
        data = query.data or ""
        await query.answer()
        if data.startswith(MENU_PREFIXES):
            await send(query.message, menu.press(data, query.message.chat_id))
            return
        reply = await handle_callback(data, query.message.chat_id, orders, store)
        if reply:
            await query.edit_message_reply_markup(reply_markup=None)
            await query.message.reply_text(reply)

    async def on_command(update: Update, _: ContextTypes.DEFAULT_TYPE) -> None:
        text, chat_id = update.message.text or "", update.effective_chat.id
        if reply := menu.command(text, chat_id):
            await send(update.message, reply)
            return
        reply = await handle_command(text, chat_id, store, client, allowed_chat_id)
        if reply:
            await update.message.reply_text(reply)

    async def on_text(update: Update, _: ContextTypes.DEFAULT_TYPE) -> None:
        await send(update.message, menu.text(update.message.text or "", update.effective_chat.id))

    app.add_handler(CallbackQueryHandler(on_button))
    app.add_handler(MessageHandler(filters.COMMAND & filters.Chat(allowed_chat_id), on_command))
    app.add_handler(MessageHandler(filters.TEXT & ~filters.COMMAND & filters.Chat(allowed_chat_id), on_text))
