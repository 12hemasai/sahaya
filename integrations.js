"use strict";

// SARVAM_API_BASE is only changed by the API tests, which point it at a fake Sarvam server.
const SARVAM_API_BASE = process.env.SARVAM_API_BASE || "https://api.sarvam.ai";
const SARVAM_TRANSLATE_MODEL = "sarvam-translate:v1"; // formal style; at most 2,000 characters per request
const TRANSLATE_MAX_CHARS = 1900;
// SERPAPI_ENDPOINT is only changed by the API tests, which point it at a fake search server.
const SERPAPI_ENDPOINT = process.env.SERPAPI_ENDPOINT || "https://serpapi.com/search.json";
const SEARCH_TIMEOUT_MS = Number.parseInt(process.env.SEARCH_TIMEOUT_MS || "", 10) || 10_000;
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

// Video-only pages have no text to answer from.
const VIDEO_SITES = /(?:^|\.)(?:youtube\.com|youtu\.be|youtube-nocookie\.com|vimeo\.com|dailymotion\.com|tiktok\.com|instagram\.com|moj\.(?:com|in)|sharechat\.com)$/i;
function isVideoResult(link) {
  return VIDEO_SITES.test(link.hostname) || /(?:^|\.)facebook\.com$/i.test(link.hostname) && /\/(?:watch|reel|videos?)\b/i.test(link.pathname);
}

function providerKeyError(provider, variable) {
  return new IntegrationError(`${provider} is not configured. Add ${variable} to .env and restart the server.`, 503);
}

// language: "te" (Telugu results first) or "en".
async function searchWeb(query, language = "en", fetchImpl = fetch) {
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
    hl: language === "te" ? "te" : "en",
    num: "10", // some are dropped below; at most five are used
  });
  let response;
  try {
    response = await fetchImpl(url, { signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS) });
  } catch (error) {
    throw new IntegrationError(error.name === "TimeoutError" ? "Search timed out." : "Could not connect to SerpAPI.");
  }
  const payload = await readJson(response, "SerpAPI");
  const results = Array.isArray(payload.organic_results) ? payload.organic_results : [];
  return results.flatMap((item) => {
    if (!item || typeof item.title !== "string" || typeof item.link !== "string") return [];
    let link;
    try {
      link = new URL(item.link);
    } catch {
      return [];
    }
    if (!["http:", "https:"].includes(link.protocol) || isVideoResult(link)) return [];
    return [{
      title: item.title.slice(0, 240),
      link: link.toString(),
      snippet: typeof item.snippet === "string" ? item.snippet.slice(0, 800) : "",
    }];
  }).slice(0, 5);
}

// Cuts long text into pieces the translate API accepts, at sentence ends (or spaces) where possible.
function splitForTranslation(text, limit = TRANSLATE_MAX_CHARS) {
  const pieces = [];
  let rest = String(text || "").replace(/\s+/g, " ").trim();
  while (rest.length > limit) {
    const part = rest.slice(0, limit);
    const sentenceEnd = Math.max(part.lastIndexOf(". "), part.lastIndexOf("? "), part.lastIndexOf("! "), part.lastIndexOf("। "));
    const space = part.lastIndexOf(" ");
    const cut = sentenceEnd > limit / 3 ? sentenceEnd + 1 : space > 0 ? space : limit;
    pieces.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) pieces.push(rest);
  return pieces;
}

// Sarvam text translation between te-IN and en-IN (docs.sarvam.ai: POST /translate).
// The whole text shares one time limit (10 s by default). Throws IntegrationError on any failure.
async function translateText(text, source, target, fetchImpl = fetch, timeoutMs = Number.parseInt(process.env.SARVAM_TRANSLATE_TIMEOUT_MS || "", 10) || 10_000) {
  if (!isSarvamConfigured()) throw providerKeyError("Sarvam translation", "SARVAM_API_KEY");
  const pieces = splitForTranslation(text);
  if (!pieces.length) throw new IntegrationError("There is no text to translate.", 400);
  const signal = AbortSignal.timeout(timeoutMs);
  const translated = [];
  for (const input of pieces) {
    let response;
    try {
      response = await fetchImpl(`${SARVAM_API_BASE}/translate`, {
        method: "POST",
        headers: { "api-subscription-key": process.env.SARVAM_API_KEY.trim(), "Content-Type": "application/json" },
        body: JSON.stringify({
          input,
          source_language_code: source,
          target_language_code: target,
          model: SARVAM_TRANSLATE_MODEL,
          mode: "formal",
          numerals_format: "international",
        }),
        signal,
      });
    } catch (error) {
      throw new IntegrationError(error.name === "TimeoutError" || error.name === "AbortError" ? "Sarvam translation timed out." : "Could not connect to Sarvam translation.");
    }
    let payload;
    try {
      payload = await readJson(response, "Sarvam translation");
    } catch (error) {
      if (signal.aborted) throw new IntegrationError("Sarvam translation timed out.");
      throw error;
    }
    if (typeof payload.translated_text !== "string" || !payload.translated_text.trim()) throw new IntegrationError("Sarvam did not return a translation.");
    translated.push(payload.translated_text.trim());
  }
  return translated.join(" ");
}

// ----- Translation: the free local IndicTrans2 service first, then Sarvam -----
// A translator that just failed is skipped for a while, so answers are not delayed again and again.
const translatorDownUntil = { indictrans2: 0, sarvam: 0 };

function localTranslateUrl() {
  return String(process.env.LOCAL_TTS_URL || "").trim().replace(/\/+$/, "");
}

function isTranslationConfigured() {
  return Boolean(localTranslateUrl()) || isSarvamConfigured();
}

// IndicTrans2 runs inside the voice service (tts-service, POST /translate).
async function translateLocal(text, source, target, fetchImpl = fetch, timeoutMs = Number.parseInt(process.env.LOCAL_TRANSLATE_TIMEOUT_MS || "", 10) || 25_000) {
  const url = localTranslateUrl();
  if (!url) throw new IntegrationError("The local translator is not configured.", 503);
  const signal = AbortSignal.timeout(timeoutMs);
  let response;
  try {
    response = await fetchImpl(`${url}/translate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: String(text).trim().slice(0, 4000), source, target }),
      signal,
    });
  } catch (error) {
    throw new IntegrationError(error.name === "TimeoutError" || error.name === "AbortError" ? "The local translator timed out." : "Could not connect to the local translator.");
  }
  let payload = null;
  try { payload = await response.json(); } catch { /* handled below */ }
  if (!response.ok) throw new IntegrationError(`The local translator is not ready (HTTP ${response.status}).`, 503);
  if (typeof payload?.translated_text !== "string" || !payload.translated_text.trim()) throw new IntegrationError("The local translator returned nothing.");
  return payload.translated_text.trim();
}

// Returns { text, translator }. Throws only when no translator works. `accept` can refuse a result
// (wrong script, a lost number), and then the next translator is tried.
async function translateBest(text, source, target, { accept = () => true, fetchImpl = fetch, now = Date.now } = {}) {
  const failures = [];
  const order = [
    ["indictrans2", Boolean(localTranslateUrl()), () => translateLocal(text, source, target, fetchImpl)],
    ["sarvam", isSarvamConfigured(), () => translateText(text, source, target, fetchImpl)],
  ];
  for (const [translator, configured, run] of order) {
    if (!configured) continue;
    if (now() < translatorDownUntil[translator]) {
      failures.push(`${translator}: skipped after a recent failure`);
      continue;
    }
    try {
      const translated = await run();
      if (accept(translated)) return { text: translated, translator };
      failures.push(`${translator}: result refused`);
    } catch (error) {
      failures.push(`${translator}: ${error.message}`);
      // No credits does not fix itself quickly; the local service may only be starting.
      translatorDownUntil[translator] = now() + (translator === "sarvam" ? 10 * 60_000 : /Could not connect/.test(error.message) ? 2 * 60_000 : 15_000);
    }
  }
  throw new IntegrationError(`No translation. ${failures.join(" | ") || "Nothing is configured."}`, 503);
}

function resetTranslators() {
  translatorDownUntil.indictrans2 = 0;
  translatorDownUntil.sarvam = 0;
}

// Sarvam speaks Telugu text with a Telugu voice; everything else keeps the English voice.
function sarvamVoice(text, env = process.env) {
  const model = env.SARVAM_TTS_MODEL || "bulbul:v4-flash";
  if (/[\u0C00-\u0C7F]/.test(text)) return { model, language: "te-IN", speaker: model === "bulbul:v3" ? "kavitha" : "kavitha_te_narration" };
  return { model, language: ENGLISH_LOCALE, speaker: env.SARVAM_TTS_EN_SPEAKER || "meera" };
}

// The same question within 30 minutes uses the stored results: SerpAPI's free searches are limited.
const SEARCH_CACHE_MS = 30 * 60_000;
const searchCache = new Map(); // key -> { at, results }

async function searchWebCached(query, language = "en", { fetchImpl = fetch, now = Date.now } = {}) {
  const key = `${language}\n${String(query || "").toLowerCase().replace(/[\s?.!,।]+/g, " ").trim()}`;
  const stored = searchCache.get(key);
  if (stored && now() - stored.at < SEARCH_CACHE_MS) return stored.results;
  const results = await searchWeb(query, language, fetchImpl);
  if (results.length) {
    searchCache.delete(key);
    searchCache.set(key, { at: now(), results });
    if (searchCache.size > 200) searchCache.delete(searchCache.keys().next().value);
  }
  return results;
}

async function synthesizeSpeech(text, _language = ENGLISH_LOCALE, fetchImpl = fetch) {
  if (typeof text !== "string" || !text.trim() || text.length > 2500) {
    throw new IntegrationError("Text to speak must be between 1 and 2,500 characters.", 400);
  }
  if (!isSarvamConfigured()) throw providerKeyError("Sarvam voice", "SARVAM_API_KEY");
  const voice = sarvamVoice(text);

  let response;
  try {
    response = await fetchImpl(`${SARVAM_API_BASE}/text-to-speech`, {
      method: "POST",
      headers: { "api-subscription-key": process.env.SARVAM_API_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({
        text: text.trim(),
        language_code: voice.language,
        model: voice.model,
        speaker: voice.speaker,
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

// ----- Does this question need live information (a web search)? -----
// English, Telugu script and Telugu written in English letters ("ivala vatavaranam"). General
// questions ("What is diabetes?", "వాట్సాప్‌లో ఫోటో ఎలా పంపాలి?") are answered by the AI alone.
const LIVE_INFO_ENGLISH = new RegExp(String.raw`\b(?:${[
  "today'?s?", "tonight", "tomorrow'?s?", "yesterday'?s?", "now", "right now", "currently", "current", "latest", "recent", "this week",
  "news", "headlines?", "weather", "forecast", "temperature (?:in|at|today|outside|now)", "rain(?:s|ing|fall|y)?", "cyclone",
  "prices?", "cost of", "rates? of", "gold", "silver", "petrol", "diesel", "lpg", "cylinder price",
  "trains?", "buses", "bus", "flights?", "pnr", "holidays?",
  "scores?", "cricket", "elections?", "sensex", "nifty", "stock market", "share price",
  "near me", "nearby", "open now", "search for", "look up",
].join("|")})\b`, "i");
// Telugu words must start a word: "ధర" (price) must not match inside "ధరించాలా" (should I wear).
const TELUGU_WORD_START = String.raw`(?<![ఀ-౿])`;
const LIVE_INFO_TELUGU = new RegExp(`${TELUGU_WORD_START}(?:${[
  "ఈరోజు", "ఈ రోజు", "ఇవాళ", "ఇవ్వాళ", "ఇప్పుడు", "ప్రస్తుతం", "రేపు", "నిన్న", "ఈ వారం",
  "వార్త", "న్యూస్", "వాతావరణ", "వర్ష", "తుఫాను", "ఉష్ణోగ్రత",
  "ధర(?:లు|ల|కు|కి)?(?![\\u0C00-\\u0C7F])", "రేటు", "బంగారం", "బంగారు", "వెండి", "పెట్రోల్", "డీజిల్", "గ్యాస్ సిలిండర్",
  "రైలు", "రైళ్ల", "ట్రైన్", "బస్సు", "బస్సుల", "బస్ ", "ఫ్లైట్", "సెలవు",
  "స్కోర్", "క్రికెట్", "ఎన్నిక", "దగ్గరలో", "దగ్గర్లో", "దగ్గరలోని", "సమీపంలో", "దగ్గర ఉన్న", "వెతుకు",
].join("|")})`);
const LIVE_INFO_TRANSLITERATED = new RegExp(String.raw`\b(?:${[
  "ivala", "ivvala", "eeroju", "ee roju", "ippudu", "prasthutham", "repu", "ninna",
  "vartalu", "varthalu", "vaartalu", "vaarthalu", "vatavaranam", "vaatavaranam", "varsham",
  "dhara", "dharalu", "dhar", "bangaram", "bangaaram", "rail", "railu", "bassu", "selavu", "selavulu",
  "daggaralo", "daggarlo", "dagarlo", "sameepamlo",
].join("|")})\b`, "i");

// Greetings, thanks and chit-chat are never searched; every other question is.
const SMALL_TALK = new RegExp([
  String.raw`^(?:(?:hi+|hello|hey|namaste|namaskaram|good (?:morning|afternoon|evening|night)|thanks?(?: you)?(?: so much| very much)?|ok(?:ay)?|yes|no|bye|goodbye|see you|welcome|vani|sahaya|garu|dear|please|how are you(?: today)?|how do you do|who are you|what(?:'s| is) your name|what can you do|are you there|can you hear me|nice|very good|great|super|i(?:'m| am) (?:fine|good|ok|okay|happy|sad|bored|lonely|tired))[\s,.!?]*)+$`,
  String.raw`\b(?:tell|say|sing)\b.{0,20}\b(?:story|joke|song|poem|riddle)\b`,
  String.raw`^(?:(?:హాయ్|హలో|నమస్తే|నమస్కారం|శుభోదయం|శుభ రాత్రి|శుభరాత్రి|ధన్యవాదాలు|థాంక్స్|థాంక్యూ|సరే|అవును|కాదు|వాణి|సహాయ|గారు|అమ్మా|బాగున్నావా|బాగున్నారా|ఎలా ఉన్నావు|ఎలా ఉన్నారు|నువ్వు ఎవరు|మీరు ఎవరు|నీ పేరు ఏమిటి|నీ పేరు ఏంటి|మీ పేరు ఏమిటి|నేను బాగున్నాను|నాకు బోర్ కొడుతోంది|ఒంటరిగా ఉంది|వినిపిస్తోందా|బాగుంది|చాలా బాగుంది)[\s,.!?]*)+$`,
  "(?:కథ|జోక్|పాట|పద్యం|పొడుపు కథ)\\s*(?:ఒకటి\\s*)?(?:చెప్పు|చెప్పండి|పాడు|పాడండి)",
  String.raw`^(?:(?:namaste|namaskaram|dhanyavadalu|bagunnava|bagunnara|ela unnavu|ela unnaru|nuvvu evaru|nee peru enti|mee peru enti|sare|avunu)[\s,.!?]*)+$`,
].join("|"), "i");

function shouldSearch(message) {
  const text = String(message || "").trim();
  return /[\p{L}\p{N}]{2,}/u.test(text) && !SMALL_TALK.test(text);
}

// News and "near me" questions: Telugu pages are often the better local results.
function prefersTeluguResults(message) {
  return /(?:వార్త|న్యూస్|దగ్గర|సమీప|\bnews\b|\bnear(?:by| me)?\b|\bvartalu\b|\bdaggar)/i.test(String(message || ""));
}

function needsWebSearch(message) {
  const text = String(message || "");
  return LIVE_INFO_ENGLISH.test(text) || LIVE_INFO_TELUGU.test(text) || LIVE_INFO_TRANSLITERATED.test(text);
}

module.exports = {
  IntegrationError,
  getIntegrationStatus,
  isRealKey,
  isSarvamConfigured,
  isSearchConfigured,
  isTranslationConfigured,
  needsWebSearch,
  prefersTeluguResults,
  resetTranslators,
  searchWeb,
  searchWebCached,
  shouldSearch,
  splitForTranslation,
  synthesizeSpeech,
  transcribeAudio,
  translateBest,
  translateLocal,
  translateText,
};