# Build context is the repo root (set by CDK DockerImageAsset directory override)
# so both server/ and web/ are available.
FROM node:20-alpine

WORKDIR /app

# Dependencies first for layer caching
COPY server/package*.json ./
RUN npm ci --omit=dev --registry https://registry.npmjs.org

# Server source
COPY server/server.js ./

# Frontend (served as static files from Express)
COPY web ./web

EXPOSE 3000
ENV NODE_ENV=production
ENV PORT=3000

USER node

CMD ["node", "server.js"]
