FROM node:22-alpine
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=8080

COPY package*.json ./
RUN npm ci --omit=dev || npm install --omit=dev

COPY src/ ./src/

EXPOSE 8080

CMD ["node", "src/index.js"]
