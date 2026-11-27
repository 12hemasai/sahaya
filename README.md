# SAHAYA

SAHAYA is an English-only voice companion for older adults in India. VANI helps with everyday questions and reminders using English text, speech recognition, and spoken replies.

## Run locally

1. Install Node.js 24.9 or newer. Ollama is optional and is needed only for open-ended AI answers.
2. In the SAHAYA folder, run:

   ```sh
   npm start
   ```

3. Open [http://127.0.0.1:4173](http://127.0.0.1:4173) and create an account. The account name, passphrase, and preferred name are required; age is optional.
4. To enable local AI answers, install [Ollama](https://ollama.com/), then run:

   ```sh
   ollama pull qwen3:4b
   ```

   Ollama must remain running while you use AI chat. A smaller model such as `qwen3:1.7b` may suit a computer with less memory.

SAHAYA creates `data/sahaya.sqlite` on first start. Copy `.env.example` to `.env` to change the database path, Ollama model, voice settings, or local server port. No npm dependencies are required.

To run SAHAYA publicly (Docker, HTTPS, the self-hosted voice service), see [DEPLOY.md](DEPLOY.md).

## Accounts and privacy

- Passwords are stored as salted, scrypt-derived hashes. Session tokens are random, stored hashed in SQLite, and sent in `HttpOnly`, `SameSite=Strict` cookies. API writes check the request origin and account attempts are rate-limited.
- Profile settings, reminders, reminder history, and optional trusted-contact details are stored in the local SQLite database and scoped to the signed-in account. Conversation text is kept in the current browser session only; it is not saved to the database. Raw microphone audio is not recorded or stored by SAHAYA.
- The database is **not encrypted at rest**. Keep the computer and database file protected, back it up securely, and do not put real personal information into a public demo. Deleting an account in Profile removes its associated records.
- The default server listens only on `127.0.0.1`. Do not expose the built-in HTTP server directly to the internet. Remote use needs an HTTPS reverse proxy, `NODE_ENV=production` (Secure cookies and HSTS), `PUBLIC_ORIGIN`, `TRUST_PROXY=true`, and protected, backed-up storage. `docker-compose.yml` sets this up with an optional Caddy HTTPS proxy; see [DEPLOY.md](DEPLOY.md). There is no family-member account.
- A trusted contact is optional. Contact information is saved only after you confirm consent. A conversation excerpt is shared only after you enable that permission and choose Share; your device's share sheet or clipboard lets you choose where to send it. There is no remote family portal or automatic scam-detection/alert feature.
- Chat requests are sent to the Ollama server configured for SAHAYA (localhost by default). SAHAYA does not provide a hosted AI service or use a paid AI API.
- Never share an OTP, UPI PIN, password, or other secret in conversation.

## Voice

- VANI's interface, speech recognition, and spoken replies use English. The username and passphrase are entered privately in the form and are never sent as conversation messages.
- For continuous voice conversation, press **Allow microphone** once and grant browser permission. VANI listens while the app page is active, processes speech after a pause, speaks a reply, and resumes listening. Use the orb to interrupt spoken replies. A text-entry alternative is available.
- **VANI's spoken voice is generated on the server**, so it sounds the same on every device. Each line uses the first source that works:
  1. a pre-recorded clip in `public/audio/` for fixed phrases (welcome, greeting, common reminder lines; list in `tts-phrases.json`). Record them with `npm run audio:generate` once a server voice is configured. The service worker caches them for offline use;
  2. the self-hosted voice service at `LOCAL_TTS_URL` (`tts-service/`, Indic Parler-TTS, bound to 127.0.0.1);
  3. Sarvam Bulbul, when `SARVAM_API_KEY` is set (`SARVAM_TTS_EN_SPEAKER` overrides the default voice);
  4. the browser's own voice, as a last fallback (turn it off with `SAHAYA_ALLOW_BROWSER_TTS=false`). It differs between devices.
- Generated speech is cached on the server by text and voice (`TTS_CACHE_DIR`, default `data/tts-cache/`), so repeated phrases are not regenerated. Text sent to Sarvam leaves your server; the self-hosted voice keeps it on your machine.
- With `SARVAM_API_KEY` set, speech recognition uses Sarvam Saaras. It uploads short audio segments after pauses; it is not realtime streaming. Audio is sent to Sarvam for processing and is not saved by SAHAYA. Review Sarvam's terms and retention policy before using it with private conversations.
- Without Sarvam credentials, speech recognition requires the browser's `SpeechRecognition` feature (available in some browsers, commonly Chrome or Edge); that browser provider may receive speech, and SAHAYA cannot guarantee on-device processing.
- Phones and tablets only allow the microphone on HTTPS pages (or `localhost`), so a deployment used from phones needs HTTPS.
- Listening pauses when the page is hidden or microphone recognition fails; it is not background or wake-word listening. Microphone permission can be revoked in browser settings.
- The opening logo animation respects reduced-motion settings. The companion orb reflects browser recognition, response processing, actual speech playback events, and errors.

## Optional web search

- Copy `.env.example` to `.env` and add `SERPAPI_API_KEY` to enable web search for detected current-information questions. Search sends the question to SerpAPI; returned links are shown with the answer. Search results are external and may be incorrect. Without this key, those questions return an explicit setup error; ordinary local-Ollama chat remains available.
- Provider keys stay on the server and are never returned by the integration-status endpoint or sent in frontend code. External provider usage, availability, and any fees are subject to each provider's terms. No provider credential is required for local accounts or reminders.

## Reminders and alarms

- Medicine and general reminders are stored server-side in SQLite with a time zone. You can create, edit, pause, resume, delete, and review reminder history. VANI asks you to review a voice-parsed reminder before saving it.
- The app checks schedules while an authenticated page is open and can show an in-app alert and, with permission, a browser notification. The service worker caches the app shell; it does not schedule alarms, run a push service, or wake a closed browser. Browser/OS shutdown, sleep, and notification policies can delay or prevent alerts. Use the phone's Clock/Reminders app too for important medicine alarms.
- A reminder companion is not a clinician. SAHAYA never chooses a medicine or dose, changes a prescription, or automatically records a medicine as taken.

## Test

```sh
npm run check
npm test
```

`npm test` includes the voice layer (provider order, fallbacks, caching) with fake providers; no voice service or API key is needed.

The SQLite database and local AI are independent: accounts/reminders work without Ollama; open-ended conversational answers require the model to be installed and running.
