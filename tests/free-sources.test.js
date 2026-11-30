"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const free = require("../free-sources");
const ai = require("../docker/ai-service");

const ZWNJ = String.fromCharCode(0x200c);
const json = (value, status = 200) => new Response(JSON.stringify(value), { status });
const FORECAST = { current: { temperature_2m: 30.6, relative_humidity_2m: 46, weather_code: 3 }, daily: { weather_code: [3, 61], temperature_2m_max: [31.2, 29.4], temperature_2m_min: [20.5, 19.6], precipitation_probability_max: [5, 70] } };

function fakeNet({ place = { name: "Vijayawada", latitude: 16.5, longitude: 80.6 }, forecast = FORECAST, pages, summary } = {}) {
  const calls = [];
  return { calls, fetchImpl: async (url, options) => {
    calls.push({ url: new URL(url), options });
    if (url.includes("geocoding")) return json(place ? { results: [place] } : {});
    if (url.includes("api.open-meteo.com")) return json(forecast);
    if (url.includes("/search/page")) return json({ pages });
    if (url.includes("/page/summary/")) return summary ? json(summary) : json({}, 404);
    throw new Error(`unexpected ${url}`);
  } };
}

test("weather questions are recognised in English, Telugu and Telugu in English letters", () => {
  for (const q of ["What is the weather in Hyderabad today?", "Will it rain tomorrow?", "temperature in Guntur", "ఈరోజు విజయవాడ వాతావరణం ఎలా ఉంది?", "రేపు వర్షం పడుతుందా?", "ivala vatavaranam ela undi"]) assert.equal(free.isWeatherQuestion(q), true, q);
  for (const q of ["What is the gold price today?", "What is a normal body temperature?", "How do I check the weather on my phone?", "What is diabetes?", "బంగారం ధర ఎంత?"]) assert.equal(free.isWeatherQuestion(q), false, q);
});

test("the place is found in the question", () => {
  for (const [q, name] of [["What is the weather in Hyderabad today?", "Hyderabad"], ["weather in New Delhi", "New Delhi"], ["Hyderabad weather", "Hyderabad"], ["Will it rain in Chennai tomorrow?", "Chennai"], ["ఈరోజు విజయవాడ వాతావరణం ఎలా ఉంది?", "Vijayawada"], ["వైజాగ్‌లో వర్షం పడుతుందా?", "Visakhapatnam"], ["ivala guntur vatavaranam ela undi", "guntur"], ["తాడేపల్లిగూడెంలో వాతావరణం?", "తాడేపల్లిగూడెం"]]) assert.equal(free.placeFrom(q)?.name, name, q);
  for (const q of ["What is the weather today?", "ఈరోజు వాతావరణం ఎలా ఉంది?", "Will it rain tomorrow?", "ivala vatavaranam ela undi"]) assert.equal(free.placeFrom(q), null, q);
});

test("weather answers are fixed sentences with the measured numbers, in both languages, with attribution", async () => {
  free.clearCache();
  const net = fakeNet();
  const en = await free.weatherAnswer("What is the weather in Vijayawada today?", { language: "en", fetchImpl: net.fetchImpl });
  assert.equal(en.reply, "In Vijayawada it is 31°C now, cloudy. Today’s high is 31°C and the low is 21°C. The chance of rain is 5%. Humidity is 46%.");
  assert.deepEqual(en.sources, [{ title: "Weather data by Open-Meteo.com", link: "https://open-meteo.com/" }]);
  const te = await free.weatherAnswer("ఈరోజు విజయవాడ వాతావరణం ఎలా ఉంది?", { language: "te", fetchImpl: net.fetchImpl });
  assert.equal(te.reply, "విజయవాడలో ఇప్పుడు 31 డిగ్రీల సెల్సియస్ ఉంది, మేఘావృతంగా ఉంటుంది. ఈరోజు గరిష్ఠంగా 31, కనిష్ఠంగా 21 డిగ్రీలు ఉంటుంది. వర్షం పడే అవకాశం 5 శాతం. తేమ 46 శాతం ఉంది.");
  const tomorrow = await free.weatherAnswer("రేపు విజయవాడలో వర్షం పడుతుందా?", { language: "te", fetchImpl: net.fetchImpl });
  assert.match(tomorrow.reply, /^విజయవాడలో రేపు తేలికపాటి వర్షం పడుతుంది\. రేపు గరిష్ఠంగా 29, కనిష్ఠంగా 20 డిగ్రీలు ఉంటుంది\. వర్షం పడే అవకాశం 70 శాతం\.$/);
  assert.equal(net.calls.length, 2); // one place and one forecast for all three (30-minute cache)
  assert.equal(net.calls[0].url.searchParams.get("countryCode"), "IN");
  assert.equal(net.calls[1].url.searchParams.get("temperature_unit"), null); // Celsius is the default
});

test("no city means Hyderabad; an unknown place or missing data gives no answer, never a guess", async () => {
  free.clearCache();
  const net = fakeNet({ place: { name: "Hyderabad", latitude: 17.4, longitude: 78.5 } });
  const answer = await free.weatherAnswer("ఈరోజు వాతావరణం ఎలా ఉంది?", { language: "te", fetchImpl: net.fetchImpl });
  assert.equal(net.calls[0].url.searchParams.get("name"), "Hyderabad");
  assert.ok(answer.reply.startsWith(`హైదరాబాద్${ZWNJ}లో ఇప్పుడు 31 `), answer.reply);
  assert.equal(await free.weatherAnswer("weather in Zzqqx", { fetchImpl: fakeNet({ place: null }).fetchImpl }), null);
  free.clearCache();
  assert.equal(await free.weatherAnswer("weather in Vijayawada", { fetchImpl: fakeNet({ forecast: {} }).fetchImpl }), null);
  await assert.rejects(free.weatherAnswer("weather in Guntur", { fetchImpl: async () => { throw new Error("offline"); } }));
});

test("the weather is asked again after 30 minutes", async () => {
  free.clearCache();
  let clock = 1_000_000;
  const net = fakeNet();
  const ask = () => free.weatherAnswer("weather in Vijayawada", { fetchImpl: net.fetchImpl, now: () => clock });
  await ask();
  clock += 29 * 60_000;
  await ask();
  assert.equal(net.calls.length, 2);
  clock += 2 * 60_000;
  await ask();
  assert.equal(net.calls.length, 4);
});

test("Wikipedia: only factual questions, a clear User-Agent, and the page must be about the question", async () => {
  free.clearCache();
  const page = { key: "A._P._J._Abdul_Kalam", title: "A. P. J. Abdul Kalam" };
  const net = fakeNet({ pages: [page], summary: { type: "standard", title: page.title, extract: "Avul Pakir Jainulabdeen Abdul Kalam was an Indian aerospace engineer.", content_urls: { desktop: { page: "https://en.wikipedia.org/wiki/A._P._J._Abdul_Kalam" } } } });
  const found = await free.wikipediaFacts("Who was APJ Abdul Kalam?", { fetchImpl: net.fetchImpl });
  assert.deepEqual(found, [{ title: "A. P. J. Abdul Kalam – Wikipedia", link: "https://en.wikipedia.org/wiki/A._P._J._Abdul_Kalam", snippet: "Avul Pakir Jainulabdeen Abdul Kalam was an Indian aerospace engineer." }]);
  assert.equal(net.calls[0].url.searchParams.get("q"), "APJ Abdul Kalam");
  assert.match(net.calls[0].options.headers["User-Agent"], /^SahayaVoiceCompanion\/1\.0/);
  await free.wikipediaFacts("who was APJ Abdul Kalam", { fetchImpl: net.fetchImpl });
  assert.equal(net.calls.length, 2); // cached
  for (const q of ["How do I send a photo on WhatsApp?", "What should I eat?", "Can you help me?", "Hello"]) assert.equal(free.factQuery(q), "", q);
  free.clearCache();
  const wrong = fakeNet({ pages: [page], summary: { type: "standard", title: "Cricket", extract: "Cricket is a game." } });
  assert.deepEqual(await free.wikipediaFacts("Who was APJ Abdul Kalam?", { fetchImpl: wrong.fetchImpl }), []);
  free.clearCache();
  const list = fakeNet({ pages: [page], summary: { type: "disambiguation", title: "Kalam", extract: "Kalam may refer to" } });
  assert.deepEqual(await free.wikipediaFacts("Who was APJ Abdul Kalam?", { fetchImpl: list.fetchImpl }), []);
  free.clearCache();
  const evil = fakeNet({ pages: [page], summary: { type: "standard", title: page.title, extract: "Abdul Kalam", content_urls: { desktop: { page: "javascript:alert(1)" } } } });
  assert.equal((await free.wikipediaFacts("Who was Abdul Kalam?", { fetchImpl: evil.fetchImpl }))[0].link, "https://en.wikipedia.org/wiki/A._P._J._Abdul_Kalam");
});

test("the AI model fits the computer, and SAHAYA_AI=off is understood", () => {
  const GIB = 1024 ** 3;
  assert.equal(ai.chooseModel({ setting: "auto", totalBytes: 7.6 * GIB, freeBytes: 6 * GIB }), "qwen3:4b-instruct");
  assert.equal(ai.chooseModel({ setting: "", totalBytes: 16 * GIB, freeBytes: 12 * GIB }), "qwen3:4b-instruct");
  assert.equal(ai.chooseModel({ setting: "auto", totalBytes: 3.8 * GIB, freeBytes: 3 * GIB }), "qwen3:1.7b");
  assert.equal(ai.chooseModel({ setting: "auto", totalBytes: 7.6 * GIB, freeBytes: 2 * GIB }), "qwen3:1.7b");
  assert.equal(ai.chooseModel({ setting: "qwen3:0.6b", totalBytes: 1, freeBytes: 1 }), "qwen3:0.6b");
  for (const value of ["off", "0", "FALSE", " no "]) assert.equal(ai.isOff(value), true);
  for (const value of ["", undefined, "on", "1", "auto"]) assert.equal(ai.isOff(value), false);
});
