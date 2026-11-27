# Deploying SAHAYA

SAHAYA has two parts:

- **The web app** (`server.js`): accounts, reminders, chat, and the voice layer.
- **The voice service** (`tts-service/`): Indic Parler-TTS. It's optional, but it's the only part that makes VANI's voice sound the same on every phone, tablet and laptop. Without it, the voice comes from Sarvam (if a key is set) or from each device's own browser voice, which differs from device to device.

`docker-compose.yml` runs both. Settings come from `.env` (copy `.env.example`).

## How VANI's voice is chosen

Each spoken line uses the first source that works:

1. **A pre-recorded clip** in `public/audio/`, for VANI's fixed phrases. Run `npm run audio:generate` once a server voice is configured. The phrase list is in `tts-phrases.json`. The service worker caches the clips, so they also play offline.
2. **The self-hosted voice service** (`LOCAL_TTS_URL`).
3. **Sarvam** (`SARVAM_API_KEY`).
4. **The browser's own voice**, as a last fallback. Set `SAHAYA_ALLOW_BROWSER_TTS=false` to turn it off.

Generated speech is cached on the server by text and voice (in `data/tts-cache/`), so a phrase is generated only once.

## Hosting options

| Option | Good for | Notes |
|---|---|---|
| A VPS (Hetzner, DigitalOcean, Linode, AWS Lightsail…) with Docker | Most deployments | Use 4+ vCPU and 8 GB+ RAM for the voice model on CPU. Run `docker compose --profile https up -d --build`. |
| A cloud GPU VM (AWS g4dn/g5, GCP with T4/L4, Lambda, RunPod…) | Fast, natural voice for many users | Use `docker-compose.gpu.yml`. Costs much more per hour than a CPU VPS. |
| A home server or mini PC | A family or a small group | Needs a domain and HTTPS. A tunnel such as Cloudflare Tunnel or Tailscale Funnel avoids opening ports. |
| Without the voice service | Small, cheap hosting | Leave `LOCAL_TTS_URL` empty. Voice then comes from Sarvam, or from each device's browser voice. |

The SQLite database and the voice cache live in the `app-data` Docker volume, so back that volume up. The downloaded voice model lives in `tts-models`.

## Quick start (VPS with a domain)

```sh
cp .env.example .env
# Edit .env:
#   DOMAIN=sahaya.example.com
#   PUBLIC_ORIGIN=https://sahaya.example.com
#   (optional) SARVAM_API_KEY=...   as a second voice and for speech recognition
docker compose --profile https up -d --build
docker compose logs -f tts          # the first start downloads the voice model (several GB)
docker compose exec app npm run audio:generate   # record the fixed phrases (see below)
```

Point the domain's DNS A/AAAA record at the server and open ports 80 and 443. Caddy gets and renews the HTTPS certificate automatically.

Recorded clips are written inside the container. To keep them across image rebuilds, either run `npm run audio:generate` on your own computer (with `LOCAL_TTS_URL` or `SARVAM_API_KEY` set) and commit `public/audio/`, or mount `public/audio` as a volume.

### Using your own reverse proxy instead of Caddy

Run `docker compose up -d --build`. The app is then published on `127.0.0.1:4173` only. Proxy your HTTPS site to it, and keep these settings:

- `NODE_ENV=production` (already set by compose): session cookies are `Secure` and HSTS is sent.
- `TRUST_PROXY=true` (already set by compose): rate limits use `X-Forwarded-For`. Your proxy must set that header.
- `PUBLIC_ORIGIN=https://your-domain`: write requests must come from this origin. Don't leave it empty in production.

For nginx, include `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;` and `proxy_set_header Host $host;`.

Without Docker, run `npm start` with the same settings in `.env`, plus `HOST=127.0.0.1`. Run the voice service with `uvicorn app:app --host 127.0.0.1 --port 8001` (see `tts-service/Dockerfile` for its dependencies) and set `LOCAL_TTS_URL=http://127.0.0.1:8001`.

## HTTPS is required for the microphone on phones

Browsers only allow microphone access on secure pages: `https://…`, or `http://localhost` on the same device. If you open SAHAYA on a phone at `http://192.168.x.x:4173` or `http://your-server:4173`, the microphone is blocked, and voice conversation and spoken input won't work.

So any deployment that phones or tablets will use needs HTTPS: Caddy (`--profile https`), your own proxy with a certificate, or an HTTPS tunnel. HTTPS also keeps the session cookie (`Secure` in production) and conversations private on the network.

## The voice model: CPU vs GPU

Indic Parler-TTS is a large model (about 0.9 billion parameters, several GB to download). It runs on a CPU or on an NVIDIA GPU:

| | CPU (default) | NVIDIA GPU (`docker-compose.gpu.yml`) |
|---|---|---|
| Speed | Slow. A short sentence can take several seconds, and a long reply much longer. Speed depends heavily on the CPU. | Fast. Usually around a second or less for a sentence. |
| Cost | Runs on an ordinary VPS (8 GB+ RAM recommended). | Needs a GPU server and the NVIDIA Container Toolkit. Costs more. |
| Many users at once | Requests wait in line (one generation at a time). | Handles more users before they wait. |

What keeps CPU hosting usable:

- **Fixed phrases are pre-recorded** (`npm run audio:generate`) and play instantly on every device.
- **Every generated phrase is cached** by text and voice, so it's only slow the first time.
- **Fallbacks:** if the voice service takes longer than `LOCAL_TTS_TIMEOUT_MS` (60 s by default) or is down, Sarvam is tried next, then the browser voice. A lower timeout gives quicker but less consistent voice.

Measure on your own hardware before choosing. Time a few `POST /api/voice/speech` requests after the model has loaded.

## Security checklist

- Never expose port 4173 or the voice service (127.0.0.1:8001) directly to the internet. The compose file binds the app to 127.0.0.1 on the host, and the voice service is only reachable from inside the app's network namespace.
- Set `NODE_ENV=production`, `PUBLIC_ORIGIN`, and `TRUST_PROXY=true` (only behind a proxy).
- Keep `.env` private (API keys) and back up the `app-data` volume.
- The database is not encrypted at rest. Protect the server and its backups.
