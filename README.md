# SAHAYA

SAHAYA is a voice companion for older adults in India. Its assistant, **VANI**, helps with medicine reminders, everyday phone questions and emergencies. It opens in **Telugu**, with an English switch, including mixed Telugu-English speech such as "8 ki BP tablet gurthu cheyyi".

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
docker compose --profile voice up              # + Lalitha voice for every reply: Indic Parler-TTS (several GB, needs HF_TOKEN)
docker compose --profile ai up                 # + AI chat: Ollama, downloads qwen3:1.7b once
docker compose --profile voice --profile ai up # both
```

Without them, nothing breaks:

| Feature | Without the optional part |
|---|---|
| Fixed phrases | Recorded Lalitha clips in `public/audio/` play, with no services or keys |
| Other replies (`voice` profile) | Shown as text. The browser's own voice is off unless `SAHAYA_ALLOW_BROWSER_TTS=true` |
| Open questions (`ai` profile) | A polite message that offers reminders and SOS |
| Current events (`SERPAPI_API_KEY`) | The AI answers alone, says it cannot check today's information, and adds a note |

The voice model [ai4bharat/indic-parler-tts](https://huggingface.co/ai4bharat/indic-parler-tts) is gated: accept its terms on Hugging Face, then put a read token in `.env` as `HF_TOKEN`.

See [DEPLOY.md](DEPLOY.md) for HTTPS, public hosting and CPU vs GPU for the voice model.

### Without Docker

Install Node.js 24.9 or newer, then run `npm start` and open <http://127.0.0.1:4173>. There are no npm dependencies. For AI answers, install [Ollama](https://ollama.com) and run `ollama pull qwen3:4b-instruct` (not `qwen3:4b`, which is a slow thinking-only model). For the Lalitha voice, run `docker compose --profile voice up -d tts` and set `LOCAL_TTS_URL=http://127.0.0.1:8001`.

## What works with zero keys

- **Register and log in.** Passwords are hashed with scrypt, and the session cookie is `HttpOnly` and `SameSite=Strict`. The cookie is marked `Secure` automatically on HTTPS, so login also works on plain `http://localhost` and on your local IP.
- **Reminders by voice or by tapping.** Add, edit, snooze, mark taken and delete. VANI reads each result back aloud. Voice-added reminders open a review dialog first, so nothing is saved until you confirm.
- **Reminder alerts.** A chime, an alert window, VANI speaking, and a browser notification if allowed. They fire while the app is open in a browser tab.
- **Trusted contact and SOS.** Press the red **SOS** button, or say "help", "SOS" or "sahayam", to open an in-app family alert. It has Call (to the contact's phone), Send message (share sheet, SMS or copy), "call 112", and "I'm OK". Each alert is recorded and listed on Family Safety. SAHAYA does not send anything automatically.
- **English / తెలుగు switch** for the interface and VANI's replies. Telugu is the default, and replies are spoken in the chosen language in the Lalitha voice.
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

## How VANI answers questions

Reminder and SOS commands are handled in the app. Other questions go to `POST /api/chat`:

| Situation | What VANI does |
|---|---|
| Live information (weather, prices, news, trains, "near me") | SerpAPI search, then Ollama summarises, with sources |
| Anything else | Ollama answers directly |
| Ollama is down, search worked | Answer built from the search snippets |
| Search key missing or search failing | Ollama only, told not to invent today's data, plus a note |
| Both down | Polite message offering reminders and SOS |

**Telugu questions with `SARVAM_API_KEY`:** the question is translated to English (Sarvam `sarvam-translate:v1`), answered by the same steps in English, and the answer is translated back to Telugu. Safety lines are fixed Telugu text and are never translated. If the question can't be translated, VANI answers directly in Telugu as before; if only the answer can't be, it is shown in English after a short Telugu line. Translation needs Sarvam credits.

Timeouts are 30 s for Ollama, 10 s for search and 10 s for each translation. Health answers end with "please consult your doctor" and sentences containing doses are removed. OTP, PIN and bank questions always end with "never share your OTP or PIN".

**Known limit without Sarvam translation:** on a CPU, the small local model answers in Telugu in about 16–29 seconds, and its Telugu can be awkward or wrong. English answers are faster and clearer. Don't rely on it for medical facts.

## Environment variables

All are optional. Copy `.env.example` to `.env` to change them. `.env` is git-ignored, and secrets are left blank in the example. Inside Docker, `HOST`, `PORT`, the database path and the service URLs are fixed by `docker-compose.yml`.

| Variable | Default | Purpose |
|---|---|---|
| `HOST`, `PORT` | `127.0.0.1`, `4173` | Where the server listens (`npm start`) |
| `SAHAYA_DB_PATH` | `./data/sahaya.sqlite` | SQLite database file |
| `TRUST_PROXY` | `false` | `true` behind an HTTPS reverse proxy: uses `X-Forwarded-*` headers |
| `PUBLIC_ORIGIN` | | Public address (e.g. `https://sahaya.example.com`); changes are only accepted from it |
| `OLLAMA_URL`, `OLLAMA_MODEL` | `http://127.0.0.1:11434`, `qwen3:4b-instruct` (Docker: `qwen3:1.7b`) | AI chat |
| `OLLAMA_TIMEOUT_MS`, `SEARCH_TIMEOUT_MS` | `30000`, `10000` | How long to wait for the AI and the search |
| `SERPAPI_API_KEY` | | Web search for current events |
| `SARVAM_API_KEY` | | Better Telugu answers (translation), Sarvam voice as a fallback, and English speech recognition |
| `SARVAM_TTS_MODEL`, `SARVAM_TTS_EN_SPEAKER` | `bulbul:v4-flash` | Sarvam voice choice |
| `LOCAL_TTS_URL` | (Docker: `http://tts:8001`) | Self-hosted Indic Parler-TTS service |
| `LOCAL_TTS_VOICE`, `LOCAL_TTS_TIMEOUT_MS` | Lalitha; `60000` | Voice description and how long to wait for it |
| `TTS_CACHE_DIR` | `./data/tts-cache` | Cache of generated speech (`off` to disable) |
| `SAHAYA_ALLOW_BROWSER_TTS` | `false` | The browser's own voice as the last fallback |
| `TTS_DEVICE`, `TTS_VOICE_DESCRIPTION`, `TTS_MODEL_ID`, `TTS_MAX_CHARS`, `HF_TOKEN` | | Settings for the voice service container |

Blank values and obvious placeholders (`your-…-here`, `PASTE_…_HERE`) count as "not set".

## VANI's voice, in order

1. A pre-recorded clip in `public/audio/` for fixed phrases (`tts-phrases.json`). Record them with `npm run audio:generate` once a server voice works. The service worker caches the clips for offline use.
2. The self-hosted voice service (`--profile voice`). It is skipped automatically when it's not running.
3. Sarvam, if `SARVAM_API_KEY` is set.
4. The device's own browser voice, only when `SAHAYA_ALLOW_BROWSER_TTS=true`. Otherwise the reply stays on screen as text.

Generated speech is cached by text and voice, so a phrase is generated only once.

**Measured on a 16 GB laptop without an NVIDIA GPU:** "వాణికి స్వాగతం" took 17–20 s to generate and a 94-character Telugu sentence 77–80 s. Recorded clips and repeated sentences play at once. A sentence that takes longer than `LOCAL_TTS_TIMEOUT_MS` (60 s) is shown as text, so raise it to `180000` on a slow CPU.

## Privacy

- Reminders, history, trusted contact and SOS alerts are stored in SQLite and visible only to the signed-in account. Deleting the account deletes them.
- Conversation text stays in the browser session and isn't saved to the database. With a Sarvam key, recent Telugu messages and their English versions are kept in server memory until it restarts, so follow-up questions work. SAHAYA doesn't record or store microphone audio.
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
