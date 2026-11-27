# SAHAYA

SAHAYA is a voice companion for older adults in India. Its assistant, **VANI**, helps with medicine reminders, everyday phone questions and emergencies. It works in **English and Telugu**, including mixed Telugu-English speech such as "8 ki BP tablet gurthu cheyyi".

## Run in one command

```sh
docker compose up
```

Then open **<http://localhost:4173>**.

No `.env` file and no API keys are needed. Your data (the SQLite database) is kept in the `sahaya-data` Docker volume, so it survives restarts and rebuilds. From another device on the same network, open `http://<this computer's IP>:4173`.

> **Windows:** Docker Desktop needs WSL2. If it says "Virtual Machine Platform not enabled", run `wsl --install` in an administrator terminal, restart the computer, then open Docker Desktop once before `docker compose up`.

### Optional voice and AI (Compose profiles)

The heavy services are **not started by default**:

```sh
docker compose --profile voice up              # + natural voice: Indic Parler-TTS (several GB download)
docker compose --profile ai up                 # + AI chat: Ollama, downloads qwen3:1.7b once
docker compose --profile voice --profile ai up # both
```

Without them, nothing breaks:

| Feature | Without the optional part |
|---|---|
| VANI's voice | The device's own voice (browser speech), on by default |
| Natural server voice (`voice` profile) | Profile → Services shows "Not set up. Using this device's voice." |
| Open questions (`ai` profile) | VANI replies "AI chat is not set up." |
| Current events (`SERPAPI_API_KEY`) | VANI replies "Search key not set." |

See [DEPLOY.md](DEPLOY.md) for HTTPS, public hosting and CPU vs GPU for the voice model.

### Without Docker

Install Node.js 24.9 or newer, then run `npm start` and open <http://127.0.0.1:4173>. There are no npm dependencies.

## What works with zero keys

- **Register and log in.** Passwords are hashed with scrypt, and the session cookie is `HttpOnly` and `SameSite=Strict`. The cookie is marked `Secure` automatically on HTTPS, so login also works on plain `http://localhost` and on your local IP.
- **Reminders by voice or by tapping.** Add, edit, snooze, mark taken and delete. VANI reads each result back aloud. Voice-added reminders open a review dialog first, so nothing is saved until you confirm.
- **Reminder alerts.** A chime, an alert window, VANI speaking, and a browser notification if allowed. They fire while the app is open in a browser tab.
- **Trusted contact and SOS.** Press the red **SOS** button, or say "help", "SOS" or "sahayam", to open an in-app family alert. It has Call (to the contact's phone), Send message (share sheet, SMS or copy), "call 112", and "I'm OK". Each alert is recorded and listed on Family Safety. SAHAYA does not send anything automatically.
- **English / తెలుగు switch** for the interface and VANI's replies. Replies are spoken in Telugu when the device has a Telugu voice; otherwise in English.
- **Simple mode** (the **Aa** button): large text, big buttons, and only the main controls. It is saved with your account.

### Voice commands

| | English | Telugu / mixed |
|---|---|---|
| Add a reminder | "Remind me to take my BP tablet every morning at 7 AM" | "8 ki BP tablet gurthu cheyyi", "రాత్రి 8 గంటలకు మందులు గుర్తు చేయి" |
| Mark taken | "I took my BP tablet", "Mark it as done" | "tablet vesukunna", "మాత్ర వేసుకున్నాను" |
| Snooze (a ringing reminder) | "Snooze", "Remind me again in 15 minutes" | "10 nimishalu tarvatha", "5 నిమిషాల తర్వాత" |
| Today's reminders | "What reminders do I have today?" | "ivala reminders enti", "ఈరోజు గుర్తులు ఏంటి" |
| SOS | "Help", "SOS", "Emergency" | "sahayam", "సహాయం", "కాపాడండి" |
| Change a time | "Move my BP reminder to 9 pm" | |
| Delete | "Delete my BP reminder" | |

The microphone uses the browser's speech recognition: `en-IN`, or `te-IN` when the Telugu switch is on. This works in Chrome and Edge. Browsers only allow the microphone on `https://` pages or `http://localhost`, so phones need HTTPS (see DEPLOY.md). You can always type the same commands instead.

## Environment variables

All are optional. Copy `.env.example` to `.env` to change them. `.env` is git-ignored, and secrets are left blank in the example. Inside Docker, `HOST`, `PORT`, the database path and the service URLs are fixed by `docker-compose.yml`.

| Variable | Default | Purpose |
|---|---|---|
| `HOST`, `PORT` | `127.0.0.1`, `4173` | Where the server listens (`npm start`) |
| `SAHAYA_DB_PATH` | `./data/sahaya.sqlite` | SQLite database file |
| `TRUST_PROXY` | `false` | `true` behind an HTTPS reverse proxy: uses `X-Forwarded-*` headers |
| `PUBLIC_ORIGIN` | | Public address (e.g. `https://sahaya.example.com`); changes are only accepted from it |
| `OLLAMA_URL`, `OLLAMA_MODEL` | `http://127.0.0.1:11434`, `qwen3:4b` (Docker: `qwen3:1.7b`) | AI chat |
| `SERPAPI_API_KEY` | | Web search for current events |
| `SARVAM_API_KEY` | | Sarvam natural voice and English speech recognition |
| `SARVAM_TTS_MODEL`, `SARVAM_TTS_EN_SPEAKER` | `bulbul:v4-flash` | Sarvam voice choice |
| `LOCAL_TTS_URL` | (Docker: `http://tts:8001`) | Self-hosted Indic Parler-TTS service |
| `LOCAL_TTS_VOICE`, `LOCAL_TTS_TIMEOUT_MS` | calm, clear voice; `60000` | Voice description and how long to wait for it |
| `TTS_CACHE_DIR` | `./data/tts-cache` | Cache of generated speech (`off` to disable) |
| `SAHAYA_ALLOW_BROWSER_TTS` | `true` | The browser's own voice as the last fallback |
| `TTS_DEVICE`, `TTS_VOICE_DESCRIPTION`, `TTS_MODEL_ID`, `TTS_MAX_CHARS`, `HF_TOKEN` | | Settings for the voice service container |

Blank values and obvious placeholders (`your-…-here`) count as "not set".

## VANI's voice, in order

1. A pre-recorded clip in `public/audio/` for fixed phrases (`tts-phrases.json`). Record them with `npm run audio:generate` once a server voice works. The service worker caches the clips for offline use.
2. The self-hosted voice service (`--profile voice`). It is skipped automatically when it's not running.
3. Sarvam, if `SARVAM_API_KEY` is set.
4. The device's own browser voice.

Generated speech is cached by text and voice, so a phrase is generated only once.

## Privacy

- Reminders, history, trusted contact and SOS alerts are stored in SQLite and visible only to the signed-in account. Deleting the account deletes them.
- Conversation text stays in the browser session and isn't saved to the database. SAHAYA doesn't record or store microphone audio.
- The browser's speech recognition may send audio to the browser maker (for example Google in Chrome). Sarvam and SerpAPI, when configured, receive the text or audio you send them.
- The database is **not encrypted at rest**. Don't put real personal information into a public demo.
- SAHAYA is not a clinician. It never chooses a medicine or dose. "Taken" is only recorded when you say it or tap it.
- Never share an OTP, UPI PIN or password in conversation.

## Test

```sh
npm run check     # syntax check of every source file
npm test          # unit tests: accounts, reminders, SOS, Telugu/English commands, voice layer
npm run test:api  # starts throwaway servers and tests every API endpoint over HTTP (no keys needed)
```

## How it was built

This project was built hands-free with [Wispr Flow](https://wisprflow.ai/) voice dictation.
