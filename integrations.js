"use strict";

const SARVAM_API_BASE = "https://api.sarvam.ai";
const SERPAPI_ENDPOINT = "https://serpapi.com/search.json";
const ENGLISH_LOCALE = "en-IN";

class IntegrationError extends Error {
  constructor(message, statusCode = 502) {
    super(message);
    this.name = "IntegrationError";
    this.statusCode = statusCode;
  }
}

// A key counts as set only if it is not blank and not an obvious placeholder copied from .env.example
// ("your-key-here", "PASTE_SERPAPI_KEY_HERE", "<key>", "changeme"), so a copied example file never
// breaks the zero-key setup. Keep in step with is_real_key() in tts-service/app.py.
function isRealKey(value) {
  const key = String(value ?? "").trim();
  return Boolean(key) && !/^(?:your|paste)[-_]|[-_]here$|^<.*>$|^(?:changeme|placeholder|xxx+)$/i.test(key);
}

function isSarvamConfigured() {
  return isRealKey(process.env.SARVAM_API_KEY);
}

function isSearchConfigured() {
  return isRealKey(process.env.SERPAPI_API_KEY);
}

function getIntegrationStatus() {
  return {
    search: { configured: isSearchConfigured(), provider: "SerpAPI" },
    speechToText: { configured: isSarvamConfigured(), provider: "Sarvam Saaras v4", language: ENGLISH_LOCALE, mode: "short audio upload, not realtime streaming" },
    textToSpeech: { configured: isSarvamConfigured(), provider: "Sarvam Bulbul v4 Flash", language: ENGLISH_LOCALE },
  };
}

async function readJson(response, provider) {
  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new IntegrationError(`${provider} returned an invalid response.`);
  }
  if (!response.ok) {
    const message = payload.error?.message || payload.error || payload.message;
    const statusCode = response.status === 401 || response.status === 403 ? 502
      : response.status === 429 ? 503
        : response.status >= 400 && response.status < 500 ? 422 : 502;
    throw new IntegrationError(
      typeof message === "string" ? `${provider} error: ${message}` : `${provider} request failed (HTTP ${response.status}).`,
      statusCode,
    );
  }
  return payload;
}

function providerKeyError(provider, variable) {
  return new IntegrationError(`${provider} is not configured. Add ${variable} to .env and restart the server.`, 503);
}

async function searchWeb(query, _language = ENGLISH_LOCALE, fetchImpl = fetch) {
  if (typeof query !== "string" || !query.trim() || query.trim().length > 500) {
    throw new IntegrationError("Search query must be 500 characters or fewer.", 400);
  }
  const apiKey = isSearchConfigured() ? process.env.SERPAPI_API_KEY.trim() : "";
  if (!apiKey) throw providerKeyError("SerpAPI search", "SERPAPI_API_KEY");

  const url = new URL(SERPAPI_ENDPOINT);
  url.search = new URLSearchParams({
    api_key: apiKey,
    engine: "google",
    q: query.trim(),
    gl: "in",
    hl: "en",
    num: "5",
  });
  let response;
  try {
    response = await fetchImpl(url, { signal: AbortSignal.timeout(15_000) });
  } catch (error) {
    throw new IntegrationError(error.name === "TimeoutError" ? "Search timed out." : "Could not connect to SerpAPI.");
  }
  const payload = await readJson(response, "SerpAPI");
  const results = Array.isArray(payload.organic_results) ? payload.organic_results : [];
  return results.slice(0, 5).flatMap((item) => {
    if (!item || typeof item.title !== "string" || typeof item.link !== "string") return [];
    let link;
    try {
      link = new URL(item.link);
    } catch {
      return [];
    }
    if (!["http:", "https:"].includes(link.protocol)) return [];
    return [{
      title: item.title.slice(0, 240),
      link: link.toString(),
      snippet: typeof item.snippet === "string" ? item.snippet.slice(0, 800) : "",
    }];
  });
}

async function synthesizeSpeech(text, _language = ENGLISH_LOCALE, fetchImpl = fetch) {
  if (typeof text !== "string" || !text.trim() || text.length > 2500) {
    throw new IntegrationError("Text to speak must be between 1 and 2,500 characters.", 400);
  }
  if (!isSarvamConfigured()) throw providerKeyError("Sarvam voice", "SARVAM_API_KEY");
  const speaker = process.env.SARVAM_TTS_EN_SPEAKER || "meera";

  let response;
  try {
    response = await fetchImpl(`${SARVAM_API_BASE}/text-to-speech`, {
      method: "POST",
      headers: { "api-subscription-key": process.env.SARVAM_API_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({
        text: text.trim(),
        language_code: ENGLISH_LOCALE,
        model: process.env.SARVAM_TTS_MODEL || "bulbul:v4-flash",
        speaker,
        pace: 0.88,
        output_audio_codec: "wav",
      }),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (error) {
    throw new IntegrationError(error.name === "TimeoutError" ? "Sarvam voice request timed out." : "Could not connect to Sarvam voice.");
  }
  const payload = await readJson(response, "Sarvam voice");
  if (!Array.isArray(payload.audios) || typeof payload.audios[0] !== "string") {
    throw new IntegrationError("Sarvam did not return audio.");
  }
  const audio = Buffer.from(payload.audios[0], "base64");
  if (!audio.length || audio.length > 12 * 1024 * 1024) throw new IntegrationError("Sarvam returned invalid audio.");
  return audio;
}

async function transcribeAudio(audio, mimeType, _language = ENGLISH_LOCALE, fetchImpl = fetch) {
  if (!Buffer.isBuffer(audio) || audio.length === 0 || audio.length > 10 * 1024 * 1024) {
    throw new IntegrationError("Audio must be 10 MB or smaller.", 400);
  }
  if (!isSarvamConfigured()) throw providerKeyError("Sarvam speech recognition", "SARVAM_API_KEY");
  const supportedMime = /^audio\/(?:wav|mpeg|mp3|aac|ogg|opus|flac|webm|mp4|x-wav)(?:;.*)?$/i.test(mimeType);
  if (!supportedMime) throw new IntegrationError("Send an audio file in a supported format.", 400);

  const form = new FormData();
  form.append("file", new Blob([audio], { type: mimeType.split(";")[0] }), `voice.${mimeType.includes("webm") ? "webm" : mimeType.includes("wav") ? "wav" : "audio"}`);
  form.append("model", "saaras:v4");
  form.append("mode", "transcribe");
  form.append("language_code", ENGLISH_LOCALE);

  let response;
  try {
    response = await fetchImpl(`${SARVAM_API_BASE}/speech-to-text`, {
      method: "POST",
      headers: { "api-subscription-key": process.env.SARVAM_API_KEY },
      body: form,
      signal: AbortSignal.timeout(35_000),
    });
  } catch (error) {
    throw new IntegrationError(error.name === "TimeoutError" ? "Speech recognition timed out." : "Could not connect to Sarvam speech recognition.");
  }
  const payload = await readJson(response, "Sarvam speech recognition");
  if (typeof payload.transcript !== "string") throw new IntegrationError("Sarvam did not return a transcript.");
  return { transcript: payload.transcript, language: ENGLISH_LOCALE };
}

function needsWebSearch(message) {
  return /\b(current|currently|latest|recent|today|news|weather|price|search for|look up)\b/i.test(message);
}

module.exports = {
  IntegrationError,
  getIntegrationStatus,
  isRealKey,
  isSarvamConfigured,
  isSearchConfigured,
  needsWebSearch,
  searchWeb,
  synthesizeSpeech,
  transcribeAudio,
};