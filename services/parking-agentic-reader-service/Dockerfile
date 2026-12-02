# syntax=docker/dockerfile:1
FROM node:22-bookworm-slim AS builder

WORKDIR /app
COPY package.json package-lock.json* ./
RUN if [ -f package-lock.json ]; then npm ci; else npm install; fi
COPY tsconfig.json openapi.yaml ./
COPY src ./src
RUN npm run build

FROM node:22-bookworm-slim AS runner

# Install Chromium and minimal runtime fonts/libs for playwright-core
RUN apt-get update && apt-get install -y --no-install-recommends \
    chromium \
    ca-certificates \
    fonts-liberation \
    libnss3 \
    libatk-bridge2.0-0 \
    libdrm2 \
    libxkbcommon0 \
    libgbm1 \
    libasound2 \
  && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production \
    PORT=4001 \
    CHROME_PATH=/usr/bin/chromium \
    READER_MODE=mock

WORKDIR /app
COPY package.json package-lock.json* ./
RUN if [ -f package-lock.json ]; then npm ci --omit=dev; else npm install --omit=dev; fi
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/openapi.yaml ./openapi.yaml
RUN chown -R node:node /app

USER node
EXPOSE 8080
CMD ["node", "dist/index.js"]
