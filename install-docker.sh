#!/usr/bin/env bash
# Instalador Linux do LarpCode em Docker — user-local, sem root/sudo automático.
#
# Constrói a imagem oficial do LarpCode (com Tor, curl-impersonate, wireproxy,
# wgcf, usque, ripgrep e CLI já pré-instalados e verificados por SHA-256), cria um
# container persistente e instala o comando "larpcode" no host (~/.local/bin),
# que abre o LarpCode dentro do Docker a partir de qualquer pasta.
#
# Uso local:
#   ./install-docker.sh [--yes] [--no-path|--with-path] [--rebuild] [--no-start]
#
# Uso via curl (não precisa clonar o repositório):
#   curl -fsSL https://raw.githubusercontent.com/lalaio1/LarpCode/main/install-docker.sh | bash
#   curl -fsSL https://raw.githubusercontent.com/lalaio1/LarpCode/main/install-docker.sh | bash -s -- --yes
set -euo pipefail

INSTALLER_VERSION="1.0.0"
REPO_URL_DEFAULT="https://github.com/lalaio1/LarpCode.git"
BRANCH_DEFAULT="main"
IMAGE_DEFAULT="larpcode:latest"
CONTAINER_DEFAULT="larpcode"
DEFAULT_BIN_SUBDIR=".local/bin"
WRAPPER_MARKER="# larpcode-docker-wrapper"
PATH_START="# >>> larpcode-docker PATH >>>"
PATH_END="# <<< larpcode-docker PATH <<<"

banner() {
  cat <<'EOF'
             )_)  )_)  )_)
            )___))___))___)\
           )____)____)_____)\\
         _____|____|____|____\\\__
---------\                   /---------
  ^^^^^ ^^^^^^^^^^^^^^^^^^^^^
    ^^^^      ^^^^     ^^^    ^^
         ^^^^      ^^^

  LarpCode — Docker sob controle (CLI + Tor + curl-impersonate)
  Repositório: https://github.com/lalaio1/LarpCode
  powered by: https://github.com/lalaio1/dockpilot

EOF
}

usage() {
  banner
  cat <<'EOF'
Instalador do LarpCode em Docker para Linux (user-local, sem sudo automático).

Uso:
  ./install-docker.sh [opções]
  curl -fsSL https://raw.githubusercontent.com/lalaio1/LarpCode/main/install-docker.sh | bash -s -- [opções]

Opções:
  -y, --yes               Modo não interativo; aceita os padrões (instala comando no PATH)
      --with-path         Instala o comando "larpcode" em ~/.local/bin e configura o PATH
      --no-path           Não instala ~/.local/bin/larpcode nem altera arquivos de shell
      --rebuild, --no-cache
                          Reconstrói a imagem do zero (docker build --no-cache)
      --no-build          Não constrói a imagem agora (exige que ela já exista)
      --no-start          Não abre a TUI do LarpCode automaticamente no final
      --cli-version VER   Fixa a versão do CLI do LarpCode na imagem (ex.: 1.1.2).
                          Padrão: latest release upstream (Tazmyan/LarpCode).
      --branch BRANCH     Branch do repositório usada no docker build (padrão: main)
      --repo URL          URL do repositório git (padrão: https://github.com/lalaio1/LarpCode.git)
      --image NOME        Nome da imagem Docker (padrão: larpcode:latest)
      --container NOME    Nome do container persistente (padrão: larpcode)
      --bin-dir DIR       Pasta do comando no host (padrão: ~/.local/bin; env LARPCODE_BIN_DIR)
      --uninstall         Remove o comando "larpcode" do host, os blocos de PATH e o
                          container gerenciado (mantém os volumes de dados/sessões)
  -h, --help              Mostra esta ajuda
      --installer-version Mostra a versão deste instalador

Depois de instalado (fora do Docker, em qualquer terminal):
  larpcode                         Abre o LarpCode (TUI) dentro do Docker, na pasta atual
  larpcode --version               Passa argumentos direto para o CLI dentro do container
  larpcode doctor                  Verifica Tor, curl-impersonate e WARP dentro do container
  larpcode docker start            Sobe o container persistente em segundo plano
  larpcode docker stop             Para o container
  larpcode docker restart          Reinicia o container
  larpcode docker status           Mostra status do container, imagem e versões
  larpcode docker shell            Abre um bash dentro do container
  larpcode docker logs [-f]        Mostra os logs do container
  larpcode docker update           Reconstrói a imagem e recria o container gerenciado
                                   (preserva sessões/configurações nos volumes)
  larpcode docker help             Ajuda dos comandos do container

Requisitos no host: Linux (x86_64 ou arm64), Docker Engine com daemon ativo e
permissão do seu usuário para usar o Docker. O instalador nunca roda sudo nem
instala pacotes no host. Se o Docker ainda não estiver instalado:
  https://docs.docker.com/engine/install/

powered by: https://github.com/lalaio1/dockpilot
EOF
}

# ---------------------------------------------------------------------------
# Logs e utilitários
# ---------------------------------------------------------------------------
if [ -t 1 ] && [ -z "${NO_COLOR:-}" ]; then
  C_RESET=$'\033[0m'
  C_BLUE=$'\033[1;34m'
  C_GREEN=$'\033[1;32m'
  C_YELLOW=$'\033[1;33m'
  C_RED=$'\033[1;31m'
else
  C_RESET=""
  C_BLUE=""
  C_GREEN=""
  C_YELLOW=""
  C_RED=""
fi

info() { printf '%s==>%s %s\n' "$C_BLUE" "$C_RESET" "$*"; }
ok() { printf '%s  ✔%s %s\n' "$C_GREEN" "$C_RESET" "$*"; }
warn() { printf '%s  ! %s%s\n' "$C_YELLOW" "$*" "$C_RESET" >&2; }
die() { printf '%sErro:%s %s\n' "$C_RED" "$C_RESET" "$*" >&2; exit 1; }

has_tty() {
  [ -r /dev/tty ] && [ -w /dev/tty ] && ( : < /dev/tty > /dev/tty ) 2>/dev/null
}

ask_yes_no() {
  local prompt="$1" default="${2:-yes}" answer suffix
  if [ "${ASSUME_YES:-0}" -eq 1 ] || ! has_tty; then
    [ "$default" = "yes" ] && return 0 || return 1
  fi
  if [ "$default" = "yes" ]; then suffix="[S/n]"; else suffix="[s/N]"; fi
  while true; do
    printf '%s %s ' "$prompt" "$suffix" > /dev/tty
    IFS= read -r answer < /dev/tty || answer=""
    answer="$(printf '%s' "$answer" | tr '[:upper:]' '[:lower:]' | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')"
    case "$answer" in
      "") [ "$default" = "yes" ] && return 0 || return 1 ;;
      s|sim|y|yes) return 0 ;;
      n|nao|não|no) return 1 ;;
      *) printf 'Responda s ou n.\n' > /dev/tty ;;
    esac
  done
}

make_absolute() {
  case "$1" in
    "~") printf '%s\n' "$HOME" ;;
    "~/"*) printf '%s/%s\n' "$HOME" "${1#~/}" ;;
    /*) printf '%s\n' "$1" ;;
    *) printf '%s/%s\n' "$(pwd -P)" "$1" ;;
  esac
}

# ---------------------------------------------------------------------------
# Opções
# ---------------------------------------------------------------------------
ASSUME_YES=0
PATH_MODE="auto"          # auto | yes | no
REBUILD=0
DO_BUILD=1
AUTO_START=1
DO_UNINSTALL=0
CLI_VERSION="${LARPCODE_VERSION:-}"
REPO_URL="$REPO_URL_DEFAULT"
BRANCH="$BRANCH_DEFAULT"
IMAGE_NAME="$IMAGE_DEFAULT"
CONTAINER_NAME="$CONTAINER_DEFAULT"
BIN_DIR_INPUT="${LARPCODE_BIN_DIR:-}"

need_value() {
  [ $# -ge 2 ] && [ -n "$2" ] || die "A opção '$1' exige um valor."
}

while [ $# -gt 0 ]; do
  case "$1" in
    -y|--yes) ASSUME_YES=1 ;;
    --with-path) PATH_MODE="yes" ;;
    --no-path) PATH_MODE="no" ;;
    --rebuild|--no-cache) REBUILD=1 ;;
    --no-build) DO_BUILD=0 ;;
    --no-start) AUTO_START=0 ;;
    --uninstall) DO_UNINSTALL=1 ;;
    --cli-version|--larpcode-version)
      need_value "$@"
      CLI_VERSION="$2"; shift ;;
    --cli-version=*|--larpcode-version=*) CLI_VERSION="${1#*=}" ;;
    --branch)
      need_value "$@"
      BRANCH="$2"; shift ;;
    --branch=*) BRANCH="${1#*=}" ;;
    --repo)
      need_value "$@"
      REPO_URL="$2"; shift ;;
    --repo=*) REPO_URL="${1#*=}" ;;
    --image)
      need_value "$@"
      IMAGE_NAME="$2"; shift ;;
    --image=*) IMAGE_NAME="${1#*=}" ;;
    --container)
      need_value "$@"
      CONTAINER_NAME="$2"; shift ;;
    --container=*) CONTAINER_NAME="${1#*=}" ;;
    --bin-dir)
      need_value "$@"
      BIN_DIR_INPUT="$2"; shift ;;
    --bin-dir=*) BIN_DIR_INPUT="${1#*=}" ;;
    -h|--help) usage; exit 0 ;;
    --installer-version) printf 'install-docker.sh %s\n' "$INSTALLER_VERSION"; exit 0 ;;
    *) die "Opção desconhecida: $1 (use --help para ver as opções válidas)." ;;
  esac
  shift
done

export ASSUME_YES

# ---------------------------------------------------------------------------
# Blocos de PATH nos arquivos de inicialização do shell (sem python)
# ---------------------------------------------------------------------------
rc_files() {
  [ -n "${HOME:-}" ] || return 0
  local shell_name="${SHELL:-}"
  printf '%s\n' "$HOME/.bashrc"
  if [ -f "$HOME/.zshrc" ] || [ "${shell_name##*/}" = "zsh" ]; then
    printf '%s\n' "$HOME/.zshrc"
  fi
  printf '%s\n' "$HOME/.profile"
}

path_line_literal() {
  printf '%s\n' 'case ":$PATH:" in *":$HOME/.local/bin:"*) ;; *) export PATH="$HOME/.local/bin:$PATH" ;; esac'
}

add_rc_block() {
  local rc="$1" line in_block=0 found=0 content="" block path_line
  path_line="$(path_line_literal)"
  block="${PATH_START}"$'\n'"${path_line}"$'\n'"${PATH_END}"$'\n'
  if [ -f "$rc" ]; then
    while IFS= read -r line || [ -n "$line" ]; do
      if [ "$line" = "$PATH_START" ]; then in_block=1; found=1; continue; fi
      if [ "$line" = "$PATH_END" ]; then in_block=0; continue; fi
      [ "$in_block" -eq 1 ] && continue
      content+="$line"$'\n'
    done < "$rc"
  fi
  # Remove linhas em branco extras no fim antes de anexar o bloco.
  while [[ "$content" == *$'\n\n' ]]; do content="${content%$'\n'}"; done
  local updated="${content}${content:+$'\n'}${block}"
  if [ -f "$rc" ] && [ "$(cat "$rc")" = "$(printf '%s' "$updated")" ]; then
    return 0
  fi
  mkdir -p "$(dirname "$rc")"
  printf '%s' "$updated" > "$rc"
  ok "PATH configurado em $rc"
}

remove_rc_block() {
  local rc="$1" line in_block=0 found=0 content=""
  [ -f "$rc" ] || return 0
  while IFS= read -r line || [ -n "$line" ]; do
    if [ "$line" = "$PATH_START" ]; then in_block=1; found=1; continue; fi
    if [ "$line" = "$PATH_END" ]; then in_block=0; continue; fi
    [ "$in_block" -eq 1 ] && continue
    content+="$line"$'\n'
  done < "$rc"
  [ "$found" -eq 1 ] || return 0
  while [[ "$content" == *$'\n\n' ]]; do content="${content%$'\n'}"; done
  if [ -n "$content" ]; then
    printf '%s' "$content" > "$rc"
  else
    : > "$rc"
  fi
  ok "Bloco de PATH removido de $rc"
}

# ---------------------------------------------------------------------------
# Checagem de ambiente e Docker (nunca usa sudo)
# ---------------------------------------------------------------------------
check_platform() {
  local kernel arch
  kernel="$(uname -s 2>/dev/null || echo unknown)"
  [ "$kernel" = "Linux" ] || die "Este instalador é para Linux (sistema detectado: $kernel)."
  arch="$(uname -m 2>/dev/null || echo unknown)"
  case "$arch" in
    x86_64|amd64|aarch64|arm64) ok "Sistema: Linux $arch" ;;
    *) die "Arquitetura '$arch' não suportada pela imagem (use x86_64/amd64 ou aarch64/arm64)." ;;
  esac
}

docker_daemon_error_help() {
  local err="$1"
  if printf '%s' "$err" | grep -qi "permission denied"; then
    cat >&2 <<EOF

Sem permissão para acessar o socket do Docker (/var/run/docker.sock).
O instalador NÃO usa sudo automaticamente. Para liberar seu usuário (uma vez):

  sudo usermod -aG docker "${USER:-$(id -un 2>/dev/null || echo 'seu-usuario')}"
  # Depois saia e entre novamente na sessão (ou rode: newgrp docker)

Se preferir não mexer em grupos, rode este instalador com um usuário que já
tenha acesso ao Docker. Detalhe técnico: $err
EOF
  elif printf '%s' "$err" | grep -qiE "cannot connect|daemon|is the docker daemon running"; then
    cat >&2 <<EOF

O daemon do Docker não está acessível. O instalador não inicia serviços com sudo.
Inicie o Docker com um destes comandos (conforme sua distro):

  sudo systemctl enable --now docker     # systemd (Ubuntu/Debian/Fedora/Arch)
  sudo service docker start              # init sem systemd
  # ou abra o Docker Desktop, se estiver usando um

Depois confirme com: docker info
Detalhe técnico: $err
EOF
  else
    cat >&2 <<EOF

Não foi possível falar com o Docker: $err
Verifique se o Docker Engine está instalado, rodando e acessível para seu usuário.
Instalação oficial do Docker no Linux: https://docs.docker.com/engine/install/
EOF
  fi
}

check_docker() {
  if ! command -v docker >/dev/null 2>&1; then
    cat >&2 <<'EOF'
Docker não encontrado no PATH deste host.

Instale o Docker Engine antes de rodar este instalador (ele não instala pacotes
com sudo no host):
  - Script/pacotes oficiais: https://docs.docker.com/engine/install/
  - Debian/Ubuntu:           pacotes oficiais em https://docs.docker.com/engine/install/
  - Fedora:                  https://docs.docker.com/engine/install/fedora/
  - Arch:                    pacote "docker" (ex.: sudo pacman -S docker)

Depois de instalar, inicie o serviço e confira com: docker info
EOF
    exit 1
  fi
  local err
  if ! err="$(docker info 2>&1 >/dev/null)"; then
    docker_daemon_error_help "$err"
    exit 1
  fi
  ok "Docker CLI e daemon acessíveis ($(docker version --format '{{.Server.Version}}' 2>/dev/null || echo 'versão ok'))"
}

# ---------------------------------------------------------------------------
# Desinstalação
# ---------------------------------------------------------------------------
CONFIG_DIR="${HOME:-}/.config/larpcode-docker"
CONFIG_FILE="$CONFIG_DIR/config"

run_uninstall() {
  info "Desinstalando o comando 'larpcode' do host (modo Docker)..."
  [ -n "${HOME:-}" ] || die "HOME não definido."

  local target_bin
  if [ -n "$BIN_DIR_INPUT" ]; then
    target_bin="$(make_absolute "$BIN_DIR_INPUT")/larpcode"
  else
    target_bin="$HOME/.local/bin/larpcode"
  fi

  if [ -f "$target_bin" ] && grep -q "$WRAPPER_MARKER" "$target_bin" 2>/dev/null; then
    rm -f "$target_bin"
    ok "Removido wrapper $target_bin"
  elif [ -e "$target_bin" ]; then
    warn "$target_bin não foi criado por este instalador; mantido intacto."
  fi

  local rc
  while IFS= read -r rc; do
    [ -n "$rc" ] && remove_rc_block "$rc"
  done < <(rc_files)

  if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
    # Só remove containers criados/gerenciados por este instalador.
    local cid label
    cid="$(docker container inspect -f '{{.Id}}' "$CONTAINER_NAME" 2>/dev/null || true)"
    if [ -n "$cid" ]; then
      label="$(docker container inspect -f '{{ index .Config.Labels "larpcode.docker" }}' "$cid" 2>/dev/null || true)"
      if [ "$label" = "true" ]; then
        docker rm -f "$cid" >/dev/null && ok "Container gerenciado '$CONTAINER_NAME' removido."
      else
        warn "O container '$CONTAINER_NAME' não tem o label larpcode.docker=true; mantido intacto."
      fi
    fi
  else
    warn "Docker indisponível; nenhum container foi alterado."
  fi

  rm -f "$CONFIG_FILE" 2>/dev/null || true
  rmdir "$CONFIG_DIR" 2>/dev/null || true

  cat <<EOF

Desinstalação concluída.
Os volumes com suas sessões e configurações foram preservados:
  larpcode-data, larpcode-config, larpcode-state, larpcode-cache
A imagem Docker ($IMAGE_NAME) também foi mantida.

Para apagar TUDO (incluindo sessões e login de providers), execute manualmente:
  docker volume rm larpcode-data larpcode-config larpcode-state larpcode-cache
  docker image rm $IMAGE_NAME

Abra um novo terminal (ou rode 'hash -r') para atualizar o cache do shell.
EOF
}

if [ "$DO_UNINSTALL" -eq 1 ]; then
  banner
  run_uninstall
  exit 0
fi

# ---------------------------------------------------------------------------
# Instalação principal
# ---------------------------------------------------------------------------
banner
info "Instalador LarpCode em Docker v$INSTALLER_VERSION"
check_platform
check_docker
[ -n "${HOME:-}" ] || die "HOME não está definido. Defina HOME ou use --bin-dir com caminho absoluto."

# Decide se instala o comando ~/.local/bin/larpcode.
DO_PATH=0
case "$PATH_MODE" in
  yes) DO_PATH=1 ;;
  no) DO_PATH=0 ;;
  auto)
    if [ "$ASSUME_YES" -eq 1 ]; then
      DO_PATH=1
    elif ask_yes_no "Instalar o comando 'larpcode' em ~/.local/bin e adicionar ao PATH?" yes; then
      DO_PATH=1
    else
      DO_PATH=0
    fi
    ;;
esac

if [ "$DO_PATH" -eq 1 ]; then
  if [ -n "$BIN_DIR_INPUT" ]; then
    BIN_DIR="$(make_absolute "$BIN_DIR_INPUT")"
  else
    BIN_DIR="$HOME/$DEFAULT_BIN_SUBDIR"
  fi
else
  BIN_DIR=""
fi

# Normaliza URL do repositório para montar contexto git e tarball no docker build.
repo_base="$REPO_URL"
case "$repo_base" in
  *.git) repo_git="$repo_base" ;;
  *) repo_git="${repo_base}.git" ;;
esac
repo_http="${repo_base%.git}"
GIT_CONTEXT="${repo_git}#${BRANCH}"
TARBALL_CONTEXT="${repo_http}/archive/refs/heads/${BRANCH}.tar.gz"

# ---------------------------------------------------------------------------
# Build da imagem
# ---------------------------------------------------------------------------
image_exists() {
  docker image inspect "$IMAGE_NAME" >/dev/null 2>&1
}

build_image() {
  local args=()
  [ "$REBUILD" -eq 1 ] && args+=(--no-cache)
  if [ -n "$CLI_VERSION" ]; then
    args+=(--build-arg "LARPCODE_VERSION=$CLI_VERSION")
  fi

  info "Construindo a imagem '$IMAGE_NAME' (Tor + curl-impersonate + WARP + ripgrep + CLI)..."
  info "Isso pode levar alguns minutos no primeiro build (downloads verificados por SHA-256)."

  local log_tmp
  log_tmp="$(mktemp)"

  if docker build "${args[@]}" -t "$IMAGE_NAME" "$GIT_CONTEXT" 2>&1 | tee "$log_tmp"; then
    rm -f "$log_tmp"
    ok "Imagem '$IMAGE_NAME' construída com sucesso."
    return 0
  fi

  # Sem BuildKit/git no daemon, o contexto .git pode falhar: tenta tarball HTTP.
  warn "Build pelo contexto git falhou; tentando contexto tarball HTTP..."
  if docker build "${args[@]}" -t "$IMAGE_NAME" "$TARBALL_CONTEXT" 2>&1 | tee "$log_tmp"; then
    rm -f "$log_tmp"
    ok "Imagem '$IMAGE_NAME' construída com sucesso (via tarball)."
    return 0
  fi

  rm -f "$log_tmp"
  cat >&2 <<EOF

Falha ao construir a imagem '$IMAGE_NAME'.
Verifique:
  1. Conexão com a internet e acesso a github.com, archive.torproject.org e hub.docker.com.
  2. Espaço em disco livre (docker system df).
  3. Logs acima para o passo exato que falhou.
Tente novamente com mais detalhes: docker build -t $IMAGE_NAME $TARBALL_CONTEXT
EOF
  exit 1
}

if [ "$DO_BUILD" -eq 1 ]; then
  if [ "$REBUILD" -eq 0 ] && image_exists; then
    ok "Imagem '$IMAGE_NAME' já existe (use --rebuild para forçar rebuild --no-cache)."
  else
    build_image
  fi
else
  if ! image_exists; then
    die "A opção --no-build foi usada, mas a imagem '$IMAGE_NAME' não existe. Rode sem --no-build primeiro."
  fi
  ok "Usando imagem existente '$IMAGE_NAME' (--no-build)."
fi

# Se --no-path: a imagem já está pronta; orienta como usar via docker direto.
if [ "$DO_PATH" -eq 0 ]; then
  cat <<EOF

Instalação da imagem concluída (--no-path: comando no host não foi instalado).

Rodar o LarpCode em Docker diretamente:
  docker run -it --rm -v "\$PWD:/workspace" \\
    -v larpcode-data:/root/.local/share/opencode \\
    -v larpcode-config:/root/.config/opencode \\
    $IMAGE_NAME

Para voltar ao container interativo depois (se criado sem --rm e com --name larpcode):
  docker start -ai larpcode

powered by: https://github.com/lalaio1/dockpilot
EOF
  exit 0
fi

# ---------------------------------------------------------------------------
# Instala o wrapper host ~/.local/bin/larpcode (self-contained, sem placeholders)
# ---------------------------------------------------------------------------
mkdir -p "$BIN_DIR"
WRAPPER_TMP="$BIN_DIR/.larpcode.tmp.$$"
cleanup_tmp() { rm -f "$WRAPPER_TMP" 2>/dev/null || true; }
trap cleanup_tmp EXIT

cat > "$WRAPPER_TMP" <<'LARPCODE_WRAPPER_EOF'
#!/usr/bin/env bash
# larpcode-docker-wrapper
# Comando host "larpcode": executa o LarpCode dentro do container Docker
# previamente construído pelo install-docker.sh (com Tor, curl-impersonate,
# wireproxy, wgcf, usque e ripgrep pré-instalados).
#
# Gerenciamento do container: larpcode docker <start|stop|restart|status|shell|logs|update|build|attach>
# Todos os demais argumentos vão direto para o CLI do LarpCode dentro do container.
set -euo pipefail

WRAPPER_VERSION="1.0.0"

# Configuração padrão (sobrescrita por ~/.config/larpcode-docker/config e por env).
LARPCODE_DOCKER_IMAGE_DEFAULT="larpcode:latest"
LARPCODE_DOCKER_CONTAINER_DEFAULT="larpcode"
LARPCODE_DOCKER_REPO_DEFAULT="https://github.com/lalaio1/LarpCode.git"
LARPCODE_DOCKER_BRANCH_DEFAULT="main"
LARPCODE_DOCKER_CLI_VERSION_DEFAULT=""

if [ -n "${HOME:-}" ] && [ -f "$HOME/.config/larpcode-docker/config" ]; then
  # shellcheck disable=SC1091
  . "$HOME/.config/larpcode-docker/config"
fi

IMAGE="${LARPCODE_DOCKER_IMAGE:-$LARPCODE_DOCKER_IMAGE_DEFAULT}"
CONTAINER="${LARPCODE_DOCKER_CONTAINER:-$LARPCODE_DOCKER_CONTAINER_DEFAULT}"
REPO_URL="${LARPCODE_DOCKER_REPO:-$LARPCODE_DOCKER_REPO_DEFAULT}"
BRANCH="${LARPCODE_DOCKER_BRANCH:-$LARPCODE_DOCKER_BRANCH_DEFAULT}"
CLI_VERSION="${LARPCODE_DOCKER_CLI_VERSION:-$LARPCODE_DOCKER_CLI_VERSION_DEFAULT}"

if [ -t 2 ] && [ -z "${NO_COLOR:-}" ]; then
  C_RESET=$'\033[0m'
  C_BLUE=$'\033[1;34m'
  C_GREEN=$'\033[1;32m'
  C_YELLOW=$'\033[1;33m'
  C_RED=$'\033[1;31m'
else
  C_RESET=""
  C_BLUE=""
  C_GREEN=""
  C_YELLOW=""
  C_RED=""
fi

info() { printf '%s==>%s %s\n' "$C_BLUE" "$C_RESET" "$*" >&2; }
ok() { printf '%s  ✔%s %s\n' "$C_GREEN" "$C_RESET" "$*" >&2; }
warn() { printf '%s  ! %s%s\n' "$C_YELLOW" "$*" "$C_RESET" >&2; }
die() { printf '%sErro:%s %s\n' "$C_RED" "$C_RESET" "$*" >&2; exit 1; }

banner() {
  cat <<'EOF'
             )_)  )_)  )_)
            )___))___))___)\
           )____)____)_____)\\
         _____|____|____|____\\\__
---------\                   /---------
  ^^^^^ ^^^^^^^^^^^^^^^^^^^^^
    ^^^^      ^^^^     ^^^    ^^
         ^^^^      ^^^

  LarpCode — Docker sob controle (comando host: larpcode)
  Repositório: https://github.com/lalaio1/LarpCode
  powered by: https://github.com/lalaio1/dockpilot

EOF
}

wrapper_help() {
  banner
  cat <<EOF
Comando 'larpcode' no host — roda o LarpCode dentro do Docker.

Uso do LarpCode (tudo que não começa com "docker" vai direto para o CLI no container):
  larpcode                         Abre a TUI do LarpCode na pasta atual
  larpcode [args do CLI...]        Ex.: larpcode --version, larpcode doctor,
                                   larpcode doctor --json, larpcode run "oi"
                                   (saídas redirecionadas/pipes funcionam normalmente)

Gerenciamento do Docker:
  larpcode docker start            Cria (se preciso) e inicia o container em background
  larpcode docker stop             Para o container (preserva dados e volumes)
  larpcode docker restart          Reinicia o container
  larpcode docker status           Status do container, imagem, volumes e versões
  larpcode docker shell            Abre um shell bash interativo dentro do container
  larpcode docker logs [args...]   Logs do container (ex.: larpcode docker logs -f)
  larpcode docker attach           Anexa ao processo principal (útil p/ container criado com -it)
  larpcode docker build [args...]  Constrói a imagem (ex.: larpcode docker build --no-cache)
  larpcode docker update           Reconstrói a imagem (--no-cache) e recria o container
                                  gerenciado mantendo sessões/configurações nos volumes
  larpcode docker help             Esta ajuda

Configuração atual:
  Imagem:     $IMAGE
  Container:  $CONTAINER
  Repositório: $REPO_URL (branch $BRANCH)
  CLI versão: ${CLI_VERSION:-latest (Tazmyan/LarpCode)}
  Volumes:    larpcode-data, larpcode-config, larpcode-state, larpcode-cache

Variáveis de ambiente (opcionais, têm prioridade sobre o arquivo de config):
  LARPCODE_DOCKER_IMAGE, LARPCODE_DOCKER_CONTAINER, LARPCODE_DOCKER_REPO,
  LARPCODE_DOCKER_BRANCH, LARPCODE_DOCKER_CLI_VERSION

Como voltar ao container:
  - Se você saiu da TUI com o comando 'larpcode': basta rodar 'larpcode' de novo
    (o container continua existindo; sessões ficam salvas nos volumes).
  - Se o container parou: 'larpcode docker start' e depois 'larpcode'.
  - Se criou um container manual com 'docker run -it --name larpcode ...':
    'larpcode docker start' e 'larpcode docker attach' (ou 'docker start -ai larpcode').

Para desinstalar (mantém volumes de sessões): rode o install-docker.sh com --uninstall.

powered by: https://github.com/lalaio1/dockpilot
EOF
}

check_docker_ready() {
  if ! command -v docker >/dev/null 2>&1; then
    die "Comando 'docker' não encontrado no PATH do host. Instale o Docker Engine: https://docs.docker.com/engine/install/"
  fi
  local err
  if ! err="$(docker info 2>&1 >/dev/null)"; then
    if printf '%s' "$err" | grep -qi "permission denied"; then
      die "Sem permissão no socket do Docker. Adicione seu usuário ao grupo docker (sudo usermod -aG docker \"\$USER\") e reabra a sessão, ou rode 'newgrp docker'."
    fi
    die "Daemon do Docker indisponível ($err). Inicie o Docker (ex.: sudo systemctl start docker) e tente de novo."
  fi
}

image_exists() {
  docker image inspect "$IMAGE" >/dev/null 2>&1
}

context_urls() {
  local base="${REPO_URL%.git}"
  printf '%s.git#%s\n' "$base" "$BRANCH"
  printf '%s/archive/refs/heads/%s.tar.gz\n' "$base" "$BRANCH"
}

build_image() {
  local extra=("$@") urls git_ctx tar_ctx
  urls="$(context_urls)"
  git_ctx="$(printf '%s\n' "$urls" | sed -n '1p')"
  tar_ctx="$(printf '%s\n' "$urls" | sed -n '2p')"

  local args=() item
  for item in "${extra[@]}"; do args+=("$item"); done
  if [ -n "$CLI_VERSION" ]; then
    args+=(--build-arg "LARPCODE_VERSION=$CLI_VERSION")
  fi

  info "Construindo imagem $IMAGE (Tor, curl-impersonate, WARP, ripgrep e CLI inclusos)..."
  if docker build "${args[@]}" -t "$IMAGE" "$git_ctx"; then
    ok "Imagem $IMAGE pronta."
    return 0
  fi
  warn "Falha no contexto git; tentando contexto tarball HTTP..."
  if docker build "${args[@]}" -t "$IMAGE" "$tar_ctx"; then
    ok "Imagem $IMAGE pronta."
    return 0
  fi
  die "Não foi possível construir a imagem $IMAGE. Verifique internet, espaço em disco e os logs do docker build acima."
}

ensure_image() {
  if ! image_exists; then
    info "Imagem '$IMAGE' ainda não existe neste computador; construindo agora..."
    build_image
  fi
}

container_exists() {
  docker container inspect "$CONTAINER" >/dev/null 2>&1
}

container_running() {
  [ "$(docker container inspect -f '{{.State.Running}}' "$CONTAINER" 2>/dev/null || echo false)" = "true" ]
}

is_managed_container() {
  [ "$(docker container inspect -f '{{ index .Config.Labels "larpcode.docker" }}' "$CONTAINER" 2>/dev/null || true)" = "true" ]
}

is_larpcode_container() {
  if is_managed_container; then return 0; fi
  local ep
  ep="$(docker container inspect -f '{{ json .Config.Entrypoint }}' "$CONTAINER" 2>/dev/null || true)"
  case "$ep" in
    *larpcode*) return 0 ;;
  esac
  return 1
}

assert_larpcode_container() {
  if ! is_larpcode_container; then
    die "Já existe um container chamado '$CONTAINER' que não parece ser do LarpCode (e não foi criado por este instalador). Não vou mexer nele. Remova/renomeie esse container ou configure outro nome em LARPCODE_DOCKER_CONTAINER / ~/.config/larpcode-docker/config."
  fi
}

create_persistent_container() {
  local run_args=(
    run -dit
    --name "$CONTAINER"
    --label "larpcode.docker=true"
    --label "larpcode.managed-by=install-docker.sh"
    --restart unless-stopped
    --entrypoint /usr/bin/tini
  )
  if [ -n "${HOME:-}" ] && [ -d "$HOME" ]; then
    run_args+=(-v "$HOME:$HOME" -w "$HOME")
  else
    run_args+=(-w /workspace)
  fi
  run_args+=(
    -v larpcode-data:/root/.local/share/opencode
    -v larpcode-config:/root/.config/opencode
    -v larpcode-state:/root/.local/state/opencode
    -v larpcode-cache:/root/.cache/opencode
    "$IMAGE"
    -- sleep infinity
  )
  info "Criando container persistente '$CONTAINER'..."
  docker "${run_args[@]}" >/dev/null
}

ensure_container() {
  if container_exists; then
    assert_larpcode_container
    if ! container_running; then
      info "Iniciando container '$CONTAINER'..."
      docker start "$CONTAINER" >/dev/null
    fi
    return 0
  fi
  create_persistent_container
}

# Executa o CLI larpcode dentro do container, preservando pipes e TTY.
run_larpcode_cli() {
  ensure_container

  local tty_flags=(-i) exec_env=(-e "OPENCODE_DISABLE_AUTOUPDATE=1")
  if [ -t 0 ] && [ -t 1 ]; then
    tty_flags=(-it)
  fi
  exec_env+=(-e "TERM=${TERM:-xterm-256color}")
  if [ -n "${COLORTERM:-}" ]; then
    exec_env+=(-e "COLORTERM=$COLORTERM")
  fi

  local workdir="/workspace"
  if [ -n "${HOME:-}" ] && [ -n "$PWD" ]; then
    case "$PWD" in
      "$HOME"|"$HOME/"*) workdir="$PWD" ;;
    esac
  fi
  # Se o diretório não existir dentro deste container (ex.: container manual com
  # apenas /workspace montado), cai para /workspace sem falhar o exec.
  if ! docker exec "$CONTAINER" test -d "$workdir" >/dev/null 2>&1; then
    if docker exec "$CONTAINER" test -d /workspace >/dev/null 2>&1; then
      workdir="/workspace"
    else
      workdir="/"
    fi
  fi

  exec docker exec "${tty_flags[@]}" "${exec_env[@]}" -w "$workdir" "$CONTAINER" larpcode "$@"
}

open_shell() {
  ensure_container
  local tty_flags=(-i)
  if [ -t 0 ] && [ -t 1 ]; then
    tty_flags=(-it)
  fi
  local workdir="/workspace"
  if [ -n "${HOME:-}" ]; then
    case "$PWD" in
      "$HOME"|"$HOME/"*) workdir="$PWD" ;;
    esac
  fi
  docker exec "$CONTAINER" test -d "$workdir" >/dev/null 2>&1 || workdir="/workspace"
  exec docker exec "${tty_flags[@]}" -e "TERM=${TERM:-xterm-256color}" -w "$workdir" "$CONTAINER" bash -l
}

cmd_start() {
  check_docker_ready
  ensure_image
  ensure_container
  ok "Container '$CONTAINER' está rodando."
  printf 'Abrir o LarpCode:        larpcode\n'
  printf 'Abrir bash no container: larpcode docker shell\n'
}

cmd_stop() {
  check_docker_ready
  if container_exists; then
    assert_larpcode_container
    docker stop "$CONTAINER" >/dev/null
    ok "Container '$CONTAINER' parado (sessões e volumes preservados)."
  else
    info "Container '$CONTAINER' não existe."
  fi
}

cmd_restart() {
  check_docker_ready
  if container_exists; then
    assert_larpcode_container
    docker restart "$CONTAINER" >/dev/null
    ok "Container '$CONTAINER' reiniciado."
  else
    cmd_start
  fi
}

cmd_status() {
  banner
  printf 'Imagem configurada:    %s\n' "$IMAGE"
  printf 'Container configurado: %s\n\n' "$CONTAINER"
  if ! command -v docker >/dev/null 2>&1; then
    warn "Docker CLI não encontrado no host."
    return 1
  fi
  if ! docker info >/dev/null 2>&1; then
    warn "Daemon do Docker não está acessível neste momento."
    return 1
  fi
  if image_exists; then
    local iid
    iid="$(docker image inspect -f '{{.Id}}' "$IMAGE" 2>/dev/null | cut -c8-19)"
    ok "Imagem presente: $IMAGE ($iid)"
  else
    warn "Imagem '$IMAGE' ainda não foi construída."
  fi

  if container_exists; then
    printf '\n'
    docker ps -a --filter "name=^/${CONTAINER}$" --format 'table {{.Names}}\t{{.Status}}\t{{.Image}}\t{{.RunningFor}}'
    printf '\n'
    if container_running; then
      info "Versões dentro do container:"
      docker exec "$CONTAINER" larpcode --version 2>/dev/null | sed 's/^/  larpcode:        /' || true
      docker exec "$CONTAINER" /usr/lib/larpcode/deps/tor/tor --version 2>/dev/null | sed -n '1p' | sed 's/^/  tor:             /' || true
      docker exec "$CONTAINER" curl-impersonate --version 2>/dev/null | sed -n '1p' | sed 's/^/  curl-impersonate: /' || true
      docker exec "$CONTAINER" rg --version 2>/dev/null | sed -n '1p' | sed 's/^/  ripgrep:         /' || true
    else
      info "Container parado. Inicie com: larpcode docker start"
    fi
  else
    info "Container '$CONTAINER' ainda não criado (será criado automaticamente ao rodar 'larpcode')."
  fi
  printf '\nVolumes de dados/sessões:\n'
  docker volume ls --filter "name=larpcode-" --format '  {{.Name}}' || true
}

cmd_logs() {
  check_docker_ready
  container_exists || die "Container '$CONTAINER' não existe."
  assert_larpcode_container
  exec docker logs "$@" "$CONTAINER"
}

cmd_attach() {
  check_docker_ready
  container_exists || die "Container '$CONTAINER' não existe."
  assert_larpcode_container
  exec docker attach "$CONTAINER"
}

cmd_recreate() {
  # Recria APENAS containers gerenciados por este instalador; volumes nomeados
  # (larpcode-data, larpcode-config, ...) continuam intactos.
  if container_exists; then
    assert_larpcode_container
    if is_managed_container; then
      info "Recriando container gerenciado '$CONTAINER' com a imagem nova (volumes preservados)..."
      docker rm -f "$CONTAINER" >/dev/null
      create_persistent_container
    else
      warn "O container '$CONTAINER' foi criado manualmente (não tem label larpcode.docker=true); não vou apagá-lo."
      cat >&2 <<EOF
Para recriá-lo manualmente com a nova imagem (substitua pelo seu comando docker run original):
  docker rm -f $CONTAINER
  docker run -it --name $CONTAINER -v "\$PWD:/workspace" \\
    -v larpcode-data:/root/.local/share/opencode \\
    -v larpcode-config:/root/.config/opencode \\
    $IMAGE
EOF
    fi
  else
    create_persistent_container
  fi
}

case "${1:-}" in
  docker)
    shift
    sub="${1:-help}"
    if [ $# -gt 0 ]; then shift; fi
    case "$sub" in
      start) cmd_start ;;
      stop) cmd_stop ;;
      restart) cmd_restart ;;
      status) cmd_status ;;
      shell|sh|bash) open_shell ;;
      logs) cmd_logs "$@" ;;
      attach) cmd_attach ;;
      build|rebuild) check_docker_ready; build_image "$@" ;;
      update|upgrade)
        check_docker_ready
        build_image --no-cache "$@"
        cmd_recreate
        ok "Atualização concluída. Abra com: larpcode"
        ;;
      help|-h|--help) wrapper_help ;;
      *)
        printf 'Subcomando docker desconhecido: %s\n\n' "$sub" >&2
        wrapper_help >&2
        exit 2
        ;;
    esac
    exit $?
    ;;
esac

# Todos os demais argumentos são repassados ao CLI do LarpCode no container.
check_docker_ready
ensure_image
run_larpcode_cli "$@"
LARPCODE_WRAPPER_EOF

chmod 0755 "$WRAPPER_TMP"

if [ -e "$BIN_DIR/larpcode" ] && ! grep -q "$WRAPPER_MARKER" "$BIN_DIR/larpcode" 2>/dev/null; then
  BACKUP="$BIN_DIR/larpcode.bak.$(date +%s)"
  if cp -p "$BIN_DIR/larpcode" "$BACKUP" 2>/dev/null; then
    warn "Já existia um arquivo em $BIN_DIR/larpcode; backup salvo em $BACKUP"
    warn "O comando do host agora aponta para o LarpCode em Docker (o backup preserva o anterior)."
  fi
fi
mv -f "$WRAPPER_TMP" "$BIN_DIR/larpcode"
trap - EXIT
ok "Comando instalado em $BIN_DIR/larpcode"

# Arquivo de configuração lido pelo wrapper (valores com escape %q do bash).
mkdir -p "$CONFIG_DIR"
{
  printf '# Gerado por install-docker.sh — configuração do wrapper larpcode em Docker.\n'
  printf 'LARPCODE_DOCKER_IMAGE=%q\n' "$IMAGE_NAME"
  printf 'LARPCODE_DOCKER_CONTAINER=%q\n' "$CONTAINER_NAME"
  printf 'LARPCODE_DOCKER_REPO=%q\n' "$REPO_URL"
  printf 'LARPCODE_DOCKER_BRANCH=%q\n' "$BRANCH"
  printf 'LARPCODE_DOCKER_CLI_VERSION=%q\n' "$CLI_VERSION"
} > "$CONFIG_FILE"
chmod 0644 "$CONFIG_FILE"

# Configura PATH nos arquivos de inicialização.
PATH_CHANGED=0
case ":$PATH:" in
  *":$BIN_DIR:"*) ;;
  *)
    if [ "$BIN_DIR" = "$HOME/.local/bin" ]; then
      while IFS= read -r rc; do
        [ -n "$rc" ] && { add_rc_block "$rc"; PATH_CHANGED=1; }
      done < <(rc_files)
    else
      warn "Sua pasta de comando ($BIN_DIR) é personalizada; adicione-a ao PATH manualmente:"
      warn "  export PATH='$BIN_DIR':\$PATH"
    fi
    ;;
esac

# Sobe o container persistente já usando o próprio wrapper (testa o caminho real).
info "Preparando container persistente '$CONTAINER_NAME'..."
"$BIN_DIR/larpcode" docker start

# ---------------------------------------------------------------------------
# Resumo final
# ---------------------------------------------------------------------------
cat <<EOF

----------------------------------------------------------------------
  Instalação concluída com sucesso!
----------------------------------------------------------------------
  Imagem Docker:     $IMAGE_NAME (Tor + curl-impersonate + WARP + ripgrep + CLI)
  Container:         $CONTAINER_NAME (persistente, inicia com o Docker)
  Comando no host:   $BIN_DIR/larpcode
  Config do wrapper: $CONFIG_FILE
  Volumes (dados):   larpcode-data, larpcode-config, larpcode-state, larpcode-cache
  Montagem da home:  $HOME -> $HOME (arquivos abertos na pasta atual)

Como usar fora do Docker (em qualquer terminal):
  larpcode                       Abrir o LarpCode na pasta atual
  larpcode doctor                Conferir Tor / curl-impersonate / WARP
  larpcode docker status         Ver status do container e versões
  larpcode docker shell          Abrir bash dentro do container
  larpcode docker update         Atualizar imagem e container (mantém sessões)

Como voltar ao container depois de sair:
  larpcode                       (o container continua lá; sessões salvas nos volumes)
  larpcode docker start          (se o container tiver sido parado)
EOF

if [ "$PATH_CHANGED" -eq 1 ]; then
  cat <<EOF

  Para usar o comando 'larpcode' NESTE terminal imediatamente, rode:
    export PATH="\$HOME/.local/bin:\$PATH"
  (Nos próximos terminais ele já entra automaticamente.)
EOF
fi

printf '\npowered by: https://github.com/lalaio1/dockpilot\n\n'

# Abre a TUI no final somente em terminal real (/dev/tty), nunca alimentando a
# TUI com o pipe do curl. Usa < /dev/tty > /dev/tty explicitamente.
if [ "$AUTO_START" -eq 1 ] && has_tty; then
  info "Iniciando o LarpCode agora (para sair e voltar depois, basta rodar 'larpcode')..."
  set +e
  "$BIN_DIR/larpcode" < /dev/tty > /dev/tty
  tui_rc=$?
  set -e
  if [ "$tui_rc" -ne 0 ]; then
    warn "O LarpCode terminou com código $tui_rc. Veja detalhes com: larpcode doctor ou larpcode docker logs"
  fi
  printf 'Para voltar ao LarpCode depois, execute: larpcode\n' > /dev/tty || true
else
  info "Para abrir o LarpCode agora, rode: $BIN_DIR/larpcode (ou 'larpcode' após ajustar o PATH)"
fi
