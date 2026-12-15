"""집 맥 상시 실행 진입점: uv run python -m toss_trader"""
import logging
import sys

import uvicorn

from .app import build_app
from .config import load, missing

PORT = 8765


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    # httpx 는 요청 URL 전체를 INFO 로 남긴다. 텔레그램 URL 에는 봇 토큰이 들어 있다.
    logging.getLogger("httpx").setLevel(logging.WARNING)
    settings = load()
    if lacking := missing(settings):
        sys.exit(f".env 에 필요한 값이 없습니다: {', '.join(lacking)}")
    if not settings.toss_allow_token_issue:
        logging.warning("TOSS_ALLOW_TOKEN_ISSUE=1 이 아니라 토스 호출이 모두 거부됩니다(개발 맥이면 정상).")
    # 127.0.0.1 에만 연다. 외부에서는 Tailscale Funnel 이 HTTPS 로 받아 여기로 넘긴다.
    uvicorn.run(build_app(settings), host="127.0.0.1", port=PORT, proxy_headers=True)


if __name__ == "__main__":
    main()
