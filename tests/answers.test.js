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
  assert.equal(answers.cleanReply("Okay, the user asks... reasoning here.</think>\n\nవాట్సాప్ తెరవండి."), "వాట్సాప్ తెరవండి.");
  assert.equal(answers.cleanReply("A. B. C. D. E. F. G.").split(" ").length, 5);
});

test("OTP / PIN questions always get the fixed safety line; cut-off sentences are dropped", () => {
  for (const q of ["Can I tell my OTP to anyone?", "ఫోన్‌లో OTP ఎవరికైనా చెప్పవచ్చా?", "UPI పిన్ మర్చిపోయాను", "bank details adigaru"]) assert.equal(answers.isMoneySecretQuestion(q), true, q);
  for (const q of ["What is diabetes?", "వాట్సాప్‌లో ఫోటో ఎలా పంపాలి?", "spinach recipe"]) assert.equal(answers.isMoneySecretQuestion(q), false, q);
  assert.equal(answers.withNotes("జవాబు.", "te", { moneySecret: true }), "జవాబు. గుర్తుంచుకోండి: OTP, PIN ఎవరికీ చెప్పకండి.");
  assert.equal(answers.cleanReply("మొదటి వాక్యం. రెండో వాక్యం సగం"), "మొదటి వాక్యం.");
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

test("the Telugu system prompt asks for Telugu script and short spoken answers", () => {
  const prompt = answers.systemPrompt("te", "Lakshmi", { health: true, search: true });
  assert.match(prompt, /Telugu script/);
  assert.match(prompt, /2 to 4 short/);
  assert.match(prompt, /NEVER give medicine names with doses/);
  assert.match(prompt, /web results/);
});

test("without search, a live-information question tells the model it must not invent today's data", () => {
  assert.match(answers.systemPrompt("te", "Lakshmi", { liveUnavailable: true }), /NO internet access right now\. NEVER guess or invent/);
  assert.doesNotMatch(answers.systemPrompt("te", "Lakshmi"), /NO internet access/);
});
