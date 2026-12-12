FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev
FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends util-linux && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY server ./server
COPY package.json ./
ENV STATE_DIR=/var/lib/wiiuu-cloud
EXPOSE 8080
COPY --chmod=755 scripts/api-entrypoint.sh /usr/local/bin/wiiuu-entrypoint
ENTRYPOINT ["/usr/local/bin/wiiuu-entrypoint"]
CMD ["node", "server/index.js"]
