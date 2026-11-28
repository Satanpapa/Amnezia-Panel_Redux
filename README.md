# Amnezia Panel Redux

Self-hosted control plane for **Amnezia VPN** (**AmneziaWG 1.5 / 2.0 / 3.x**, **WireGuard**, and **OpenVPN / OpenVPN over Cloak**), inspired by the one-command convenience of `3x-ui` and built specifically for the `amneziavpn/*` container ecosystem with **Rust**, **WebAssembly**, and **D3.js** live telemetry.

## One-Command VPS Install (3x-ui style)

From a running panel instance (zero GitHub setup required):

```bash
bash <(curl -Ls https://<YOUR_PANEL_URL>/install.sh)
```

From your GitHub repository:

```bash
AMNEZIA_PANEL_REPO="https://github.com/<YOUR_USER>/<YOUR_REPO>.git" bash <(curl -Ls https://raw.githubusercontent.com/<YOUR_USER>/<YOUR_REPO>/main/install.sh)
```

Manage the installed server anytime via the interactive CLI menu:

```bash
amnezia-panel
```

## Key Features

- **AmneziaWG 1.5 / 2.0 / 3.x Obfuscation Studio**: Tune `Jc`, `Jmin`, `Jmax`, `S1–S4`, non-overlapping `H1–H4` magic headers, `I1–I5` CPS signatures, and AWG 3.1 padding/trailer protections (`ContentPaddingAddition`, `RandomTrailers`, `DisableCookies`) with live wire visualization and `.conf` preview.
- **Rust Sidecar Agent & WebAssembly Offload**:
  - `agent-rust`: Native Rust sidecar for host CPU/RAM telemetry, live TCP probes, and DPI Watchdog auto-healing.
  - `src/wasm/lib.rs`: Off-main-thread Web Worker + WASM engine for high-speed traffic log aggregation, CIDR/AWG sanitization, and monthly quota evaluation.
- **D3.js Real-Time Visualizations**:
  - Live Traffic Flow & Peer Latency Mesh Topology (`Gateway -> Container -> Peer`).
  - Network Geo-Distribution World Map plotting incoming request metadata origins with great-circle arcs.
- **Traffic Quota Manager**: Automated monthly usage evaluation in Rust/WASM with automatic peer disabling on breach, cycle reset scheduling, in-app alert feed, and SSRF-hardened webhook notifications.
- **Dynamic Subscription Auto-Update (`/sub/:token`)**: Clients pull updated AWG/WireGuard/OpenVPN configurations and native `vpn://` (`qCompress`) URIs automatically whenever server parameters rotate.
- **Container Auto-Updater & Bilingual UI**: Track upstream `amneziavpn/*` image digests, switch seamlessly between Russian and English, and share profiles via SVG QR codes.

## Repository Structure

| Path | Purpose |
| :--- | :--- |
| `server.ts` | Express API, Bearer auth, `/sub/:token`, Docker orchestration & installer bundle endpoints |
| `src/` | React 19 + Tailwind CSS + D3.js frontend and Web Worker WASM bridge |
| `src/wasm/` | Rust WebAssembly source (`evaluate_traffic_quotas`, log aggregator, AWG sanitizer) |
| `agent-rust/` | Native Rust host diagnostics & TCP latency probe sidecar |
| `install.sh` | Single-command VPS installer (Docker + Compose + Rust/WASM build + UFW + CLI) |
| `scripts/amnezia-panel.sh` | Interactive `amnezia-panel` VPS management menu |
| `Dockerfile` & `docker-compose.yml` | Multi-stage Rust + Node.js 22 container setup |
