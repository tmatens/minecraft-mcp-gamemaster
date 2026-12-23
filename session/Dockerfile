# The Claude Code session that plays the character, in a container that holds nothing else.
# Build from the root of the repo; see docs/session-container.md.
FROM node:26.15.1-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev --ignore-scripts

FROM node:26.15.1-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214
# tmux keeps the session open to look at and type in; tini reaps what it leaves behind.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates tini tmux \
    && rm -rf /var/lib/apt/lists/*
# renovate: datasource=npm depName=@anthropic-ai/claude-code
ARG CLAUDE_CODE_VERSION=2.1.357
RUN npm install -g "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}" && npm cache clean --force
# Ranks above anything the session could write for itself.
COPY session/managed-settings.json /etc/claude-code/managed-settings.json
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --chmod=0755 examples/play.sh ./examples/play.sh
COPY session/status.mjs ./session/status.mjs
COPY examples/persona.md /persona/persona.md
COPY --chmod=0755 session/start.sh /usr/local/bin/start-session
# The Claude login and settings. A named volume mounted here starts with this owner.
RUN mkdir /claude && chown node:node /claude
USER node
ENV CLAUDE_CONFIG_DIR=/claude \
    DISABLE_AUTOUPDATER=1 \
    TERM=xterm-256color \
    LANG=C.UTF-8
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD ["sh", "-c", "cat /proc/[0-9]*/comm | grep -qx claude"]
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/start-session"]
