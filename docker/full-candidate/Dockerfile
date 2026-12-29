FROM node:22.19.0-bookworm-slim@sha256:4a4884e8a44826194dff92ba316264f392056cbe243dcc9fd3551e71cea02b90 AS frontend
ARG REVISION=unknown
ARG USE_VERIFIED_FRONTEND=0
WORKDIR /build/notebook/ui
COPY notebook/ui/package*.json ./
RUN npm ci --no-audit --no-fund
COPY notebook/ui/ ./
# The UI imports shared files from core (habit artwork, the impact scale), the Charm Challenge's
# words (its card on the Trackers shelf) and the coach's area and habit writers (the layout audit's
# seed); prebuilt-frontend.test.mjs checks every import is here.
COPY notebook/core/ ../core/
COPY notebook/shared/ ../shared/
COPY third-party/addons/godspeed-charm/lib/ ../../third-party/addons/godspeed-charm/lib/
COPY third-party/addons/godspeed-coach/lib/ ../../third-party/addons/godspeed-coach/lib/
COPY notebook/scripts/verify-prebuilt-frontend.mjs /verify-prebuilt-frontend.mjs
RUN if [ "$USE_VERIFIED_FRONTEND" = 1 ]; then node /verify-prebuilt-frontend.mjs /build/notebook/ui "$REVISION"; else npm run build; fi

# The base: the image docker/Dockerfile builds (published by .github/workflows/docker.yml), with the
# computer link (computer/, its s6 service and port 7443). This one was built from commit 3b56449 on
# the Hermes named on the next comment line, the one notebook/core/hermes-tested.json names. Whenever
# docker/Dockerfile's base changes (a new HERMES_IMAGE above all), move this FROM line to the digest
# docker.yml publishes for that commit and that comment line with it: until 9 December 2026 this
# line still named a base on Hermes 0.21.5, so the server Godspeed shipped kept the old Hermes after
# docker/Dockerfile had moved to 1.0. notebook/test/hermes-tested-pin.test.mjs fails when the comment
# line and hermes-tested.json differ, and docker/full-candidate/test.sh fails when the built image's
# `hermes --version` does not name that release. The digest is immutable.
# Hermes in this base: nousresearch/hermes-agent:v1.0.0@sha256:0e964bd756f03328d591d12e5457259fdc494f014defc800dfe36798f9d392a8
FROM ghcr.io/michaelzelbel/godspeed-mission-control@sha256:4e62776a03b7ea870635bf8ce9b5d80c33e62cfeb56e65216eeb3b1fe155dc14
USER root
# Voice notes: faster-whisper understands them, and edge-tts is the free voice that answers them
# (notebook/core/voice-replies.mjs). Hermes 1.0 leaves both out of its image and installs them on
# first use, from the internet, into a new environment on the data volume; that would make the first
# voice note wait minutes, or fail on a server that may not download. So they are installed into
# Hermes' own environment here, at the versions Hermes 1.0's uv.lock names (its edge-tts and
# stt-whisper extras, and the parts of faster-whisper that need wheels for its Python 3.14), and
# Hermes finds them already there. The assistant's account may not write to this environment, so the
# versions installed now are the ones it imports. Hermes 1.0 puts no uv on the PATH; its own pinned
# uv is in its tool store, /opt/hermes/tools/uv-<version>-<platform>/uv. The lock file uv leaves in
# the environment is removed again, as Hermes' own image does.
RUN set -eu; \
    uv="$(ls -1 /opt/hermes/tools/uv-*/uv | head -n 1)"; \
    test -x "$uv"; \
    "$uv" pip install --python /opt/hermes/.venv/bin/python3 --no-cache \
      faster-whisper==1.2.1 av==18.1.0 ctranslate2==4.8.3 onnxruntime==1.31.0 numpy==2.5.4 \
      tokenizers==0.23.3 huggingface-hub==1.33.0 edge-tts==7.3.1; \
    rm -f /opt/hermes/.venv/.lock
# A real init as process 1, so every finished program is collected. This image replaces the base's
# own entrypoint (s6-overlay's /init, which collected them), and the base's /usr/bin/tini is a shim
# that only hands on to that /init. With the notebook's supervisor as process 1 nothing collected
# a program whose parent had gone: git 2.47 finishes every fetch by starting its maintenance in the
# background (it detaches), so each sync left one, and on a test server about 6,500 of
# them had piled up by 15 October 2026. Compose's `init: true` did the same, but only where a
# Compose file asked for it, and that server's did not. tini 0.19.0, static, checked by its
# published SHA-256. -s: still collects them when a host init runs in front of it.
RUN curl -fsSLo /usr/local/sbin/tini-static https://github.com/krallin/tini/releases/download/v0.19.0/tini-static-amd64 \
 && echo 'c5b0666b4cb676901f90dfcb37106783c5fe2077b04590973b885950611b30ee  /usr/local/sbin/tini-static' | sha256sum -c - \
 && chmod 755 /usr/local/sbin/tini-static
# The notebook runs on the Node it was built and tested with (22.19.0, the first stage's). Hermes 1.0
# links /usr/local/bin/node to the Node in its own tool store; the link is removed first, so the copy
# below takes its place instead of writing over Hermes' own Node through it.
RUN rm -f /usr/local/bin/node
COPY --from=frontend /usr/local/bin/node /usr/local/bin/node
COPY . /opt/godspeed/kit/
COPY --from=frontend /build/notebook/ui/dist /opt/godspeed/kit/notebook/ui/dist
# The kit belongs to root and the assistant's account (hermes) can read and run it, never change it.
# The entrypoint and setup-code.mjs are run by root before it hands over to hermes; if hermes could
# rewrite them, a fooled assistant would be root at the next start. (Until this change the whole kit
# was handed to hermes, though nothing in it is written at run time: the base image never did.)
RUN chown -R root:root /opt/godspeed/kit && chmod -R go-w,a+rX /opt/godspeed/kit \
 && chmod 755 /opt/godspeed/kit/docker/full-candidate/entrypoint.sh
ENV GODSPEED_WORKSPACE=/opt/data/full-candidate/workspace \
    GODSPEED_MEDIA_ROOT=/opt/data/full-candidate/media \
    GODSPEED_BIND=0.0.0.0 GODSPEED_PORT=47831 GODSPEED_LOCAL_PORT=47832 GODSPEED_DEVICE=vps \
    HOME=/opt/data/full-candidate/hermes HERMES_HOME=/opt/data/full-candidate/hermes \
    GODSPEED_FILE_HERMES=0 GODSPEED_NODE=/usr/local/bin/node \
    GODSPEED_ASSISTANT_PUBLISHER=/opt/godspeed/kit/notebook/scripts/save-assistant-state.mjs \
    PYTHONPATH=/opt/godspeed/kit/notebook/assistant-files \
    GODSPEED_COMPUTER=off GODSPEED_ORIGINAL_RUNTIME=on \
    GODSPEED_TELEGRAM=web GODSPEED_TELEGRAM_DIR=/opt/data/full-candidate/telegram
EXPOSE 47831
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD node -e "fetch('http://127.0.0.1:47831/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"
ARG REVISION=unknown
# The commit this image was built from, so the server can name installers of its own version.
ENV GODSPEED_REVISION=${REVISION}
LABEL org.opencontainers.image.title="Godspeed Mission Control" \
      org.opencontainers.image.revision="${REVISION}" org.opencontainers.image.licenses="MIT AND AGPL-3.0-only"
ENTRYPOINT ["/usr/local/sbin/tini-static", "-s", "--", "/opt/godspeed/kit/docker/full-candidate/entrypoint.sh"]
CMD []
