"""텔레그램: 알림 송신과 사람만 누를 수 있는 확인 버튼·한도 명령."""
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
