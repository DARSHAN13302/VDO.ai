FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --uid 10001 --create-home --shell /usr/sbin/nologin worker

WORKDIR /app
COPY analyze.py /app/analyze.py
COPY test_analyze.py /app/test_analyze.py

USER 10001:10001
ENTRYPOINT ["python", "/app/analyze.py"]
