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

test("opens medicine reminders from natural voice navigation requests", () => {
  assert.equal(intents.requestedFeature("Show my medicines"), "medicine");
  assert.equal(intents.requestedFeature("How do I use my medicine safely?"), null);
});
