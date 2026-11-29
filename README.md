# Amnezia Panel Redux

Self-hosted control plane for **Amnezia VPN**, with live Docker management for **AmneziaWG 1.5 / 2.0 / 3.x** and **WireGuard**. The UI also contains OpenVPN / OpenVPN-over-Cloak preview and profile-building work, but live OpenVPN/Cloak server provisioning is not implemented yet.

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

- **Live AmneziaWG & WireGuard Docker Runtime (`vpn-node`)**: Built-in userspace `amneziawg-go` + `awg` runtime (`amnezia-vpn-node`) with live handshake sync, `ip_forward` host preflight checks, live container log tailing, and `syncconf` peer hot-reloading.
- **AmneziaWG 1.5 / 2.0 / 3.x Obfuscation Studio**: Tune `Jc`, `Jmin`, `Jmax`, `S1–S4`, non-overlapping `H1–H4` magic headers, `I1–I5` CPS signatures, and AWG 3.1 padding/trailer protections (`ContentPaddingAddition`, `RandomTrailers`, `DisableCookies`, `HeaderProtectionKey`) with live wire visualization and `.conf` preview.
- **Encrypted Database Secrets (`ENC1` / `HPK1`) & Portable Backups (`AMB1`)**: Secret fields persisted in the panel database are encrypted with AES-256-GCM; export and restore portable passphrase-encrypted `.amzbak` archives across VPS nodes from Settings or via `amnezia-panel backup`.
- **Batch Peer Provisioning, Quotas & Live Expiry**: Provision `1–20` peers at once with sequential subnet allocation, enforce per-peer expiry deadlines & monthly GB traffic quotas (evaluated in Rust/WASM), copy all subscription URLs in one click, and manage inline peer edits without regenerating keys.
- **Rust Sidecar Agent & WebAssembly Offload**:
  - `agent-rust`: Native Rust sidecar for host CPU/RAM telemetry, live TCP probes, and DPI Watchdog auto-healing.
  - `src/wasm/lib.rs`: Off-main-thread Web Worker + WASM engine for high-speed traffic log aggregation, CIDR/AWG sanitization, and monthly quota evaluation.
- **D3.js Real-Time Visualizations**:
  - Live Traffic Flow & Peer Latency Mesh Topology (`Gateway -> Container -> Peer`).
  - Network Geo-Distribution World Map plotting incoming request metadata origins with great-circle arcs.
- **Dynamic Subscription Auto-Update (`/sub/:token`)**: Clients pull updated AWG/WireGuard configurations and native `vpn://` (`qCompress`) URIs automatically whenever server parameters rotate. OpenVPN/Cloak profile work remains preview-only until live PKI and runtime management are added.
- **Container Auto-Updater & Bilingual UI**: Track upstream `amneziavpn/*` image digests, switch seamlessly between Russian and English, and share profiles via SVG QR codes.

## Live Runtime Support

- **Available on a VPS:** AmneziaWG and WireGuard. These protocols are actually created, started, inspected, and hot-synced through Docker.
- **Preview-only:** OpenVPN and OpenVPN over Cloak. Their UI/profile code is present, but server-side PKI, certificate issuance/revocation, Cloak service lifecycle, and Docker orchestration still need implementation.
- The API returns HTTP 501 for OpenVPN/Cloak live creation and peer provisioning instead of saving a container that appears to be running when no VPN service was started.

## Security & Recovery Notes

- The panel encrypts WireGuard/AmneziaWG private keys, preshared keys, Cloak private keys, and AWG 3.x Header Protection Keys before writing the database to disk.
- Keep **both** the `.env` file (including `WIREGUARD_MASTER_KEY` and `PANEL_SESSION_SECRET`) and the complete `data/` directory in a protected backup. The data directory also contains the fallback `.master.key` when an environment key is not configured.
- Losing the configured master key makes previously encrypted private keys unrecoverable. Restoring a database without its matching key must stop startup and preserve the original database; do not delete or regenerate the key to "fix" a decryption error.
- Protect backups as credentials: they contain VPN configuration and account data. Store them offline or in an encrypted backup destination.
- **Runtime-config limitation:** the live WG/AWG daemon also needs a plaintext `data/vpn-configs/<id>/wg0.conf` containing the server private key and peer preshared keys. The panel enforces `0600` on this file and `0700` on its directory, but this runtime file is not covered by database AES-GCM encryption. Use full-disk encryption and restrict host-root access; moving these generated files to volatile host storage is tracked in issue #2.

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
| `vpn-node/` | Multi-stage `amneziawg-go` + `awg` + `wireguard-tools` live VPN runtime image |
| `src/` | React 19 + Tailwind CSS + D3.js frontend and Web Worker WASM bridge |
| `src/wasm/` | Rust WebAssembly source (`evaluate_traffic_quotas`, log aggregator, AWG sanitizer) |
| `agent-rust/` | Native Rust host diagnostics & TCP latency probe sidecar |
| `install.sh` | Single-command VPS installer (Docker + Compose + Rust/WASM/vpn-node build + `ip_forward` + UFW + CLI) |
| `scripts/amnezia-panel.sh` | Interactive `amnezia-panel` CLI (`status`, `restart`, `logs`, `update`, `peers`, `backup`) |
| `tests/` | Automated unit tests for CIDR overlap/adjacency, `ENC1`/`HPK1`/`AMB1` crypto, and AWG 3.1 validation |
| `Dockerfile` & `docker-compose.yml` | Multi-stage Rust + Node.js 22 container setup |
