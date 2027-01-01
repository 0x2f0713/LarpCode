# LarpCode CLI container image (no desktop app).
#
# Preinstalls every runtime helper LarpCode checks for at startup (see
# packages/util/src/larpcode-dependencies.ts and larpcode-egress-manifest.ts):
#   - Tor Expert Bundle (tor + bundled libevent/OpenSSL shared libraries +
#     geoip/geoip6 + lyrebird and conjure-client pluggable transports).
#     LarpCode's runtime auto-install drops libevent-2.1.so.7, which makes tor
#     fail with "error while loading shared libraries: libevent-2.1.so.7".
#     Here tor ships with its .so files beside it AND system libevent/libssl.
#   - curl-impersonate (plus curl_chrome*/curl_firefox*/... profile wrappers).
#   - WARP helpers: wireproxy + wgcf (WireGuard) and usque (MASQUE).
#   - ripgrep (rg), git, curl, openssh-client, tini, and CA certificates.
#
# Every third-party download is pinned to the exact version and SHA-256 from
# packages/util/src/larpcode-egress-manifest.ts (and
# packages/core/src/ripgrep/release.ts for ripgrep). Bump version and hash
# together when updating the manifest.
#
# This file is identical to ./Dockerfile at the repository root and does not
# COPY from the build context, so either build command works:
#   docker build -t larpcode .
#   docker build -t larpcode packaging/docker
#
# Run the TUI in the current directory:
#   docker run -it --rm -v "$PWD:/workspace" larpcode
#
# Keep sessions, settings, and providers between runs:
#   docker run -it --rm -v "$PWD:/workspace" \
#     -v larpcode-data:/root/.local/share/opencode larpcode
#
# Pass --build-arg LARPCODE_VERSION=1.2.0 to pin a CLI release.

# syntax=docker/dockerfile:1

FROM debian:bookworm-slim AS deps

ARG TARGETARCH
SHELL ["/bin/bash", "-o", "pipefail", "-c"]

# Needed to run tor smoke checks during build; libssl3/libevent are also in final.
RUN apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
        ca-certificates \
        curl \
        libevent-2.1-7 \
        libssl3 \
        unzip \
    && rm -rf /var/lib/apt/lists/*

RUN set -eux; \
    arch="${TARGETARCH:-$(dpkg --print-architecture)}"; \
    case "$arch" in \
        amd64) \
            tor_slug="x86_64"; \
            curl_slug="x86_64-linux-gnu"; \
            tor_sha="7039cb16060ab22e669852e55774d894b55f25ea8bd0ab7194d3478429a58725"; \
            curl_sha="bc9bd2522fe1850dd54c0fff189c8dd606df3f222ab2a905f2dd255123c3f495"; \
            wireproxy_sha="e88c1d090740373fc606c1bafd81d9a5eadc642cce5667616e20e9d7a444f51c"; \
            wgcf_sha="4fb7a136aa470ece11d17949c7db07b040ec9c604742dc8680bcf1889f85d0c8"; \
            usque_sha="5a59df1db181e4bb3b8f362534c033d5a547477656c231b6bea906b01ce7be72"; \
            rg_platform="x86_64-unknown-linux-musl"; \
            rg_sha="54268ab4643c00a290a29b0086066d64b3f56236dd805ec64629a86f9bd29fd0" ;; \
        arm64) \
            tor_slug="aarch64"; \
            curl_slug="aarch64-linux-gnu"; \
            tor_sha="67040520d44c87ccaaf5aa7df0dc1ff122eb938dbb600ae7722e8b6b75282a4b"; \
            curl_sha="35a351db883f5ce82945bd8280c727b08e27aa48594d4eb9e091d8c80e936d52"; \
            wireproxy_sha="370e00bd2167960d1ecd1c3c1439715bbaa94a0a110a2040468670c9af6021b6"; \
            wgcf_sha="710ab2d8ac145d81a4cf0c11bdb0e05914f77ae2a45f67b87e718d84b4cb7301"; \
            usque_sha="8139041c0eaf372c2dd5408c3be0bfee56b736d50aba4d03ef1856b135783531"; \
            rg_platform="aarch64-unknown-linux-gnu"; \
            rg_sha="0b0bddcfaf42be1f3c56bf929d70defd1a2d96f2577aecbd7029a3734ddb4740" ;; \
        *) echo "Unsupported architecture: $arch (expected amd64 or arm64)" >&2; exit 1 ;; \
    esac; \
    fetch() { \
        curl -fsSL --retry 3 --retry-delay 2 -o "$3" "$1"; \
        echo "$2  $3" | sha256sum -c -; \
    }; \
    work="$(mktemp -d)"; \
    mkdir -p /staging/deps/tor/pluggable_transports \
             /staging/deps/impersonate \
             /staging/deps/warp \
             /staging/licenses/tor \
             /staging/licenses/curl-impersonate \
             /staging/bin; \
    \
    # 1. Tor Expert Bundle 16.0.1: daemon, shared libs, geoip, pluggable transports. \
    fetch "https://archive.torproject.org/tor-package-archive/torbrowser/16.0.1/tor-expert-bundle-linux-${tor_slug}-16.0.1.tar.gz" "$tor_sha" "$work/tor.tar.gz"; \
    mkdir -p "$work/tor"; \
    tar -xzf "$work/tor.tar.gz" -C "$work/tor"; \
    install -m 0755 "$work/tor/tor/tor" /staging/deps/tor/tor; \
    install -m 0644 "$work/tor/tor/"lib*.so* /staging/deps/tor/; \
    install -m 0644 "$work/tor/data/geoip" "$work/tor/data/geoip6" "$work/tor/data/torrc-defaults" /staging/deps/tor/; \
    install -m 0755 "$work/tor/tor/pluggable_transports/lyrebird" "$work/tor/tor/pluggable_transports/conjure-client" /staging/deps/tor/; \
    install -m 0644 "$work/tor/tor/pluggable_transports/pt_config.json" /staging/deps/tor/pt_config.json; \
    ln -s ../lyrebird /staging/deps/tor/pluggable_transports/lyrebird; \
    ln -s ../conjure-client /staging/deps/tor/pluggable_transports/conjure-client; \
    ln -s ../pt_config.json /staging/deps/tor/pluggable_transports/pt_config.json; \
    install -m 0644 "$work/tor/docs/"*.txt /staging/licenses/tor/; \
    \
    # 2. curl-impersonate v2.3.2: binary, curl_* wrappers, and LICENSE. \
    fetch "https://github.com/lexiforest/curl-impersonate/releases/download/v2.3.2/curl-impersonate-v2.3.2.${curl_slug}.tar.gz" "$curl_sha" "$work/curl.tar.gz"; \
    mkdir -p "$work/curl"; \
    tar -xzf "$work/curl.tar.gz" -C "$work/curl"; \
    install -m 0755 "$work/curl/curl-impersonate" /staging/deps/impersonate/curl-impersonate; \
    install -m 0644 "$work/curl/LICENSE" /staging/deps/impersonate/LICENSE; \
    for f in "$work/curl/"curl_*; do \
        [ -f "$f" ] || continue; \
        install -m 0755 "$f" /staging/deps/impersonate/; \
    done; \
    install -m 0644 "$work/curl/"LICENSE* /staging/licenses/curl-impersonate/; \
    \
    # 3. WARP helpers: wireproxy 1.1.3, wgcf 2.3.1, usque 5.0.0 (+ licenses). \
    fetch "https://github.com/windtf/wireproxy/releases/download/v1.1.3/wireproxy_linux_${arch}.tar.gz" "$wireproxy_sha" "$work/wireproxy.tar.gz"; \
    tar -xzf "$work/wireproxy.tar.gz" -C "$work" wireproxy; \
    install -m 0755 "$work/wireproxy" /staging/deps/warp/wireproxy; \
    fetch "https://github.com/ViRb3/wgcf/releases/download/v2.3.1/wgcf_2.3.1_linux_${arch}" "$wgcf_sha" /staging/deps/warp/wgcf; \
    chmod 0755 /staging/deps/warp/wgcf; \
    fetch "https://github.com/Diniboy1123/usque/releases/download/v5.0.0/usque_5.0.0_linux_${arch}.zip" "$usque_sha" "$work/usque.zip"; \
    unzip -q "$work/usque.zip" -d "$work/usque"; \
    install -m 0755 "$work/usque/usque" /staging/deps/warp/usque; \
    fetch "https://raw.githubusercontent.com/windtf/wireproxy/v1.1.3/LICENSE" "12e05cf70e2876d0cfd1c649e1c0032f82a370b365dcccd7d5a03feee17f2625" /staging/deps/warp/LICENSE.wireproxy; \
    fetch "https://raw.githubusercontent.com/ViRb3/wgcf/v2.3.1/LICENSE" "6f59111d0cb4d443c0cda4b85932c1f93a32137e31903b24877899e44e5d4a07" /staging/deps/warp/LICENSE.wgcf; \
    fetch "https://raw.githubusercontent.com/Diniboy1123/usque/v5.0.0/LICENSE.md" "b3e9fec720528afc8d92644ee0ec9b2659324970dea9d34d8c547c783124fd4b" /staging/deps/warp/LICENSE.usque; \
    \
    # 4. ripgrep 16.0.0 (same pin as packages/core/src/ripgrep/release.ts). \
    fetch "https://github.com/BurntSushi/ripgrep/releases/download/16.0.0/ripgrep-16.0.0-${rg_platform}.tar.gz" "$rg_sha" "$work/rg.tar.gz"; \
    tar -xzf "$work/rg.tar.gz" -C "$work"; \
    install -m 0755 "$work/ripgrep-16.0.0-${rg_platform}/rg" /staging/bin/rg; \
    \
    # Smoke-test staged binaries before copying into the final image. \
    LD_LIBRARY_PATH=/staging/deps/tor /staging/deps/tor/tor --version >/dev/null; \
    /staging/deps/impersonate/curl-impersonate --version >/dev/null; \
    /staging/deps/warp/wireproxy -v >/dev/null; \
    /staging/deps/warp/wgcf --help >/dev/null; \
    /staging/deps/warp/usque --help >/dev/null; \
    /staging/bin/rg --version >/dev/null; \
    rm -rf "$work"

FROM debian:bookworm-slim

# LarpCode CLI release to install; empty installs the latest release.
ARG LARPCODE_VERSION=
# Repository that publishes the CLI releases (upstream publishes; forks may not).
ARG LARPCODE_RELEASE_REPO=Tazmyan/LarpCode

SHELL ["/bin/bash", "-o", "pipefail", "-c"]

# Host bind mounts are owned by another user; trust them inside the container.
# libevent-2.1-7 / libssl3 / zlib1g cover Tor's runtime shared-library needs.
RUN apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
        ca-certificates \
        curl \
        git \
        libevent-2.1-7 \
        libssl3 \
        openssh-client \
        procps \
        tini \
        zlib1g \
    && rm -rf /var/lib/apt/lists/* \
    && git config --system --add safe.directory '*'

# deps/ sits beside the real binary (/usr/lib/larpcode/larpcode), which is the
# exact bundled layout findBundled() and torSiblingTransportDirs() walk up to.
COPY --from=deps /staging/deps /usr/lib/larpcode/deps
COPY --from=deps /staging/bin/rg /usr/local/bin/rg
COPY --from=deps /staging/licenses /usr/share/licenses/larpcode

# Also expose helpers on PATH for shells and external tooling. curl_* wrappers
# resolve "$dir/curl-impersonate", and /usr/local/bin/curl-impersonate exists.
RUN set -eux; \
    ln -sf /usr/lib/larpcode/deps/impersonate/curl-impersonate /usr/local/bin/curl-impersonate; \
    for f in /usr/lib/larpcode/deps/impersonate/curl_*; do \
        ln -sf "$f" "/usr/local/bin/$(basename "$f")"; \
    done; \
    ln -sf /usr/lib/larpcode/deps/warp/wireproxy /usr/local/bin/wireproxy; \
    ln -sf /usr/lib/larpcode/deps/warp/wgcf /usr/local/bin/wgcf; \
    ln -sf /usr/lib/larpcode/deps/warp/usque /usr/local/bin/usque; \
    printf '#!/bin/sh\nexport LD_LIBRARY_PATH=/usr/lib/larpcode/deps/tor${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}\nexec /usr/lib/larpcode/deps/tor/tor "$@"\n' > /usr/local/bin/tor; \
    chmod 0755 /usr/local/bin/tor

# Install the release CLI via the official installer (SHA-256 verified against
# cli.json) into /usr/lib/larpcode. A wrapper (not a symlink) keeps
# process.execPath at /usr/lib/larpcode/larpcode so bundled deps resolve.
RUN set -eux; \
    if [ -n "$LARPCODE_VERSION" ]; then \
        url="https://github.com/${LARPCODE_RELEASE_REPO}/releases/download/v${LARPCODE_VERSION}/install-cli.sh"; \
        curl -fsSL --retry 3 "$url" -o /tmp/install-cli.sh; \
        LARPCODE_INSTALL_DIR=/usr/lib/larpcode sh /tmp/install-cli.sh --version "$LARPCODE_VERSION"; \
    else \
        url="https://github.com/${LARPCODE_RELEASE_REPO}/releases/latest/download/install-cli.sh"; \
        curl -fsSL --retry 3 "$url" -o /tmp/install-cli.sh; \
        LARPCODE_INSTALL_DIR=/usr/lib/larpcode sh /tmp/install-cli.sh; \
    fi; \
    rm -f /tmp/install-cli.sh; \
    printf '#!/bin/sh\nexec /usr/lib/larpcode/larpcode "$@"\n' > /usr/local/bin/larpcode; \
    chmod 0755 /usr/local/bin/larpcode

# Explicit overrides resolve first (env -> bundled -> managed -> PATH), so the
# preinstalled helpers are used even when mounting data volumes over $HOME.
ENV PATH="/usr/local/bin:${PATH}" \
    LANG=C.UTF-8 \
    TERM=xterm-256color \
    LARPCODE_TOR_BIN="/usr/lib/larpcode/deps/tor/tor" \
    LARPCODE_CURL_IMPERSONATE="/usr/lib/larpcode/deps/impersonate/curl-impersonate" \
    LARPCODE_WIREPROXY_BIN="/usr/lib/larpcode/deps/warp/wireproxy" \
    LARPCODE_WGCF_BIN="/usr/lib/larpcode/deps/warp/wgcf" \
    LARPCODE_USQUE_BIN="/usr/lib/larpcode/deps/warp/usque"

# Fail the build if any binary or shared library is broken on this target.
RUN set -eux; \
    larpcode --version; \
    if ldd /usr/lib/larpcode/deps/tor/tor | grep 'not found'; then exit 1; fi; \
    if ldd /usr/lib/larpcode/deps/impersonate/curl-impersonate | grep 'not found'; then exit 1; fi; \
    tor --version; \
    curl-impersonate --version; \
    curl_chrome131 --version >/dev/null; \
    wireproxy -v; \
    wgcf --help >/dev/null; \
    usque --help >/dev/null; \
    rg --version >/dev/null

WORKDIR /workspace

# tini reaps sidecar child processes and forwards signals to larpcode.
ENTRYPOINT ["/usr/bin/tini", "--", "larpcode"]
