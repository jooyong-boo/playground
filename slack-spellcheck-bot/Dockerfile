FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY bot.py cost.py ./
# uid 고정: 바인드 마운트를 쓸 때 호스트에서 `sudo chown 10001 data` 로 맞춘다.
RUN useradd -r -u 10001 bot && mkdir -p /data && chown bot /data
ENV USAGE_LOG=/data/usage.jsonl PYTHONUNBUFFERED=1
USER bot
VOLUME /data
CMD ["python", "bot.py"]
