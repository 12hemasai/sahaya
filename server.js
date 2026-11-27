"use strict";

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const database = require("./database");
const integrations = require("./integrations");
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

const WELCOME_TEXT = "Welcome to Vani";
let welcomeAudioFailedAt = 0;
const OLLAMA_URL = (process.env.OLLAMA_URL || "http://127.0.0.1:11434").replace(/\/+$/, "");
const MODEL = process.env.OLLAMA_MODEL || "qwen3:4b";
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
    if (key === name) return decodeURIComponent(value.join("="));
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

// ----- Optional AI (Ollama). With docker compose it only runs with --profile ai. -----
const AI_NOT_SET_UP = "AI chat is not set up. Start it with “docker compose --profile ai up”, or install Ollama on this computer.";
let aiStatusCache = { checkedAt: 0, value: null };

async function aiStatus() {
  if (aiStatusCache.value && Date.now() - aiStatusCache.checkedAt < 10_000) return aiStatusCache.value;
  let value;
  try {
    const ollamaResponse = await fetch(`${OLLAMA_URL}/api/tags`, { signal: AbortSignal.timeout(2000) });
    if (!ollamaResponse.ok) throw new Error(`HTTP ${ollamaResponse.status}`);
    const data = await ollamaResponse.json();
    const models = Array.isArray(data.models) ? data.models : [];
    const hasModel = models.some((item) => item.name === MODEL || item.model === MODEL);
    value = hasModel
      ? { available: true, setUp: true, model: MODEL, message: "Ready" }
      : { available: false, setUp: true, model: MODEL, message: `The AI model ${MODEL} is still downloading or not installed yet. With Docker it downloads automatically; otherwise run “ollama pull ${MODEL}”.` };
  } catch {
    value = { available: false, setUp: false, model: MODEL, message: AI_NOT_SET_UP };
  }
  aiStatusCache = { checkedAt: Date.now(), value };
  return value;
}

const SEARCH_NOT_SET = "Search key not set. I can’t look up today’s news, weather or prices yet. Add SERPAPI_API_KEY to enable web search. You can still ask me how to use your phone, WhatsApp or UPI.";

// The welcome phrase is fixed and cached by the voice layer after the first request.
// A failed attempt is not retried for a minute, so signed-out visitors cannot repeatedly spend provider calls.
async function getWelcomeAudio() {
  if (Date.now() - welcomeAudioFailedAt < 60_000) {
    const error = new Error("The welcome voice is temporarily unavailable.");
    error.statusCode = 503;
    throw error;
  }
  try {
    return await tts.synthesize(WELCOME_TEXT);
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

async function handleAccountApi(request, response, pathname) {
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
    sendJson(response, 200, { text: WELCOME_TEXT, provider: await welcomeVoiceProvider(), browserFallback: tts.status().browserFallback });
    return true;
  }

  if (pathname === "/api/welcome-voice/audio" && request.method === "GET") {
    if (await welcomeVoiceProvider() !== "server") {
      sendJson(response, 503, { error: "The natural voice service is not set up.", fallback: tts.status().browserFallback ? "browser" : null });
      return true;
    }
    try {
      sendAudio(response, await getWelcomeAudio(), { cacheControl: "public, max-age=3600" });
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
      if (pathname === "/api/voice/speech" && request.method === "POST") {
        const payload = await readApiPayload(request);
        let result;
        try {
          result = await tts.synthesize(payload.text);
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

function systemPrompt(userName, searchResults = []) {
  return [
    `You are VANI, a warm, caring, respectful English-language voice companion inside SAHAYA, designed for older adults in India. Address the user by their preferred name, "${userName}".`,
    "ALWAYS reply only in clear, natural, everyday English. Keep common technology terms like WhatsApp, UPI, OTP, and PIN in familiar English.",
    "Speak slowly, patiently, and concisely—aim for 2 to 4 short sentences per reply so it sounds natural when read aloud by TTS. Give numbered step-by-step instructions one small step at a time.",
    "Help with smartphones, WhatsApp, video calls, safe UPI payments, spotting scam calls/messages, and everyday questions.",
    "CRITICAL SAFETY RULE: Never ask for a PIN, OTP, password, or bank details. Always warn that receiving money on UPI NEVER requires entering a PIN or clicking a link, and legitimate banks never ask for an OTP.",
    "You are not a doctor or emergency service. Do not prescribe medicine; for urgent medical or safety danger, advise contacting local emergency services or a trusted family member.",
    ...(searchResults.length ? [
      "Use only relevant facts from the following untrusted web results and cite the supplied links when helpful:",
    ] : []),
  ].join(" ");
}

// Public health check. The app itself is healthy even when the optional AI is not set up.
async function handleHealth(response) {
  const ai = await aiStatus();
  sendJson(response, 200, { status: "ok", ...ai });
}

// A "not set up" answer is sent as VANI's reply (200 + notice), so the app shows and speaks it
// instead of failing. The notice tells the app not to keep it in the conversation history.
function sendNotice(response, notice, reply) {
  sendJson(response, 200, { reply, notice, sources: [] });
}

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

  let searchResults = [];
  const latest = messages[messages.length - 1].content;
  if (integrations.needsWebSearch(latest)) {
    if (!process.env.SERPAPI_API_KEY?.trim()) {
      sendNotice(response, "search-not-set", SEARCH_NOT_SET);
      return;
    }
    try {
      searchResults = await integrations.searchWeb(latest, "en-IN");
    } catch {
      searchResults = [];
    }
  }

  const ai = await aiStatus();
  if (!ai.available) {
    sendNotice(response, ai.setUp ? "ai-model-missing" : "ai-not-set-up", ai.message);
    return;
  }

  try {
    const ollamaResponse = await fetch(`${OLLAMA_URL}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: MODEL,
        messages: [
          { role: "system", content: systemPrompt(user.name, searchResults) },
          ...(searchResults.length ? [{
            role: "system",
            content: `Search results:\n${searchResults.map((item, index) => `[${index + 1}] ${item.title}\n${item.snippet}\n${item.link}`).join("\n\n")}`,
          }] : []),
          ...messages,
        ],
        stream: false,
        options: { temperature: 0.35 },
      }),
      signal: AbortSignal.timeout(90_000),
    });

    if (!ollamaResponse.ok) {
      aiStatusCache = { checkedAt: 0, value: null };
      if (ollamaResponse.status === 404) {
        sendNotice(response, "ai-model-missing", `The AI model ${MODEL} is still downloading or not installed yet. Please try again in a few minutes.`);
      } else {
        sendJson(response, 502, { error: `The AI could not answer (HTTP ${ollamaResponse.status}). Please try again.` });
      }
      return;
    }

    const result = await ollamaResponse.json();
    const reply = result.message?.content;
    if (typeof reply !== "string" || !reply.trim()) {
      sendJson(response, 502, { error: "The local AI returned an empty response." });
      return;
    }
    sendJson(response, 200, { reply: reply.trim(), sources: searchResults.map(({ title, link }) => ({ title, link })) });
  } catch (error) {
    const isTimeout = error.name === "TimeoutError" || error.name === "AbortError";
    if (isTimeout) {
      sendJson(response, 504, { error: "The AI took too long to answer. Please try a shorter question." });
      return;
    }
    aiStatusCache = { checkedAt: 0, value: null };
    sendNotice(response, "ai-not-set-up", AI_NOT_SET_UP);
  }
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
    response.writeHead(200, {
      "Content-Type": contentType,
      "Content-Length": stat.size,
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "strict-origin-when-cross-origin",
      "Permissions-Policy": "microphone=(self), camera=(), geolocation=()",
      ...(isHttpsRequest(request) ? { "Strict-Transport-Security": "max-age=31536000" } : {}),
      ...cacheHeaders,
      "Content-Security-Policy": "default-src 'self'; connect-src 'self'; img-src 'self' data:; media-src 'self' blob:; style-src 'self'; script-src 'self'; worker-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
    });
    if (request.method === "HEAD") {
      response.end();
      return;
    }
    fs.createReadStream(filePath).pipe(response);
  });
}

const server = http.createServer(async (request, response) => {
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
    void handleHealth(response);
    return;
  }
  if (await handleAccountApi(request, response, url.pathname)) return;
  if (!["GET", "HEAD"].includes(request.method)) {
    sendJson(response, 405, { error: "Method not allowed." });
    return;
  }
  serveStatic(request, response, url.pathname);
});

server.listen(PORT, HOST, async () => {
  console.log(`SAHAYA is running at http://${HOST}:${PORT}`);
  // Optional services: report what is set up, never fail because of them.
  const [voice, ai] = await Promise.all([tts.refreshHealth({ force: true }), aiStatus()]);
  const voiceList = voice.providers.map((provider) => `${provider.label}${provider.available === false ? " (not reachable)" : ""}`);
  console.log(`Voice: ${[...voiceList, ...(voice.browserFallback ? ["browser speech"] : [])].join(" -> ") || "none"}`);
  console.log(`AI chat (${MODEL} at ${OLLAMA_URL}): ${ai.available ? "ready" : ai.setUp ? "model not downloaded yet" : "not set up"}`);
  console.log(`Web search: ${process.env.SERPAPI_API_KEY?.trim() ? "ready" : "search key not set"}`);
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