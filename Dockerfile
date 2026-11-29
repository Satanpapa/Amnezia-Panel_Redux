# Stage 1: Build lightweight Rust sidecar agent (amnezia-agent) + WebAssembly module (amnezia_wasm.wasm)
FROM rust:1.83-alpine AS rust-builder
WORKDIR /build
RUN rustup target add wasm32-unknown-unknown
COPY agent-rust ./agent-rust
COPY src/wasm ./src/wasm
COPY src-rust ./src-rust
RUN cd agent-rust && cargo build --release
RUN cd src/wasm && cargo build --target wasm32-unknown-unknown --release

# Stage 2: Production Node.js + Docker CLI + Rust Agent + WASM image
FROM node:22-alpine

WORKDIR /app

# Install Docker CLI & OpenSSL so the panel can orchestrate sibling Amnezia containers on the host VPS
RUN apk add --no-cache docker-cli openssl bash

COPY --from=rust-builder /build/agent-rust/target/release/amnezia-agent /usr/local/bin/amnezia-agent
RUN chmod +x /usr/local/bin/amnezia-agent

COPY package.json package-lock.json* ./
RUN npm install --legacy-peer-deps

COPY tsconfig.json vite.config.ts index.html server.ts metadata.json .env.example .dockerignore Dockerfile docker-compose.yml install.sh README.md ./
COPY src ./src
COPY src-rust ./src-rust
COPY agent-rust ./agent-rust
COPY scripts ./scripts
COPY vpn-node ./vpn-node
RUN rm -rf src/wasm/target agent-rust/target src-rust/target && mkdir -p public/wasm
COPY --from=rust-builder /build/src/wasm/target/wasm32-unknown-unknown/release/amnezia_wasm.wasm public/wasm/amnezia_wasm.wasm
RUN npm run build

ENV NODE_ENV=production
EXPOSE 3000

CMD ["node", "--experimental-strip-types", "server.ts"]
