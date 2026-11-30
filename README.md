# SAHAYA

SAHAYA is a voice companion for older adults in India. Its assistant, **VANI**, helps with medicine reminders, everyday phone questions and emergencies. It opens in **Telugu**, with an English switch, including mixed Telugu-English speech such as "8 ki BP tablet gurthu cheyyi".

## Quick start for judges

### Level 1: everything below works with no keys and no `.env`

```sh
docker compose up
```

Open **<http://localhost:4173>** and tap **Try Demo** (డెమో చూడండి).

| | |
|---|---|
| Works at once | Telugu and English screens, voice commands, reminders, SOS (call, SMS, WhatsApp, 112), recorded Lalitha phrases, and **live weather** ("ఈరోజు విజయవాడ వాతావరణం ఎలా ఉంది?") from [Open-Meteo](https://open-meteo.com/) |
| Works after the AI is ready | **Any question** ("Who was APJ Abdul Kalam?", "How do I send a photo on WhatsApp?"), with facts from Wikipedia and the link shown. The home screen shows the download progress until then |
| Not without a search key | Today's prices and news: VANI says honestly that it can't check them |
| First-start download | About 0.1 GB for the app (then it starts), and in the background about 1.7 GB for Ollama plus the model: 2.5 GB (`qwen3:4b-instruct`) or 1.4 GB (`qwen3:1.7b`). Later starts download nothing |
| First-start time | App: 8 seconds measured once the small base image is there. AI: 19 minutes measured with `qwen3:1.7b` on a 2–3 MB/s connection; expect roughly 25–30 minutes there for the larger model, and a few minutes on fast internet |
| Memory | Docker with 7 GB or more (a 16 GB laptop) uses `qwen3:4b-instruct`, about 3.5 GB. With less free memory it uses `qwen3:1.7b`, about 2 GB |
| Disk | About 6 GB |

Telugu questions are answered in English after a fixed Telugu line, because the Telugu translator needs a Hugging Face token (Level 2). Weather is in Telugu without it.

**Low-memory computer, or no large download?** `docker compose up app` starts only the app. `SAHAYA_AI=off docker compose up` (or `SAHAYA_AI=off` in `.env`) keeps the AI container from downloading anything. Everything except open questions still works.

Your data (the SQLite database) is kept in the `sahaya-data` Docker volume. To remove everything, including the AI: `docker compose down -v`. From another device on the same network, open `http://<this computer's IP>:4173`.

> **Windows:** Docker Desktop needs WSL2. If it says "Virtual Machine Platform not enabled", run `wsl --install` in an administrator terminal, restart the computer, then open Docker Desktop once before `docker compose up`.

### Level 2: Telugu answers and the Lalitha voice for every reply (free Hugging Face token)

```sh
docker compose --profile voice up
```

The voice model [ai4bharat/indic-parler-tts](https://huggingface.co/ai4bharat/indic-parler-tts) and the translation models [indictrans2-indic-en-dist-200M](https://huggingface.co/ai4bharat/indictrans2-indic-en-dist-200M) and [indictrans2-en-indic-dist-200M](https://huggingface.co/ai4bharat/indictrans2-en-indic-dist-200M) are gated: accept the terms of all three on Hugging Face, then put a read token in `.env` as `HF_TOKEN`. About 9 GB more to download, and 16 GB of RAM. Without the translation models the voice still works.

### Level 3: live prices and news

Put a [SerpAPI](https://serpapi.com) key in `.env` as `SERPAPI_API_KEY`. Search then comes first for every factual question.

| Feature | Without the optional part |
|---|---|
| Fixed phrases | Recorded Lalitha clips in `public/audio/` play, with no services or keys |
| Other replies (`voice` profile) | Shown as text. The browser's own voice is off unless `SAHAYA_ALLOW_BROWSER_TTS=true` |
| Open questions while the AI downloads, or with it off | A clear message; reminders, SOS and weather work |
| Today's prices and news (`SERPAPI_API_KEY`) | "I can't check today's prices, news or timings without the search key." Never invented |

See [DEPLOY.md](DEPLOY.md) for HTTPS, public hosting and CPU vs GPU for the voice model.

### Without Docker

Install Node.js 24.9 or newer, then run `npm start` and open <http://127.0.0.1:4173>. There are no npm dependencies. For AI answers, install [Ollama](https://ollama.com) and run `ollama pull qwen3:4b-instruct` (not `qwen3:4b`, which is a slow thinking-only model). For the Lalitha voice, run `docker compose --profile voice up -d tts` and set `LOCAL_TTS_URL=http://127.0.0.1:8001`.

## What works with zero keys

- **Register and log in.** Passwords are hashed with scrypt, and the session cookie is `HttpOnly` and `SameSite=Strict`. The cookie is marked `Secure` automatically on HTTPS, so login also works on plain `http://localhost` and on your local IP.
- **Reminders by voice or by tapping.** Add, edit, snooze, mark taken and delete. VANI reads each result back aloud. Voice-added reminders open a review dialog first, so nothing is saved until you confirm.
- **Reminder alerts.** A chime, an alert window, VANI speaking, and a browser notification if allowed. They fire while the app is open in a browser tab.
- **Trusted contact and SOS.** Press the red **SOS** button, or say "help", "SOS" or "sahayam", to open an in-app family alert with big Telugu and English buttons: **Call family**, **Send SMS**, **WhatsApp** and **Call 112**. Call opens the phone's dialler. SMS and WhatsApp open with the message already written ("SAHAYA SOS: <name> needs help…"), and **the person still taps Send**: SAHAYA does not send anything by itself. Location is asked for once and added as a Google Maps link when allowed within 5 seconds; the alert never waits for it. 10-digit numbers are treated as Indian (+91). Without a saved phone number, the alert shows Call 112 and a button to add a family contact. Each alert is recorded and listed on Family Safety. *Roadmap: automatic SMS to the family, which needs an SMS service.*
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

The microphone uses the browser's speech recognition: `en-IN`, or `te-IN` when the Telugu switch is on. Sarvam is only a spare, dropped for the session if it fails. This works in Chrome and Edge. Browsers only allow the microphone on `https://` pages or `http://localhost`, so phones need HTTPS (see DEPLOY.md). You can always type the same commands instead.

## How VANI answers questions

Reminder and SOS commands are handled in the app. Everything else goes to `POST /api/chat`:

1. **Telugu question → English** with AI4Bharat IndicTrans2 (free, in the voice service), then Sarvam if it has credits.
2. **Search** (SerpAPI, when its key is set) with exactly what was said, for every factual question. News, nearby places and thin results also search the original Telugu. Greetings are not searched, video-only pages are dropped, and results are kept for 30 minutes.
   Without the key: weather from Open-Meteo (fixed sentences with the measured numbers, no AI), facts from English Wikipedia, and an honest line for prices and news. Both are kept for 30 minutes and give up after 8 seconds.
3. **Ollama answers in English** in 2–4 short sentences. It never writes Telugu.
4. **English answer → Telugu.** A translation that loses a number is refused.

| Situation | What VANI does |
|---|---|
| No translation available | The English answer, after "ఈ సమాధానం ఇంగ్లీష్‌లో ఉంది." |
| Search key set but search failing | Ollama alone, told not to invent today's data, plus a note |
| AI still downloading | Says so, with the percent |
| Ollama is down, search worked | Answer built from the search snippets |
| Both down | Polite message offering reminders and SOS |

Safety lines ("consult your doctor", "never share your OTP or PIN") are fixed Telugu text and are never translated. Doses and meat, egg or alcohol advice are removed from health answers. Timeouts: 30 s for Ollama, 10 s for search, 25 s for IndicTrans2 and 10 s for Sarvam.

**Known limit:** answers come from web results and a small local model, so they can be wrong. Don't rely on them for medical facts.

## Conversation on screen

Words appear while the person speaks, then as chat bubbles (మీరు / వాణి) with a replay button, the searched text (వెతికినది) and source links. Reminder and SOS results appear too. It is kept for the page only: a refresh or **కొత్త సంభాషణ** clears it.

## Environment variables

All are optional. Copy `.env.example` to `.env` to change them. `.env` is git-ignored, and secrets are left blank in the example. Inside Docker, `HOST`, `PORT`, the database path and the service URLs are fixed by `docker-compose.yml`.

| Variable | Default | Purpose |
|---|---|---|
| `HOST`, `PORT` | `127.0.0.1`, `4173` | Where the server listens (`npm start`) |
| `SAHAYA_DB_PATH` | `./data/sahaya.sqlite` | SQLite database file |
| `TRUST_PROXY` | `false` | `true` behind an HTTPS reverse proxy: uses `X-Forwarded-*` headers |
| `PUBLIC_ORIGIN` | | Public address (e.g. `https://sahaya.example.com`); changes are only accepted from it |
| `OLLAMA_URL`, `OLLAMA_MODEL` | `http://127.0.0.1:11434`, `qwen3:4b-instruct` (Docker: `auto`) | AI chat. `auto` picks the model that fits the memory |
| `SAHAYA_AI` | `on` | `off` = no AI and no AI download |
| `WIKIPEDIA_USER_AGENT` | a generic name | Add a contact address if you host SAHAYA publicly ([Wikimedia policy](https://foundation.wikimedia.org/wiki/Policy:Wikimedia_Foundation_User-Agent_Policy)) |
| `OLLAMA_TIMEOUT_MS`, `SEARCH_TIMEOUT_MS` | `30000`, `10000` | How long to wait for the AI and the search |
| `LOCAL_TRANSLATE_TIMEOUT_MS`, `SARVAM_TRANSLATE_TIMEOUT_MS` | `25000`, `10000` | How long to wait for each translator |
| `SERPAPI_API_KEY` | | Web search for current events |
| `SARVAM_API_KEY` | | Spare translator, voice and English speech recognition (needs credits) |
| `SARVAM_TTS_MODEL`, `SARVAM_TTS_EN_SPEAKER` | `bulbul:v4-flash` | Sarvam voice choice |
| `LOCAL_TTS_URL` | (Docker: `http://tts:8001`) | Self-hosted Indic Parler-TTS service |
| `LOCAL_TTS_VOICE`, `LOCAL_TTS_TIMEOUT_MS` | Lalitha; `60000` | Voice description and how long to wait for it |
| `TTS_CACHE_DIR` | `./data/tts-cache` | Cache of generated speech (`off` to disable) |
| `SAHAYA_ALLOW_BROWSER_TTS` | `false` | The browser's own voice as the last fallback |
| `TTS_QUANTIZE` | `1` | int8 voice on CPU, about twice as fast (`0` = full precision) |
| `TTS_DEVICE`, `TTS_VOICE_DESCRIPTION`, `TTS_MODEL_ID`, `TTS_MAX_CHARS`, `HF_TOKEN` | | Settings for the voice service container |

Blank values and obvious placeholders (`your-…-here`, `PASTE_…_HERE`) count as "not set".

## VANI's voice, in order

1. A pre-recorded clip in `public/audio/` for fixed phrases (`tts-phrases.json`). Record them with `npm run audio:generate` once a server voice works. The service worker caches the clips for offline use.
2. The self-hosted voice service (`--profile voice`). It is skipped automatically when it's not running.
3. Sarvam, if `SARVAM_API_KEY` is set.
4. The device's own browser voice, only when `SAHAYA_ALLOW_BROWSER_TTS=true`. Otherwise the reply stays on screen as text.

Generated speech is cached by text and voice, so a phrase is generated only once.

**Measured on a 16 GB laptop without an NVIDIA GPU** (int8 voice): about 5 seconds of work per second of speech. For a typical new answer Lalitha starts 21–25 s after the text appears; recorded clips and repeated sentences play at once. A sentence that takes longer than `LOCAL_TTS_TIMEOUT_MS` (60 s) is shown as text, so set `180000` on a slow CPU. A newer reply stops speech still being made for an older one.

## Privacy

- Reminders, history, trusted contact and SOS alerts are stored in SQLite and visible only to the signed-in account. Deleting the account deletes them.
- Conversation text stays in the browser session and isn't saved to the database. Recent Telugu messages and their English versions are kept in server memory until it restarts, so follow-up questions work. SAHAYA doesn't record or store microphone audio.
- Without a search key, weather questions send the town's name to Open-Meteo and factual questions send their key words to Wikipedia. Weather data by [Open-Meteo.com](https://open-meteo.com/) (CC BY 4.0, free for non-commercial use; places from GeoNames); Wikipedia text is CC BY-SA.
- Location is used only during an SOS, only if you allow it, and only to write a map link into your own message. It isn't saved or sent to the SAHAYA server.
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
