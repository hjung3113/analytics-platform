# Production web edge image (#1266 b1d): nginx serving the PREBUILT real web bundle and proxying /api and /auth to the
# backend. It packages apps/platform-web/dist; it does not build the web (the workspace closure is most of the repo).
# Build only through ops/platform-api/scripts/release/build-web-image.sh, which runs `build:real-prod` first. The build
# context is the repo root; apps/platform-web/Dockerfile.dockerignore limits it to dist and the edge config.

# Brotli copies of the hashed assets (#4550), on the Node image apps/platform-api/Dockerfile pins. Their bytes do not depend
# on the CPU, so the stage runs natively even when the image is built for another platform.
FROM --platform=$BUILDPLATFORM node:26.7.0-bookworm-slim AS brotli
COPY ops/platform-api/edge/precompress-brotli.mjs /precompress-brotli.mjs
COPY apps/platform-web/dist /dist
RUN node /precompress-brotli.mjs /dist /brotli

FROM nginx:1.27.5-alpine

COPY apps/platform-web/dist /usr/share/nginx/html
# Outside the web root: only the edge's internal location reads it.
COPY --from=brotli /brotli /usr/share/nginx/brotli
# The nginx image renders /etc/nginx/templates/*.template into conf.d at start. Only PUBLIC_ATTACHMENT_ORIGIN is
# substituted (the filter), so nginx variables such as $uri stay. The value is a CSP source list item, default 'self'.
ENV NGINX_ENVSUBST_FILTER='^PUBLIC_ATTACHMENT_ORIGIN$'
ENV PUBLIC_ATTACHMENT_ORIGIN="'self'"
COPY ops/platform-api/edge/nginx.conf /etc/nginx/templates/default.conf.template

# Require a nonempty SPA entry and the declaration snapshot emitted only by non-mock builds.
RUN test -s /usr/share/nginx/html/index.html && test -s /usr/share/nginx/html/menu-declarations.snapshot.json

EXPOSE 80
