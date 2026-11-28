#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
OUT_DIR="${ROOT_DIR}/public/wasm"

mkdir -p "${OUT_DIR}"

if ! rustup target list --installed 2>/dev/null | grep -q "wasm32-unknown-unknown"; then
  rustup target add wasm32-unknown-unknown
fi

cargo build --manifest-path "${SCRIPT_DIR}/Cargo.toml" --target wasm32-unknown-unknown --release
cp "${SCRIPT_DIR}/target/wasm32-unknown-unknown/release/amnezia_wasm.wasm" "${OUT_DIR}/amnezia_wasm.wasm"

echo "Built WebAssembly module: ${OUT_DIR}/amnezia_wasm.wasm"
