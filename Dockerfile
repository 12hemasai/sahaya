# SAHAYA web app (server.js). No npm dependencies: Node's built-in SQLite and fetch are used.
FROM node:24-slim

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=4173 \
    SAHAYA_DB_PATH=/app/data/sahaya.sqlite \
    TTS_CACHE_DIR=/app/data/tts-cache

WORKDIR /app
COPY package.json ./
COPY server.js database.js integrations.js tts.js app.js reminder-intents.js sw.js ./
COPY index.html style.css manifest.webmanifest icon.svg tts-phrases.json ./
COPY public ./public
COPY scripts ./scripts

RUN mkdir -p /app/data && chown -R node:node /app/data
USER node
VOLUME ["/app/data"]
EXPOSE 4173

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 4173) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "server.js"]
