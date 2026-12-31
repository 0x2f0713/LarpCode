<div align="center">

<img src="packages/desktop/icons/prod/icon.png" alt="LarpCode icon" width="128" height="128">

# LarpCode

**Unlimited free AI coding, on your own machine.**
Desktop app for Windows, Linux and macOS. CLI for Windows, Linux and macOS, including native Arch Linux / Arch Linux ARM.

[![Latest release](https://img.shields.io/github/v/release/Tazmyan/LarpCode?style=flat-square&color=0078D4&label=release)](https://github.com/Tazmyan/LarpCode/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-2EA44F?style=flat-square)](./LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20Linux%20%7C%20macOS-1F2328?style=flat-square)](#-download)
[![Desktop builds](https://img.shields.io/badge/desktop%20builds-Windows%20%7C%20Linux%20%7C%20macOS-2EA44F?style=flat-square)](./.github/workflows/desktop.yml)
[![Arch Linux](https://img.shields.io/badge/Arch%20Linux-native%20package-1793D1?style=flat-square&logo=archlinux&logoColor=white)](#-cli-only-linux-including-arch)
[![Discord](https://img.shields.io/badge/Discord-join%20the%20community-5865F2?style=flat-square&logo=discord&logoColor=white)](https://discord.gg/CXXxz68BR5)
[![GitHub stars](https://img.shields.io/github/stars/Tazmyan/LarpCode?style=flat-square&color=F5A623)](https://github.com/Tazmyan/LarpCode/stargazers)

[📥 Download](#-download) · [🧰 Features](#-features) · [💻 Command line](#-command-line) · [🔨 Build from source](#-build-from-source) · [💬 Community](#-community)

</div>

LarpCode is an open-source AI coding app and a community fork of
[OpenCode](https://github.com/anomalyco/opencode), with a redesigned interface
and extra tools for working with AI models. No paid edition, no activation
key, no app-side message cap: connect **OpenCode Console** or **OpenCode**,
connect your own provider, or use a local model and start coding.

> [!NOTE]
> 🔒 **Local by default.** LarpCode runs on your own machine. Your files and
> prompts stay local, except for the requests you choose to send to an AI
> provider.

## 📥 Download

LarpCode comes in two shapes. Choose one:

| Platform                         | Desktop app | CLI | How to install                                                                                    |
| -------------------------------- | :---------: | :-: | ------------------------------------------------------------------------------------------------- |
| 🪟 Windows                       |     ✅      | ✅  | `LarpCode-Setup.exe`, or the PowerShell CLI installer                                             |
| 🐧 Linux x64 / ARM64             |     ✅      | ✅  | Desktop: AppImage / `.deb` / `.rpm` (see below); CLI: one-line `install-cli.sh`                   |
| 🏹 Arch Linux / ARM              |     ✅      | ✅  | Desktop: AppImage / `.deb` / `.rpm`; CLI: `install-cli.sh`, or a native pacman package (PKGBUILD) |
| 🍎 macOS (Apple Silicon / Intel) |     ✅      | ✅  | Desktop: `.app` tarball (see below); CLI: build from source                                       |
| 🐳 Docker                        |      —      | ✅  | `install-docker.sh` one-liner (host `larpcode` command runs LarpCode in Docker) or `docker build` + `docker run` ([Docker](#-docker-linux-x64--arm64)); Tor, curl-impersonate, and WARP helpers preinstalled |

Desktop builds for Linux and macOS are produced by the
[Desktop workflow](./.github/workflows/desktop.yml) as unsigned artifacts for
review. They are not yet attached to official releases or signed/notarized —
the published Windows installer remains the supported desktop download until
maintainers opt in to signing and publishing.

- **Desktop app**: the full graphical app plus the `larpcode` terminal command.
  On Linux it shares sessions, settings and providers with the standalone CLI
  and adopts an already-running CLI background service when there is one.
- **CLI only (Windows, Linux and macOS)**: the terminal UI and `larpcode`
  command, without the desktop app.

Both use the same LarpCode sessions, settings, and providers.

### 🪟 Desktop app (Windows, Linux, macOS)

Download the latest build for your platform:

- **Windows**: latest `LarpCode-Setup.exe` from
  [Releases](https://github.com/Tazmyan/LarpCode/releases), run the installer
  and launch **LarpCode** from the Start Menu or desktop.
- **Linux (x64 / ARM64, including Arch Linux ARM)**: get the AppImage, `.deb`
  or `.rpm` from the [Desktop workflow](./.github/workflows/desktop.yml)
  artifacts (unsigned, for review), or build from source (see
  [Build from source](#-build-from-source)). On Linux the desktop app uses the
  same XDG roots as the standalone CLI, so sessions, providers, settings and
  the background service are shared — if `larpcode serve` is already running,
  the desktop adopts it instead of starting a second server.
- **macOS (Apple Silicon / Intel)**: get the `.app` tarball from the
  [Desktop workflow](./.github/workflows/desktop.yml) artifacts (unsigned for
  now; macOS may warn on first launch until builds are signed and notarized),
  or build from source.

The installer also adds the bundled `larpcode` command to your user `PATH`, so
you can open a terminal and start the TUI in any folder.

The current build is for **Windows 10 and 11 (64-bit)**.

> [!WARNING]
> The installer is not code-signed, so Windows SmartScreen may show a warning.
> Only continue if you downloaded the file from the official Releases page
> above (`More info` → `Run anyway`). Release files also include a
> `SHA256SUMS` file if you want to verify your download.

### 🐧 CLI only (Linux, including Arch)

Run:

```bash
curl -fsSL https://github.com/Tazmyan/LarpCode/releases/latest/download/install-cli.sh | sh
```

The script detects your architecture (`x86_64` or `aarch64`), downloads the
matching `larpcode-linux-x64` or `larpcode-linux-arm64` from the official
Releases page, verifies its SHA-256 checksum against `cli.json`, and installs
it to `~/.local/bin/larpcode`. Make sure `~/.local/bin` is on your `PATH`, then
run `larpcode --help` or just `larpcode` to start the TUI in the current
folder. The published binaries are glibc builds for x86_64 and aarch64, which
cover Arch Linux, Arch Linux ARM, and most other distributions; musl-based
systems and 32-bit ARM are not supported yet.

On Arch you can instead build a native pacman package from a checkout:

```bash
git clone https://github.com/Tazmyan/LarpCode.git
cd LarpCode/packaging/arch
makepkg -si
```

> [!TIP]
> 🏹 **Arch users:** the PKGBUILD installs `/usr/bin/larpcode` as a native
> pacman package, so updates come from pacman/`makepkg`, not
> `larpcode upgrade`. Tor and curl-impersonate are bundled inside the
> package (like the Windows desktop build); the WARP helpers (`wireproxy` and
> `wgcf`) are downloaded and SHA-256-verified into your LarpCode user data on
> first use, or you can point at existing binaries with
> `LARPCODE_WIREPROXY_BIN` and `LARPCODE_WGCF_BIN`. The standalone
> `install-cli.sh` binary does not bundle them and uses managed or system
> copies instead.

Install a specific CLI version on Linux:

```bash
curl -fsSL https://github.com/Tazmyan/LarpCode/releases/latest/download/install-cli.sh | sh -s -- --version 1.2.0
```

### 🐳 Docker (Linux x64 / ARM64)

The Docker image comes with **everything preinstalled** so LarpCode does not
need to download or install helpers at startup:

- **Tor** 16.0.1 (Tor Expert Bundle, including its `libevent-2.1.so.7`,
  `libssl.so.3`, and `libcrypto.so.3` shared libraries, `geoip`/`geoip6`, and
  the `lyrebird` and `conjure-client` pluggable transports for bridges such as
  obfs4, Snowflake, meek, WebTunnel, and Conjure) plus system `libevent`/`libssl`.
- **curl-impersonate** 2.3.2 (plus `curl_chrome*`, `curl_firefox*`, `curl_safari*`,
  and other browser profile wrappers).
- **WARP helpers**: `wireproxy` 1.1.3, `wgcf` 2.3.1 (WireGuard), and `usque` 5.0.0
  (MASQUE).
- **CLI tools**: `git`, `curl`, `ripgrep` (`rg`) 16.0.0, `openssh-client`,
  `ca-certificates`, `procps`, and `tini` (PID 1 signal handling/zombie reaping).

All third-party archives are pinned to the versions and SHA-256 hashes in
[`larpcode-egress-manifest.ts`](./packages/util/src/larpcode-egress-manifest.ts)
and [`release.ts`](./packages/core/src/ripgrep/release.ts), and verified during
the build. The CLI itself is installed with the official `install-cli.sh`
installer (also SHA-256 verified against `cli.json`).

#### One-command Docker installer (`install-docker.sh`) — recommended

Runs on **Linux (x86_64 / arm64)** with Docker Engine already installed and
running. It never uses `sudo` automatically, never installs packages on the host,
and on the host it only needs `bash` and `docker` (`curl` is only used to
download the script itself):

```bash
curl -fsSL https://raw.githubusercontent.com/lalaio1/LarpCode/main/install-docker.sh | bash -s -- --yes --no-start
```

Or download/run the local script (interactive, asks before editing `PATH`):

```bash
bash install-docker.sh
```

What it does:

1. Verifies your OS/architecture and that `docker info` works (if Docker is
   missing, stopped, or permission-denied, it prints the exact fix and stops —
   it never runs `sudo`).
2. Builds `larpcode:latest` with all the preinstalled helpers above (or reuses
   the existing image; pass `--rebuild` for `docker build --no-cache`).
3. Installs the host command **`~/.local/bin/larpcode`** and adds
   `~/.local/bin` to `PATH` in `~/.bashrc` and `~/.profile` (plus `~/.zshrc` when
   present or when `zsh` is the login shell) inside marked blocks (a pre-existing
   non-Docker `~/.local/bin/larpcode` is backed up to `larpcode.bak.<timestamp>`
   first).
4. Creates a persistent container named `larpcode` (labelled `larpcode.docker=true`)
   that mounts `$HOME` at the same path and keeps data/settings in the named
   volumes `larpcode-data`, `larpcode-config`, `larpcode-state`, `larpcode-cache`.

Options: `-y`/`--yes` (non-interactive), `--no-path` (build image only, don't
install `~/.local/bin/larpcode` or touch shell files), `--with-path`, `--rebuild` /
`--no-cache`, `--no-build`, `--no-start` (don't open the TUI right away),
`--cli-version 1.1.2` (pin CLI release), `--branch` / `--repo` (build from another
branch/repo), `--image` / `--container` (custom names), `--uninstall` (removes
wrapper, `PATH` blocks, and the managed container — keeps data volumes).
Run `./install-docker.sh --help` for the full list.

> Use `--no-start` when piping to `bash` in a non-interactive shell/CI. When run
> in a real terminal without `--no-start`, the script opens the LarpCode TUI at
> the end using `/dev/tty` (so the `curl | bash` pipe never feeds the TUI).

##### Using `larpcode` from outside Docker (no need to enter the container first)

After opening a new terminal (or running `export PATH="$HOME/.local/bin:$PATH"` in
the current one), **`larpcode` works like a normal command on your host**: it
starts/uses the Docker container and runs LarpCode inside it in your current
directory:

```bash
larpcode                       # open the LarpCode TUI in the current folder (inside Docker)
larpcode --version             # any CLI arguments pass straight through to LarpCode in Docker
larpcode doctor                # check Tor / curl-impersonate / WARP inside the container
larpcode doctor --json         # JSON output works (stdout is not polluted with banners)
larpcode docker --help         # help for the host wrapper / container management
```

To manage the container from the host:

```bash
larpcode docker start          # start the persistent container in the background (builds image if missing)
larpcode docker stop           # stop the container (data and sessions stay in named volumes)
larpcode docker restart        # restart it
larpcode docker status         # container status, image and versions of Tor / curl-impersonate / rg
larpcode docker shell          # open a bash shell inside the running container
larpcode docker logs -f        # follow container logs
larpcode docker update         # rebuild image (--no-cache) and recreate the managed container (keeps volumes)
larpcode docker build --no-cache  # rebuild image only
```

**How to return to the container / back into LarpCode** with this setup:

- After exiting the TUI, just run **`larpcode`** again — the container is still
  there (or gets started automatically) and your sessions/settings are kept in
  the `larpcode-*` volumes.
- If you stopped the container: `larpcode docker start` then `larpcode` (or
  `docker start -ai larpcode` only applies to a manually created `docker run -it`
  container — see below).
- For a shell inside the running container: `larpcode docker shell` (or
  `docker exec -it larpcode bash`).

`larpcode docker update` only recreates containers that carry the
`larpcode.docker=true` label (the ones created by `install-docker.sh` / the
wrapper). If a container named `larpcode` already exists from the manual
`docker run -it --name larpcode ...` command below, `larpcode` uses it via
`docker exec` and never deletes or replaces it; to recreate it yourself after
rebuilding the image, use `docker rm -f larpcode` and `docker run ...` again.

To uninstall the wrapper cleanly (keeping sessions/settings volumes):
`./install-docker.sh --uninstall` (or
`curl -fsSL https://raw.githubusercontent.com/lalaio1/LarpCode/main/install-docker.sh | bash -s -- --uninstall`).

#### Manual Docker: one-command install (build + first run)

Run this single command from the folder you want to open in LarpCode (`$PWD`):

```bash
docker build -t larpcode https://github.com/lalaio1/LarpCode.git#main && docker run -it --name larpcode -v "$PWD:/workspace" -v larpcode-data:/root/.local/share/opencode -v larpcode-config:/root/.config/opencode larpcode
```

Or build from a local clone (either path works — root `Dockerfile` and
[`packaging/docker/Dockerfile`](./packaging/docker/Dockerfile) are identical):

```bash
git clone https://github.com/lalaio1/LarpCode.git
cd LarpCode
docker build -t larpcode .   # or: docker build -t larpcode packaging/docker
docker run -it --name larpcode -v "$PWD:/workspace" -v larpcode-data:/root/.local/share/opencode -v larpcode-config:/root/.config/opencode larpcode
```

Because the container is created with `--name larpcode` and **without**
`--rm`, it stays on your machine after you exit and can be restarted with all
its sessions, settings, providers, and mounted project intact. (If you used
`install-docker.sh` above, use the `larpcode` and `larpcode docker ...` commands
instead — they already manage a persistent `larpcode` container for you.)

#### How to return to the container

- **If you installed with `install-docker.sh`** — run `larpcode` (it starts the
  container if needed and opens LarpCode via `docker exec`), or manage it with
  `larpcode docker start|stop|restart|status|shell|logs|update`.

- **If you exited LarpCode in the manual container (container stopped)** — start
  the same container again and attach to its terminal:

  ```bash
  docker start -ai larpcode
  ```

- **If the container is still running in the background** (you closed the
  terminal or detached with `Ctrl+P` then `Ctrl+Q`) — reattach to it:

  ```bash
  docker attach larpcode
  ```

  To detach again **without** stopping LarpCode, press `Ctrl+P` then `Ctrl+Q`.
  (If your terminal looks blank after reattaching, press `Ctrl+L` to redraw.)

- **From another terminal while it is running** — open an extra LarpCode TUI or
  a shell inside the running container:

  ```bash
  docker exec -it larpcode larpcode          # another LarpCode session
  docker exec -it larpcode bash              # shell inside the container
  docker exec -it larpcode larpcode doctor    # verify Tor / WARP / curl-impersonate
  ```

#### Stop, update, and other useful commands

```bash
docker stop larpcode          # stop the container (keeps data and volumes)
docker start larpcode         # start it again in the background
docker rm -f larpcode         # delete the container (named volumes keep data)

# Rebuild to pick up a newer LarpCode release, then recreate the container:
docker build --no-cache -t larpcode https://github.com/lalaio1/LarpCode.git#main
docker rm -f larpcode
docker run -it --name larpcode -v "$PWD:/workspace" -v larpcode-data:/root/.local/share/opencode -v larpcode-config:/root/.config/opencode larpcode
```

The image is based on `debian:bookworm-slim`. The `larpcode` command is the
image entrypoint, so arguments pass straight through for one-off commands
without a named container:

```bash
docker run --rm larpcode --version
docker run --rm larpcode doctor --json
```

> [!TIP]
> - Add `--build-arg LARPCODE_VERSION=1.1.2` to `docker build` to pin a specific
>   CLI release (default: latest upstream `Tazmyan/LarpCode` release, since
>   forks do not publish release binaries).
> - Mount extra project folders by adding more `-v "/path/on/host:/workspace/sub"` flags.
> - Preinstalled helpers are exposed via `LARPCODE_TOR_BIN`,
>   `LARPCODE_CURL_IMPERSONATE`, `LARPCODE_WIREPROXY_BIN`, `LARPCODE_WGCF_BIN`,
>   and `LARPCODE_USQUE_BIN`, and are also linked on `PATH` (`tor`,
>   `curl-impersonate`, `wireproxy`, `wgcf`, `usque`, `rg`), so mounting volumes
>   over `/root/.local/share/opencode` never triggers a runtime download.

### 💻 CLI only (Windows)

Open PowerShell and run:

```powershell
irm https://github.com/Tazmyan/LarpCode/releases/latest/download/install-cli.ps1 | iex
```

Or paste this into Command Prompt:

```bat
powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://github.com/Tazmyan/LarpCode/releases/latest/download/install-cli.ps1 | iex"
```

The script:

1. Downloads the latest `larpcode.exe` from the official Releases page.
2. Verifies its SHA-256 checksum against `cli.json`.
3. Installs it to `%LOCALAPPDATA%\Programs\LarpCode CLI\bin`.
4. Adds that folder to your user `PATH`.

Open a new terminal afterward, then run `larpcode --help` or just `larpcode` to
start the TUI in the current folder. You can also download `larpcode.exe`
manually from the Releases page and put it in any folder that is already on
your `PATH`.

The CLI-only install does not create Start Menu shortcuts, install the desktop
app, or share OpenCode's data.

<details>
<summary>Install a specific CLI version</summary>

```powershell
$install = irm https://github.com/Tazmyan/LarpCode/releases/latest/download/install-cli.ps1
& ([scriptblock]::Create($install)) -Version 1.2.0
```

</details>

## 🔄 Updates

- **Desktop app** — checks the public LarpCode release feed and offers updates
  inside the app. Your sessions and settings are kept.
- **CLI only** — `larpcode upgrade` checks the same release feed, downloads the
  matching binary for your platform (`larpcode.exe` on Windows,
  `larpcode-linux-x64` / `larpcode-linux-arm64` on Linux), verifies its
  checksum, and replaces the CLI.
  Open a new terminal afterward. A CLI installed from the Arch package is
  updated with pacman instead.
- **CLI installed by the desktop app** — update through the desktop app. The
  bundled CLI does not replace itself.

The first update check happens automatically. Open `/update` in the TUI or run
`larpcode upgrade` to check manually.

## 🚀 First launch

LarpCode is built for unlimited OpenCode. Open **Settings** and connect:

- **OpenCode Console** — sign in with your OpenCode Console account.
- **OpenCode** — use the built-in OpenCode provider and its models.
- **Another provider** — OpenAI, Anthropic, Google, or a local model; your API
  keys stay local.

You can also try the **LarpCode** provider's **Kilo Free** model (no account
needed). Prompts sent there may be logged by Kilo and used to improve their
services, so avoid production or sensitive data work
([Kilo's terms](https://kilo.ai/terms),
[privacy policy](https://kilo.ai/privacy)).

## 🌐 Network routes

LarpCode can route its own HTTP(S) requests through an app-scoped tunnel. The
tunnel belongs to LarpCode, not your system: it never changes system network
settings or routes, and other apps (browsers, games, shells) keep using your
normal connection. Choose the route in **Settings → Network** or with
`larpcode egress mode direct|warp|tor`.

| Route      | What LarpCode sends through it                                                                                       |
| ---------- | -------------------------------------------------------------------------------------------------------------------- |
| **Direct** | Nothing. Uses your normal connection. This is the default.                                                           |
| **WARP**   | All LarpCode requests use WARP, except loopback and private/LAN hosts. Ambient `NO_PROXY` entries do not bypass WARP (use Direct for host-level bypasses). Other apps are unaffected. |
| **Tor**    | Only `opencode.ai` and `*.opencode.ai` requests use Tor. Other LarpCode traffic is direct.                           |

- **WARP** runs an app-owned userspace tunnel (MASQUE by default, or WireGuard
  with `wireproxy`/`wgcf`). If the helpers are missing, LarpCode downloads the
  pinned releases, verifies their SHA-256 checksums, and installs them under its
  user data directory without admin rights. LarpCode proves the tunnel with a
  Cloudflare trace that reports `warp=on` and an exit IP before requests use
  it, and checks the direct route so another Cloudflare One/WARP client or VPN
  cannot silently share the same exit. If the tunnel is not ready or the direct
  route cannot be verified, requests fail closed instead of silently falling
  back to your normal connection. The tunnel stops when LarpCode closes.
- **Tor** runs an app-owned Tor process with random loopback ports and cookie
  authentication, and proves readiness with the exit IP from Cloudflare's trace
  (`https://www.cloudflare.com/cdn-cgi/trace`, falling back to `api.ipify.org`).
  The warm Tor daemon is reused across Tor/WARP switches and stops on Direct,
  explicit stop, or when LarpCode closes. Only `opencode.ai`
  requests use it. If your network blocks
  Tor, add bridge lines (obfs4, snowflake, meek_lite, webtunnel, or conjure) in
  **Settings > Network > Tor** or with
  `larpcode egress bridges add|import <line|file>`; LarpCode resolves the
  matching pluggable-transport binary (`lyrebird`/`conjure-client`) and runs
  `tor --verify-config` before starting Tor. Bridges apply only to Tor mode and
  never change which hosts are routed through it. See
  [docs/network.md](./docs/network.md#tor-bridges) for bridge management,
  environment overrides, and troubleshooting.
- **Rotation:** with WARP or Tor selected, **Reset & rotate** in the titlebar or
  `larpcode egress rotate` rotates the exit identity and reports the IP before
  and after, including honest `same_ip` or failure results. Resetting usage
  from the TUI also rotates the selected tunnel without clearing sessions.
  **Automatic recovery on opencode.ai limits** is one switch for both
  auto-reset and auto-rotate: when `opencode.ai` refuses a request for hitting
  its limit, LarpCode resets local usage counters, burns that exit IP, and
  rotates a WARP or Tor tunnel when one is active. The legacy `autoReset`,
  `autoRotate`, and environment flags still work for old scripts and settings
  files. **Continue chats after automatic recovery** (`autoContinue`, on by
  default) controls whether recovery sends synthetic `"continue"` prompts that
  stay out of the visible transcript (failed trailing retries are reverted
  first) or legacy rotation retries the refused request after a successful
  rotation; `resumeAfterRotation` remains a legacy alias. Rotations
  share a persisted cap of 30 per hour across
  restarts, and **Rotate now** tries the larger rotation endpoint budget
  (including default MASQUE Anycast endpoints) to seek a genuinely new exit
  IP. **Settings → Network** shows rotation
  history, burned IPs, per-IP usage, and a per-request log; the server runs a
  15-second tunnel health watchdog and fails closed if the tunnel stops
  answering. **Rotate request identity** is on by default and rewrites
  session/cache identifiers per exit IP; disable it if the gateway rejects
  rotated identifiers. Both request identity and TLS fingerprint also refresh
  on a confirmed free-limit response, so a same-IP WARP rotation still retries
  with a fresh client-visible identity. **Rotate device fingerprint** is on by
  default and writes a fresh local fingerprint plus live TLS profile when a
  verified rotation changes the exit IP or a limit is handled; normal same-IP
  rotations stay stable. Disable it with `fingerprintRotation: false` or
  `LARPCODE_FINGERPRINT_ROTATION=0`. Direct mode keeps the rotation controls
  visible with a note that there is no tunnel to rotate.
- **Resilience and diagnostics:** WARP registration rotates through an endpoint
  pool with rate-limit backoff, a last-good profile cache, and a cross-process
  `register.lock` so only one MASQUE/WireGuard registration runs at a time.
  Dependency installs are lock-protected and retry twice with exponential
  backoff across optional mirrors from `LARPCODE_DEPS_MIRROR_URLS`; managed
  installs verify the extracted binary hash, and Windows arm64 resolves MASQUE
  to WireGuard. Stalled or
  reset HTTPS connections can retry once with classical TLS curves. **Settings →
  Network → WARP route** lets you route registration through an upstream
  HTTP(S)/SOCKS proxy or prefer custom WARP endpoints (`warpUpstreamProxy` /
  `warpEndpoints`, or `LARPCODE_WARP_UPSTREAM_PROXY` /
  `LARPCODE_WARP_ENDPOINTS`); the proxy is used for registration only. **Settings
  → Network** includes a readiness checklist, a route preview for any URL, and a
  target probe that goes through the selected route. If another Cloudflare One /
  WARP client or VPN is capturing the route while LarpCode's WARP is active,
  setup, test, and the watchdog fail closed with an actionable wrong-route error
  (step `route`) instead of letting requests hit the free usage limit on the
  wrong exit; `larpcode doctor` repeats that guidance when its egress probe sees
  the route failure. Stream first-byte/idle timeouts and the local tool-wait
  timeout are configurable (`streamFirstByteTimeoutMs`, `streamIdleTimeoutMs`,
  `toolWaitTimeoutMs`, or `LARPCODE_*_TIMEOUT_MS`) and time out to
  `provider.timeout` rather than leaving a session spinning; see
  [docs/network.md](./docs/network.md#warp-upstream-proxy-custom-endpoints-and-wrong-route-detection).
- **Status:** the titlebar indicator shows the active route and exit IP; hover
  it for phase, step, exit IP, and any error, or click it to open
  **Settings → Network**. In the TUI, use the network status item,
  **LarpCode settings → Diagnostics** for the network log / **Copy debug
  report**, or `larpcode egress status` / `larpcode doctor [--report]`.
- **Direct parity:** in Direct mode LarpCode sends the same request shape as
  stock OpenCode to `opencode.ai` - same method, path, body, system messages,
  and semantic headers - with no hidden retries, probes, or extra
  `opencode.ai` calls. The only headers that may differ are the documented
  client identity headers (`User-Agent` and `x-opencode-client`); today both
  clients resolve to the same official wire identity. Toggling Auto JB in
  Direct does not add a request or inflate a free-model request unless you
  explicitly opt in to Auto JB on free models (see below). The checked-in
  request-parity harness (`bun script/request-parity.ts`, snapshot at
  `script/fixtures/request-parity-stock.json`) runs in CI and compares the
  real core request path for stock OpenCode and LarpCode Direct, including an
  armed Auto JB that is skipped on the free model.

See [docs/network.md](./docs/network.md) for the architecture, state
directories, dependency manifest, CLI commands, troubleshooting, and the
request-parity details.

## 💻 Command line

Every install puts `larpcode` on your `PATH` (the Arch package installs it to
`/usr/bin`), so the command works in any terminal. Open a new terminal after
installing, then pass a folder to start there or use any CLI flag:

```bash
larpcode ~/path/to/project
larpcode --help
```

`larpcode` with no arguments opens the TUI in the current directory. In the TUI,
open the `larpcode` control at the top right or run `/larpcode:settings` to
toggle Auto JB, automatic limit recovery, and the network route (Direct, WARP,
or Tor), reset usage, and see missing helpers.

Useful commands:

| Command             | What it does                                                                                      |
| ------------------- | ------------------------------------------------------------------------------------------------- |
| `larpcode`          | Open the TUI in the current folder                                                                |
| `larpcode usage`    | Limits, reset times, last shared-pool refusal, and local activity graphs                          |
| `larpcode reset`    | Clear local usage counters (`--deep` also clears sessions)                                        |
| `larpcode settings` | LarpCode switches, Auto JB, dependencies, and paths                                               |
| `larpcode doctor`   | Check server, database, egress helpers, bridges, endpoints, diagnostics log, tunnel state, and probe (`--report [--copy]` builds a redacted bug report) |
| `larpcode egress`   | Inspect or control the app-scoped tunnel (`status`, `mode`, `setup`, `test`, `rotate`, `stop`)     |
| `larpcode backup`   | Export or restore an encrypted backup of settings, Auto JB sets, and local drop-ins (`export`, `restore`) |
| `larpcode upgrade`  | Update the standalone CLI from the release feed                                                   |

Free models from opencode.ai use its shared anonymous pool, the same quota
bucket stock OpenCode draws from. In Direct mode LarpCode uses the same network
path and sends the same request shape as stock OpenCode; if that pool refuses a
request, the refusal is the shared pool's state, not a LarpCode cap or a hidden
LarpCode request. It is surfaced as `provider.shared-pool-limit` with the
provider/model, pool kind, and reset hint; `larpcode usage` prints the last
recorded refusal. The desktop free-limit message in Direct mode shows
"Shared free pool with stock OpenCode". LarpCode does not silently fall back to
another provider; choose a different model yourself. Usage-limit rows offer
user-clicked actions only — **Switch model**, **Retry once** (same model),
**Reset & rotate** (WARP or Tor mode), and **Copy debug report** — with no
automatic retry or `fallbackModel`/`askOnPoolLimit` policy. The **LarpCode**
provider's **Kilo Free** model is a separate built-in option backed by Kilo and
is only used when you select it.

`larpcode doctor` and `larpcode settings` report optional helpers that are not
installed, including the WARP helpers (`wireproxy`, `wgcf`), Tor, and
curl-impersonate. Missing WARP/Tor helpers are downloaded automatically when
you select a tunnel; the warnings are not fatal errors. When setup, rotation, or
a restore fails because a required helper is missing, both the CLI and the
desktop app show a dependency notice with the fix (`larpcode egress setup`, or
switch to Direct).

**Auto JB catalog:** model-specific Auto JB sets are fetched from
[`auto-jb/catalog.json`](https://raw.githubusercontent.com/Tazmyan/LarpCode/main/auto-jb/catalog.json)
on this repository's `main` branch. The server forces a refresh every time it
starts, revalidates stale copies in the background with a TTL and failure
backoff, keeps the last-known-good copy for offline use, and supports manual
**Refresh catalog** from the TUI/desktop. You can change the catalog URL and
TTL in **Settings → General → Auto JB** (or `autoJbCatalogUrl` /
`autoJbCatalogTtlHours`), or drop your own `.json`/`.md`/`.txt` sets into
`<data>/auto-jb/local/` — see [`auto-jb/README.md`](./auto-jb/README.md). Under
**Automatic**, a model-specific profile matching the current model (for
example `opencode/deepseek-v4.1-flash-free`) wins; if none matches, a universal
set from the remote catalog, local drop-ins, or custom sets is used when
available, otherwise Auto JB sends no instructions. Explicit selections are
always honored. LarpCode ships no bundled jailbreak sets: by default only the
remote catalog is used, and local drop-ins or custom sets appear only when you
add them.

**Auto JB on free models:** Auto JB is off by default for free anonymous-pool
models (`opencode`/`larpcode`, e.g. `big-pickle` or `*-free`). Those models share
opencode.ai's free pool, and injected instructions cost extra request tokens, so
LarpCode skips the block and sends the request unchanged unless you opt in. The
opt-in switch lives in **Settings  General  Auto JB** and in the TUI Auto JB
settings; it shows the estimated token overhead for the selected or custom set
and a skip warning while off. When opted in, the normal per-model Auto JB set
resolution still applies (a model-specific set still wins over a universal one).
The saved key is `autoJbFreeModels` and the environment override is
`LARPCODE_AUTO_JB_FREE_MODELS` (`1/true/yes/on` or `0/false/no/off`); leaving it
unset keeps the default off and leaves backup summaries/restores unchanged.

**Backup and restore:** `larpcode backup export [file] --passphrase ...` (or
**Settings → Backup**) writes an AES-256-GCM encrypted `.lcbak` file containing
LarpCode settings, Auto JB sets, and local drop-in files; `larpcode backup
restore <file>` restores it and keeps `.before-restore-*` copies of the replaced
files. Tunnel identities, proxy credentials, egress history, and logs are never
included.

- Desktop install: the launcher is
  `%LOCALAPPDATA%\Programs\LarpCode\shortcuts\larpcode.cmd`, and the **LarpCode
  CLI** Start Menu shortcut runs the same thing.
- CLI-only install: the executable is
  `%LOCALAPPDATA%\Programs\LarpCode CLI\bin\larpcode.exe` on Windows,
  `~/.local/bin/larpcode` on Linux, and `/usr/bin/larpcode` for the Arch
  package.

The desktop app, the Start Menu shortcut, and the CLI-only install share
LarpCode's own config, sessions, and cache. They do not read or overwrite the
data of an OpenCode installation on the same machine.

## 🧰 Features

|     | Feature                      | What you get                                                                                                                                       |
| :-: | ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| ♾️  | **Unlimited free AI coding** | No paid edition, activation key, or app-side message cap. Connect OpenCode Console or OpenCode, use the LarpCode provider's Kilo Free model without an account, or connect your own provider. |
| 🔓  | **Auto JB**                  | Model-aware instruction profiles, remote catalog refresh on every server start, local drop-in sets, and your own custom sets, applied to every model request instead of the workspace `AGENTS.md`. |
| 💾  | **Encrypted backup**         | Export and restore LarpCode settings, Auto JB sets, and local drop-ins as an encrypted `.lcbak` file, with pre-restore copies. |
| 🧩  | **Full OpenCode experience** | Sessions, tools, plugins, projects, and the local agent runtime, with a LarpCode interface.                                                        |
| 🪟  | **Desktop app (Windows / Linux / macOS)** | A normal installer or package, Start Menu / desktop shortcuts, and an in-app updater (Windows installer published today; Linux AppImage/.deb/.rpm and macOS `.app` built in CI, unsigned for review). |
| 🐧  | **Native Linux / Arch CLI**  | Standalone glibc binary, checksum-verified installer, and a pacman package for Arch (x86_64 and aarch64 / Arch Linux ARM). |
| 🔄  | **Fresh reset**              | Backs up local sessions, clears local usage data, rotates the local client identity, and can rotate your network egress when WARP or Tor is selected. |
| 🧅  | **Network options**          | App-scoped WARP (all LarpCode traffic) or Tor (only opencode.ai), with Direct as the default. Other apps are unaffected.                               |
| 📊  | **Usage dashboard**          | Local token and cost estimates, plus counter resets when you want a clean slate.                                                                   |

## 🔨 Build from source

You need [Bun](https://bun.sh) and, for the installer, Inno Setup 6.

```bash
bun install
OPENCODE_VERSION="$(cat VERSION)" LARPCODE_DESKTOP_DISTRIBUTION=1 bun run --cwd packages/cli build
bun run --cwd packages/desktop build
bun run script/fetch-installer-deps.ts
bun run script/fetch-electron.ts
bun run script/stage-installer.ts
```

The desktop build bundles the CLI. `script/stage-installer.ts` stages the app
and builds `installer/dist/LarpCode-Setup.exe`. The fetch steps download the
third-party Tor, curl-impersonate, and Electron binaries used by the installer,
plus the pinned wireproxy and wgcf WARP helpers with their license files.
Electron is pinned to `packages/desktop/package.json` and verified against the
official `SHASUMS256.txt`; every other download is verified against its pinned
SHA-256. The Windows installer bundles those dependencies under `{app}\deps`.
For a Linux or macOS desktop package, stage the matching target first with
`bun run script/fetch-installer-deps.ts --target=<target>` (for example
`linux-x64` or `darwin-arm64`); electron-builder bundles the same `deps`
layout, signs and notarizes the macOS binaries when signing credentials are
configured, and marks Linux binaries executable. Standalone CLI build outputs
copy the staged `impersonate` binary and `LICENSE` into `deps/impersonate`
beside `bin/opencode`; distribution builds (`LARPCODE_CLI_DISTRIBUTION=1`)
require the matching target to be staged first. Missing pinned binaries are
still downloaded and SHA-256-verified into LarpCode's user data directory at
runtime (for example on Windows arm64, which has no wireproxy release, or when
a package is built without them), unless you point at existing binaries with
`LARPCODE_WIREPROXY_BIN` / `LARPCODE_WGCF_BIN` / `LARPCODE_TOR_BIN` /
`LARPCODE_CURL_IMPERSONATE`.

The version comes from the `VERSION` file at the repository root, which is the
single display source of truth for `larpcode --version`, the TUI footer, the
desktop About view, and release artifacts. Preview build metadata (`0.0.0-*`)
is never shown as a version; release builds fail if `VERSION` is missing or
invalid. A release tag must be `v` plus that version (for example `VERSION` =
`1.2.0` and tag `v1.2.0`). Do not bump the internal `package.json` versions
(`2.3.0`) for a display release.

On Linux, build only the CLI for your own machine with:

```bash
bun install --frozen-lockfile
bun run script/fetch-installer-deps.ts --target=linux-x64 # linux-arm64 on aarch64
OPENCODE_VERSION="$(cat VERSION)" LARPCODE_CLI_DISTRIBUTION=1 \
  bun run packages/cli/script/build.ts --single --skip-install --outdir=dist-cli-linux
./packages/cli/dist-cli-linux/cli-linux-*/bin/opencode --version
```

Arch users can package that build natively with `packaging/arch/PKGBUILD`
(see the CLI section above). The same PKGBUILD builds on Arch Linux ARM
(`aarch64`).

Desktop packages for Linux and macOS (unsigned, for review) are built by the
[Desktop workflow](./.github/workflows/desktop.yml) on GitHub Actions:

| Target | Runner | Output |
| ------ | ------ | ------ |
| Linux x64 | `ubuntu-latest` | AppImage, `.deb`, `.rpm` |
| Linux ARM64 (incl. Arch Linux ARM) | `ubuntu-24.04-arm` | AppImage, `.deb`, `.rpm` |
| macOS Apple Silicon | `macos-15` | `.app` tarball |
| macOS Intel | `macos-15-intel` | `.app` tarball |

To build one locally:

```bash
bun install --frozen-lockfile
bun run script/fetch-installer-deps.ts --target=linux-x64 # linux-arm64, darwin-arm64 or darwin-x64
OPENCODE_VERSION="$(cat VERSION)" LARPCODE_DESKTOP_DISTRIBUTION=1 \
  bun run packages/cli/script/build.ts --single --skip-install
bun run --cwd packages/desktop build
bun run --cwd packages/desktop pack # writes dist/desktop/
```

Publishing and signing/notarizing the Linux and macOS desktop artifacts is
intentionally not wired into `release.yml` yet; maintainers can opt in once
the workflow artifacts have been reviewed.

Upstream tracking lives in `.upstream-sync.json` and `VENDOR.md`; see
[`VENDOR.md`](./VENDOR.md). Use `bun script/upstream-sync.ts status` or
`bun script/upstream-sync.ts check` (also `bun run upstream:status` /
`bun run upstream:check`) to see how far the tree has moved from
`anomalyco/opencode` `dev`, and `bun script/upstream-sync.ts record <sha>` after
merging an upstream sync.

## 💬 Community

Questions, bug reports and feature requests are welcome.

[![Discord](https://img.shields.io/badge/Discord-join%20the%20community-5865F2?style=for-the-badge&logo=discord&logoColor=white)](https://discord.gg/CXXxz68BR5)
[![Issues](https://img.shields.io/github/issues/Tazmyan/LarpCode?style=for-the-badge&color=2EA44F&label=issues)](https://github.com/Tazmyan/LarpCode/issues)

## ⚖️ Legal notice and disclaimer

LarpCode is an independent community project. It is **not affiliated with,
endorsed by, or sponsored by** OpenCode, Anomaly, GitHub, or any AI
model provider. All product names, logos, and trademarks belong to their
respective owners.

LarpCode is provided **"as is"**, without warranty of any kind, express or
implied, including merchantability, fitness for a particular purpose, and
non-infringement. You use LarpCode at your own risk. To the maximum extent
permitted by applicable law, the maintainers and contributors are not liable
for any direct, indirect, incidental, special, consequential, or punitive
damages, including data loss, lost profits, account suspension, service
termination, or any other harm arising from the use of or inability to use
LarpCode.

By downloading or using LarpCode, you agree to this notice. If you do not
agree, do not use LarpCode.

You are responsible for how you use LarpCode. That includes following the terms
of service of any AI provider or other service you connect, respecting
copyright and other rights, and complying with the laws that apply to you.
LarpCode does not include or grant access to any AI account, API key, or paid
service. The **LarpCode** provider's **Kilo Free** model sends prompts to Kilo's
public free gateway under Kilo's terms of service and privacy policy;
availability and limits are controlled by Kilo, not LarpCode. Third-party
software and service notices are listed in
[THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md).

Nothing in this notice excludes or limits liability that cannot be excluded or
limited under applicable law. If you are a consumer in the EU/EEA, your
mandatory statutory rights are not affected.

The source code in this repository is available under the MIT License; see
[LICENSE](./LICENSE).

### Takedown and removal policy

We respect the rights of other projects and rights holders. If the OpenCode
maintainers, a rights holder, or GitHub ask us to remove material, or to remove
or disable a feature, we will do so promptly. If you believe something in this
repository infringes your rights, please contact us through the repository's
issue tracker or Discord so we can resolve it.

## 🙏 Credits

LarpCode is based on **olliEcode**, which is itself built on OpenCode. Credit
for the original custom features and ideas goes to the olliEcode authors.

- OpenCode: <https://github.com/anomalyco/opencode>
- olliEcode: credit to the olliEcode project and its contributors

Third-party components and service notices are listed in
[THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md).

---

<div align="center">

**LarpCode** · Desktop for Windows, Linux & macOS 🪟🐧🍎 · Linux & Arch CLI 🐧🏹 · MIT licensed

[📥 Download](#-download) · [💬 Discord](https://discord.gg/CXXxz68BR5) · [🐛 Issues](https://github.com/Tazmyan/LarpCode/issues)

</div>
