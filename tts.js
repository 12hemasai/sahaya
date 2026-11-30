"use strict";

// Server-side text-to-speech layer.
//
// Providers are tried in order, and the first one that succeeds is used:
//   1. "local":  a self-hosted voice service (tts-service/, Indic Parler-TTS) at LOCAL_TTS_URL
//   2. "sarvam": Sarvam Bulbul, when SARVAM_API_KEY is set
// If no server provider is configured or all of them fail, callers get a 503. The browser's own
// speech is used then only when SAHAYA_ALLOW_BROWSER_TTS=true (off by default: VANI always speaks
// in the Lalitha voice, and shows the text with a "voice is loading" note when that voice is busy).
//
// Generated audio is cached by provider + voice + text, in memory and (optionally) on disk,
// so repeated phrases are never generated twice.

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const integrations = require("./integrations");

const MAX_TEXT_LENGTH = 2500;
const DEFAULT_LOCAL_VOICE = "Lalitha speaks in a sweet, warm and gentle voice at a slow, calm pace. The recording is very clear and close-sounding, with no background noise.";
const EXTENSIONS = { "audio/mpeg": "mp3", "audio/wav": "wav", "audio/ogg": "ogg" };
const HEALTH_CACHE_MS = 15_000; // how long a /health result is reused
const HEALTH_RETRY_MS = 30_000; // how long a provider that is down is skipped

class TtsError extends Error {
  constructor(message, statusCode = 503) {
    super(message);
    this.name = "TtsError";
    this.statusCode = statusCode;
  }
}

function isTruthy(value) {
  return /^(1|true|yes|on)$/i.test(String(value ?? "").trim());
}

function normalizeText(text) {
  return String(text ?? "").replace(/\s+/g, " ").trim();
}

// Identifies audio by its first bytes, so a provider can never make the server send a non-audio file.
function detectAudioType(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) return null;
  if (buffer.toString("ascii", 0, 4) === "RIFF" && buffer.length >= 12 && buffer.toString("ascii", 8, 12) === "WAVE") return "audio/wav";
  if (buffer.toString("ascii", 0, 3) === "ID3") return "audio/mpeg";
  if (buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0) return "audio/mpeg";
  if (buffer.toString("ascii", 0, 4) === "OggS") return "audio/ogg";
  return null;
}

function createLocalProvider(env, fetchImpl) {
  const url = String(env.LOCAL_TTS_URL || "").trim().replace(/\/+$/, "");
  const timeoutMs = Number.parseInt(env.LOCAL_TTS_TIMEOUT_MS || "", 10) || 60_000;
  const voice = String(env.LOCAL_TTS_VOICE || "").trim() || DEFAULT_LOCAL_VOICE;
  return {
    id: "local",
    label: "Indic Parler-TTS (self-hosted)",
    voice,
    configured: Boolean(url),
    // True when the voice service answers /health. With docker compose, it only runs with --profile voice.
    async health() {
      try {
        const response = await fetchImpl(`${url}/health`, { signal: AbortSignal.timeout(2000) });
        return response.ok;
      } catch {
        return false;
      }
    },
    async synthesize(text, { session, turn } = {}) {
      let response;
      try {
        response = await fetchImpl(`${url}/synthesize`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text, voice, format: "mp3", ...(session ? { session, turn } : {}) }),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        throw new TtsError(error.name === "TimeoutError" ? "The local voice service timed out." : "Could not connect to the local voice service.");
      }
      if (response.status === 409) throw new TtsError("A newer reply replaced this one.", 409);
      if (!response.ok) throw new TtsError(`The local voice service failed (HTTP ${response.status}).`);
      const audio = Buffer.from(await response.arrayBuffer());
      const contentType = detectAudioType(audio);
      if (!contentType || audio.length > 12 * 1024 * 1024) throw new TtsError("The local voice service returned invalid audio.");
      return { audio, contentType };
    },
  };
}

function createSarvamProvider(env, fetchImpl) {
  return {
    id: "sarvam",
    label: "Sarvam Bulbul",
    voice: `${env.SARVAM_TTS_MODEL || "bulbul:v4-flash"}/${env.SARVAM_TTS_EN_SPEAKER || "meera"}/te`,
    configured: integrations.isRealKey(env.SARVAM_API_KEY),
    async synthesize(text) {
      const audio = await integrations.synthesizeSpeech(text, "en-IN", fetchImpl);
      return { audio, contentType: detectAudioType(audio) || "audio/wav" };
    },
  };
}

function createTts({
  env = process.env,
  fetchImpl = fetch,
  cacheDir = null,
  memoryLimitBytes = 32 * 1024 * 1024,
} = {}) {
  const providers = [createLocalProvider(env, fetchImpl), createSarvamProvider(env, fetchImpl)].filter((provider) => provider.configured);
  const browserFallback = isTruthy(env.SAHAYA_ALLOW_BROWSER_TTS);
  const memory = new Map(); // key -> { audio, contentType }, oldest first
  const pending = new Map(); // key -> Promise, so concurrent requests for the same phrase generate once
  const health = new Map(); // provider id -> { ok, checkedAt }
  let memoryBytes = 0;
  let diskReady = false;

  // A provider that is down (for example the voice profile is not started) is skipped for a while
  // instead of being retried on every sentence.
  function recentlyDown(provider) {
    const entry = health.get(provider.id);
    return Boolean(entry && !entry.ok && Date.now() - entry.checkedAt < HEALTH_RETRY_MS);
  }

  async function refreshHealth({ force = false } = {}) {
    await Promise.all(providers.filter((provider) => provider.health).map(async (provider) => {
      const entry = health.get(provider.id);
      if (!force && entry && Date.now() - entry.checkedAt < HEALTH_CACHE_MS) return;
      health.set(provider.id, { ok: await provider.health(), checkedAt: Date.now() });
    }));
    return status();
  }

  function cacheKey(provider, text) {
    return crypto.createHash("sha256").update(`${provider.id}\n${provider.voice}\n${text}`).digest("hex");
  }

  function rememberInMemory(key, entry) {
    if (entry.audio.length > memoryLimitBytes) return;
    if (memory.has(key)) {
      memoryBytes -= memory.get(key).audio.length;
      memory.delete(key);
    }
    memory.set(key, entry);
    memoryBytes += entry.audio.length;
    for (const [oldKey, oldEntry] of memory) {
      if (memoryBytes <= memoryLimitBytes) break;
      memory.delete(oldKey);
      memoryBytes -= oldEntry.audio.length;
    }
  }

  function readFromMemory(key) {
    const entry = memory.get(key);
    if (!entry) return null;
    memory.delete(key); // move to the newest position
    memory.set(key, entry);
    return entry;
  }

  function readFromDisk(key) {
    if (!cacheDir) return null;
    for (const [contentType, extension] of Object.entries(EXTENSIONS)) {
      try {
        const audio = fs.readFileSync(path.join(cacheDir, `${key}.${extension}`));
        if (detectAudioType(audio) === contentType) return { audio, contentType };
      } catch { /* not cached in this format */ }
    }
    return null;
  }

  function writeToDisk(key, entry) {
    if (!cacheDir) return;
    try {
      if (!diskReady) {
        fs.mkdirSync(cacheDir, { recursive: true });
        diskReady = true;
      }
      const file = path.join(cacheDir, `${key}.${EXTENSIONS[entry.contentType] || "bin"}`);
      fs.writeFileSync(`${file}.tmp`, entry.audio);
      fs.renameSync(`${file}.tmp`, file);
    } catch (error) {
      console.warn(`Could not write the voice cache: ${error.message}`);
    }
  }

  async function fromProvider(provider, text, speaker) {
    const key = cacheKey(provider, text);
    const cached = readFromMemory(key) || readFromDisk(key);
    if (cached) {
      rememberInMemory(key, cached);
      return { ...cached, provider: provider.id, cached: true };
    }
    if (!pending.has(key)) {
      pending.set(key, provider.synthesize(text, speaker)
        .then((entry) => {
          rememberInMemory(key, entry);
          writeToDisk(key, entry);
          return entry;
        })
        .finally(() => pending.delete(key)));
    }
    const entry = await pending.get(key);
    return { ...entry, provider: provider.id, cached: false };
  }

  // `speaker`: { session, turn } of the page that asked, so a newer reply can stop an older one.
  async function synthesize(rawText, speaker = {}) {
    const text = normalizeText(rawText);
    if (!text || text.length > MAX_TEXT_LENGTH) {
      throw new TtsError(`Text to speak must be between 1 and ${MAX_TEXT_LENGTH.toLocaleString("en")} characters.`, 400);
    }
    if (!providers.length) {
      throw new TtsError("No server voice is configured. Set LOCAL_TTS_URL or SARVAM_API_KEY in .env.", 503);
    }
    const failures = [];
    for (const provider of providers) {
      if (recentlyDown(provider)) {
        failures.push(`${provider.id}: not reachable`);
        continue;
      }
      try {
        const result = await fromProvider(provider, text, speaker);
        if (provider.health) health.set(provider.id, { ok: true, checkedAt: Date.now() });
        return result;
      } catch (error) {
        if (error.statusCode === 409) throw error; // stopped on purpose: the voice is fine
        if (provider.health) health.set(provider.id, { ok: false, checkedAt: Date.now() });
        failures.push(`${provider.id}: ${error.message}`);
      }
    }
    console.warn(`No server voice could speak. ${failures.join(" | ")}`);
    throw new TtsError("VANI's natural voice is not available right now.", 503);
  }

  // Stops speech still being made for this page's earlier replies. Never fails.
  async function cancel({ session, turn } = {}) {
    let url = String(env.LOCAL_TTS_URL || "").trim();
    while (url.endsWith("/")) url = url.slice(0, -1);
    if (!url || !session) return;
    try {
      await fetchImpl(`${url}/cancel`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ session, turn }), signal: AbortSignal.timeout(2000) });
    } catch { /* it finishes by itself */ }
  }

  // `ready` is true when at least one server voice is expected to work right now.
  function status() {
    const list = providers.map(({ id, label, health: hasHealthCheck }) => {
      const entry = health.get(id);
      return { id, label, available: hasHealthCheck ? (entry ? entry.ok : null) : true };
    });
    return {
      configured: providers.length > 0,
      ready: list.some((provider) => provider.available !== false),
      providers: list,
      browserFallback,
      languages: ["te-IN", "en-IN"],
    };
  }

  return { synthesize, cancel, status, refreshHealth };
}

module.exports = { createTts, detectAudioType, normalizeText, TtsError };
