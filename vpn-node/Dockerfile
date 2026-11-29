# Stage 1: Build userspace AmneziaWG-Go (supports AWG 1.0, 1.5, 2.0, 3.x)
FROM golang:alpine AS awg-go-builder
ENV GOTOOLCHAIN=auto
RUN apk add --no-cache git
RUN git clone --depth 1 https://github.com/amnezia-vpn/amneziawg-go.git /src/amneziawg-go
WORKDIR /src/amneziawg-go
RUN go mod download && CGO_ENABLED=0 go build -v -o /usr/local/bin/amneziawg-go

# Stage 2: Build AmneziaWG CLI tools (awg, awg-quick)
FROM alpine:3.21 AS awg-tools-builder
RUN apk add --no-cache build-base linux-headers git
RUN git clone --depth 1 https://github.com/amnezia-vpn/amneziawg-tools.git /src/amneziawg-tools
WORKDIR /src/amneziawg-tools/src
RUN make

# Stage 3: Minimal VPN runtime image
FROM alpine:3.21
RUN apk add --no-cache \
    bash \
    iproute2 \
    iptables \
    ip6tables \
    wireguard-tools \
    openresolv \
    ca-certificates

COPY --from=awg-go-builder /usr/local/bin/amneziawg-go /usr/bin/amneziawg-go
COPY --from=awg-tools-builder /src/amneziawg-tools/src/wg /usr/bin/awg
COPY --from=awg-tools-builder /src/amneziawg-tools/src/wg-quick/linux.bash /usr/bin/awg-quick
RUN chmod +x /usr/bin/amneziawg-go /usr/bin/awg /usr/bin/awg-quick

COPY entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh

ENTRYPOINT ["/entrypoint.sh"]
