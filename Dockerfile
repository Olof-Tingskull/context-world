# One image for the server, worker, runner and web app (see compose.prod.yaml).
FROM node:26-trixie AS build
WORKDIR /app
RUN npm install -g pnpm@12.16.1
COPY pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm fetch
COPY . .
RUN pnpm install --frozen-lockfile --offline
# next build bakes the CSP and proxy targets into the web app.
ARG PUBLIC_URL PAGES_DOMAIN APPS_DOMAIN ORIGIN_SCHEME=https
RUN NEXT_TELEMETRY_DISABLED=1 PUBLIC_URL=$PUBLIC_URL PAGES_DOMAIN=$PAGES_DOMAIN APPS_DOMAIN=$APPS_DOMAIN ORIGIN_SCHEME=$ORIGIN_SCHEME pnpm --filter @cw/web build \
  && mkdir -p .data && chown node:node .data

FROM node:26-trixie-slim
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
# The AI chat runs this CLI. It is signed in once on the server (see README); the sign-in is kept in the "home" volume.
RUN npm install -g @anthropic-ai/claude-code@2.1.352 && npm cache clean --force && claude --version
COPY --from=build /app ./
USER node
