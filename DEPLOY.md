# Deploying SAHAYA

## One command

```sh
docker compose up
```

Open <http://localhost:4173>, or `http://<this computer's IP>:4173` from another device on the same network. No `.env` file and no API keys are needed. The SQLite database lives in the `sahaya-data` Docker volume, so it survives restarts and rebuilds.

## Optional services (Compose profiles)

| Profile | Starts | Without it |
|---|---|---|
| *(none)* | The SAHAYA app | Everything core works: sign-in, reminders, alerts, SOS, and the recorded Lalitha clips |
| `voice` | `tts`: Indic Parler-TTS, the Lalitha voice (needs `HF_TOKEN`, see README) | Fixed phrases play from clips; other replies are shown as text |
| `ai` | `ollama` plus a one-time model download (`OLLAMA_MODEL`, default `qwen3:1.7b`) | Open questions get a polite message offering reminders and SOS |

```sh
docker compose --profile voice up
docker compose --profile ai up
docker compose --profile voice --profile ai up
```

Ollama is not published to the host. The voice service is published on 127.0.0.1:8001 only, so `npm start` on the same computer can use it. The first `voice` start downloads several GB of model files, and the first `ai` start downloads the chat model. The app stays usable while they download.

Without `SERPAPI_API_KEY`, the AI answers questions about current events alone, without inventing today's data, and adds a note.

## How VANI's voice is chosen

1. A pre-recorded clip in `public/audio/` (fixed phrases; record them with `npm run audio:generate` once a server voice works).
2. The `voice` profile (`LOCAL_TTS_URL`). It's skipped automatically when not running.
3. Sarvam, if `SARVAM_API_KEY` is set.
4. The browser's own voice, which is off by default. Set `SAHAYA_ALLOW_BROWSER_TTS=true` to turn it on.

Generated speech is cached by text and voice in the data volume, so a phrase is generated only once.

### CPU vs GPU for the voice model

Indic Parler-TTS is large (about 0.9 billion parameters).

- **On CPU** (the default), a short sentence can take several seconds and a long reply much longer. Fixed phrases are pre-recorded and everything generated is cached, so it's only slow the first time.
- **On an NVIDIA GPU** it's usually around a second per sentence: `docker compose -f docker-compose.yml -f docker-compose.gpu.yml --profile voice up --build`. This needs the NVIDIA Container Toolkit.
- **If the voice service is slow or down**, SAHAYA falls back to Sarvam (when configured) or shows the reply as text after `LOCAL_TTS_TIMEOUT_MS` (60 s by default).

## HTTPS: needed for phones and for the internet

- **Microphone:** browsers only allow it on `https://…` pages or on `http://localhost`. On `http://<IP>:4173`, sign-in, reminders and tapping work, but voice input is blocked by the phone's browser.
- **Cookies:** the session cookie is marked `Secure` automatically when a request arrives over HTTPS, so login works on plain `http://localhost` and on your IP.
- **Public hosting:** put an HTTPS reverse proxy in front of port 4173 (for example Caddy: `your.domain { reverse_proxy 127.0.0.1:4173 }`, which gets certificates automatically). Then set:
  - `TRUST_PROXY=true`, so rate limits and HTTPS detection use the proxy's `X-Forwarded-For` and `X-Forwarded-Proto` headers;
  - `PUBLIC_ORIGIN=https://your.domain`, so changes are only accepted from your site.
- **Don't expose plain port 4173 to the internet.** `4173:4173` publishes it on every network interface of the machine, which is fine for a local network demo. On a public server, firewall it, or change the compose port mapping to `127.0.0.1:4173:4173`.

## Hosting options

| Option | Good for |
|---|---|
| Your laptop with `docker compose up` | Demos and judging on a local network |
| A small VPS with Docker plus Caddy | A public prototype (use the `voice` profile only with 8 GB+ RAM) |
| A cloud GPU VM | A fast, natural voice for many users |
| A home server behind Cloudflare Tunnel or Tailscale Funnel | Family use with HTTPS without opening ports |

## Security checklist

- Keep `.env` private. It is git-ignored, and `.env.example` holds only placeholders.
- Back up the `sahaya-data` volume. The database is not encrypted at rest.
- Use HTTPS, `TRUST_PROXY=true` and `PUBLIC_ORIGIN` for anything reachable from the internet.
