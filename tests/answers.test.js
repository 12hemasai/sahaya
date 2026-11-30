"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { needsWebSearch } = require("../integrations");
const answers = require("../answers");

const SEARCH = [
  // English
  "What is today's weather in Vijayawada?",
  "Will it rain tomorrow?",
  "What is the gold price now?",
  "Petrol price in Hyderabad",
  "Latest news please",
  "When is the next train to Guntur?",
  "Is there a bus to Tirupati tonight?",
  "Is Monday a bank holiday?",
  "Medical shop near me",
  "What is the cricket score?",
  // Telugu script
  "ఈరోజు వాతావరణం ఎలా ఉంది?",
  "రేపు వర్షం పడుతుందా?",
  "ఇప్పుడు బంగారం ధర ఎంత?",
  "పెట్రోల్ ధర ఎంత?",
  "తాజా వార్తలు చెప్పు",
  "విజయవాడకు రైలు ఎప్పుడు?",
  "తిరుపతికి బస్సు ఉందా?",
  "ఈ నెల సెలవులు ఏమిటి?",
  "దగ్గరలో మెడికల్ షాప్ ఎక్కడ?",
  // Telugu in English letters, and mixed
  "ivala vatavaranam ela undi",
  "repu varsham padutunda",
  "bangaram dhara enta",
  "ఈరోజు gold rate ఎంత?",
  "Hyderabad lo ivala weather",
];

const NO_SEARCH = [
  "What is diabetes?",
  "వాట్సాప్‌లో ఫోటో ఎలా పంపాలి?",
  "How do I make a video call?",
  "What is a smartphone?",
  "How do I check if a UPI request is safe?",
  "మధుమేహం అంటే ఏమిటి?",
  "మాస్క్ ధరించాలా?", // "ధర" (price) inside "ధరించాలా" (should I wear) is not a price question
  "బీపీ ఎందుకు పెరుగుతుంది?",
  "whatsapp lo video call ela cheyali",
  "Tell me a story",
];

test("needsWebSearch: live-information questions in English, Telugu and mixed are searched", () => {
  for (const question of SEARCH) assert.equal(needsWebSearch(question), true, question);
});

test("needsWebSearch: general questions are not searched", () => {
  for (const question of NO_SEARCH) assert.equal(needsWebSearch(question), false, question);
});

test("replyLanguage follows the question's script, then the chosen language", () => {
  assert.equal(answers.replyLanguage("ఈరోజు వాతావరణం?", "en"), "te");
  assert.equal(answers.replyLanguage("What is diabetes?", "te"), "en");
  assert.equal(answers.replyLanguage("ivala vatavaranam", "te"), "te");
  assert.equal(answers.replyLanguage("ivala vatavaranam", "en"), "en");
  assert.equal(answers.replyLanguage("hello", undefined), "te");
});

test("health questions are recognised in both languages", () => {
  for (const question of ["What is diabetes?", "I have a fever", "షుగర్ ఎందుకు పెరుగుతుంది?", "మోకాలి నొప్పి", "BP tablet"]) {
    assert.equal(answers.isHealthQuestion(question), true, question);
  }
  for (const question of ["How do I send a photo?", "ఈరోజు వాతావరణం", "Is it cold today?"]) {
    assert.equal(answers.isHealthQuestion(question), false, question);
  }
});

test("cleanReply removes thinking, markdown, links and dose sentences", () => {
  const raw = "<think>hidden</think>**Diabetes** means high blood sugar [1]. Take 500 mg twice a day. Walk every day https://x.example.";
  assert.equal(answers.cleanReply(raw, { health: true }), "Diabetes means high blood sugar.");
  assert.equal(answers.cleanReply("1. Open WhatsApp.\n2. Tap the chat."), "Open WhatsApp. Tap the chat.");
  assert.equal(answers.cleanReply("Okay, the user asks... reasoning here.</think>\n\nOpen WhatsApp."), "Open WhatsApp.");
  // The AI's own Telugu is never used.
  assert.equal(answers.cleanReply("వాట్సాప్ తెరవండి."), "");
  assert.equal(answers.cleanReply("Open WhatsApp. ఫోటో పంపండి."), "Open WhatsApp.");
  // No meat advice in health answers; advice to avoid it stays.
  assert.equal(answers.cleanReply("Eat more vegetables. Eat beef and eggs. Avoid red meat. Walk daily.", { health: true }), "Eat more vegetables. Avoid red meat. Walk daily.");
  assert.equal(answers.cleanReply("Fry the fish for ten minutes."), "Fry the fish for ten minutes.");
  assert.equal(answers.cleanReply("A. B. C. D. E. F. G.").split(" ").length, 5);
});

test("OTP / PIN questions always get the fixed safety line; cut-off sentences are dropped", () => {
  for (const q of ["Can I tell my OTP to anyone?", "ఫోన్‌లో OTP ఎవరికైనా చెప్పవచ్చా?", "UPI పిన్ మర్చిపోయాను", "bank details adigaru"]) assert.equal(answers.isMoneySecretQuestion(q), true, q);
  for (const q of ["What is diabetes?", "వాట్సాప్‌లో ఫోటో ఎలా పంపాలి?", "spinach recipe"]) assert.equal(answers.isMoneySecretQuestion(q), false, q);
  assert.equal(answers.withNotes("జవాబు.", "te", { moneySecret: true }), "జవాబు. గుర్తుంచుకోండి: OTP, PIN ఎవరికీ చెప్పకండి.");
  assert.equal(answers.cleanReply("First sentence. Second half of a"), "First sentence.");
  assert.equal(answers.cleanReply("Only one unfinished"), "Only one unfinished");
});

test("withNotes adds the doctor line once, and the 'may be outdated' note", () => {
  const te = answers.TEXT.te;
  assert.equal(answers.withNotes("సమాధానం.", "te", { health: true }), `సమాధానం. ${te.consultDoctor}`);
  assert.equal(answers.withNotes(`సమాధానం. ${te.consultDoctor}`, "te", { health: true }), `సమాధానం. ${te.consultDoctor}`);
  assert.equal(answers.withNotes("Answer.", "en", { mayBeOutdated: true }), `Answer. ${answers.TEXT.en.mayBeOutdated}`);
});

test("answerFromSnippets builds a short answer from the first two snippets", () => {
  const reply = answers.answerFromSnippets([
    { title: "A", link: "https://a.example", snippet: "Gold is ₹7,000 a gram today. It rose a little. Third sentence." },
    { title: "B", link: "https://b.example", snippet: "Silver is steady." },
    { title: "C", link: "https://c.example", snippet: "Not used." },
  ], "en");
  assert.equal(reply, `${answers.TEXT.en.fromTheWeb} Gold is ₹7,000 a gram today. It rose a little. Silver is steady. ${answers.TEXT.en.seeSources}`);
  assert.equal(answers.answerFromSnippets([{ title: "A", link: "https://a.example", snippet: "" }], "te"), null);
});

test("the system prompt asks for English only, short spoken answers and safe health advice", () => {
  const prompt = answers.systemPrompt("te", "Lakshmi", { health: true, search: true });
  assert.match(prompt, /ONLY in simple, clear, everyday English/);
  assert.match(prompt, /Never write in Telugu script/);
  assert.match(prompt, /Do not recommend meat/);
  assert.match(prompt, /2 to 4 short/);
  assert.match(prompt, /NEVER give medicine names with doses/);
  assert.match(prompt, /web results/);
});

test("without search, a live-information question tells the model it must not invent today's data", () => {
  assert.match(answers.systemPrompt("te", "Lakshmi", { liveUnavailable: true }), /NO internet access right now\. NEVER guess or invent/);
  assert.doesNotMatch(answers.systemPrompt("te", "Lakshmi"), /NO internet access/);
});

// ----- Telugu through English (Sarvam translation mocked) -----
const integrations = require("../integrations");

// Runs "run" with SARVAM_API_KEY set (or removed), then restores it.
async function withSarvamKey(key, run) {
  const before = process.env.SARVAM_API_KEY;
  if (key === null) delete process.env.SARVAM_API_KEY;
  else process.env.SARVAM_API_KEY = key;
  try { return await run(); } finally {
    if (before === undefined) delete process.env.SARVAM_API_KEY;
    else process.env.SARVAM_API_KEY = before;
  }
}
const sarvamReply = (text) => new Response(JSON.stringify({ request_id: "r", translated_text: text, source_language_code: "en-IN" }), { status: 200 });

test("translateText sends the documented Sarvam request and returns the translation", async () => {
  await withSarvamKey("private-test-key", async () => {
    let call;
    const text = await integrations.translateText("What is the gold price?", "en-IN", "te-IN", async (url, options) => { call = { url, options }; return sarvamReply("బంగారం ధర ఎంత?"); });
    assert.equal(text, "బంగారం ధర ఎంత?");
    assert.equal(call.url, "https://api.sarvam.ai/translate");
    assert.equal(call.options.headers["api-subscription-key"], "private-test-key");
    assert.deepEqual(JSON.parse(call.options.body), {
      input: "What is the gold price?", source_language_code: "en-IN", target_language_code: "te-IN",
      model: "sarvam-translate:v1", mode: "formal", numerals_format: "international",
    });
  });
});

test("long text is split below Sarvam's 2,000 character limit, at sentence ends, and joined again", async () => {
  const long = Array.from({ length: 120 }, (_, i) => "This is sentence number " + i + ".").join(" ");
  const pieces = integrations.splitForTranslation(long);
  assert.ok(pieces.length >= 2);
  for (const piece of pieces) { assert.ok(piece.length <= 1900); assert.match(piece, /\.$/); }
  assert.equal(pieces.join(" "), long);
  assert.equal(integrations.splitForTranslation("x".repeat(4000)).join(""), "x".repeat(4000));
  await withSarvamKey("private-test-key", async () => {
    const inputs = [];
    await integrations.translateText(long, "en-IN", "te-IN", async (_url, options) => { inputs.push(JSON.parse(options.body).input); return sarvamReply("తెలుగు."); });
    assert.deepEqual(inputs, pieces);
  });
});

test("translateText fails cleanly on timeout, errors, empty answers and no key, without exposing the key", async () => {
  const never = (_url, options) => new Promise((_resolve, reject) => { const alive = setTimeout(() => {}, 5000); options.signal.addEventListener("abort", () => { clearTimeout(alive); reject(options.signal.reason); }); });
  await withSarvamKey("private-test-key", async () => {
    await assert.rejects(integrations.translateText("Hi", "en-IN", "te-IN", never, 40), /timed out/);
    await assert.rejects(integrations.translateText("Hi", "en-IN", "te-IN", async () => { throw new Error("offline"); }), /Could not connect/);
    await assert.rejects(integrations.translateText("Hi", "en-IN", "te-IN", async () => new Response(JSON.stringify({ error: { message: "quota" } }), { status: 429 })), (error) => /quota/.test(error.message) && !error.message.includes("private-test-key"));
    await assert.rejects(integrations.translateText("Hi", "en-IN", "te-IN", async () => sarvamReply("")), /did not return/);
  });
  await withSarvamKey(null, () => assert.rejects(integrations.translateText("Hi", "en-IN", "te-IN", async () => { throw new Error("must not be called"); }), { statusCode: 503 }));
});

test("questionToEnglish gives English, or null when Sarvam fails or does not translate", async () => {
  const calls = [];
  assert.equal(await answers.questionToEnglish("బంగారం ధర ఎంత?", async (...args) => { calls.push(args); return " What is the gold price? "; }), "What is the gold price?");
  assert.deepEqual(calls.map((call) => call.slice(0, 3)), [["బంగారం ధర ఎంత?", "te-IN", "en-IN"]]);
  assert.equal(await answers.questionToEnglish("బంగారం", async () => { throw new Error("timed out"); }), null);
  assert.equal(await answers.questionToEnglish("బంగారం", async () => "బంగారం"), null);
  assert.equal(await answers.questionToEnglish("బంగారం", async () => ""), null);
});

test("answerToTelugu: safety lines are never translated and stay exactly as written", async () => {
  const sent = [];
  const translate = async (text, from, to) => { sent.push(text); assert.deepEqual([from, to], ["en-IN", "te-IN"]); return "అనువాదం."; };
  const all = await answers.answerToTelugu("Eat more vegetables. Please consult your doctor.", translate, { health: true, moneySecret: true, mayBeOutdated: true });
  assert.equal(all.reply, "అనువాదం. దయచేసి మీ డాక్టర్‌ను సంప్రదించండి. గుర్తుంచుకోండి: OTP, PIN ఎవరికీ చెప్పకండి. గమనిక: ఈ సమాధానంలో ఈరోజు తాజా సమాచారం ఉండకపోవచ్చు.");
  assert.equal(all.translated, true);
  assert.deepEqual(sent, ["Eat more vegetables."]); // the English doctor line is not sent either
  // The same fixed lines have recorded Lalitha clips, so the text must match them exactly.
  const clips = require("../tts-phrases.json").phrases.map((phrase) => phrase.text);
  for (const key of ["consultDoctor", "neverShareOtp", "mayBeOutdated"]) assert.ok(clips.includes(answers.TEXT.te[key]), key);
});

test("answerToTelugu: if the answer cannot be translated, English is shown after a Telugu line", async () => {
  for (const translate of [async () => { throw new Error("timed out"); }, async () => "Still English.", async () => ""]) {
    const result = await answers.answerToTelugu("Never share it.", translate, { moneySecret: true });
    assert.equal(result.translated, false);
    assert.equal(result.reply, "ఈ సమాధానం ఇంగ్లీష్‌లో ఉంది. Never share it. గుర్తుంచుకోండి: OTP, PIN ఎవరికీ చెప్పకండి.");
  }
});

test("answerToTelugu keeps an answer that is only a doctor line, and wraps search snippets in fixed Telugu", async () => {
  const same = [];
  await answers.answerToTelugu("Please consult your doctor.", async (text) => { same.push(text); return "తెలుగు."; }, { health: true });
  assert.deepEqual(same, ["Please consult your doctor."]);
  const snippets = await answers.answerToTelugu("It is 30 degrees.", async () => "30 డిగ్రీలు.", { snippets: true });
  assert.equal(snippets.reply, answers.TEXT.te.fromTheWeb + " 30 డిగ్రీలు. " + answers.TEXT.te.seeSources);
});

test("the prompt for answers that will be translated asks for plain, short English for an elderly person", () => {
  assert.match(answers.systemPrompt("en", "Lakshmi", { forTranslation: true }), /elderly[\s\S]*plain words and 2 to 4 short/);
  assert.doesNotMatch(answers.systemPrompt("en", "Lakshmi"), /translated into Telugu/);
});

test("a translation that loses or changes a number is refused; digits may be Telugu or grouped differently", async () => {
  assert.equal(answers.numbersKept("₹13,043.69 for 24 karat", "24 క్యారెట్లకు ₹13043.69"), true);
  assert.equal(answers.numbersKept("Call 112", "౧౧౨కు కాల్ చేయండి"), true);
  assert.equal(answers.numbersKept("Walk 30 minutes", "నడవండి"), false);
  assert.equal(answers.numbersKept("Call 112", "1120కి కాల్ చేయండి"), false);
  const lost = await answers.answerToTelugu("Gold is 13,043 rupees.", async () => "బంగారం ధర 1,304 రూపాయలు.");
  assert.equal(lost.translated, false);
  assert.equal(lost.reply, "ఈ సమాధానం ఇంగ్లీష్‌లో ఉంది. Gold is 13,043 rupees.");
});

test("translation order: IndicTrans2, then Sarvam; failures are skipped for a while; nothing configured never crashes", async () => {
  const url = process.env.LOCAL_TTS_URL;
  const local = (text) => new Response(JSON.stringify({ translated_text: text, ms: 5 }), { status: 200 });
  const calls = [];
  const make = ({ localMode, sarvamMode }) => async (address, options) => {
    const isLocal = String(address).startsWith("http://voice.test");
    calls.push(isLocal ? "local" : "sarvam");
    const mode = isLocal ? localMode : sarvamMode;
    if (mode === "down") throw new Error("connection refused");
    if (mode === "loading") return new Response("{}", { status: 503 });
    if (mode === "credits") return new Response(JSON.stringify({ error: { message: "No credits available." } }), { status: 402 });
    assert.equal(options.method, "POST");
    return isLocal ? local(mode || "స్థానిక అనువాదం.") : sarvamReply(mode || "సర్వం అనువాదం.");
  };
  try {
    process.env.LOCAL_TTS_URL = "http://voice.test/";
    await withSarvamKey("private-test-key", async () => {
      integrations.resetTranslators();
      assert.deepEqual(await integrations.translateBest("Hi", "en-IN", "te-IN", { fetchImpl: make({}) }), { text: "స్థానిక అనువాదం.", translator: "indictrans2" });
      assert.deepEqual(calls.splice(0), ["local"]);
      for (const localMode of ["down", "loading"]) {
        integrations.resetTranslators();
        assert.equal((await integrations.translateBest("Hi", "en-IN", "te-IN", { fetchImpl: make({ localMode }) })).translator, "sarvam");
        assert.deepEqual(calls.splice(0), ["local", "sarvam"]);
      }
      // A refused result (wrong script, lost number) goes to the next translator.
      integrations.resetTranslators();
      assert.equal((await integrations.translateBest("Hi", "en-IN", "te-IN", { fetchImpl: make({ localMode: "English" }), accept: (text) => /[ఀ-౿]/.test(text) })).translator, "sarvam");
      calls.splice(0);
      integrations.resetTranslators();
      const both = make({ localMode: "down", sarvamMode: "credits" });
      await assert.rejects(integrations.translateBest("Hi", "en-IN", "te-IN", { fetchImpl: both }), (error) => /No credits/.test(error.message) && !error.message.includes("private-test-key"));
      await assert.rejects(integrations.translateBest("Hi", "en-IN", "te-IN", { fetchImpl: both }), /skipped/);
      assert.deepEqual(calls.splice(0), ["local", "sarvam"]); // the second attempt called nobody
      const body = [];
      integrations.resetTranslators();
      await integrations.translateLocal("బంగారం", "te-IN", "en-IN", async (address, options) => { body.push(String(address), JSON.parse(options.body)); return local("Gold"); });
      assert.deepEqual(body, ["http://voice.test/translate", { text: "బంగారం", source: "te-IN", target: "en-IN" }]);
    });
    delete process.env.LOCAL_TTS_URL;
    await withSarvamKey(null, async () => {
      integrations.resetTranslators();
      assert.equal(integrations.isTranslationConfigured(), false);
      await assert.rejects(integrations.translateBest("Hi", "en-IN", "te-IN", { fetchImpl: async () => { throw new Error("must not be called"); } }), /Nothing is configured/);
    });
  } finally {
    integrations.resetTranslators();
    if (url === undefined) delete process.env.LOCAL_TTS_URL; else process.env.LOCAL_TTS_URL = url;
  }
});

test("everyday 'sugar' means diabetes in health questions, and stays sugar elsewhere", async () => {
  assert.equal(await answers.questionToEnglish("షుగర్ ఉన్నవాళ్లు ఏం తినాలి?", async () => "What should people with sugar eat?"), "What should people with diabetes eat?");
  assert.equal(await answers.questionToEnglish("షుగర్ ధర ఎంత?", async () => "What is the price of sugar?"), "What is the price of sugar?");
});

test("every factual question is searched; greetings and small talk are not", () => {
  for (const question of ["What is diabetes?", "వాట్సాప్‌లో ఫోటో ఎలా పంపాలి?", "బంగారం ధర ఎంత?", "Who is the president of India?", "తిరుపతి ఎక్కడ ఉంది?", "gold rate", "Hello, what is the gold price?", "నమస్తే, ఈరోజు వాతావరణం ఎలా ఉంది?", "ivala vatavaranam ela undi", "What is a story?"]) {
    assert.equal(integrations.shouldSearch(question), true, question);
  }
  for (const text of ["Hello", "hi vani!", "Good morning", "Thank you so much", "How are you?", "Who are you?", "ok", "", "?", "నమస్తే", "నమస్తే వాణి గారు", "ధన్యవాదాలు", "మీరు ఎవరు?", "ఎలా ఉన్నారు?", "నాకు ఒక కథ చెప్పు", "Tell me a story", "namaste", "ela unnaru"]) {
    assert.equal(integrations.shouldSearch(text), false, text);
  }
});

test("search results are reused for 30 minutes; failures and empty results are not stored", async () => {
  const key = process.env.SERPAPI_API_KEY;
  process.env.SERPAPI_API_KEY = "private-test-key";
  let calls = 0, clock = 1_000_000, mode = "ok";
  const options = { now: () => clock, fetchImpl: async () => { calls += 1; if (mode === "down") throw new Error("offline"); return new Response(JSON.stringify({ organic_results: mode === "empty" ? [] : [{ title: "t", link: "https://example.test/a", snippet: "s" }] }), { status: 200 }); } };
  try {
    await integrations.searchWebCached("Cache test price?", "en", options);
    await integrations.searchWebCached("  cache TEST price ", "en", options);
    assert.equal(calls, 1);
    await integrations.searchWebCached("Cache test price?", "te", options);
    assert.equal(calls, 2);
    clock += 29 * 60_000;
    await integrations.searchWebCached("Cache test price?", "en", options);
    assert.equal(calls, 2);
    clock += 2 * 60_000;
    await integrations.searchWebCached("Cache test price?", "en", options);
    assert.equal(calls, 3);
    mode = "empty";
    await integrations.searchWebCached("nothing here", "en", options);
    mode = "down";
    await assert.rejects(integrations.searchWebCached("nothing here", "en", options));
    mode = "ok";
    assert.equal((await integrations.searchWebCached("nothing here", "en", options)).length, 1);
    assert.equal(calls, 6);
  } finally {
    if (key === undefined) delete process.env.SERPAPI_API_KEY; else process.env.SERPAPI_API_KEY = key;
  }
});

test("a spoken question (no punctuation) gets its question mark before translating", async () => {
  const sent = [];
  const translate = async (text) => { sent.push(text); return "What is the weather like in Hyderabad today?"; };
  for (const question of ["ఈరోజు హైదరాబాద్ వాతావరణం ఎలా ఉంది", "ఈరోజు హైదరాబాద్ వాతావరణం ఎలా ఉంది?", " ఈరోజు హైదరాబాద్ వాతావరణం ఎలా ఉంది. "]) await answers.questionToEnglish(question, translate);
  assert.deepEqual(sent, ["ఈరోజు హైదరాబాద్ వాతావరణం ఎలా ఉంది?", "ఈరోజు హైదరాబాద్ వాతావరణం ఎలా ఉంది?", "ఈరోజు హైదరాబాద్ వాతావరణం ఎలా ఉంది."]);
});

test("a translation that changes the town is refused", async () => {
  const { placesKept } = require("../free-sources");
  assert.equal(placesKept("ఈరోజు హైదరాబాద్ వాతావరణం", "what is the weather like in new york today"), false);
  assert.equal(placesKept("విజయవాడ నుండి తిరుపతికి బస్సు", "bus from Vijayawada to Tirupati"), true);
  assert.equal(placesKept("విజయవాడ నుండి తిరుపతికి బస్సు", "bus from Vijayawada"), false);
  assert.equal(placesKept("విశాఖపట్నం వాతావరణం", "weather in Vizag"), true);
  assert.equal(placesKept("బంగారం ధర ఎంత", "what is the price of gold"), true);
  assert.equal(await answers.questionToEnglish("ఈరోజు హైదరాబాద్ వాతావరణం ఎలా ఉంది", async () => "what is the weather like in new york today"), null);
});
