# Debian 12 is in the Debian LTS security-support window through 2028-06-30.
# Keep the Python runtime on ARM64/AMD64 and apply current LTS updates before
# installing FFmpeg and the minimal runtime helpers.
FROM python:3.12-slim-bookworm

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    VDOAI_WORKER_DATA_DIR=/data

RUN apt-get update \
    && apt-get dist-upgrade -y \
    && apt-get install -y --no-install-recommends ffmpeg ca-certificates gosu \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --uid 10001 --create-home --shell /usr/sbin/nologin worker \
    && mkdir -p /app /data/work /data/reports \
    && chown -R 10001:10001 /app /data

WORKDIR /app
COPY workers/media_forensics_service/requirements.txt /app/requirements.txt
RUN pip install --no-cache-dir -r /app/requirements.txt
COPY workers/media_forensics/analyze.py /app/analyze.py
COPY workers/media_forensics_service/app.py /app/app.py
COPY workers/media_forensics_service/maintenance.py /app/maintenance.py
COPY workers/media_forensics_service/entrypoint.sh /app/entrypoint.sh
RUN chmod 755 /app/entrypoint.sh

USER 10001:10001
ENTRYPOINT ["/app/entrypoint.sh"]
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8080/readyz', timeout=3).read()"
CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8080", "--workers", "1"]
