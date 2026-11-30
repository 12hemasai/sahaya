"use strict";

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");
const database = require("./database");
const integrations = require("./integrations");
const answers = require("./answers");
const freeSources = require("./free-sources");
const { createTts } = require("./tts");

const ROOT = __dirname;
const HOST = process.env.HOST || "127.0.0.1";
const PORT = Number.parseInt(process.env.PORT || "4173", 10);
// Set TRUST_PROXY=true only when SAHAYA runs behind a reverse proxy (Caddy, nginx, a load balancer).
// The proxy's X-Forwarded-For / X-Forwarded-Host headers are then used for rate limits and origin checks.
const TRUST_PROXY = /^(1|true|yes|on)$/i.test(String(process.env.TRUST_PROXY || "").trim());
// The public address people use, e.g. https://sahaya.example.com. When set, write requests must come from it.
const PUBLIC_ORIGIN = (() => {
  const value = String(process.env.PUBLIC_ORIGIN || "").trim();
  if (!value) return "";
  try { return new URL(value).origin; } catch {
    console.error(`PUBLIC_ORIGIN is not a valid URL: "${value}"`);
    process.exit(1);
  }
})();
const AUDIO_DIR = path.join(ROOT, "public", "audio");
const TTS_CACHE_DIR = String(process.env.TTS_CACHE_DIR || "").trim().toLowerCase() === "off"
  ? null
  : path.resolve(process.env.TTS_CACHE_DIR || path.join(ROOT, "data", "tts-cache"));
const tts = createTts({ cacheDir: TTS_CACHE_DIR });

const WELCOME_TEXT = { te: "వాణికి స్వాగతం", en: "Welcome to Vani" };
const welcomeLanguage = (url) => (url.searchParams.get("lang") === "en" ? "en" : "te");
let welcomeAudioFailedAt = 0;
const OLLAMA_URL = (process.env.OLLAMA_URL || "http://127.0.0.1:11434").replace(/\/+$/, "");
// qwen3:4b-instruct answers directly. Plain "qwen3:4b" is now a thinking-only model that spends
// 30+ seconds reasoning (in English) before it answers, so it is not used by default.
const MODEL = process.env.OLLAMA_MODEL || "qwen3:4b-instruct";
const OLLAMA_TIMEOUT_MS = Number.parseInt(process.env.OLLAMA_TIMEOUT_MS || "", 10) || 30_000;
const MIME_TYPES = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".mp3": "audio/mpeg",
};
const authAttempts = new Map();
const SESSION_COOKIE = "sahaya_session";
const SESSION_SECONDS = 30 * 24 * 60 * 60;
const PUBLIC_FILES = new Set([
  "index.html",
  "style.css",
  "app.js",
  "reminder-intents.js",
  "i18n.js",
  "sos-links.js",
  "sw.js",
  "manifest.webmanifest",
  "icon.svg",
]);

function sendJson(response, status, payload) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  response.end(JSON.stringify(payload));
}

function sendAudio(response, result, { cacheControl = "no-store" } = {}) {
  response.writeHead(200, {
    "Content-Type": result.contentType,
    "Content-Length": result.audio.length,
    "Cache-Control": cacheControl,
    "X-Content-Type-Options": "nosniff",
    "X-TTS-Provider": result.provider,
    "X-TTS-Cache": result.cached ? "hit" : "miss",
  });
  response.end(result.audio);
}

function sendVoiceUnavailable(response, error) {
  const status = error.statusCode && error.statusCode < 500 ? error.statusCode : 503;
  sendJson(response, status, {
    error: error.message,
    fallback: status === 503 && tts.status().browserFallback ? "browser" : null,
  });
}

function getCookie(request, name) {
  const cookies = request.headers.cookie || "";
  for (const item of cookies.split(";")) {
    const [key, ...value] = item.trim().split("=");
    if (key !== name) continue;
    try { return decodeURIComponent(value.join("=")); } catch { return ""; } // a damaged cookie counts as no cookie
  }
  return "";
}

// True only when this request actually reached the user over HTTPS: a direct TLS connection, or a
// trusted reverse proxy (TRUST_PROXY=true) reporting X-Forwarded-Proto: https.
function isHttpsRequest(request) {
  if (request.socket?.encrypted) return true;
  return TRUST_PROXY && firstHeaderValue(request.headers["x-forwarded-proto"]).toLowerCase() === "https";
}

// The session cookie is marked Secure only on HTTPS requests, so sign-in also works on
// http://localhost:4173 and http://<this computer's IP>:4173.
function cookieAttributes(request) {
  return `; Path=/; HttpOnly; SameSite=Strict${isHttpsRequest(request) ? "; Secure" : ""}`;
}

function setSessionCookie(request, response, token) {
  response.setHeader("Set-Cookie", `${SESSION_COOKIE}=${encodeURIComponent(token)}; Max-Age=${SESSION_SECONDS}${cookieAttributes(request)}`);
}

function clearSessionCookie(request, response) {
  response.setHeader("Set-Cookie", `${SESSION_COOKIE}=; Max-Age=0${cookieAttributes(request)}`);
}

function firstHeaderValue(value) {
  return String(Array.isArray(value) ? value[0] : value || "").split(",")[0].trim();
}

function isSameOrigin(request) {
  const origin = request.headers.origin;
  if (!origin || origin === "null") return false;
  let parsed;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (PUBLIC_ORIGIN) return parsed.origin === PUBLIC_ORIGIN;
  const host = (TRUST_PROXY && firstHeaderValue(request.headers["x-forwarded-host"])) || request.headers.host;
  return parsed.host === host;
}

// Behind a trusted proxy, the client is the last address the proxy appended to X-Forwarded-For.
function clientAddress(request) {
  if (TRUST_PROXY) {
    const forwarded = String(request.headers["x-forwarded-for"] || "").split(",").map((part) => part.trim()).filter(Boolean);
    if (forwarded.length) return forwarded[forwarded.length - 1];
  }
  return request.socket.remoteAddress || "unknown";
}

function checkRateLimit(request, key) {
  const now = Date.now();
  const ip = clientAddress(request);
  const rateKey = `${key}:${ip}`;
  const entry = authAttempts.get(rateKey);
  if (!entry || entry.expiresAt <= now) {
    authAttempts.set(rateKey, { count: 1, expiresAt: now + 15 * 60_000 });
    return false;
  }
  entry.count += 1;
  return entry.count > 20;
}

function clientErrorStatus(error) {
  if (error.statusCode) return error.statusCode;
  return error.message.startsWith("The username or passphrase") ? 401 : 400;
}

async function readApiPayload(request, limit = 24 * 1024) {
  const body = await readJsonBody(request, limit);
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("Request must contain a JSON object.");
  return body;
}

// "server": a server voice is configured and reachable; "browser": only the browser's own voice; "none": no voice.
async function welcomeVoiceProvider() {
  const status = await tts.refreshHealth();
  if (status.configured && status.ready) return "server";
  return status.browserFallback ? "browser" : "none";
}

// ----- AI (Ollama). With docker compose it is set up in the background (docker/ai-service.js). -----
const AI_OFF = /^(?:0|off|false|no|none|disabled)$/i.test(String(process.env.SAHAYA_AI || "").trim());
const AI_NOT_SET_UP = "AI chat is not set up. Start SAHAYA with “docker compose up”, or install Ollama on this computer.";
const AI_PHASES = new Set(["starting", "downloading-engine", "checking", "unpacking", "starting-engine", "downloading-model", "loading-model"]);
// OLLAMA_MODEL=auto: whichever of these is installed, best first.
const AUTO_MODELS = ["qwen3:4b-instruct", "qwen3:1.7b"];
let activeModel = MODEL === "auto" ? AUTO_MODELS[0] : MODEL;
let aiStatusCache = { checkedAt: 0, value: null };

// What the AI container is doing now (only with docker compose).
async function aiSetup() {
  const url = String(process.env.OLLAMA_STATUS_URL || "").trim();
  if (!url) return null;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(1500) });
    const data = await response.json();
    return AI_PHASES.has(data.phase) ? { phase: data.phase, percent: Math.max(0, Math.min(100, Math.floor(Number(data.percent) || 0))), model: String(data.model || "").slice(0, 60) } : null;
  } catch {
    return null;
  }
}

async function aiStatus() {
  if (AI_OFF) return { available: false, setUp: false, off: true, model: "", message: "AI chat is switched off (SAHAYA_AI=off)." };
  if (aiStatusCache.value && Date.now() - aiStatusCache.checkedAt < (aiStatusCache.value.available ? 10_000 : 3000)) return aiStatusCache.value;
  let value;
  try {
    const ollamaResponse = await fetch(`${OLLAMA_URL}/api/tags`, { signal: AbortSignal.timeout(2000) });
    if (!ollamaResponse.ok) throw new Error(`HTTP ${ollamaResponse.status}`);
    const data = await ollamaResponse.json();
    const names = (Array.isArray(data.models) ? data.models : []).flatMap((item) => [item.name, item.model]);
    const model = (MODEL === "auto" ? AUTO_MODELS : [MODEL]).find((name) => names.includes(name));
    if (model) activeModel = model;
    value = model
      ? { available: true, setUp: true, model, message: "Ready" }
      : { available: false, setUp: true, model: activeModel, message: `The AI model ${activeModel} is still downloading or not installed yet. With Docker it downloads automatically; otherwise run “ollama pull ${activeModel}”.` };
  } catch {
    value = { available: false, setUp: false, model: activeModel, message: AI_NOT_SET_UP };
  }
  if (!value.available) {
    const setup = await aiSetup();
    if (setup) value = { available: false, setUp: true, gettingReady: true, phase: setup.phase, percent: setup.percent, model: setup.model || activeModel, message: `The AI is getting ready${setup.percent ? ` (${setup.percent}%)` : ""}. Reminders and SOS already work.` };
  }
  aiStatusCache = { checkedAt: Date.now(), value };
  return value;
}

// The welcome phrase is fixed and cached by the voice layer after the first request.
// A failed attempt is not retried for a minute, so signed-out visitors cannot repeatedly spend provider calls.
async function getWelcomeAudio(language) {
  if (Date.now() - welcomeAudioFailedAt < 60_000) {
    const error = new Error("The welcome voice is temporarily unavailable.");
    error.statusCode = 503;
    throw error;
  }
  try {
    return await tts.synthesize(WELCOME_TEXT[language]);
  } catch (error) {
    welcomeAudioFailedAt = Date.now();
    throw error;
  }
}

function requireUser(request, response) {
  const user = database.getUserForSession(getCookie(request, SESSION_COOKIE));
  if (!user) sendJson(response, 401, { error: "Please sign in to continue." });
  return user;
}

// Which page is speaking, and its reply number (see tts.js). Pages of other people can never match.
function speakerFrom(user, payload) {
  const session = typeof payload.session === "string" && /^[A-Za-z0-9-]{8,64}$/.test(payload.session) ? `${user.id.slice(0, 8)}:${payload.session}`.slice(0, 64) : "";
  const turn = Number.isSafeInteger(payload.turn) && payload.turn >= 0 ? payload.turn : 0;
  return session ? { session, turn } : {};
}

async function handleAccountApi(request, response, pathname, url) {
  if (!["GET", "HEAD"].includes(request.method) && !isSameOrigin(request)) {
    sendJson(response, 403, { error: "This request must come from SAHAYA itself." });
    return true;
  }

  if (pathname === "/api/demo-login" && request.method === "POST") {
    try {
      const session = database.loginOrCreateDemoUser();
      setSessionCookie(request, response, session.token);
      sendJson(response, 200, { user: session.user });
    } catch (error) {
      sendJson(response, 500, { error: error.message });
    }
    return true;
  }

  if (pathname === "/api/register" || pathname === "/api/login") {
    if (request.method !== "POST") {
      sendJson(response, 405, { error: "Method not allowed." });
      return true;
    }
    if (checkRateLimit(request, pathname)) {
      sendJson(response, 429, { error: "Too many attempts. Please wait a few minutes." });
      return true;
    }
    try {
      const payload = await readApiPayload(request);
      if (pathname === "/api/register") payload.language = "en-IN";
      const session = pathname === "/api/register" ? database.register(payload) : database.login(payload);
      setSessionCookie(request, response, session.token);
      sendJson(response, pathname === "/api/register" ? 201 : 200, { user: session.user });
    } catch (error) {
      sendJson(response, clientErrorStatus(error), { error: error.message });
    }
    return true;
  }

  if (pathname === "/api/welcome-voice" && request.method === "GET") {
    sendJson(response, 200, { text: WELCOME_TEXT[welcomeLanguage(url)], provider: await welcomeVoiceProvider(), browserFallback: tts.status().browserFallback });
    return true;
  }

  if (pathname === "/api/welcome-voice/audio" && request.method === "GET") {
    if (await welcomeVoiceProvider() !== "server") {
      sendJson(response, 503, { error: "The natural voice service is not set up.", fallback: tts.status().browserFallback ? "browser" : null });
      return true;
    }
    try {
      sendAudio(response, await getWelcomeAudio(welcomeLanguage(url)), { cacheControl: "public, max-age=3600" });
    } catch (error) {
      sendVoiceUnavailable(response, { message: "The welcome voice is temporarily unavailable.", statusCode: error.statusCode });
    }
    return true;
  }

  if (pathname === "/api/session" && request.method === "GET") {
    const user = database.getUserForSession(getCookie(request, SESSION_COOKIE));
    if (!user) sendJson(response, 401, { error: "Please sign in to continue." });
    else sendJson(response, 200, { user });
    return true;
  }

  if (pathname === "/api/logout" && request.method === "POST") {
    database.deleteSession(getCookie(request, SESSION_COOKIE));
    clearSessionCookie(request, response);
    sendJson(response, 200, { ok: true });
    return true;
  }

  if (pathname.startsWith("/api/")) {
    const user = requireUser(request, response);
    if (!user) return true;
    try {
      if (pathname === "/api/integrations" && request.method === "GET") {
        const [textToSpeech, ai] = await Promise.all([tts.refreshHealth(), aiStatus()]);
        sendJson(response, 200, { ...integrations.getIntegrationStatus(), textToSpeech, ai });
        return true;
      }
      if (pathname === "/api/chat" && request.method === "POST") {
        await handleChat(request, response, user);
        return true;
      }
      if (pathname === "/api/voice/cancel" && request.method === "POST") {
        await tts.cancel(speakerFrom(user, await readApiPayload(request)));
        sendJson(response, 200, { ok: true });
        return true;
      }
      if (pathname === "/api/voice/speech" && request.method === "POST") {
        const payload = await readApiPayload(request);
        let result;
        try {
          result = await tts.synthesize(payload.text, speakerFrom(user, payload));
        } catch (error) {
          sendVoiceUnavailable(response, error);
          return true;
        }
        sendAudio(response, result);
        return true;
      }
      if (pathname === "/api/voice/transcribe" && request.method === "POST") {
        const payload = await readApiPayload(request, 14 * 1024 * 1024);
        const audio = decodeUpload(payload.audioBase64, 10 * 1024 * 1024, "Audio");
        sendJson(response, 200, await integrations.transcribeAudio(audio, payload.mimeType, "en-IN"));
        return true;
      }
      if (pathname === "/api/profile" && request.method === "GET") {
        sendJson(response, 200, { profile: user });
        return true;
      }
      if (pathname === "/api/profile" && request.method === "PATCH") {
        const payload = await readApiPayload(request);
        payload.language = "en-IN";
        sendJson(response, 200, { profile: database.updateProfile(user.id, payload) });
        return true;
      }
      if (pathname === "/api/account" && request.method === "DELETE") {
        const payload = await readApiPayload(request);
        if (!database.verifyPassword(user.id, payload.password)) {
          sendJson(response, 401, { error: "The passphrase is incorrect." });
          return true;
        }
        database.deleteAccount(user.id);
        clearSessionCookie(request, response);
        sendJson(response, 200, { ok: true });
        return true;
      }
      if (pathname === "/api/reminders" && request.method === "GET") {
        sendJson(response, 200, database.getReminders(user.id));
        return true;
      }
      if (pathname === "/api/reminders" && request.method === "POST") {
        sendJson(response, 201, { reminder: database.createReminder(user.id, await readApiPayload(request)) });
        return true;
      }
      if (pathname === "/api/reminders/due" && request.method === "GET") {
        sendJson(response, 200, { due: database.getDueReminders(user.id) });
        return true;
      }
      const reminderMatch = pathname.match(/^\/api\/reminders\/([0-9a-f-]{36})(?:\/(resolve|pause|resume))?$/i);
      if (reminderMatch) {
        const [, reminderId, action] = reminderMatch;
        if (action === "resolve" && request.method === "POST") {
          const payload = await readApiPayload(request);
          sendJson(response, 200, database.resolveReminder(user.id, reminderId, payload.action, { minutes: payload.minutes ?? 10 }));
          return true;
        }
        if (action === "pause" && request.method === "POST") {
          sendJson(response, 200, { reminder: database.setReminderPaused(user.id, reminderId, true) });
          return true;
        }
        if (action === "resume" && request.method === "POST") {
          sendJson(response, 200, { reminder: database.setReminderPaused(user.id, reminderId, false) });
          return true;
        }
        if (!action && request.method === "PUT") {
          sendJson(response, 200, { reminder: database.updateReminder(user.id, reminderId, await readApiPayload(request)) });
          return true;
        }
        if (!action && request.method === "DELETE") {
          database.deleteReminder(user.id, reminderId);
          sendJson(response, 200, { ok: true });
          return true;
        }
        sendJson(response, 405, { error: "Method not allowed." });
        return true;
      }
      if (pathname === "/api/trusted-contact" && request.method === "GET") {
        sendJson(response, 200, { contact: database.getTrustedContact(user.id) });
        return true;
      }
      if (pathname === "/api/trusted-contact" && request.method === "PUT") {
        sendJson(response, 200, { contact: database.saveTrustedContact(user.id, await readApiPayload(request)) });
        return true;
      }
      if (pathname === "/api/trusted-contact" && request.method === "DELETE") {
        database.deleteTrustedContact(user.id);
        sendJson(response, 200, { contact: null });
        return true;
      }
      // SOS: records an in-app family alert and returns the trusted contact to show on it.
      if (pathname === "/api/sos" && request.method === "POST") {
        const payload = await readApiPayload(request);
        sendJson(response, 201, database.createSosAlert(user.id, payload.source === "voice" ? "voice" : "button"));
        return true;
      }
      if (pathname === "/api/sos" && request.method === "GET") {
        sendJson(response, 200, { alerts: database.getSosAlerts(user.id) });
        return true;
      }
      const sosMatch = pathname.match(/^\/api\/sos\/([0-9a-f-]{36})\/close$/i);
      if (sosMatch && request.method === "POST") {
        sendJson(response, 200, { alert: database.closeSosAlert(user.id, sosMatch[1]) });
        return true;
      }
      sendJson(response, 404, { error: "API endpoint not found." });
    } catch (error) {
      const status = error.statusCode || 400;
      sendJson(response, status, { error: error.message });
    }
    return true;
  }

  return false;
}

async function readJsonBody(request, limit = 24 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) {
      const error = new Error("The message is too large.");
      error.statusCode = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    const error = new Error("Request must contain valid JSON.");
    error.statusCode = 400;
    throw error;
  }
}

function decodeUpload(value, maxBytes, label) {
  if (typeof value !== "string" || !value || value.length > Math.ceil(maxBytes / 3) * 4 + 8 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    const error = new Error(`${label} upload is invalid or too large.`);
    error.statusCode = 400;
    throw error;
  }
  const buffer = Buffer.from(value, "base64");
  if (buffer.length === 0 || buffer.length > maxBytes) {
    const error = new Error(`${label} must be smaller than ${Math.floor(maxBytes / (1024 * 1024))} MB.`);
    error.statusCode = 413;
    throw error;
  }
  return buffer;
}

// Public health check. The app itself is healthy even when the optional AI is not set up.
async function handleHealth(response) {
  const ai = await aiStatus();
  sendJson(response, 200, { status: "ok", ...ai });
}

// Asks Ollama. Returns the cleaned reply, or null when the AI is down, too slow or returns nothing.
async function askOllama(language, user, messages, { searchResults = [], health = false, liveUnavailable = false, forTranslation = false } = {}) {
  const ai = await aiStatus();
  if (!ai.available) return null;
  try {
    const ollamaResponse = await fetch(`${OLLAMA_URL}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: activeModel,
        messages: [
          { role: "system", content: answers.systemPrompt(language, user.name, { search: searchResults.length > 0, health, liveUnavailable, forTranslation }) },
          ...(searchResults.length ? [{ role: "system", content: answers.formatSearchResults(searchResults) + (health ? `

${answers.HEALTH_REMINDER}` : "") }] : []),
          ...messages,
        ],
        stream: false,
        think: false, // qwen3: answer directly, without a long hidden "thinking" pass
        keep_alive: "2h",
        // About 11 word-pieces a second on this kind of CPU: the limit keeps answers well inside 30 s.
        options: { temperature: 0.4, num_predict: 160 },
      }),
      signal: AbortSignal.timeout(OLLAMA_TIMEOUT_MS),
    });
    if (!ollamaResponse.ok) {
      aiStatusCache = { checkedAt: 0, value: null };
      console.warn(`Ollama could not answer (HTTP ${ollamaResponse.status}).`);
      return null;
    }
    const result = await ollamaResponse.json();
    const reply = answers.cleanReply(result.message?.content, { health });
    return reply || null;
  } catch (error) {
    const timedOut = error.name === "TimeoutError" || error.name === "AbortError";
    if (!timedOut) aiStatusCache = { checkedAt: 0, value: null };
    console.warn(timedOut ? `Ollama took longer than ${OLLAMA_TIMEOUT_MS / 1000} s.` : `Ollama is not reachable: ${error.message}`);
    return null;
  }
}

// English versions of Telugu messages already translated in this conversation, so follow-up questions
// keep their context without translating the whole history again. In memory only, per user, and small.
const englishOf = new Map();
function rememberEnglish(userId, telugu, english) {
  const key = `${userId}\n${telugu}`;
  englishOf.delete(key);
  englishOf.set(key, english);
  if (englishOf.size > 200) englishOf.delete(englishOf.keys().next().value);
}

async function sendWeather(response, question, language, english = "") {
  const started = Date.now();
  let weather = null;
  try {
    weather = await freeSources.weatherAnswer(question, { language, english });
  } catch (error) {
    console.warn(`Weather: ${error.message}`);
  }
  sendJson(response, 200, {
    reply: weather ? weather.reply : answers.TEXT[language].weatherFailed,
    sources: weather ? weather.sources : [],
    path: weather ? "weather" : "weather-failed",
    language,
    ...(weather ? {} : { notice: "weather-failed" }),
    timings: { searchMs: Date.now() - started },
  });
}

// Open questions. Reminder and SOS commands never get here (app.js handles them with reminder-intents.js).
// The reply always comes back as 200 with `path` saying how it was made:
//   "search+ai", "ai", "search-only" (AI down: built from the snippets) or "unavailable" (both down).
async function handleChat(request, response, user) {
  let payload;
  try {
    payload = await readJsonBody(request);
  } catch (error) {
    sendJson(response, error.statusCode || 400, { error: error.message });
    return;
  }

  if (!Array.isArray(payload.messages) || payload.messages.length === 0 || payload.messages.length > 12) {
    sendJson(response, 400, { error: "Send between 1 and 12 recent messages." });
    return;
  }

  const messages = [];
  for (const item of payload.messages) {
    if (!item || !["user", "assistant"].includes(item.role) || typeof item.content !== "string" || !item.content.trim() || item.content.length > 2000) {
      sendJson(response, 400, { error: "Each message needs a valid role and text under 2,000 characters." });
      return;
    }
    messages.push({ role: item.role, content: item.content.trim() });
  }

  const latest = messages[messages.length - 1].content;
  const language = answers.replyLanguage(latest, payload.language);

  // Weather without a search key: a fixed sentence with the measured numbers, so no translation and no AI.
  if (!integrations.isSearchConfigured() && freeSources.isWeatherQuestion(latest)) {
    await sendWeather(response, latest, language);
    return;
  }

  // Telugu question: work in English and translate the answer back (IndicTrans2, then Sarvam).
  const timings = {};
  let translator = "";
  const translate = async (text, from, to, accept) => {
    const started = Date.now();
    try {
      const result = await integrations.translateBest(text, from, to, { accept });
      translator = result.translator;
      return result.text;
    } catch (error) {
      console.warn(`Telugu translation: ${error.message}`); // for example "No credits available."
      throw error;
    } finally {
      timings[to === "en-IN" ? "questionMs" : "answerMs"] = Date.now() - started;
    }
  };
  let english = null;
  let translation = "";
  if (language === "te" && integrations.isTranslationConfigured()) {
    // Telugu written in English letters ("ivala vatavaranam") is searched and asked as it was said.
    english = /[\u0C00-\u0C7F]/.test(latest) ? await answers.questionToEnglish(latest, translate) : latest;
    translation = english ? "ok" : "question-failed";
    if (english) rememberEnglish(user.id, latest, english);
    else console.warn("The Telugu question could not be translated; the answer will be in English.");
  }
  // The AI works in English only. Earlier Telugu messages are used when their English is known.
  const workMessages = [
    ...messages.slice(0, -1).flatMap((item) => {
      const content = /[\u0C00-\u0C7F]/.test(item.content) ? englishOf.get(`${user.id}\n${item.content}`) : item.content;
      return content ? [{ role: item.role, content }] : [];
    }),
    // Without a translation, small models answer a Telugu question in (wrong) Telugu unless reminded here.
    { role: "user", content: english || (language === "te" ? `${latest}\n\n${answers.ENGLISH_ONLY}` : latest) },
  ];
  const health = answers.isHealthQuestion(latest) || (english !== null && answers.isHealthQuestion(english));
  const moneySecret = answers.isMoneySecretQuestion(latest) || (english !== null && answers.isMoneySecretQuestion(english));
  // Adds the notes; on the English route it also translates the answer (the notes stay fixed Telugu text).
  const noTranslation = async () => "";
  const finish = async (reply, notes) => {
    if (language !== "te") return answers.withNotes(reply, language, notes);
    const result = await answers.answerToTelugu(reply, english ? translate : noTranslation, notes);
    if (!result.translated && english) {
      translation = "answer-failed";
      console.warn("The answer could not be translated; showing it in English.");
    }
    rememberEnglish(user.id, result.reply, reply);
    return result.reply;
  };

  // 1. Search with what the person said (about 10 s at most): the English of a Telugu question, plus the
  // Telugu itself for news and nearby places, or when English finds too little.
  let searchResults = [];
  let search = "not-needed"; // "ok" | "not-set" | "failed"
  const searchText = [];
  const live = integrations.needsWebSearch(latest) || (english !== null && integrations.needsWebSearch(english));
  const started = Date.now();
  let freeFacts = false;
  if (!integrations.isSearchConfigured() && integrations.shouldSearch(latest)) {
    search = "not-set";
    // Free sources without a key (most weather questions were already answered above).
    if (english && freeSources.isWeatherQuestion(english)) {
      await sendWeather(response, latest, language, english);
      return;
    }
    // Other live information is never guessed.
    if (live && !freeSources.isHowTo(latest) && !(english && freeSources.isHowTo(english))) {
      sendJson(response, 200, { reply: answers.TEXT[language].liveNeedsKey, notice: "live-needs-key", sources: [], path: "live-needs-key", language, search, timings });
      return;
    }
    const factText = english || (language === "en" ? latest : "");
    if (factText) {
      try {
        searchResults = await freeSources.wikipediaFacts(factText);
      } catch (error) {
        console.warn(`Wikipedia: ${error.message}`);
      }
      timings.searchMs = Date.now() - started;
      if (searchResults.length) {
        search = "ok";
        freeFacts = true;
      }
    }
  } else if (integrations.shouldSearch(latest)) {
    {
      const find = async (text, resultLanguage) => {
        const query = text.slice(0, 500);
        searchText.push(query);
        try {
          return await integrations.searchWebCached(query, resultLanguage);
        } catch (error) {
          console.warn(`Web search failed: ${error.message}`);
          return [];
        }
      };
      searchResults = await find(english || latest, english ? "en" : language);
      if (english && english !== latest && (searchResults.length < 2 || integrations.prefersTeluguResults(latest))) {
        const local = await find(latest, "te");
        searchResults = [...searchResults.slice(0, local.length ? 3 : 5), ...local.filter((item) => !searchResults.some((other) => other.link === item.link))].slice(0, 5);
      }
      search = searchResults.length ? "ok" : "failed";
      timings.searchMs = Date.now() - started;
    }
  }

  // 2. The AI (about 30 s at most), with the search results when there are some.
  const aiStarted = Date.now();
  const askOptions = { searchResults, health, liveUnavailable: live && search !== "ok", forTranslation: language === "te" };
  let aiReply = await askOllama("en", user, workMessages, askOptions);
  // Its own Telugu is never used. One more try, only when it answered quickly enough to ask again.
  if (!aiReply && language === "te" && !english && Date.now() - aiStarted < OLLAMA_TIMEOUT_MS / 2 && (await aiStatus()).available) {
    aiReply = await askOllama("en", user, [{ role: "user", content: `Question in Telugu: ${latest}\nWrite the answer in the English language, using only English letters.` }], askOptions);
  }
  timings.aiMs = Date.now() - aiStarted;
  const sources = searchResults.map(({ title, link }) => ({ title, link }));
  const extra = () => ({ ...(translation ? { translation } : {}), ...(translation && translator ? { translator } : {}), ...(search === "ok" && searchText.length ? { searchText } : {}), timings });
  if (aiReply) {
    const mayBeOutdated = search === "not-set" || search === "failed";
    const reply = await finish(aiReply, { health, mayBeOutdated, moneySecret });
    sendJson(response, 200, {
      reply,
      sources: search === "ok" ? sources : [],
      path: freeFacts ? "wikipedia+ai" : search === "ok" ? "search+ai" : "ai",
      language,
      ...(mayBeOutdated ? { search } : {}),
      ...extra(),
    });
    return;
  }

  // 3. AI down but the search worked: answer from the snippets.
  const fromSnippets = search !== "ok" ? null : english ? answers.snippetText(searchResults) : answers.answerFromSnippets(searchResults, language);
  if (fromSnippets) {
    // Without a translation these are the web pages' own words, already inside the fixed Telugu lines.
    const reply = english ? await finish(fromSnippets, { health, moneySecret, snippets: true }) : answers.withNotes(fromSnippets, language, { health, moneySecret });
    sendJson(response, 200, { reply, sources, path: freeFacts ? "wikipedia-only" : "search-only", language, ...extra() });
    return;
  }

  // 4. The AI is still being downloaded, or nothing worked: a polite message (kept out of the conversation history).
  const ai = await aiStatus();
  if (ai.gettingReady) {
    sendJson(response, 200, { reply: answers.TEXT[language].gettingReady(ai.percent), notice: "ai-getting-ready", sources: [], path: "ai-getting-ready", language });
    return;
  }
  sendJson(response, 200, { reply: answers.TEXT[language].cannotAnswer, notice: "unavailable", sources: [], path: "unavailable", language, ...(search !== "not-needed" ? { search } : {}) });
}

function serveStatic(request, response, pathname) {
  let decodedPath;
  try {
    decodedPath = decodeURIComponent(pathname);
  } catch {
    sendJson(response, 400, { error: "Invalid URL path." });
    return;
  }

  const notFound = () => {
    response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff" });
    response.end("Not found");
  };

  let filePath;
  let cacheHeaders = {};
  if (decodedPath.startsWith("/audio/")) {
    // Pre-generated voice clips: only plain file names like "welcome-to-vani.mp3" and the manifest.
    const name = decodedPath.slice("/audio/".length);
    if (!/^[a-z0-9][a-z0-9-]{0,80}\.mp3$/.test(name) && name !== "manifest.json") return notFound();
    filePath = path.join(AUDIO_DIR, name);
    cacheHeaders = { "Cache-Control": name === "manifest.json" ? "no-cache" : "public, max-age=604800" };
  } else {
    const requestedPath = decodedPath === "/" ? "/index.html" : decodedPath;
    filePath = path.resolve(ROOT, `.${requestedPath}`);
    const relativePath = path.relative(ROOT, filePath);
    if (relativePath.startsWith("..") || path.isAbsolute(relativePath) || !PUBLIC_FILES.has(relativePath)) return notFound();
    if (path.basename(filePath) === "sw.js") cacheHeaders = { "Service-Worker-Allowed": "/", "Cache-Control": "no-cache" };
  }

  fs.stat(filePath, (error, stat) => {
    if (error || !stat.isFile()) return notFound();
    const contentType = MIME_TYPES[path.extname(filePath).toLowerCase()] || "application/octet-stream";
    // Text files (HTML, JS, CSS, JSON) are sent gzip-compressed when the browser accepts it:
    // about four times smaller, which matters on phones and over a tunnel.
    const gzipped = /^(?:text\/|application\/(?:json|manifest\+json)|image\/svg)/.test(contentType)
      && /\bgzip\b/.test(String(request.headers["accept-encoding"] || ""))
      ? gzipCached(filePath, stat)
      : null;
    response.writeHead(200, {
      "Content-Type": contentType,
      "Content-Length": gzipped ? gzipped.length : stat.size,
      ...(gzipped ? { "Content-Encoding": "gzip" } : {}),
      Vary: "Accept-Encoding",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "strict-origin-when-cross-origin",
      "Permissions-Policy": "microphone=(self), camera=(), geolocation=(self)",
      ...(isHttpsRequest(request) ? { "Strict-Transport-Security": "max-age=31536000" } : {}),
      ...cacheHeaders,
      "Content-Security-Policy": "default-src 'self'; connect-src 'self'; img-src 'self' data:; media-src 'self' blob:; style-src 'self'; script-src 'self'; worker-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
    });
    if (request.method === "HEAD") {
      response.end();
      return;
    }
    if (gzipped) response.end(gzipped);
    else fs.createReadStream(filePath).pipe(response);
  });
}

// Compressed copies of the few public text files, rebuilt when a file changes.
const gzipCache = new Map();
function gzipCached(filePath, stat) {
  const cached = gzipCache.get(filePath);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached.data;
  try {
    const data = zlib.gzipSync(fs.readFileSync(filePath), { level: 9 });
    gzipCache.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, data });
    return data;
  } catch {
    return null;
  }
}

async function handleRequest(request, response) {
  let url;
  try {
    url = new URL(request.url, `http://${request.headers.host || "localhost"}`);
  } catch {
    sendJson(response, 400, { error: "Invalid request URL." });
    return;
  }

  if (url.pathname === "/api/health") {
    if (request.method !== "GET") {
      sendJson(response, 405, { error: "Method not allowed." });
      return;
    }
    await handleHealth(response);
    return;
  }
  if (await handleAccountApi(request, response, url.pathname, url)) return;
  if (!["GET", "HEAD"].includes(request.method)) {
    sendJson(response, 405, { error: "Method not allowed." });
    return;
  }
  serveStatic(request, response, url.pathname);
}

// One bad request must never stop the server for everyone else.
const server = http.createServer((request, response) => {
  handleRequest(request, response).catch((error) => {
    console.error(`${request.method} ${String(request.url).split("?")[0]} failed: ${error.message}`);
    if (response.headersSent) response.destroy();
    else sendJson(response, 500, { error: "Something went wrong on the server. Please try again." });
  });
});

server.listen(PORT, HOST, async () => {
  console.log(`SAHAYA is running at http://${HOST}:${PORT}`);
  // Optional services: report what is set up, never fail because of them.
  const [voice, ai] = await Promise.all([tts.refreshHealth({ force: true }), aiStatus()]);
  const voiceList = voice.providers.map((provider) => `${provider.label}${provider.available === false ? " (not reachable)" : ""}`);
  console.log(`Voice: ${[...voiceList, ...(voice.browserFallback ? ["browser speech"] : [])].join(" -> ") || "none"}`);
  console.log(`AI chat (${ai.off ? "off" : activeModel} at ${OLLAMA_URL}): ${ai.available ? "ready" : ai.off ? "switched off" : ai.gettingReady ? "getting ready" : ai.setUp ? "model not downloaded yet" : "not set up"}`);
  console.log(`Web search: ${integrations.isSearchConfigured() ? "ready" : "search key not set (weather from Open-Meteo, facts from Wikipedia)"}`);
  // Load the AI model into memory now, so the first question does not wait for it.
  if (ai.available) {
    fetch(`${OLLAMA_URL}/api/generate`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model: activeModel, keep_alive: "2h" }), signal: AbortSignal.timeout(120_000) })
      .then((response) => response.arrayBuffer()).catch(() => {});
  }
  if (!["127.0.0.1", "::1", "localhost"].includes(HOST)) {
    console.log(`Open http://localhost:${PORT} on this computer, or http://<this computer's IP>:${PORT} on the same network.`);
    console.log("This is plain HTTP: use HTTPS (see DEPLOY.md) before exposing it to the internet. Phones need HTTPS for the microphone.");
  }
});

server.on("error", (error) => {
  console.error(`SAHAYA could not start: ${error.message}`);
  process.exitCode = 1;
});

// Docker and process managers stop the app with SIGTERM: finish open requests, then exit.
process.on("SIGTERM", () => {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
});