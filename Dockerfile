# SAHAYA web app (server.js). No npm dependencies: Node's built-in SQLite and fetch are used.
# Starts with no .env file and no API keys: docker compose up, then open http://localhost:4173
FROM node:24-slim

ENV HOST=0.0.0.0 \
    PORT=4173 \
    SAHAYA_DB_PATH=/app/data/sahaya.sqlite \
    TTS_CACHE_DIR=/app/data/tts-cache

WORKDIR /app
# .dockerignore keeps secrets (.env), local data, tests and the voice service out of the image.
COPY . .

RUN mkdir -p /app/data /ollama && chown -R node:node /app/data /ollama
USER node
VOLUME ["/app/data"]
EXPOSE 4173

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 4173) + '/').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "server.js"]
