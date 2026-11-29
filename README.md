# Amnezia Panel Redux

Self-hosted control plane for **Amnezia VPN** (**AmneziaWG 1.5 / 2.0 / 3.x**, **WireGuard**, and **OpenVPN / OpenVPN over Cloak**), inspired by the one-command convenience of `3x-ui` and built specifically for the `amneziavpn/*` container ecosystem with **Rust**, **WebAssembly**, and **D3.js** live telemetry.

## One-Command VPS Install (3x-ui style)

From GitHub (`Satanpapa/Amnezia-Panel_Redux`):

```bash
bash <(curl -Ls https://raw.githubusercontent.com/Satanpapa/Amnezia-Panel_Redux/main/install.sh)
```

Or directly from a running panel instance:

```bash
bash <(curl -Ls https://<YOUR_PANEL_URL>/install.sh)
```

Manage the installed server anytime via the interactive CLI menu:

```bash
amnezia-panel
```

## Key Features

- **Real `amneziawg-go` & WireGuard Docker Runtime (`vpn-node`)**: Built-in userspace `amneziawg-go` + `awg` container runtime (`amnezia-vpn-node`) with live handshake sync, `ip_forward` host preflight checks, live container log tailing, and zero-drop `syncconf` hot-reloading.
- **AmneziaWG 1.5 / 2.0 / 3.x Obfuscation Studio**: Tune `Jc`, `Jmin`, `Jmax`, `S1–S4`, non-overlapping `H1–H4` magic headers, `I1–I5` CPS signatures, and AWG 3.1 padding/trailer protections (`ContentPaddingAddition`, `RandomTrailers`, `DisableCookies`, `HeaderProtectionKey`) with live wire visualization and `.conf` preview.
- **At-Rest Key Encryption (`ENC1` / `HPK1`) & Portable Backups (`AMB1`)**: All server/client private keys and header-protection keys are encrypted at rest with AES-256-GCM; export and restore portable passphrase-encrypted `.amzbak` archives across VPS nodes from Settings or via `amnezia-panel backup`.
- **Batch Peer Provisioning, Quotas & Live Expiry**: Provision `1–20` peers at once with sequential subnet allocation, enforce per-peer expiry deadlines & monthly GB traffic quotas (evaluated in Rust/WASM), copy all subscription URLs in one click, and manage inline peer edits without regenerating keys.
- **Rust Sidecar Agent & WebAssembly Offload**:
  - `agent-rust`: Native Rust sidecar for host CPU/RAM telemetry, live TCP probes, and DPI Watchdog auto-healing.
  - `src/wasm/lib.rs`: Off-main-thread Web Worker + WASM engine for high-speed traffic log aggregation, CIDR/AWG sanitization, and monthly quota evaluation.
- **D3.js Real-Time Visualizations**:
  - Live Traffic Flow & Peer Latency Mesh Topology (`Gateway -> Container -> Peer`).
  - Network Geo-Distribution World Map plotting incoming request metadata origins with great-circle arcs.
- **Dynamic Subscription Auto-Update (`/sub/:token`)**: Clients pull updated AWG/WireGuard/OpenVPN configurations and native `vpn://` (`qCompress`) URIs automatically whenever server parameters rotate.
- **Container Auto-Updater & Bilingual UI**: Track upstream `amneziavpn/*` image digests, switch seamlessly between Russian and English, and share profiles via SVG QR codes.

## Security & Recovery Notes

- The panel encrypts WireGuard/AmneziaWG private keys, preshared keys, Cloak private keys, and AWG 3.x Header Protection Keys before writing the database to disk.
- Keep **both** the `.env` file (including `WIREGUARD_MASTER_KEY` and `PANEL_SESSION_SECRET`) and the complete `data/` directory in a protected backup. The data directory also contains the fallback `.master.key` when an environment key is not configured.
- Losing the configured master key makes previously encrypted private keys unrecoverable. Restoring a database without its matching key must stop startup and preserve the original database; do not delete or regenerate the key to "fix" a decryption error.
- Protect backups as credentials: they contain VPN configuration and account data. Store them offline or in an encrypted backup destination.

## Development Checks

Run the same checks used by CI:

```bash
npm install --legacy-peer-deps
npm run lint
npm test
npm run build
cargo test --manifest-path agent-rust/Cargo.toml
cargo test --manifest-path src/wasm/Cargo.toml
cargo build --manifest-path src/wasm/Cargo.toml --release --target wasm32-unknown-unknown
bash -n install.sh scripts/amnezia-panel.sh vpn-node/entrypoint.sh
```

## Repository Structure

| Path | Purpose |
| :--- | :--- |
| `server.ts` | Express API, Bearer auth, `/sub/:token`, Docker orchestration, encrypted backups & installer bundle endpoints |
| `vpn-node/` | Multi-stage `amneziawg-go` + `awg` + `wireguard-tools` + OpenVPN runtime container image |
| `src/` | React 19 + Tailwind CSS + D3.js frontend and Web Worker WASM bridge |
| `src/wasm/` | Rust WebAssembly source (`evaluate_traffic_quotas`, log aggregator, AWG sanitizer) |
| `agent-rust/` | Native Rust host diagnostics & TCP latency probe sidecar |
| `install.sh` | Single-command VPS installer (Docker + Compose + Rust/WASM/vpn-node build + `ip_forward` + UFW + CLI) |
| `scripts/amnezia-panel.sh` | Interactive `amnezia-panel` CLI (`status`, `restart`, `logs`, `update`, `peers`, `backup`) |
| `tests/` | Automated unit tests for CIDR overlap/adjacency, `ENC1`/`HPK1`/`AMB1` crypto, and AWG 3.1 validation |
| `Dockerfile` & `docker-compose.yml` | Multi-stage Rust + Node.js 22 container setup |
