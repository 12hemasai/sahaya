"use strict";

process.env.SAHAYA_DB_PATH = ":memory:";

const assert = require("node:assert/strict");
const test = require("node:test");
const database = require("../database");

function register(name) {
  return database.register({
    name,
    age: 70,
    language: "en-IN",
    username: `${name.toLowerCase()}-${Math.random().toString(36).slice(2, 8)}`,
    password: "A private passphrase 123!",
  });
}

function reminder(overrides = {}) {
  return {
    title: "Take medicine",
    medicine: "Daily tablet",
    frequency: "daily",
    scheduledAt: Date.now() + 60_000,
    timezone: "Asia/Kolkata",
    ...overrides,
  };
}

test("creates secure accounts, authenticates sessions, and stores profile preferences", () => {
  const session = register("Amma");
  assert.equal(session.user.name, "Amma");
  assert.equal(session.user.language, "en-IN");
  assert.equal(database.getUserForSession(session.token).id, session.user.id);
  assert.equal(database.verifyPassword(session.user.id, "A private passphrase 123!"), true);
  assert.equal(database.verifyPassword(session.user.id, "wrong passphrase"), false);
  assert.equal(database.login({ username: session.user.username.toUpperCase(), password: "A private passphrase 123!" }).user.id, session.user.id);
  assert.throws(() => database.register({
    name: "Duplicate",
    age: null,
    language: "en-IN",
    username: session.user.username.toUpperCase(),
    password: "A private passphrase 123!",
  }), { message: /already in use/i, statusCode: 409 });
  assert.throws(() => database.register({
    name: "No",
    age: null,
    language: "en-IN",
    username: "abc",
    password: "A private passphrase 123!",
  }), /username/i);
  assert.throws(() => database.register({
    name: "No",
    age: null,
    language: "en-IN",
    username: "valid-name",
    password: "short",
  }), /passphrase/i);

  const updated = database.updateProfile(session.user.id, {
    name: "Amma Garu",
    age: 72,
    language: "en-IN",
    preferences: { fontScale: 1.3, highContrast: true, speechRate: 0.8, voiceEnabled: false },
  });
  assert.equal(updated.name, "Amma Garu");
  assert.equal(updated.language, "en-IN");
  assert.equal(updated.preferences.fontScale, 1.3);
  assert.equal(updated.preferences.voiceEnabled, false);
  assert.equal(updated.preferences.simpleMode, false, "defaults to off");
  const simple = database.updateProfile(session.user.id, { name: "Amma Garu", age: 72, preferences: { simpleMode: true, fontScale: 1.05 } });
  assert.equal(simple.preferences.simpleMode, true);
  assert.equal(simple.preferences.fontScale, 1.05, "slider steps of 0.05 are kept");
  assert.equal(simple.preferences.voiceEnabled, false, "other settings are unchanged");
  database.deleteAccount(session.user.id);
  assert.equal(database.getUserForSession(session.token), null);
});

test("keeps reminders and trusted contacts private to their owner", () => {
  const owner = register("Owner");
  const other = register("Other");
  const saved = database.createReminder(owner.user.id, reminder());
  assert.equal(database.getReminders(owner.user.id).reminders[0].id, saved.id);
  assert.equal(database.getReminders(other.user.id).reminders.length, 0);
  assert.throws(() => database.createReminder(owner.user.id, reminder({ title: " " })), /title/i);
  assert.throws(() => database.createReminder(owner.user.id, reminder({ scheduledAt: Date.now() - 1 })), /future/i);

  assert.throws(() => database.saveTrustedContact(owner.user.id, {
    name: "Daughter", contact: "12345", consent: false, shareConversation: true,
  }), /consent/i);
  const contact = database.saveTrustedContact(owner.user.id, {
    name: "Daughter", contact: "12345", consent: true, shareConversation: true,
  });
  assert.equal(contact.shareConversation, true);
  assert.equal(database.getTrustedContact(other.user.id), null);
  database.deleteTrustedContact(owner.user.id);
  assert.equal(database.getTrustedContact(owner.user.id), null);
  database.deleteAccount(owner.user.id);
  database.deleteAccount(other.user.id);
});

test("alerts each scheduled occurrence once and advances recurring schedules", () => {
  const session = register("Reminder");
  const created = database.createReminder(session.user.id, reminder());
  const dueTime = created.nextAt + 1;
  assert.equal(database.getDueReminders(session.user.id, dueTime).length, 1);
  assert.equal(database.getDueReminders(session.user.id, dueTime).length, 0);
  database.resolveReminder(session.user.id, created.id, "taken");
  const data = database.getReminders(session.user.id);
  assert.equal(data.history[0].action, "taken");
  assert.equal(data.reminders[0].status, "active");
  assert.ok(data.reminders[0].nextAt > created.scheduledAt);
  assert.throws(() => database.resolveReminder(session.user.id, created.id, "invalid"), /valid action/i);
  database.deleteAccount(session.user.id);
});

test("records one-time snooze, pause, edit, and deletion state", () => {
  const session = register("History");
  let created = database.createReminder(session.user.id, reminder({
    title: "Call the clinic",
    medicine: "",
    frequency: "once",
  }));
  assert.ok(database.getDueReminders(session.user.id, created.nextAt + 1).length);
  database.resolveReminder(session.user.id, created.id, "snoozed");
  created = database.getReminders(session.user.id).reminders[0];
  assert.equal(created.status, "active");
  assert.ok(created.nextAt - Date.now() >= 9 * 60_000);
  database.resolveReminder(session.user.id, created.id, "snoozed", { minutes: 5 });
  created = database.getReminders(session.user.id).reminders[0];
  assert.ok(created.nextAt - Date.now() <= 5 * 60_000 && created.nextAt - Date.now() > 4 * 60_000, "snooze for 5 minutes");
  assert.throws(() => database.resolveReminder(session.user.id, created.id, "snoozed", { minutes: 0 }), /between 1 and 120/);
  database.setReminderPaused(session.user.id, created.id, true);
  assert.equal(database.getReminders(session.user.id).reminders[0].status, "paused");
  created = database.updateReminder(session.user.id, created.id, reminder({
    title: "Updated reminder",
    frequency: "weekly",
  }));
  assert.equal(created.title, "Updated reminder");
  assert.equal(created.frequency, "weekly");
  database.deleteReminder(session.user.id, created.id);
  assert.equal(database.getReminders(session.user.id).reminders.length, 0);
  database.deleteAccount(session.user.id);
});

test("records SOS alerts privately per account", () => {
  const owner = register("Sos");
  const other = register("Bystander");
  database.saveTrustedContact(owner.user.id, { name: "Daughter", contact: "+91 90000 00000", consent: true, shareConversation: false });
  const created = database.createSosAlert(owner.user.id, "voice");
  assert.equal(created.alert.source, "voice");
  assert.equal(created.alert.status, "open");
  assert.equal(created.contact.name, "Daughter");
  assert.equal(database.getSosAlerts(other.user.id).length, 0);
  assert.throws(() => database.closeSosAlert(other.user.id, created.alert.id), /not open/i);
  assert.equal(database.closeSosAlert(owner.user.id, created.alert.id).status, "closed");
  assert.throws(() => database.createSosAlert(owner.user.id, "robot"), /valid SOS source/i);
  database.deleteAccount(owner.user.id);
  database.deleteAccount(other.user.id);
});

test("calculates recurring times in the reminder's selected time zone", () => {
  const before = Date.parse("2026-03-01T01:30:00.000Z");
  const after = Date.parse("2026-03-01T12:00:00.000Z");
  const next = database.nextOccurrence(before, "daily", "Asia/Kolkata", after);
  assert.equal(new Date(next).toISOString(), "2026-03-02T01:30:00.000Z");
});
