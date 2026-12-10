# Nexus web portal as a container (Railway, Render, any Docker host). Build context: this folder.
# NEXUS_API (the API's address, e.g. https://nexus-api.up.railway.app) and NEXT_PUBLIC_NEXUS_WS (its
# WebSocket, wss://.../ws) are read at BUILD time: Next.js bakes the /api forwarding and the WebSocket
# address into the build. Railway passes a service's variables to the build as these ARGs; elsewhere:
#   docker build --build-arg NEXUS_API=https://... --build-arg NEXT_PUBLIC_NEXUS_WS=wss://.../ws -t nexus-web web
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
ARG NEXUS_API=http://127.0.0.1:8000
ARG NEXT_PUBLIC_NEXUS_WS=
ENV NEXUS_API=$NEXUS_API \
    NEXT_PUBLIC_NEXUS_WS=$NEXT_PUBLIC_NEXUS_WS \
    NEXUS_STANDALONE=1 \
    NEXT_TELEMETRY_DISABLED=1
# NEXUS_STANDALONE=1 (next.config.ts): a self-contained server.js with only the packages it needs
RUN npm run build

FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=3000
COPY --from=build --chown=node:node /app/.next-standalone/standalone ./
COPY --from=build --chown=node:node /app/.next-standalone/static ./.next-standalone/static
USER node
EXPOSE 3000
# Railway sets PORT; server.js listens on it
CMD ["node", "server.js"]
