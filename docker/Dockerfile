# Godspeed Mission Control, as one Docker image.
#
# Built FROM the official Hermes image, which already brings the hard parts: a non-root
# account (hermes, uid 10000), the s6 supervisor that restarts the gateway, Git, Node and
# a browser. This layer adds only what the installer needs and the installer itself, at
# the same pins the one-line server installer uses, so the image and the plain server run
# the same code. Build from the repository root:
#
#   docker build -f docker/Dockerfile -t godspeed-mission-control .
#
# Everything a reader owns lives in one volume, /opt/data. Nothing else in the image is
# writable by the assistant, so an upgrade is: pull the new image, keep the volume.

# Pinned by tag AND digest: a tag can be moved, a digest cannot. The digest is the multi-platform
# index (linux/amd64 and linux/arm64), and this line must equal `image` in
# notebook/core/hermes-tested.json, the Hermes this Godspeed was tested with
# (notebook/test/hermes-tested-pin.test.mjs fails when they differ).
ARG HERMES_IMAGE=nousresearch/hermes-agent:v1.0.0@sha256:0e964bd756f03328d591d12e5457259fdc494f014defc800dfe36798f9d392a8
FROM ${HERMES_IMAGE}

USER root

# gh signs the machine in to GitHub with a code and creates the private repository; jq
# reads Telegram's answers; age seals the notebook key. The rest is already in the base.
# gh comes from GitHub's own package source (docs/install_linux.md in cli/cli), not Debian's:
# Debian's is 2.46, which does not know `gh auth login --skip-ssh-key`, the flag the shared
# installer (kit-bootstrap ensure_gh_auth) uses. Found on the first real Telegram setup,
# 2026-10-01; the tests stand in for gh, so none of them could see it.
RUN set -eu; \
    mkdir -p -m 755 /etc/apt/keyrings; \
    curl -fsSL -o /etc/apt/keyrings/githubcli-archive-keyring.gpg https://cli.github.com/packages/githubcli-archive-keyring.gpg; \
    chmod go+r /etc/apt/keyrings/githubcli-archive-keyring.gpg; \
    echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" \
      > /etc/apt/sources.list.d/github-cli.list; \
    apt-get update; \
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends gh jq age procps; \
    rm -rf /var/lib/apt/lists/*; \
    gh auth login --help | grep -q -- --skip-ssh-key

# supercronic runs the installer's own daily jobs (the prompt archive, the notebook
# sync), which it puts on the clock with `crontab`; a container has no cron daemon.
# Pinned by version and checked against its SHA-256 (the release notes' SHA-1 matched too).
ARG TARGETARCH
ARG SUPERCRONIC_VERSION=v0.2.49
RUN set -eu; \
    case "${TARGETARCH:-amd64}" in \
      amd64) sha=a53ae236602c7338aba3fbaff40bda6300eae3b9fedb8261eb06cfe3724430c1 ;; \
      arm64) sha=02aa0cb229ba09050cba6638059dadb9eedc2276632ea43d6a57a2f8c1629dd5 ;; \
      *) echo "no supercronic for ${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    curl -fsSL -o /usr/local/bin/supercronic \
      "https://github.com/aptible/supercronic/releases/download/${SUPERCRONIC_VERSION}/supercronic-linux-${TARGETARCH:-amd64}"; \
    echo "$sha  /usr/local/bin/supercronic" | sha256sum -c -; \
    chmod 755 /usr/local/bin/supercronic

# The browser the assistant reads web pages with (D-283). Hermes 1.0 drives the Chromium its image
# carries by itself (browser_exec): agent-browser left Hermes, and tools/browser_tool.py no longer
# names a version of it. Godspeed's own computer link (computer/mcp.js, "your computer lends its
# browser") still drives Chrome through the agent-browser program, which the base image does not
# carry, so it is installed here: at the version Godspeed's tests ran with (it no longer follows
# Hermes), checked against the npm registry's SHA-512, its native program for this processor linked
# onto the PATH, and the image's Chromium named at a path that survives a base image bump. That
# Chromium is the binary the image names in /etc/hermes/chromium-executable-path (Hermes 1.0 keeps
# it in its managed tool store, /opt/hermes/tools; before 1.0 it was a Playwright headless shell).
ARG AGENT_BROWSER_VERSION=0.26.0
ARG AGENT_BROWSER_SHA512=a5da927e3c1b152a7eaa7c256f6836ddef705ef78839f322d7dc693c0f716546f3100529e96e180598fa61b8fccf833b5a471b1830d873ea032070edf51dc40d
RUN set -eu; \
    case "${TARGETARCH:-amd64}" in \
      amd64) arch=x64 ;; \
      arm64) arch=arm64 ;; \
      *) echo "no agent-browser for ${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    curl -fsSL -o /tmp/agent-browser.tgz \
      "https://registry.npmjs.org/agent-browser/-/agent-browser-${AGENT_BROWSER_VERSION}.tgz"; \
    echo "$AGENT_BROWSER_SHA512  /tmp/agent-browser.tgz" | sha512sum -c -; \
    mkdir -p /opt/godspeed/agent-browser; \
    tar -xzf /tmp/agent-browser.tgz -C /opt/godspeed/agent-browser --strip-components=1 --no-same-owner; \
    rm /tmp/agent-browser.tgz; \
    find /opt/godspeed/agent-browser/bin -type f ! -name "agent-browser-linux-$arch" -delete; \
    chmod 755 "/opt/godspeed/agent-browser/bin/agent-browser-linux-$arch"; \
    ln -sf "/opt/godspeed/agent-browser/bin/agent-browser-linux-$arch" /usr/local/bin/agent-browser; \
    agent-browser --version | grep -qx "agent-browser ${AGENT_BROWSER_VERSION}"; \
    chrome="$(cat /etc/hermes/chromium-executable-path)"; \
    test -n "$chrome" && test -x "$chrome"; \
    ln -sf "$chrome" /opt/godspeed/chrome-headless-shell
ENV AGENT_BROWSER_EXECUTABLE_PATH=/opt/godspeed/chrome-headless-shell

# The kit: this repository at the commit being built.
COPY . /opt/godspeed/kit

# kit-bootstrap at the SAME pin server/install.sh names (its KB_PIN line), read from the
# file rather than written twice, so the two can never disagree. The pin is a full commit or a
# tag: fetched by name, which takes either (`git clone --branch` takes no commit).
RUN set -eu; \
    pin="$(sed -n 's/^KB_PIN="\(.*\)"$/\1/p' /opt/godspeed/kit/server/install.sh)"; \
    test -n "$pin"; \
    git init -q /opt/godspeed/kit-bootstrap; \
    git -C /opt/godspeed/kit-bootstrap fetch -q --depth 1 https://github.com/MichaelZelbel/kit-bootstrap.git "$pin"; \
    git -C /opt/godspeed/kit-bootstrap -c advice.detachedHead=false checkout -q --detach FETCH_HEAD; \
    rm -rf /opt/godspeed/kit/.git /opt/godspeed/kit-bootstrap/.git; \
    echo "$pin" > /opt/godspeed/kit-bootstrap/PIN

COPY docker/rootfs/ /
RUN chmod 755 /usr/local/bin/godspeed-setup /usr/local/bin/godspeed-patrol /usr/local/bin/crontab \
              /usr/local/bin/godspeed-telegram-setup \
              /etc/s6-overlay/s6-rc.d/godspeed-patrol/run /etc/s6-overlay/s6-rc.d/godspeed-cron/run \
              /etc/s6-overlay/s6-rc.d/godspeed-upgrade/run /etc/s6-overlay/s6-rc.d/godspeed-telegram-setup/run \
              /etc/s6-overlay/s6-rc.d/godspeed-computer/run \
              /opt/godspeed/kit/computer/godspeed-computer /opt/godspeed/kit/computer/relay.js \
              /opt/godspeed/kit/computer/mcp.js /opt/godspeed/kit/computer/helper.js; \
    ln -sf /opt/godspeed/kit/computer/godspeed-computer /usr/local/bin/godspeed-computer

# The computer link (computer use layer 2, D-285): the user's own computer connects OUT to this
# one port and lends Godspeed Chrome to the assistant. Nothing answers on it until the assistant
# was asked for a connection code; GODSPEED_COMPUTER=off keeps it closed (compose.yaml).
EXPOSE 7443

# Which image this is, so a new one knows to run the update path once on an old volume.
ARG VERSION=dev
ARG REVISION=unknown
RUN echo "${VERSION}+${REVISION}" > /opt/godspeed/VERSION

# Container mode for the installer, and where it finds what the image carries.
ENV KB_CONTAINER=1 \
    KB_KIT_DIR=/opt/godspeed/kit \
    KB_BOOTSTRAP_DIR=/opt/godspeed/kit-bootstrap \
    GODSPEED=/opt/data/godspeed \
    KB_SYNC_SOURCES=hermes

# Healthy means the supervisor reports the gateway up. Asked through s6 rather than
# through `hermes gateway status`, which starts Python and takes seconds every probe.
# Hermes 1.0 keeps the per-profile gateway slots in /run/hermes-service (a scan folder of its own,
# run as the hermes account); /run/service holds only the image's fixed services.
HEALTHCHECK --interval=60s --timeout=10s --start-period=120s --retries=3 \
  CMD /command/s6-svstat -u /run/hermes-service/gateway-default 2>/dev/null | grep -qx true

LABEL org.opencontainers.image.title="Godspeed Mission Control" \
      org.opencontainers.image.description="A personal AI that lives in your own folder and answers on Telegram, confined to one container." \
      org.opencontainers.image.source="https://github.com/MichaelZelbel/godspeed-mission-control" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.revision="${REVISION}"

CMD ["gateway", "run"]
