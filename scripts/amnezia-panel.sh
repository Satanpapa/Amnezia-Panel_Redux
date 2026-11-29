#!/usr/bin/env bash
set -euo pipefail

INSTALL_DIR="/opt/amnezia-panel"
COMPOSE_FILE="${INSTALL_DIR}/docker-compose.yml"
ENV_FILE="${INSTALL_DIR}/.env"

CYAN='\033[0;36m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
NC='\033[0m'

compose_cmd() {
  if docker compose version &>/dev/null; then
    docker compose -f "${COMPOSE_FILE}" --env-file "${ENV_FILE}" "$@"
  elif command -v docker-compose &>/dev/null; then
    docker-compose -f "${COMPOSE_FILE}" --env-file "${ENV_FILE}" "$@"
  else
    case "${1:-}" in
      ps) docker ps --filter "name=amnezia-panel" ;;
      restart) docker restart amnezia-panel ;;
      down) docker rm -f amnezia-panel || true ;;
      logs) shift; docker logs "$@" amnezia-panel ;;
      up)
        docker build -t amnezia-panel "${INSTALL_DIR}"
        docker rm -f amnezia-panel >/dev/null 2>&1 || true
        docker run -d --name amnezia-panel --restart unless-stopped --network host \
          --env-file "${ENV_FILE}" -v "${INSTALL_DIR}/data:/app/data" \
          -v /var/run/docker.sock:/var/run/docker.sock amnezia-panel
        ;;
      *) docker ps --filter "name=amnezia-panel" ;;
    esac
  fi
}

get_env_var() {
  local key="$1"
  local default_val="${2:-}"
  if [[ -f "${ENV_FILE}" ]]; then
    local val
    val=$(grep -E "^${key}=" "${ENV_FILE}" | head -n 1 | cut -d'=' -f2- || true)
    if [[ -n "${val}" ]]; then
      printf '%s' "${val}"
      return
    fi
  fi
  printf '%s' "${default_val}"
}

set_env_var() {
  local key="$1"
  local val="$2"
  local tmp_file
  tmp_file=$(mktemp)
  if [[ -f "${ENV_FILE}" ]]; then
    grep -v -E "^${key}=" "${ENV_FILE}" > "${tmp_file}" || true
  fi
  printf '%s=%s\n' "${key}" "${val}" >> "${tmp_file}"
  mv "${tmp_file}" "${ENV_FILE}"
  chmod 600 "${ENV_FILE}"
}

update_panel_source() {
  if [[ -d "${INSTALL_DIR}/.git" ]]; then
    git -C "${INSTALL_DIR}" pull --rebase
    git -C "${INSTALL_DIR}" clean -fd -e /data -e /.env -e /.bundle_url
  elif [[ -f "${INSTALL_DIR}/.bundle_url" ]]; then
    local bundle_url
    bundle_url=$(cat "${INSTALL_DIR}/.bundle_url")
    if [[ -n "${bundle_url}" ]]; then
      local tmp_tar
      tmp_tar=$(mktemp)
      curl -fsSL "${bundle_url}" -o "${tmp_tar}"
      tar -xzf "${tmp_tar}" -C "${INSTALL_DIR}"
      rm -f "${tmp_tar}"
      install -m 755 "${INSTALL_DIR}/scripts/amnezia-panel.sh" /usr/local/bin/amnezia-panel
    fi
  fi
  if [[ -f "${INSTALL_DIR}/vpn-node/Dockerfile" ]]; then
    docker build -t amnezia-vpn-node:latest "${INSTALL_DIR}/vpn-node" || true
  fi
  compose_cmd up -d --build --remove-orphans
}

show_live_peers() {
  local found=0
  for cname in $(docker ps --filter "name=amnezia-" --format "{{.Names}}" | grep -v '^amnezia-panel$' || true); do
    found=1
    echo -e "${CYAN}=== ${cname} ===${NC}"
    if docker exec "${cname}" sh -c 'command -v awg >/dev/null 2>&1 && awg show wg0 || (command -v wg >/dev/null 2>&1 && wg show wg0)' 2>/dev/null; then
      true
    else
      echo "  (WireGuard/AWG interface wg0 inactive or OpenVPN container)"
    fi
    echo ""
  done
  if [[ "${found}" == "0" ]]; then
    echo -e "${YELLOW}No running amnezia-* VPN runtime containers found.${NC}"
  fi
}

backup_panel_data() {
  local backup_dir="/root/amnezia-panel-backups"
  local ts
  ts=$(date +%Y%m%d-%H%M%S)
  local archive="${backup_dir}/amnezia-panel-${ts}.tar.gz"
  mkdir -p "${backup_dir}"
  chmod 700 "${backup_dir}"
  local targets=()
  [[ -d "${INSTALL_DIR}/data" ]] && targets+=("data")
  [[ -f "${ENV_FILE}" ]] && targets+=(".env")
  if [[ ${#targets[@]} -eq 0 ]]; then
    echo -e "${RED}Nothing to back up in ${INSTALL_DIR}.${NC}"
    return 1
  fi
  tar -czf "${archive}" -C "${INSTALL_DIR}" "${targets[@]}"
  chmod 600 "${archive}"
  echo -e "${GREEN}Backup created:${NC} ${archive}"
  echo -e "${YELLOW}Note:${NC} Use the Web UI (Settings -> Encrypted Backup) for portable passphrase-protected .amzbak migration."
}

show_menu() {
  clear || true
  local port host base_path
  port=$(get_env_var "PORT" "3000")
  host=$(get_env_var "PANEL_PUBLIC_HOST" "127.0.0.1")
  base_path=$(get_env_var "PANEL_BASE_PATH" "/")

  echo -e "${CYAN}"
  echo "┌────────────────────────────────────────────────────────┐"
  echo "│              Amnezia Panel Management CLI              │"
  echo "├────────────────────────────────────────────────────────┤"
  echo "│  1. Show Panel URL, Status & Amnezia Containers        │"
  echo "│  2. Start / Restart Panel                              │"
  echo "│  3. Stop Panel                                         │"
  echo "│  4. View Live Panel Logs                               │"
  echo "│  5. Update Panel & Pull Latest Amnezia Images          │"
  echo "│  6. Set / Reset Admin Password                         │"
  echo "│  7. Change Panel Port                                  │"
  echo "│  8. Change Panel Base Path (3x-ui Secret Path)         │"
  echo "│  9. Show Live VPN Peers (awg / wg show)                │"
  echo "│ 10. Create Local Data + .env Backup Tarball            │"
  echo "│ 11. Uninstall Amnezia Panel                            │"
  echo "│  0. Exit                                               │"
  echo "└────────────────────────────────────────────────────────┘"
  echo -e "${NC}"
  echo -e "  URL: ${CYAN}http://${host}:${port}${base_path}${NC}"
  echo ""
  read -rp "Select option [0-11]: " choice

  case "${choice}" in
    1)
      compose_cmd ps
      echo ""
      docker ps --filter "name=amnezia-" --format "table {{.Names}}\t{{.Image}}\t{{.Status}}\t{{.Ports}}"
      ;;
    2)
      compose_cmd up -d --remove-orphans
      echo -e "${GREEN}Panel restarted.${NC}"
      ;;
    3)
      compose_cmd down
      echo -e "${YELLOW}Panel stopped.${NC}"
      ;;
    4)
      compose_cmd logs -f --tail=100
      ;;
    5)
      update_panel_source
      echo -e "${GREEN}Panel and Amnezia base images updated.${NC}"
      ;;
    6)
      read -rp "Enter new admin password (min 6 chars): " -s new_pass
      echo ""
      if [[ ${#new_pass} -ge 6 ]]; then
        set_env_var "PANEL_ADMIN_PASSWORD" "${new_pass}"
        compose_cmd up -d --force-recreate
        echo -e "${GREEN}Admin password updated.${NC}"
      else
        echo -e "${RED}Password must be at least 6 characters.${NC}"
      fi
      ;;
    7)
      read -rp "Enter new panel port [1-65535]: " new_port
      if [[ "${new_port}" =~ ^[0-9]+$ ]] && (( new_port >= 1 && new_port <= 65535 )); then
        set_env_var "PORT" "${new_port}"
        if command -v ufw &>/dev/null && ufw status | grep -q "Status: active"; then
          ufw allow "${new_port}/tcp" >/dev/null || true
        fi
        compose_cmd up -d --force-recreate
        echo -e "${GREEN}Panel port changed to ${new_port}.${NC}"
      else
        echo -e "${RED}Invalid port.${NC}"
      fi
      ;;
    8)
      read -rp "Enter new base path (e.g. /secret-panel): " new_path
      if [[ -n "${new_path}" ]]; then
        [[ "${new_path}" != /* ]] && new_path="/${new_path}"
        set_env_var "PANEL_BASE_PATH" "${new_path}"
        compose_cmd up -d --force-recreate
        echo -e "${GREEN}Panel base path updated to ${new_path}.${NC}"
      else
        echo -e "${RED}Base path cannot be empty.${NC}"
      fi
      ;;
    9)
      show_live_peers
      ;;
    10)
      backup_panel_data
      ;;
    11)
      read -rp "Remove Amnezia Panel and all local data? (y/N): " confirm
      if [[ "${confirm}" =~ ^[Yy]$ ]]; then
        compose_cmd down -v
        rm -rf "${INSTALL_DIR}" /usr/local/bin/amnezia-panel
        echo -e "${YELLOW}Uninstalled.${NC}"
        exit 0
      fi
      ;;
    0)
      exit 0
      ;;
    *)
      echo -e "${RED}Invalid selection.${NC}"
      ;;
  esac
}

if [[ $# -gt 0 ]]; then
  case "$1" in
    status) compose_cmd ps ;;
    restart) compose_cmd restart ;;
    logs) compose_cmd logs -f --tail=100 ;;
    update) update_panel_source ;;
    peers) show_live_peers ;;
    backup) backup_panel_data ;;
    *) echo "Usage: amnezia-panel [status|restart|logs|update|peers|backup]" ;;
  esac
else
  while true; do
    show_menu
    read -rp "Press Enter to continue..." _
  done
fi
