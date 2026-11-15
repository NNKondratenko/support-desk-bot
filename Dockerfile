FROM node:22-alpine

ENV NODE_ENV=production \
    DB_PATH=/app/data/desk.db

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY src ./src
COPY config ./config
RUN mkdir -p /app/data && chown -R node:node /app/data

USER node
# Node 22.18+ runs .ts files directly (type stripping); node:sqlite is built in.
CMD ["node", "--disable-warning=ExperimentalWarning", "src/main.ts"]
