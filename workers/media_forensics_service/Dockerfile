# Build a minimal, statically linked FFprobe from the signed upstream release.
# Runtime is Alpine 3.25: no FFmpeg CLI, decoders, encoders, filters, muxers,
# hardware devices or network protocols are shipped in the production image.
FROM python:3.12.16-alpine3.25 AS build

ARG FFMPEG_VERSION=9.1
ARG FFMPEG_RELEASE_KEY_FP_1=FCF986EA
ARG FFMPEG_RELEASE_KEY_FP_2=15E6E293
ARG FFMPEG_RELEASE_KEY_FP_3=A5644F10
ARG FFMPEG_RELEASE_KEY_FP_4=B4322F04
ARG FFMPEG_RELEASE_KEY_FP_5=D67658D8

RUN apk upgrade --no-cache \
    && apk add --no-cache build-base ca-certificates curl gnupg xz

COPY workers/media_forensics_service/requirements.txt /tmp/requirements.txt
RUN pip install --no-cache-dir --prefix=/install -r /tmp/requirements.txt

WORKDIR /tmp/ffmpeg-build

RUN set -eux; \
    export GNUPGHOME="$(mktemp -d)"; \
    curl -fsSL https://ffmpeg.org/ffmpeg-devel.asc -o "$GNUPGHOME/ffmpeg-devel.asc"; \
    fingerprint="$(gpg --batch --show-keys --with-colons "$GNUPGHOME/ffmpeg-devel.asc" | awk -F: '$1 == "fpr" { print $10; exit }')"; \
    expected_fingerprint="${FFMPEG_RELEASE_KEY_FP_1}${FFMPEG_RELEASE_KEY_FP_2}${FFMPEG_RELEASE_KEY_FP_3}${FFMPEG_RELEASE_KEY_FP_4}${FFMPEG_RELEASE_KEY_FP_5}"; \
    test "$fingerprint" = "$expected_fingerprint"; \
    gpg --batch --homedir "$GNUPGHOME" --import "$GNUPGHOME/ffmpeg-devel.asc"; \
    curl -fsSLO "https://ffmpeg.org/releases/ffmpeg-${FFMPEG_VERSION}.tar.xz"; \
    curl -fsSLO "https://ffmpeg.org/releases/ffmpeg-${FFMPEG_VERSION}.tar.xz.asc"; \
    gpg --batch --homedir "$GNUPGHOME" --verify "ffmpeg-${FFMPEG_VERSION}.tar.xz.asc" "ffmpeg-${FFMPEG_VERSION}.tar.xz"; \
    tar -xJf "ffmpeg-${FFMPEG_VERSION}.tar.xz"; \
    cd "ffmpeg-${FFMPEG_VERSION}"; \
    ./configure \
      --prefix=/opt/ffprobe \
      --disable-everything \
      --enable-ffprobe \
      --disable-ffmpeg \
      --disable-ffplay \
      --disable-network \
      --disable-autodetect \
      --disable-asm \
      --disable-avdevice \
      --disable-avfilter \
      --disable-encoders \
      --disable-decoders \
      --disable-muxers \
      --disable-devices \
      --enable-demuxers \
      --enable-parsers \
      --enable-protocol=file,pipe,crypto,data \
      --enable-static \
      --disable-shared \
      --extra-cflags="-O2 -fstack-protector-strong -D_FORTIFY_SOURCE=2" \
      --extra-ldflags="-static -Wl,-z,relro,-z,now"; \
    make -j"$(nproc)" ffprobe; \
    install -D -m 0755 ffprobe /opt/ffprobe/bin/ffprobe; \
    if readelf -l /opt/ffprobe/bin/ffprobe | grep -q INTERP; then \
      echo "FFprobe must be statically linked before entering the runtime image." >&2; \
      exit 1; \
    fi; \
    /opt/ffprobe/bin/ffprobe -version | grep -F "ffprobe version ${FFMPEG_VERSION}"

FROM python:3.12.16-alpine3.25 AS runtime

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    VDOAI_WORKER_DATA_DIR=/data

RUN apk upgrade --no-cache \
    && apk add --no-cache ca-certificates su-exec \
    && addgroup -S -g 10001 worker \
    && adduser -S -D -H -u 10001 -G worker -s /bin/false worker \
    && mkdir -p /app /data/work /data/reports \
    && chown -R 10001:10001 /app /data

COPY --from=build /install /usr/local
COPY --from=build /opt/ffprobe/bin/ffprobe /usr/local/bin/ffprobe

WORKDIR /app
COPY workers/media_forensics_service/app.py /app/app.py
COPY workers/media_forensics/README.md /app/README.media.md
COPY workers/media_forensics/analyze.py /app/analyze.py
COPY workers/media_forensics_service/maintenance.py /app/maintenance.py
COPY workers/media_forensics_service/entrypoint.sh /app/entrypoint.sh
RUN chmod 755 /app/entrypoint.sh \
    && ffprobe -version | grep -F "ffprobe version 9.1"

USER 10001:10001
ENTRYPOINT ["/app/entrypoint.sh"]
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8080/readyz', timeout=3).read()"
CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8080", "--workers", "1"]
