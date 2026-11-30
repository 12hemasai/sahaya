"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "..", "reminder-intents.js"), "utf8");
const window = {};
vm.runInNewContext(source, { window, Date, Number, Math });
const intents = window.SahayaReminderIntents;

test("recognizes English reminder intent and extracts a clear time and medicine name", () => {
  const phrase = "Remind me to take my BP tablet every morning at 7 AM";
  assert.equal(intents.hasReminderIntent(phrase), true);
  const parsed = intents.parseReminderCommand(phrase);

  assert.equal(parsed.frequency, "daily");
  assert.equal(parsed.medicine, "BP");
  assert.equal(new Date(parsed.scheduledAt).getHours(), 7);
  assert.equal(parsed.invalidTime, false);
});

test("parses a daily medicine reminder in English", () => {
  const phrase = "Set a reminder to take medicine every morning at 7 AM";
  const parsed = intents.parseReminderCommand(phrase);

  assert.equal(intents.hasReminderIntent(phrase), true);
  assert.equal(parsed.frequency, "daily");
  assert.equal(new Date(parsed.scheduledAt).getHours(), 7);
  assert.equal(parsed.title, "take medicine");
});

test("requires clarification for ambiguous or invalid times", () => {
  const ambiguous = intents.parseReminderCommand("Remind me to take medicine at 8");
  const invalid = intents.parseReminderCommand("Remind me to take medicine at 25 PM");

  assert.equal(ambiguous.scheduledAt, null);
  assert.equal(ambiguous.invalidTime, false);
  assert.equal(invalid.invalidTime, true);
});

test("recognizes English reminder queries and cancellation", () => {
  assert.equal(intents.hasReminderQuery("What reminders do I have today?"), true);
  assert.equal(intents.isReminderCancellation("VANI, cancel my reminder"), true);
});

// Voice commands in Telugu, mixed Telugu-English and English. "now" is 27 Nov 2026, 10:00 local time.
const NOW = new Date(2026, 10, 27, 10, 0, 0).getTime();
// JSON round-trip: objects created inside the vm sandbox have a different prototype than the test's.
const detect = (message, locale = "te") => JSON.parse(JSON.stringify(intents.detectVoiceCommand(message, { locale, now: NOW })));
const hourOf = (timestamp) => new Date(timestamp).getHours();

test("adds reminders from Telugu and mixed Telugu-English", () => {
  const mixed = detect("8 ki BP tablet gurthu cheyyi");
  assert.equal(mixed.type, "add");
  assert.equal(mixed.language, "te");
  assert.equal(mixed.parsed.medicine, "BP");
  assert.equal(mixed.parsed.title, "BP మాత్ర వేసుకోవాలి");
  assert.equal(hourOf(mixed.parsed.scheduledAt), 20, "no am/pm at 10:00 → the next 8 o'clock is 8 PM today");
  assert.equal(mixed.parsed.assumedPeriod, true);
  assert.equal(detect("8 ki BP tablet gurthu cheyyi", "en").parsed.title, "Take BP tablet");

  const telugu = detect("రాత్రి ౮ గంటలకు మందులు గుర్తు చేయి");
  assert.equal(telugu.type, "add");
  assert.equal(hourOf(telugu.parsed.scheduledAt), 20);
  assert.equal(telugu.parsed.title, "మందులు వేసుకోవాలి");

  const daily = detect("roju udayam 7 ki sugar tablet gurthu cheyyi");
  assert.equal(daily.parsed.frequency, "daily");
  assert.equal(hourOf(daily.parsed.scheduledAt), 7);
  assert.equal(new Date(daily.parsed.scheduledAt).getDate(), 28, "7 AM has passed today → tomorrow");
  assert.equal(daily.parsed.medicine, "Sugar");

  const relative = detect("10 nimishalu tarvatha BP tablet gurthu cheyyi");
  assert.equal(relative.type, "add", "a task with a delay is a new reminder, not a snooze");
  assert.equal(relative.parsed.scheduledAt, NOW + 10 * 60_000);
});

test("understands Telugu-script output from te-IN speech recognition", () => {
  const add = detect("8 కి బిపి టాబ్లెట్ గుర్తు చేయి");
  assert.equal(add.type, "add");
  assert.equal(add.parsed.medicine, "బిపి");
  assert.equal(add.parsed.title, "బిపి మాత్ర వేసుకోవాలి");
  assert.equal(hourOf(add.parsed.scheduledAt), 20);
  assert.equal(detect("టాబ్లెట్ వేసుకున్నా").type, "taken");
  assert.deepEqual(detect("10 నిమిషాల తర్వాత"), { type: "snooze", minutes: 10, query: "" });
  assert.equal(detect("ఇవాళ రిమైండర్స్ ఏంటి").type, "list");
});

test("marks a reminder taken in Telugu, mixed and English", () => {
  assert.deepEqual(detect("tablet vesukunna"), { type: "taken", query: "" });
  assert.deepEqual(detect("BP tablet vesukunnanu"), { type: "taken", query: "bp" });
  assert.equal(detect("మాత్ర వేసుకున్నాను").type, "taken");
  assert.deepEqual(detect("I took my BP tablet", "en"), { type: "taken", query: "bp" });
  assert.equal(detect("Mark it as done", "en").type, "taken");
});

test("snoozes in Telugu, mixed and English", () => {
  assert.deepEqual(detect("10 nimishalu tarvatha"), { type: "snooze", minutes: 10, query: "" });
  assert.deepEqual(detect("౫ నిమిషాల తర్వాత"), { type: "snooze", minutes: 5, query: "" });
  assert.deepEqual(detect("snooze", "en"), { type: "snooze", minutes: 10, query: "" });
  assert.equal(detect("Remind me again in 15 minutes", "en").minutes, 15);
});

test("lists today's reminders in Telugu, mixed and English", () => {
  for (const phrase of ["ivala reminders enti", "ఈరోజు గుర్తులు ఏంటి", "naa reminders chupinchu", "What reminders do I have today?"]) {
    assert.equal(detect(phrase)?.type, "list", phrase);
  }
});

test("recognizes SOS without mistaking ordinary requests for help", () => {
  for (const phrase of ["sahayam", "Sahayam cheyyandi", "సహాయం", "కాపాడండి", "SOS", "help", "Vani, help me!", "I need help", "emergency", "call my family"]) {
    assert.equal(detect(phrase)?.type, "sos", phrase);
  }
  for (const phrase of ["Help me with WhatsApp", "How do I get help with UPI?", "WhatsApp lo sahayam kavali", "help me send a photo"]) {
    assert.notEqual(detect(phrase)?.type, "sos", phrase);
  }
});

test("keeps English commands and adds edit and delete by name", () => {
  const add = detect("Remind me to take my BP tablet every morning at 7 AM", "en");
  assert.equal(add.type, "add");
  assert.equal(add.language, "en");
  assert.equal(add.parsed.frequency, "daily");

  const edit = detect("Move my BP reminder to 9 pm", "en");
  assert.equal(edit.type, "edit");
  assert.equal(edit.query, "bp");
  assert.equal(hourOf(edit.scheduledAt), 21);
  assert.equal(detect("Change my reminder to 7", "en").scheduledAt, null, "ambiguous time asks again");

  assert.deepEqual(detect("Delete my BP reminder", "en"), { type: "delete", query: "bp" });
  assert.deepEqual(detect("VANI, cancel my reminder", "en"), { type: "delete", query: "" });
  assert.equal(detect("How do I make a video call?", "en"), null, "ordinary questions go to the AI");
});

test("opens medicine reminders from natural voice navigation requests", () => {
  assert.equal(intents.requestedFeature("Show my medicines"), "medicine");
  assert.equal(intents.requestedFeature("How do I use my medicine safely?"), null);
});

test("Telugu times spoken in words become the right time", () => {
  const now = new Date(2026, 10, 30, 13, 0, 0).getTime();
  const at = (text) => {
    const command = intents.detectVoiceCommand(text, { locale: "te", now });
    assert.equal(command?.type, "add", text);
    const date = new Date(command.parsed.scheduledAt);
    return `${date.getHours()}:${String(date.getMinutes()).padStart(2, "0")}`;
  };
  assert.equal(at("రాత్రి తొమ్మిది గంటలకు మందులు గుర్తు చేయి"), "21:00");
  assert.equal(at("రాత్రి 9 గంటలకు మందులు గుర్తు చేయి"), "21:00");
  assert.equal(at("ఉదయం ఎనిమిదిన్నరకి బీపీ మాత్ర గుర్తు చేయి"), "8:30");
  assert.equal(at("సాయంత్రం ఆరింటికి మందులు గుర్తు చేయండి"), "18:00");
  assert.equal(at("రాత్రి పదకొండు గంటలకు మందులు గుర్తు చేయి"), "23:00");
  assert.equal(at("రాత్రి తొమ్మిది గంటల ముప్పై నిమిషాలకు మందులు గుర్తు చేయి"), "21:30");
  assert.equal(at("పదిహేను నిమిషాల తర్వాత మందులు గుర్తు చేయి"), "13:15");
  assert.equal(intents.detectVoiceCommand("పది నిమిషాల తర్వాత", { locale: "te", now }).minutes, 10);
});
