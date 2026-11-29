#!/usr/bin/env bash
set -euo pipefail

# Amnezia Panel — One-Command Self-Hosted VPS Installer (3x-ui style)
# Usage (from GitHub):        bash <(curl -Ls https://raw.githubusercontent.com/Satanpapa/Amnezia-Panel_Redux/main/install.sh)
# Usage (direct from panel):  bash <(curl -Ls https://<YOUR_PANEL_URL>/install.sh)

RED='\033[0;31m'
GREEN='\033[0;32m'
CYAN='\033[0;36m'
YELLOW='\033[1;33m'
NC='\033[0m'

INSTALL_DIR="/opt/amnezia-panel"
PANEL_BUNDLE_URL="${PANEL_BUNDLE_URL:-}"
DEFAULT_REPO_URL="https://github.com/Satanpapa/Amnezia-Panel_Redux.git"
REPO_URL="${AMNEZIA_PANEL_REPO:-}"
BRANCH="${AMNEZIA_PANEL_BRANCH:-main}"
PANEL_PORT="${PANEL_PORT:-3000}"
PANEL_BASE_PATH="${PANEL_BASE_PATH:-/}"
PANEL_ADMIN_USER="${PANEL_ADMIN_USER:-admin}"
PANEL_ADMIN_PASSWORD="${PANEL_ADMIN_PASSWORD:-}"
NONINTERACTIVE="${NONINTERACTIVE:-0}"

log_info()  { echo -e "${CYAN}[INFO]${NC} $1"; }
log_ok()    { echo -e "${GREEN}[OK]${NC} $1"; }
log_warn()  { echo -e "${YELLOW}[WARN]${NC} $1"; }
log_err()   { echo -e "${RED}[ERROR]${NC} $1"; exit 1; }

if [[ $EUID -ne 0 ]]; then
  log_err "Please run this installer as root (sudo bash)."
fi

clear || true
echo -e "${CYAN}"
echo "╔══════════════════════════════════════════════════════════╗"
echo "║          Amnezia Panel — One-Command Installer           ║"
echo "║   AmneziaWG (1.5/2.0/3.x) · WireGuard · OpenVPN + Cloak  ║"
echo "╚══════════════════════════════════════════════════════════╝"
echo -e "${NC}"

prompt_tty() {
  local prompt_msg="$1"
  local var_name="$2"
  local silent="${3:-0}"
  local val=""
  if [[ -r /dev/tty && "${NONINTERACTIVE}" != "1" ]]; then
    if [[ "${silent}" == "1" ]]; then
      read -r -s -p "${prompt_msg}" val </dev/tty || true
      echo "" >/dev/tty
    else
      read -r -p "${prompt_msg}" val </dev/tty || true
    fi
  fi
  printf -v "${var_name}" '%s' "${val}"
}

install_packages() {
  log_info "Checking base system packages..."
  if command -v apt-get &>/dev/null; then
    export DEBIAN_FRONTEND=noninteractive
    apt-get update -qq
    apt-get install -y -qq curl git tar ca-certificates openssl ufw >/dev/null
  elif command -v dnf &>/dev/null; then
    dnf install -y -q curl git tar ca-certificates openssl >/dev/null
  elif command -v yum &>/dev/null; then
    yum install -y -q curl git tar ca-certificates openssl >/dev/null
  elif command -v apk &>/dev/null; then
    apk add --no-cache bash curl git tar ca-certificates openssl >/dev/null
  fi
}

install_compose_plugin_binary() {
  local arch raw_arch
  raw_arch=$(uname -m)
  case "${raw_arch}" in
    x86_64|amd64) arch="x86_64" ;;
    aarch64|arm64) arch="aarch64" ;;
    armv7l) arch="armv7" ;;
    *) arch="${raw_arch}" ;;
  esac
  local plugin_dir="/usr/local/lib/docker/cli-plugins"
  mkdir -p "${plugin_dir}"
  log_info "Downloading Docker Compose v2 CLI plugin (${arch})..."
  if curl -fsSL "https://github.com/docker/compose/releases/latest/download/docker-compose-linux-${arch}" -o "${plugin_dir}/docker-compose"; then
    chmod +x "${plugin_dir}/docker-compose"
    return 0
  fi
  rm -f "${plugin_dir}/docker-compose"
  return 1
}

install_docker() {
  if ! command -v docker &>/dev/null; then
    log_info "Docker not found. Installing Docker Engine..."
    curl -fsSL https://get.docker.com | sh
    if command -v systemctl &>/dev/null; then
      systemctl enable --now docker || true
    elif command -v service &>/dev/null; then
      service docker start || true
    fi
  fi

  if ! docker compose version &>/dev/null && ! command -v docker-compose &>/dev/null; then
    log_info "Installing Docker Compose v2 & Buildx plugins..."
    if command -v apt-get &>/dev/null; then
      apt-get install -y -qq docker-compose-plugin docker-buildx-plugin >/dev/null 2>&1 || true
    elif command -v dnf &>/dev/null; then
      dnf install -y -q docker-compose-plugin docker-buildx-plugin >/dev/null 2>&1 || true
    fi
    if ! docker compose version &>/dev/null; then
      install_compose_plugin_binary || log_warn "Could not install Compose plugin; will use direct docker build/run."
    fi
  elif ! docker buildx version &>/dev/null; then
    if command -v apt-get &>/dev/null; then
      apt-get install -y -qq docker-buildx-plugin >/dev/null 2>&1 || true
    elif command -v dnf &>/dev/null; then
      dnf install -y -q docker-buildx-plugin >/dev/null 2>&1 || true
    fi
  fi

  if ! docker info &>/dev/null; then
    if command -v systemctl &>/dev/null; then
      systemctl start docker || true
    elif command -v service &>/dev/null; then
      service docker start || true
    fi
  fi
  log_ok "Docker $(docker --version | awk '{print $3}' | tr -d ',') ready."
}

detect_public_ip() {
  curl -s4 --max-time 4 https://api.ipify.org \
    || curl -s4 --max-time 4 https://ifconfig.me \
    || hostname -I 2>/dev/null | awk '{print $1}' \
    || echo "127.0.0.1"
}

run_panel_stack() {
  if docker compose version &>/dev/null; then
    docker compose -f "${INSTALL_DIR}/docker-compose.yml" --env-file "${INSTALL_DIR}/.env" up -d --build --remove-orphans
  elif command -v docker-compose &>/dev/null; then
    docker-compose -f "${INSTALL_DIR}/docker-compose.yml" --env-file "${INSTALL_DIR}/.env" up -d --build --remove-orphans
  else
    log_info "Building container image directly with docker build..."
    docker build -t amnezia-panel "${INSTALL_DIR}"
    docker rm -f amnezia-panel >/dev/null 2>&1 || true
    docker run -d \
      --name amnezia-panel \
      --restart unless-stopped \
      --network host \
      --env-file "${INSTALL_DIR}/.env" \
      -v "${INSTALL_DIR}/data:/app/data" \
      -v /var/run/docker.sock:/var/run/docker.sock \
      amnezia-panel
  fi
}

install_packages
install_docker

PUBLIC_IP=$(detect_public_ip)

# 1. Interactive 3x-ui-style configuration (optional)
CUSTOMIZED=0
if [[ -f "${INSTALL_DIR}/.env" ]]; then
  PANEL_PORT=$(grep -E '^PORT=' "${INSTALL_DIR}/.env" | head -n 1 | cut -d'=' -f2- || echo "${PANEL_PORT}")
  PANEL_BASE_PATH=$(grep -E '^PANEL_BASE_PATH=' "${INSTALL_DIR}/.env" | head -n 1 | cut -d'=' -f2- || echo "${PANEL_BASE_PATH}")
  PUBLIC_IP=$(grep -E '^PANEL_PUBLIC_HOST=' "${INSTALL_DIR}/.env" | head -n 1 | cut -d'=' -f2- || echo "${PUBLIC_IP}")
  PANEL_ADMIN_USER=$(grep -E '^PANEL_ADMIN_USER=' "${INSTALL_DIR}/.env" | head -n 1 | cut -d'=' -f2- || echo "${PANEL_ADMIN_USER}")
  PANEL_ADMIN_PASSWORD=$(grep -E '^PANEL_ADMIN_PASSWORD=' "${INSTALL_DIR}/.env" | head -n 1 | cut -d'=' -f2- || true)
  EXISTING_SECRET=$(grep -E '^PANEL_SESSION_SECRET=' "${INSTALL_DIR}/.env" | head -n 1 | cut -d'=' -f2- || true)
  EXISTING_MASTER_KEY=$(grep -E '^WIREGUARD_MASTER_KEY=' "${INSTALL_DIR}/.env" | head -n 1 | cut -d'=' -f2- || true)
  PANEL_PORT="${PANEL_PORT:-3000}"
  PANEL_BASE_PATH="${PANEL_BASE_PATH:-/}"
  PANEL_ADMIN_USER="${PANEL_ADMIN_USER:-admin}"
fi

if [[ -r /dev/tty && "${NONINTERACTIVE}" != "1" ]]; then
  echo ""
  prompt_tty "Customize panel port, base path, and admin credentials? [y/N]: " customize
  if [[ "${customize}" =~ ^[Yy]$ ]]; then
    CUSTOMIZED=1
    prompt_tty "  Panel port [default: ${PANEL_PORT}]: " input_port
    if [[ -n "${input_port}" ]]; then
      if [[ "${input_port}" =~ ^[0-9]+$ ]] && (( input_port >= 1 && input_port <= 65535 )); then
        PANEL_PORT="${input_port}"
      else
        log_warn "Invalid port '${input_port}', keeping ${PANEL_PORT}."
      fi
    fi

    prompt_tty "  Secret web base path [default: ${PANEL_BASE_PATH}]: " input_path
    if [[ -n "${input_path}" ]]; then
      [[ "${input_path}" != /* ]] && input_path="/${input_path}"
      PANEL_BASE_PATH="${input_path}"
    fi

    prompt_tty "  Admin username [default: ${PANEL_ADMIN_USER}]: " input_user
    [[ -n "${input_user}" ]] && PANEL_ADMIN_USER="${input_user}"

    prompt_tty "  Admin password (leave blank to claim via web UI): " input_pass 1
    if [[ -n "${input_pass}" ]]; then
      PANEL_ADMIN_PASSWORD="${input_pass}"
    else
      PANEL_ADMIN_PASSWORD=""
    fi

    prompt_tty "  Public IP or domain [default: ${PUBLIC_IP}]: " input_host
    [[ -n "${input_host}" ]] && PUBLIC_IP="${input_host}"
  fi
fi

# 2. Fetch or update application source into INSTALL_DIR
mkdir -p "${INSTALL_DIR}"

if [[ -n "${REPO_URL}" ]]; then
  CLONE_URL="${REPO_URL}"
elif [[ -z "${PANEL_BUNDLE_URL}" && ! ( -f "./Dockerfile" && -f "./server.ts" && -f "./package.json" ) ]]; then
  CLONE_URL="${DEFAULT_REPO_URL}"
else
  CLONE_URL=""
fi

if [[ -n "${CLONE_URL}" ]]; then
  if [[ -d "${INSTALL_DIR}/.git" ]]; then
    log_info "Updating repository in ${INSTALL_DIR}..."
    git -C "${INSTALL_DIR}" remote set-url origin "${CLONE_URL}" || true
    git -C "${INSTALL_DIR}" fetch origin "${BRANCH}"
    git -C "${INSTALL_DIR}" reset --hard "origin/${BRANCH}"
    git -C "${INSTALL_DIR}" clean -fd -e /data -e /.env -e /.bundle_url
  else
    log_info "Cloning ${CLONE_URL} (${BRANCH}) into ${INSTALL_DIR}..."
    TMP_BACKUP=""
    if [[ -d "${INSTALL_DIR}/data" || -f "${INSTALL_DIR}/.env" ]]; then
      TMP_BACKUP=$(mktemp -d)
      [[ -d "${INSTALL_DIR}/data" ]] && cp -a "${INSTALL_DIR}/data" "${TMP_BACKUP}/data"
      [[ -f "${INSTALL_DIR}/.env" ]] && cp -a "${INSTALL_DIR}/.env" "${TMP_BACKUP}/.env"
    fi
    rm -rf "${INSTALL_DIR}"
    git clone --depth 1 --branch "${BRANCH}" "${CLONE_URL}" "${INSTALL_DIR}"
    if [[ -n "${TMP_BACKUP}" ]]; then
      [[ -d "${TMP_BACKUP}/data" ]] && cp -a "${TMP_BACKUP}/data" "${INSTALL_DIR}/data"
      [[ -f "${TMP_BACKUP}/.env" ]] && cp -a "${TMP_BACKUP}/.env" "${INSTALL_DIR}/.env"
      rm -rf "${TMP_BACKUP}"
    fi
  fi
elif [[ -n "${PANEL_BUNDLE_URL}" ]]; then
  log_info "Downloading Amnezia Panel bundle from ${PANEL_BUNDLE_URL}..."
  TMP_TAR=$(mktemp)
  curl -fsSL "${PANEL_BUNDLE_URL}" -o "${TMP_TAR}"
  tar -xzf "${TMP_TAR}" -C "${INSTALL_DIR}"
  rm -f "${TMP_TAR}"
  printf '%s\n' "${PANEL_BUNDLE_URL}" > "${INSTALL_DIR}/.bundle_url"
elif [[ -f "./Dockerfile" && -f "./server.ts" && -f "./package.json" ]]; then
  log_info "Installing from current local workspace into ${INSTALL_DIR}..."
  tar --exclude='node_modules' --exclude='data' --exclude='.git' --exclude='dist' --exclude='.env' -cf - . | tar -xf - -C "${INSTALL_DIR}"
else
  log_err "No source configured. Run via: bash <(curl -Ls https://raw.githubusercontent.com/Satanpapa/Amnezia-Panel_Redux/main/install.sh)"
fi

mkdir -p "${INSTALL_DIR}/data"
chmod 700 "${INSTALL_DIR}/data"

# Enable IPv4 packet forwarding persistently so AmneziaWG / WireGuard / OpenVPN NAT routes traffic cleanly
if [[ -w /proc/sys/net/ipv4/ip_forward ]]; then
  sysctl -w net.ipv4.ip_forward=1 >/dev/null 2>&1 || echo 1 > /proc/sys/net/ipv4/ip_forward || true
  if [[ -d /etc/sysctl.d ]]; then
    printf 'net.ipv4.ip_forward=1\n' > /etc/sysctl.d/99-amnezia-panel.conf
  fi
fi

# 3. Generate or update .env safely
if [[ ! -f "${INSTALL_DIR}/.env" || "${CUSTOMIZED}" == "1" ]]; then
  SESSION_SECRET="${EXISTING_SECRET:-$(openssl rand -hex 32)}"
  MASTER_KEY="${EXISTING_MASTER_KEY:-$(openssl rand -hex 32)}"
  {
    printf 'PORT=%s\n' "${PANEL_PORT}"
    printf 'PANEL_ADMIN_USER=%s\n' "${PANEL_ADMIN_USER}"
    printf 'PANEL_ADMIN_PASSWORD=%s\n' "${PANEL_ADMIN_PASSWORD}"
    printf 'PANEL_SESSION_SECRET=%s\n' "${SESSION_SECRET}"
    printf 'WIREGUARD_MASTER_KEY=%s\n' "${MASTER_KEY}"
    printf 'PANEL_BASE_PATH=%s\n' "${PANEL_BASE_PATH}"
    printf 'PANEL_PUBLIC_HOST=%s\n' "${PUBLIC_IP}"
    printf 'PANEL_DATA_DIR=/app/data\n'
  } > "${INSTALL_DIR}/.env"
  chmod 600 "${INSTALL_DIR}/.env"
  log_ok "Saved ${INSTALL_DIR}/.env (port ${PANEL_PORT}, path ${PANEL_BASE_PATH})"
else
  if ! grep -q -E '^WIREGUARD_MASTER_KEY=[0-9a-fA-F]{64}$' "${INSTALL_DIR}/.env"; then
    printf 'WIREGUARD_MASTER_KEY=%s\n' "$(openssl rand -hex 32)" >> "${INSTALL_DIR}/.env"
  fi
  log_info "Keeping existing ${INSTALL_DIR}/.env configuration."
  chmod 600 "${INSTALL_DIR}/.env"
fi

# 4. Install CLI tool (amnezia-panel)
install -m 755 "${INSTALL_DIR}/scripts/amnezia-panel.sh" /usr/local/bin/amnezia-panel
log_ok "Installed CLI command: amnezia-panel"

# 5. Build local VPN runtime image (amneziawg-go + awg + wireguard) & launch panel container
if [[ -f "${INSTALL_DIR}/vpn-node/Dockerfile" ]]; then
  log_info "Building AmneziaWG / WireGuard runtime image (amnezia-vpn-node)..."
  docker build -t amnezia-vpn-node:latest "${INSTALL_DIR}/vpn-node" || log_warn "Could not pre-build amnezia-vpn-node; panel will retry on boot."
fi

log_info "Building Amnezia Panel (Rust agent + WASM + Node.js) and starting service..."
run_panel_stack

# 6. Configure firewall if UFW is active
if command -v ufw &>/dev/null && ufw status | grep -q "Status: active"; then
  ufw allow "${PANEL_PORT}/tcp" >/dev/null || true
  ufw allow 41820/udp >/dev/null || true
  ufw allow 51820/udp >/dev/null || true
  ufw allow 1194/tcp >/dev/null || true
  ufw allow 443/tcp >/dev/null || true
  log_ok "Opened UFW ports (${PANEL_PORT}/tcp, 41820/udp, 51820/udp, 1194/tcp, 443/tcp)."
fi

# 7. Wait for health check
log_info "Waiting for panel health check on port ${PANEL_PORT}..."
HEALTH_OK=0
for _ in $(seq 1 25); do
  if curl -fsS --max-time 2 "http://127.0.0.1:${PANEL_PORT}/api/health" >/dev/null 2>&1; then
    HEALTH_OK=1
    break
  fi
  sleep 2
done

echo ""
if [[ "${HEALTH_OK}" == "1" ]]; then
  log_ok "Amnezia Panel is live and healthy!"
else
  log_warn "Container started; still finishing warm-up. Check logs with: amnezia-panel logs"
fi

CLEAN_PATH="/${PANEL_BASE_PATH#/}"
[[ "${CLEAN_PATH}" == "/" ]] || CLEAN_PATH="${CLEAN_PATH%/}/"

echo -e "${GREEN}"
echo "╔══════════════════════════════════════════════════════════╗"
echo "║           Amnezia Panel Installed Successfully!          ║"
echo "╚══════════════════════════════════════════════════════════╝"
echo -e "${NC}"
echo -e "  Web UI   : ${CYAN}http://${PUBLIC_IP}:${PANEL_PORT}${CLEAN_PATH}${NC}"
if [[ -z "${PANEL_ADMIN_PASSWORD}" ]]; then
  echo -e "  Setup    : Open the URL above to claim your admin password on first launch."
else
  echo -e "  Username : ${YELLOW}${PANEL_ADMIN_USER}${NC}"
fi
echo -e "  CLI Menu : Run ${YELLOW}amnezia-panel${NC} anytime (status, restart, logs, update, port)."
echo ""
