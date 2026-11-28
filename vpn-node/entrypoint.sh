#!/usr/bin/env bash
set -euo pipefail

CONF_FILE="${VPN_CONF:-/etc/amnezia/wg0.conf}"
VPN_MODE="${VPN_MODE:-awg}"
VPN_SUBNET="${VPN_SUBNET:-10.8.1.0/24}"
IFACE_NAME="wg0"

for _ in $(seq 1 20); do
  if [[ -f "${CONF_FILE}" ]]; then
    break
  fi
  sleep 0.5
done

if [[ ! -f "${CONF_FILE}" ]]; then
  echo "[ERROR] VPN config not found at ${CONF_FILE}" >&2
  exit 1
fi

sysctl -w net.ipv4.ip_forward=1 >/dev/null 2>&1 || true
sysctl -w net.ipv4.conf.all.src_valid_mark=1 >/dev/null 2>&1 || true

OUT_IF=$(ip -4 route show default | awk '{print $5; exit}' || true)
OUT_IF="${OUT_IF:-eth0}"

cleanup() {
  echo "[INFO] Shutting down ${IFACE_NAME}..."
  if [[ -n "${VPN_SUBNET}" ]]; then
    iptables -t nat -D POSTROUTING -s "${VPN_SUBNET}" -o "${OUT_IF}" -j MASQUERADE 2>/dev/null || true
  fi
  iptables -D FORWARD -i "${IFACE_NAME}" -j ACCEPT 2>/dev/null || true
  iptables -D FORWARD -o "${IFACE_NAME}" -j ACCEPT 2>/dev/null || true
  if [[ "${ACTIVE_TOOL:-awg-quick}" == "wg-quick" ]]; then
    wg-quick down "${CONF_FILE}" 2>/dev/null || true
  else
    awg-quick down "${CONF_FILE}" 2>/dev/null || true
  fi
  exit 0
}

trap cleanup SIGTERM SIGINT

if [[ "${VPN_MODE}" == "wg" ]]; then
  if wg-quick up "${CONF_FILE}"; then
    ACTIVE_TOOL="wg-quick"
  else
    echo "[WARN] Kernel WireGuard unavailable; falling back to userspace amneziawg-go."
    export WG_QUICK_USERSPACE_IMPLEMENTATION=amneziawg-go
    awg-quick up "${CONF_FILE}"
    ACTIVE_TOOL="awg-quick"
  fi
else
  export WG_QUICK_USERSPACE_IMPLEMENTATION=amneziawg-go
  awg-quick up "${CONF_FILE}"
  ACTIVE_TOOL="awg-quick"
fi

iptables -C FORWARD -i "${IFACE_NAME}" -j ACCEPT 2>/dev/null || iptables -A FORWARD -i "${IFACE_NAME}" -j ACCEPT
iptables -C FORWARD -o "${IFACE_NAME}" -j ACCEPT 2>/dev/null || iptables -A FORWARD -o "${IFACE_NAME}" -j ACCEPT
if [[ -n "${VPN_SUBNET}" ]]; then
  iptables -t nat -C POSTROUTING -s "${VPN_SUBNET}" -o "${OUT_IF}" -j MASQUERADE 2>/dev/null || \
    iptables -t nat -A POSTROUTING -s "${VPN_SUBNET}" -o "${OUT_IF}" -j MASQUERADE
fi

echo "[OK] VPN interface ${IFACE_NAME} active (mode=${VPN_MODE}, tool=${ACTIVE_TOOL}, out=${OUT_IF})"

while true; do
  sleep 3600 &
  wait $! || true
done
