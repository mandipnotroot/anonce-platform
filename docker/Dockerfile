# SPDX-License-Identifier: AGPL-3.0-only
FROM node:26.15.1-alpine3.25@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS browser
WORKDIR /src
COPY package*.json ./
# Lifecycle scripts stay off; only esbuild's binary install step is run explicitly.
RUN npm ci --ignore-scripts && npm rebuild esbuild
COPY web ./web
COPY scripts ./scripts
RUN npm run build

FROM golang:1.27.5-alpine3.25@sha256:8a75a689dd0c842764e6df05ff6d8a06fd2c2824f3668352f747bef28e6b39fa AS server
WORKDIR /src
COPY . .
RUN CGO_ENABLED=0 go build -mod=readonly -trimpath -buildvcs=false -ldflags="-s -w -buildid=" -o /out/anonce ./cmd/anonce

FROM caddy:2.11.9-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0 AS proxy
RUN chown -R 1000:1000 /data /config && setcap -r /usr/bin/caddy
USER 1000:1000

FROM alpine:3.25@sha256:deacde40308b959536d03736c06b3d40e090189155a25fe244ec5c606cf9dc2e
# Apply current Alpine security updates on the digest-pinned base; the Go binary is static.
RUN apk upgrade --no-cache && apk add --no-cache ca-certificates tzdata
WORKDIR /app
COPY --from=server /out/anonce /app/anonce
COPY --from=browser /src/web /app/web
ENV ANONCE_ADDR=:8080 ANONCE_WEB_DIR=/app/web
USER 65532:65532
EXPOSE 8080
ENTRYPOINT ["/app/anonce"]
