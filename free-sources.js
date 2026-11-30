"use strict";

// Free live sources that need no key, used only when SERPAPI_API_KEY is not set:
//   weather       Open-Meteo (geocoding + forecast; free for non-commercial use; CC BY 4.0, shown as a link)
//   general facts English Wikipedia (search + page summary; CC BY-SA, shown as a link)
// Weather answers are fixed sentences filled with the measured numbers, in English and Telugu: no AI, so
// nothing can be invented. Everything is cached for 30 minutes and gives up after 8 seconds.

const TIMEOUT_MS = Number.parseInt(process.env.FREE_SOURCES_TIMEOUT_MS || "", 10) || 8000;
const CACHE_MS = 30 * 60_000;
// Changed only by the API tests, which point these at fakes.
const GEOCODING_URL = process.env.OPEN_METEO_GEOCODING_URL || "https://geocoding-api.open-meteo.com/v1/search";
const FORECAST_URL = process.env.OPEN_METEO_FORECAST_URL || "https://api.open-meteo.com/v1/forecast";
const WIKIPEDIA_URL = process.env.WIKIPEDIA_URL || "https://en.wikipedia.org";
// Wikimedia asks every client to say what it is. Add a contact address with WIKIPEDIA_USER_AGENT.
const USER_AGENT = String(process.env.WIKIPEDIA_USER_AGENT || "").trim() || "SahayaVoiceCompanion/1.0 (non-commercial voice companion for older adults; Node.js)";
const WEATHER_SOURCE = { title: "Weather data by Open-Meteo.com", link: "https://open-meteo.com/" };

const cache = new Map();
async function cached(key, load, now = Date.now) {
  const stored = cache.get(key);
  if (stored && now() - stored.at < CACHE_MS) return stored.value;
  const value = await load();
  if (value) {
    cache.delete(key);
    cache.set(key, { at: now(), value });
    if (cache.size > 300) cache.delete(cache.keys().next().value);
  }
  return value;
}

async function getJson(url, signal, fetchImpl, headers = {}) {
  const response = await fetchImpl(url, { signal, headers: { Accept: "application/json", "User-Agent": USER_AGENT, ...headers } });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

// ----- What kind of question is it? -----
const WEATHER = /\b(?:weather|temperature|forecast|how (?:hot|cold) is|humidity|(?:will|is) it (?:going to )?rain(?:ing)?|rain(?:ing|fall)? (?:today|tomorrow|in|now)|vatavaranam|vaatavaranam|varsham|ushnograta)\b|వాతావరణ|ఉష్ణోగ్రత|వర్షం|వర్షాలు|వాన పడ/i;
const NOT_WEATHER = /\b(?:body|fever|oven|water|fridge|ac) temperature\b|\b(?:history|meaning|definition|scientist)\b/i;
const TOMORROW = /\btomorrow\b|\brepu\b|రేపు/i;
const HOW_TO = /^\s*(?:please\s+)?(?:how (?:do|to|can|should|would)\b|can you (?:help|show|teach)|help me\b|show me how|teach me)|ఎలా\s*(?:చేయ|పంప|పెట్ట|వాడ|తెరవ|చూడ|బుక్|కట్ట|మార్చ|ఆప|తీయ|డౌన్|ఇన్|కాల్|జోడిం)|\bela\s*(?:cheyal|cheyya|pamp|vad|bet|pett)/i;

function isWeatherQuestion(text) {
  return WEATHER.test(text) && !NOT_WEATHER.test(text) && !HOW_TO.test(text);
}

function isHowTo(text) {
  return HOW_TO.test(String(text || ""));
}

// ----- Which place? Telugu names work without translation. -----
const CITIES = {
  "హైదరాబాద్": "Hyderabad", "హైదరాబాదు": "Hyderabad", "సికింద్రాబాద్": "Secunderabad", "విజయవాడ": "Vijayawada", "విశాఖపట్నం": "Visakhapatnam", "విశాఖ": "Visakhapatnam", "వైజాగ్": "Visakhapatnam",
  "గుంటూరు": "Guntur", "తిరుపతి": "Tirupati", "తిరుమల": "Tirumala", "నెల్లూరు": "Nellore", "కర్నూలు": "Kurnool", "కడప": "Kadapa", "అనంతపురం": "Anantapur", "రాజమండ్రి": "Rajahmundry", "రాజమహేంద్రవరం": "Rajahmundry",
  "కాకినాడ": "Kakinada", "ఏలూరు": "Eluru", "ఒంగోలు": "Ongole", "శ్రీకాకుళం": "Srikakulam", "విజయనగరం": "Vizianagaram", "చిత్తూరు": "Chittoor", "మచిలీపట్నం": "Machilipatnam", "తెనాలి": "Tenali", "భీమవరం": "Bhimavaram", "అమరావతి": "Amaravati",
  "వరంగల్": "Warangal", "నిజామాబాద్": "Nizamabad", "కరీంనగర్": "Karimnagar", "ఖమ్మం": "Khammam", "నల్గొండ": "Nalgonda", "నల్లగొండ": "Nalgonda", "మహబూబ్‌నగర్": "Mahbubnagar", "మహబూబ్ నగర్": "Mahbubnagar", "ఆదిలాబాద్": "Adilabad", "సిద్దిపేట": "Siddipet", "మెదక్": "Medak", "రామగుండం": "Ramagundam",
  "చెన్నై": "Chennai", "బెంగళూరు": "Bengaluru", "బెంగుళూరు": "Bengaluru", "ముంబై": "Mumbai", "ముంబయి": "Mumbai", "ఢిల్లీ": "Delhi", "దిల్లీ": "Delhi", "కోల్‌కతా": "Kolkata", "కోల్కతా": "Kolkata", "పూణే": "Pune", "పుణె": "Pune", "అహ్మదాబాద్": "Ahmedabad", "కాశీ": "Varanasi", "వారణాసి": "Varanasi", "షిర్డీ": "Shirdi",
};
const OTHER_SPELLINGS = { Visakhapatnam: ["vizag", "vishakhapatnam", "visakha"], Bengaluru: ["bangalore"], Rajahmundry: ["rajamahendravaram", "rajamundry"], Kadapa: ["cuddapah"], Varanasi: ["kashi", "kasi", "benares"], Kolkata: ["calcutta"], Pune: ["poona"], Mumbai: ["bombay"], Chennai: ["madras"], Mahbubnagar: ["mahabubnagar", "mahboobnagar"], Tirumala: ["tirumalai"], Nalgonda: ["nallagonda"], Shirdi: ["shiridi"], Anantapur: ["ananthapur", "anantapuram"], Karimnagar: ["kareemnagar"], Secunderabad: ["sikandrabad"], Kurnool: ["kurnul"], Ongole: ["ongolu"] };
const CITY_NAMES = Object.keys(CITIES).sort((a, b) => b.length - a.length);
const TELUGU_OF = Object.fromEntries(Object.entries(CITIES).reverse().map(([telugu, english]) => [english, telugu]));
const NOT_A_CITY = /^(?:the|a|my|our|your|this|that|here|today|todays|today's|tomorrow|now|right|like|is|it|outside|what|whats|what's|how|will|be|hot|cold|current|please|tell|me|about|weather|temperature|forecast|city|town|village|area|place|india|morning|evening|night|ivala|eeroju|ela|undi|repu|ki|lo|vatavaranam|vaatavaranam|varsham|going|to|rain|raining|there|any|chance|of|in|at|for|vani)$/i;

function placeFrom(question) {
  const text = String(question || "").replace(/[?!.,।]+/g, " ").replace(/\s+/g, " ").trim();
  for (const name of CITY_NAMES) if (text.includes(name)) return { name: CITIES[name], telugu: name };
  // A Telugu place that is not in the list: "…లో" ("in …"). The search may still know it.
  const inTelugu = text.match(/([ఀ-౿]{3,})లో(?![ఀ-౿])/);
  if (inTelugu && !/^(?:రోజుల్|ప్రస్తుతం|సమయం|బయట|ఇంట|ఊరి|మా|మన|దేశం|ఇండియా|రాష్ట్రం)/.test(inTelugu[1])) return { name: inTelugu[1], telugu: inTelugu[1] };
  const keep = (words) => {
    const kept = [];
    for (const word of words.trim().split(" ")) {
      if (NOT_A_CITY.test(word)) { if (kept.length) break; continue; }
      kept.push(word);
    }
    return kept.slice(0, 3).join(" ");
  };
  const english = text.match(/\b(?:in|at|for|of|near)\s+([A-Za-z][A-Za-z' -]{1,60})/i);
  let name = english ? keep(english[1]) : "";
  if (!name) {
    const before = text.match(/([A-Za-z][A-Za-z' -]{1,60}?)\s+(?:lo\s+)?(?:ivala\s+|eeroju\s+|repu\s+)?(?:weather|temperature|forecast|vatavaranam|vaatavaranam|varsham)\b/i);
    const words = before ? before[1].trim().split(" ").filter((word) => !NOT_A_CITY.test(word)) : [];
    name = words.slice(-2).join(" ");
  }
  return name ? { name, telugu: TELUGU_OF[name.charAt(0).toUpperCase() + name.slice(1).toLowerCase()] || "" } : null;
}

// ----- Weather -----
const SKY = {
  0: ["clear", "ఆకాశం నిర్మలంగా ఉంటుంది"], 1: ["mostly clear", "ఆకాశం దాదాపు నిర్మలంగా ఉంటుంది"], 2: ["partly cloudy", "కొంత మేఘావృతంగా ఉంటుంది"], 3: ["cloudy", "మేఘావృతంగా ఉంటుంది"],
  45: ["foggy", "పొగమంచు ఉంటుంది"], 48: ["foggy", "పొగమంచు ఉంటుంది"],
  51: ["light drizzle", "చిరు జల్లులు పడతాయి"], 53: ["drizzle", "జల్లులు పడతాయి"], 55: ["heavy drizzle", "జల్లులు ఎక్కువగా పడతాయి"], 56: ["freezing drizzle", "చల్లని జల్లులు పడతాయి"], 57: ["freezing drizzle", "చల్లని జల్లులు పడతాయి"],
  61: ["light rain", "తేలికపాటి వర్షం పడుతుంది"], 63: ["rain", "వర్షం పడుతుంది"], 65: ["heavy rain", "భారీ వర్షం పడుతుంది"], 66: ["freezing rain", "చల్లని వర్షం పడుతుంది"], 67: ["freezing rain", "చల్లని వర్షం పడుతుంది"],
  71: ["light snow", "కొద్దిగా మంచు పడుతుంది"], 73: ["snow", "మంచు పడుతుంది"], 75: ["heavy snow", "భారీగా మంచు పడుతుంది"], 77: ["snow", "మంచు పడుతుంది"],
  80: ["light showers", "తేలికపాటి జల్లులు పడతాయి"], 81: ["showers", "వాన జల్లులు పడతాయి"], 82: ["very heavy showers", "చాలా భారీ వాన పడుతుంది"], 85: ["snow showers", "మంచు జల్లులు పడతాయి"], 86: ["snow showers", "మంచు జల్లులు పడతాయి"],
  95: ["thunderstorms", "ఉరుములతో కూడిన వర్షం పడుతుంది"], 96: ["thunderstorms", "ఉరుములతో కూడిన వర్షం పడుతుంది"], 97: ["heavy thunderstorms", "ఉరుములతో భారీ వర్షం పడుతుంది"], 99: ["thunderstorms with hail", "ఉరుములు, వడగళ్లతో వర్షం పడుతుంది"],
};
const round = (value) => (Number.isFinite(value) ? Math.round(value) : null);

async function findPlace(name, signal, fetchImpl) {
  for (const country of ["IN", ""]) {
    const url = `${GEOCODING_URL}?${new URLSearchParams({ name: name.slice(0, 80), count: "1", language: "en", format: "json", ...(country ? { countryCode: country } : {}) })}`;
    const place = (await getJson(url, signal, fetchImpl))?.results?.[0];
    if (place && Number.isFinite(place.latitude) && Number.isFinite(place.longitude)) return place;
  }
  return null;
}

function weatherText(language, { place, telugu, data, tomorrow }) {
  const day = tomorrow ? 1 : 0;
  const daily = data.daily || {};
  const code = (tomorrow ? daily.weather_code?.[1] : data.current?.weather_code) ?? daily.weather_code?.[day];
  const sky = SKY[code] || null;
  const high = round(daily.temperature_2m_max?.[day]);
  const low = round(daily.temperature_2m_min?.[day]);
  const rain = round(daily.precipitation_probability_max?.[day]);
  const now = round(data.current?.temperature_2m);
  const humidity = round(data.current?.relative_humidity_2m);
  const parts = [];
  if (language === "te") {
    const base = telugu || TELUGU_OF[place.name] || place.name;
    const name = base.endsWith("్") ? base + String.fromCharCode(0x200c) : base; // హైదరాబాద్‌లో
    if (!tomorrow && now !== null) parts.push(`${name}లో ఇప్పుడు ${now} డిగ్రీల సెల్సియస్ ఉంది${sky ? `, ${sky[1]}` : ""}.`);
    else parts.push(`${name}లో రేపు ${sky ? sky[1] : "వాతావరణం ఇలా ఉంటుంది"}.`);
    if (high !== null && low !== null) parts.push(`${tomorrow ? "రేపు" : "ఈరోజు"} గరిష్ఠంగా ${high}, కనిష్ఠంగా ${low} డిగ్రీలు ఉంటుంది.`);
    if (rain !== null) parts.push(`వర్షం పడే అవకాశం ${rain} శాతం.`);
    if (!tomorrow && humidity !== null) parts.push(`తేమ ${humidity} శాతం ఉంది.`);
  } else {
    if (!tomorrow && now !== null) parts.push(`In ${place.name} it is ${now}°C now${sky ? `, ${sky[0]}` : ""}.`);
    else parts.push(`Tomorrow in ${place.name}: ${sky ? sky[0] : "see below"}.`);
    if (high !== null && low !== null) parts.push(`${tomorrow ? "Tomorrow" : "Today"}’s high is ${high}°C and the low is ${low}°C.`);
    if (rain !== null) parts.push(`The chance of rain is ${rain}%.`);
    if (!tomorrow && humidity !== null) parts.push(`Humidity is ${humidity}%.`);
  }
  return parts.join(" ");
}

// Returns { reply, sources, place } or null (unknown place, no answer in time).
async function weatherAnswer(question, { language = "en", english = "", fetchImpl = fetch, now } = {}) {
  const asked = placeFrom(question) || (english ? placeFrom(english) : null) || { name: "Hyderabad", telugu: "హైదరాబాద్" };
  const tomorrow = TOMORROW.test(question) || TOMORROW.test(english);
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  const place = await cached(`place ${asked.name.toLowerCase()}`, () => findPlace(asked.name, signal, fetchImpl), now);
  if (!place) return null;
  const data = await cached(`weather ${place.latitude},${place.longitude}`, async () => {
    const url = `${FORECAST_URL}?${new URLSearchParams({
      latitude: String(place.latitude), longitude: String(place.longitude), timezone: "auto", forecast_days: "2",
      current: "temperature_2m,relative_humidity_2m,weather_code", daily: "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max",
    })}`;
    const result = await getJson(url, signal, fetchImpl);
    return Number.isFinite(result?.current?.temperature_2m) ? result : null;
  }, now);
  if (!data) return null;
  return { reply: weatherText(language, { place, telugu: asked.telugu, data, tomorrow }), sources: [WEATHER_SOURCE], place: place.name };
}

// ----- Wikipedia -----
const FACT = /^(?:(?:please\s+)?(?:who|what|when|where|which|why)\b|(?:please\s+)?(?:tell me (?:about|who|what)|explain|define|describe|meaning of)\b)/i;
const PERSONAL = /\b(?:my|mine|me to|should i|can i|could i|do i|am i|i am|i'm|i have|i feel|your name|you)\b/i;
const FILLER = new Set("please tell me about explain define describe who whom what whats when where which why how is are was were do does did the a an of in on at for to and or by with from mean means meaning it its this that there has have had be been can".split(" "));

function factQuery(english) {
  const text = String(english || "").replace(/[?!."“”]+/g, " ").replace(/\s+/g, " ").trim();
  if (!FACT.test(text) || PERSONAL.test(text) || HOW_TO.test(text) || text.length > 200) return "";
  return text.split(" ").filter((word) => !FILLER.has(word.toLowerCase().replace(/[^a-z]/g, ""))).join(" ");
}

const plain = (text) => String(text || "").normalize("NFD").replace(/[^\p{L}\p{N} ]+/gu, "").toLowerCase();

// Returns [{ title, link, snippet }] (at most one page) or [].
async function wikipediaFacts(english, { fetchImpl = fetch, now } = {}) {
  const query = factQuery(english);
  if (!query) return [];
  return (await cached(`wiki ${query.toLowerCase()}`, async () => {
    const signal = AbortSignal.timeout(TIMEOUT_MS);
    const found = await getJson(`${WIKIPEDIA_URL}/w/rest.php/v1/search/page?${new URLSearchParams({ q: query, limit: "3" })}`, signal, fetchImpl);
    const words = plain(query).split(" ").filter((word) => word.length > 2);
    for (const page of (found?.pages || []).slice(0, 3)) {
      const summary = await getJson(`${WIKIPEDIA_URL}/api/rest_v1/page/summary/${encodeURIComponent(String(page.key || page.title))}`, signal, fetchImpl);
      const extract = String(summary?.extract || "").replace(/\s+/g, " ").trim();
      if (!extract || summary.type === "disambiguation") continue;
      const about = plain(`${summary.title} ${extract}`);
      if (words.filter((word) => about.includes(word)).length < Math.max(1, Math.ceil(words.length / 2))) continue; // not about the question
      let link = `${WIKIPEDIA_URL}/wiki/${encodeURIComponent(String(page.key || page.title))}`;
      try {
        const given = new URL(summary.content_urls?.desktop?.page);
        if (given.protocol === "https:" && /(?:^|\.)wikipedia\.org$/.test(given.hostname)) link = given.toString();
      } catch { /* the plain link works too */ }
      return [{ title: `${summary.title} – Wikipedia`, link, snippet: extract.slice(0, 900) }];
    }
    return null;
  }, now)) || [];
}

// A translation must keep the towns of the question ("Hyderabad" once became "New York").
function placesKept(telugu, english) {
  let rest = String(telugu || "");
  const translated = String(english || "").toLowerCase();
  for (const name of CITY_NAMES) {
    if (!rest.includes(name)) continue;
    rest = rest.split(name).join(" ");
    const city = CITIES[name];
    if (![city.toLowerCase(), ...(OTHER_SPELLINGS[city] || [])].some((spelling) => translated.includes(spelling))) return false;
  }
  return true;
}

function clearCache() {
  cache.clear();
}

module.exports = { clearCache, factQuery, isHowTo, isWeatherQuestion, placeFrom, placesKept, weatherAnswer, wikipediaFacts };
