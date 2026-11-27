"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

const DB_PATH = process.env.SAHAYA_DB_PATH || path.join(__dirname, "data", "sahaya.sqlite");
const SESSION_DAYS = 30;
const ENGLISH_LOCALE = "en-IN";
const DEFAULT_PREFERENCES = {
  fontScale: 1,
  highContrast: false,
  speechRate: 0.88,
  voiceEnabled: true,
  simpleMode: false,
};

if (DB_PATH !== ":memory:") fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

const database = new DatabaseSync(DB_PATH);
database.exec(`
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_salt TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    preferred_name TEXT NOT NULL,
    age INTEGER,
    language TEXT NOT NULL,
    preferences TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS reminders (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    medicine TEXT NOT NULL DEFAULT '',
    frequency TEXT NOT NULL CHECK (frequency IN ('once', 'daily', 'weekly')),
    timezone TEXT NOT NULL,
    scheduled_at INTEGER NOT NULL,
    next_at INTEGER,
    status TEXT NOT NULL CHECK (status IN ('active', 'paused', 'taken', 'skipped')),
    alerted_for INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS reminders_due_idx ON reminders(user_id, status, next_at);
  CREATE TABLE IF NOT EXISTS reminder_history (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    reminder_id TEXT NOT NULL,
    title TEXT NOT NULL,
    medicine TEXT NOT NULL DEFAULT '',
    action TEXT NOT NULL CHECK (action IN ('taken', 'skipped', 'snoozed')),
    occurred_at INTEGER NOT NULL,
    recorded_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS reminder_history_user_idx ON reminder_history(user_id, recorded_at DESC);
  CREATE TABLE IF NOT EXISTS trusted_contacts (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    contact TEXT NOT NULL,
    consent INTEGER NOT NULL CHECK (consent IN (0, 1)),
    share_conversation INTEGER NOT NULL CHECK (share_conversation IN (0, 1)),
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sos_alerts (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    source TEXT NOT NULL CHECK (source IN ('button', 'voice')),
    status TEXT NOT NULL CHECK (status IN ('open', 'closed')),
    created_at INTEGER NOT NULL,
    closed_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS sos_alerts_user_idx ON sos_alerts(user_id, created_at DESC);
`);

function transaction(callback) {
  database.exec("BEGIN IMMEDIATE");
  try {
    const result = callback();
    database.exec("COMMIT");
    return result;
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 }).toString("hex");
}

function validateCredentials(username, password) {
  if (typeof username !== "string" || !/^[a-zA-Z0-9._-]{4,32}$/.test(username)) {
    throw new Error("Username must be 4–32 English letters, numbers, periods, underscores, or hyphens.");
  }
  if (typeof password !== "string" || password.length < 8 || password.length > 128) {
    throw new Error("Passphrase must be between 8 and 128 characters.");
  }
}

function normalizeProfile(row) {
  if (!row) return null;
  const contact = database.prepare("SELECT name, contact, consent, share_conversation FROM trusted_contacts WHERE user_id = ?").get(row.id);
  return {
    id: row.id,
    username: row.username,
    name: row.preferred_name,
    age: row.age,
    language: ENGLISH_LOCALE,
    preferences: { ...DEFAULT_PREFERENCES, ...JSON.parse(row.preferences) },
    createdAt: row.created_at,
    trustedContact: contact ? {
      name: contact.name,
      contact: contact.contact,
      consent: Boolean(contact.consent),
      shareConversation: Boolean(contact.share_conversation),
    } : null,
  };
}

function issueSession(userId) {
  const token = crypto.randomBytes(32).toString("base64url");
  const now = Date.now();
  database.prepare("INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)")
    .run(crypto.createHash("sha256").update(token).digest("hex"), userId, now + SESSION_DAYS * 24 * 60 * 60 * 1000, now);
  const row = database.prepare("SELECT * FROM users WHERE id = ?").get(userId);
  return { token, user: normalizeProfile(row) };
}

function register({ username, password, name, age }) {
  validateCredentials(username, password);
  if (typeof name !== "string" || !name.trim() || name.trim().length > 80) {
    throw new Error("Please enter your name (80 characters or fewer).");
  }
  if (age !== null && age !== undefined && (!Number.isInteger(age) || age < 18 || age > 120)) {
    throw new Error("Age must be between 18 and 120, or left blank.");
  }

  const id = crypto.randomUUID();
  const salt = crypto.randomBytes(16).toString("hex");
  const now = Date.now();
  try {
    database.prepare(`
      INSERT INTO users (id, username, password_salt, password_hash, preferred_name, age, language, preferences, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, username.trim(), salt, hashPassword(password, salt), name.trim(), age ?? null, ENGLISH_LOCALE, JSON.stringify(DEFAULT_PREFERENCES), now, now);
  } catch (error) {
    // node:sqlite reports constraint violations as ERR_SQLITE_ERROR; errcode 2067 is SQLITE_CONSTRAINT_UNIQUE.
    if (error.errcode === 2067) {
      const taken = new Error("That username is already in use.");
      taken.statusCode = 409;
      throw taken;
    }
    throw error;
  }
  return issueSession(id);
}

function loginOrCreateDemoUser() {
  const existing = database.prepare(`
    SELECT * FROM users
    WHERE lower(username) IN ('sahaya_demo', 'amma_demo')
    ORDER BY CASE lower(username) WHEN 'sahaya_demo' THEN 0 ELSE 1 END
    LIMIT 1
  `).get();
  if (existing) {
    database.prepare("UPDATE users SET username = 'sahaya_demo', preferred_name = 'Friend', language = ? WHERE id = ?").run(ENGLISH_LOCALE, existing.id);
    return issueSession(existing.id);
  }
  return register({
    username: "sahaya_demo",
    password: "sahaya_demo_user",
    name: "Friend",
    age: 68,
  });
}

function login({ username, password }) {
  if (typeof username !== "string" || typeof password !== "string" || password.length > 128) {
    throw new Error("Enter your username and passphrase.");
  }
  const user = database.prepare("SELECT * FROM users WHERE username = ? COLLATE NOCASE").get(username.trim());
  const salt = user?.password_salt || "00000000000000000000000000000000";
  const actual = Buffer.from(hashPassword(password, salt), "hex");
  const expected = Buffer.from(user?.password_hash || "0".repeat(128), "hex");
  if (!user || !crypto.timingSafeEqual(actual, expected)) throw new Error("The username or passphrase is incorrect.");
  return issueSession(user.id);
}

function getUserForSession(token) {
  if (typeof token !== "string" || token.length < 40 || token.length > 100) return null;
  const hash = crypto.createHash("sha256").update(token).digest("hex");
  const row = database.prepare(`
    SELECT users.* FROM sessions
    JOIN users ON users.id = sessions.user_id
    WHERE sessions.token_hash = ? AND sessions.expires_at > ?
  `).get(hash, Date.now());
  return normalizeProfile(row);
}

function deleteSession(token) {
  if (typeof token !== "string") return;
  const hash = crypto.createHash("sha256").update(token).digest("hex");
  database.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hash);
}

function verifyPassword(userId, password) {
  if (typeof password !== "string" || password.length > 128) return false;
  const user = database.prepare("SELECT password_salt, password_hash FROM users WHERE id = ?").get(userId);
  if (!user) return false;
  const actual = Buffer.from(hashPassword(password, user.password_salt), "hex");
  return crypto.timingSafeEqual(actual, Buffer.from(user.password_hash, "hex"));
}

function updateProfile(userId, values) {
  if (!values || typeof values !== "object") throw new Error("Profile details are required.");
  const name = values.name;
  const age = values.age === "" || values.age === null ? null : Number(values.age);
  const previous = database.prepare("SELECT preferences FROM users WHERE id = ?").get(userId);
  if (!previous) throw new Error("Your account could not be found.");
  if (typeof name !== "string" || !name.trim() || name.trim().length > 80) throw new Error("Please enter your name (80 characters or fewer).");
  if (age !== null && (!Number.isInteger(age) || age < 18 || age > 120)) throw new Error("Age must be between 18 and 120.");

  const current = { ...DEFAULT_PREFERENCES, ...JSON.parse(previous.preferences) };
  const supplied = values.preferences || {};
  const preferences = {
    // The Profile slider moves in 0.05 steps between 0.9 and 1.35.
    fontScale: Number.isFinite(supplied.fontScale) ? Math.round(Math.min(1.35, Math.max(0.9, supplied.fontScale)) * 20) / 20 : current.fontScale,
    highContrast: typeof supplied.highContrast === "boolean" ? supplied.highContrast : current.highContrast,
    speechRate: Number.isFinite(supplied.speechRate) ? Math.min(1.05, Math.max(0.75, supplied.speechRate)) : current.speechRate,
    voiceEnabled: typeof supplied.voiceEnabled === "boolean" ? supplied.voiceEnabled : current.voiceEnabled,
    simpleMode: typeof supplied.simpleMode === "boolean" ? supplied.simpleMode : current.simpleMode,
  };
  database.prepare("UPDATE users SET preferred_name = ?, age = ?, language = ?, preferences = ?, updated_at = ? WHERE id = ?")
    .run(name.trim(), age, ENGLISH_LOCALE, JSON.stringify(preferences), Date.now(), userId);
  return normalizeProfile(database.prepare("SELECT * FROM users WHERE id = ?").get(userId));
}

function normalizeReminder(row) {
  return {
    id: row.id,
    title: row.title,
    medicine: row.medicine,
    frequency: row.frequency,
    timezone: row.timezone,
    scheduledAt: row.scheduled_at,
    nextAt: row.next_at,
    status: row.status,
    alertedFor: row.alerted_for,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function validateReminder(values) {
  if (!values || typeof values.title !== "string" || !values.title.trim() || values.title.trim().length > 100) {
    throw new Error("Reminder title is required and must be 100 characters or fewer.");
  }
  if (typeof values.medicine !== "string" || values.medicine.length > 80) {
    throw new Error("Medicine name must be 80 characters or fewer.");
  }
  if (!["once", "daily", "weekly"].includes(values.frequency)) {
    throw new Error("Choose once, daily, or weekly.");
  }
  if (!Number.isFinite(values.scheduledAt) || values.scheduledAt <= Date.now()) {
    throw new Error("Choose a time in the future.");
  }
  if (typeof values.timezone !== "string" || values.timezone.length > 80) {
    throw new Error("Choose a valid time zone.");
  }
  try {
    new Intl.DateTimeFormat("en", { timeZone: values.timezone }).format();
  } catch {
    throw new Error("Choose a valid time zone.");
  }
}

function createReminder(userId, values) {
  validateReminder(values);
  const id = crypto.randomUUID();
  const now = Date.now();
  database.prepare(`
    INSERT INTO reminders (id, user_id, title, medicine, frequency, timezone, scheduled_at, next_at, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)
  `).run(id, userId, values.title.trim(), values.medicine.trim(), values.frequency, values.timezone, values.scheduledAt, values.scheduledAt, now, now);
  return getReminder(userId, id);
}

function getReminder(userId, reminderId) {
  const row = database.prepare("SELECT * FROM reminders WHERE user_id = ? AND id = ?").get(userId, reminderId);
  return row ? normalizeReminder(row) : null;
}

function getReminders(userId) {
  const reminders = database.prepare("SELECT * FROM reminders WHERE user_id = ? ORDER BY next_at IS NULL, next_at, created_at DESC").all(userId).map(normalizeReminder);
  const history = database.prepare("SELECT id, reminder_id, title, medicine, action, occurred_at, recorded_at FROM reminder_history WHERE user_id = ? ORDER BY recorded_at DESC LIMIT 50").all(userId).map((row) => ({
    id: row.id, reminderId: row.reminder_id, title: row.title, medicine: row.medicine,
    action: row.action, occurredAt: row.occurred_at, recordedAt: row.recorded_at,
  }));
  return { reminders, history };
}

function updateReminder(userId, reminderId, values) {
  validateReminder(values);
  const result = database.prepare(`
    UPDATE reminders SET title = ?, medicine = ?, frequency = ?, timezone = ?, scheduled_at = ?, next_at = ?,
      status = 'active', alerted_for = NULL, updated_at = ?
    WHERE user_id = ? AND id = ?
  `).run(values.title.trim(), values.medicine.trim(), values.frequency, values.timezone, values.scheduledAt, values.scheduledAt, Date.now(), userId, reminderId);
  if (!Number(result.changes)) throw new Error("This reminder is not available.");
  return getReminder(userId, reminderId);
}

function deleteReminder(userId, reminderId) {
  const result = database.prepare("DELETE FROM reminders WHERE user_id = ? AND id = ?").run(userId, reminderId);
  if (!Number(result.changes)) throw new Error("This reminder is not available.");
}

function calendarParts(timestamp, timezone) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(timestamp));
  return Object.fromEntries(parts.map(({ type, value }) => [type, Number(value)]));
}

function localDateToTimestamp(parts, timezone) {
  const target = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second || 0);
  let timestamp = target;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const actual = calendarParts(timestamp, timezone);
    const represented = Date.UTC(actual.year, actual.month - 1, actual.day, actual.hour, actual.minute, actual.second);
    timestamp += target - represented;
  }
  return timestamp;
}

function nextOccurrence(timestamp, frequency, timezone, after = Date.now()) {
  const step = frequency === "weekly" ? 7 : 1;
  const parts = calendarParts(timestamp, timezone);
  const day = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + step, parts.hour, parts.minute, parts.second));
  let next = localDateToTimestamp({
    year: day.getUTCFullYear(), month: day.getUTCMonth() + 1, day: day.getUTCDate(),
    hour: parts.hour, minute: parts.minute, second: parts.second,
  }, timezone);
  while (next <= after) {
    day.setUTCDate(day.getUTCDate() + step);
    next = localDateToTimestamp({
      year: day.getUTCFullYear(), month: day.getUTCMonth() + 1, day: day.getUTCDate(),
      hour: parts.hour, minute: parts.minute, second: parts.second,
    }, timezone);
  }
  return next;
}

function setReminderPaused(userId, reminderId, paused) {
  return transaction(() => {
    const reminder = getReminder(userId, reminderId);
    if (!reminder) throw new Error("This reminder is not available.");
    let nextAt = reminder.nextAt;
    let scheduledAt = reminder.scheduledAt;
    if (!paused && nextAt <= Date.now()) {
      nextAt = reminder.frequency === "once"
        ? Date.now() + 60_000
        : nextOccurrence(scheduledAt, reminder.frequency, reminder.timezone);
      scheduledAt = nextAt;
    }
    database.prepare("UPDATE reminders SET status = ?, scheduled_at = ?, next_at = ?, alerted_for = NULL, updated_at = ? WHERE user_id = ? AND id = ?")
      .run(paused ? "paused" : "active", scheduledAt, nextAt, Date.now(), userId, reminderId);
    return getReminder(userId, reminderId);
  });
}

function getDueReminders(userId, now = Date.now()) {
  return transaction(() => {
    const rows = database.prepare(`
      SELECT * FROM reminders
      WHERE user_id = ? AND status = 'active' AND next_at <= ? AND (alerted_for IS NULL OR alerted_for <> next_at)
      ORDER BY next_at
    `).all(userId, now);
    const due = [];
    for (const row of rows) {
      const result = database.prepare("UPDATE reminders SET alerted_for = next_at, updated_at = ? WHERE user_id = ? AND id = ? AND alerted_for IS NOT next_at")
        .run(now, userId, row.id);
      if (Number(result.changes)) due.push(normalizeReminder({ ...row, alerted_for: row.next_at }));
    }
    return due;
  });
}

function resolveReminder(userId, reminderId, action, { minutes = 10 } = {}) {
  if (!["taken", "skipped", "snoozed"].includes(action)) throw new Error("Choose a valid action.");
  const snoozeMinutes = Number(minutes);
  if (action === "snoozed" && (!Number.isInteger(snoozeMinutes) || snoozeMinutes < 1 || snoozeMinutes > 120)) {
    throw new Error("Snooze must be between 1 and 120 minutes.");
  }
  return transaction(() => {
    const reminder = getReminder(userId, reminderId);
    if (!reminder || reminder.status !== "active" || reminder.nextAt === null) throw new Error("This reminder is not active.");
    const now = Date.now();
    database.prepare(`
      INSERT INTO reminder_history (id, user_id, reminder_id, title, medicine, action, occurred_at, recorded_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(crypto.randomUUID(), userId, reminder.id, reminder.title, reminder.medicine, action, reminder.nextAt, now);
    if (action === "snoozed") {
      database.prepare("UPDATE reminders SET next_at = ?, alerted_for = NULL, updated_at = ? WHERE user_id = ? AND id = ?")
        .run(now + snoozeMinutes * 60 * 1000, now, userId, reminderId);
    } else if (reminder.frequency === "once") {
      database.prepare("UPDATE reminders SET status = ?, next_at = NULL, updated_at = ? WHERE user_id = ? AND id = ?")
        .run(action, now, userId, reminderId);
    } else {
      const nextAt = nextOccurrence(reminder.scheduledAt, reminder.frequency, reminder.timezone, now);
      database.prepare("UPDATE reminders SET scheduled_at = ?, next_at = ?, alerted_for = NULL, updated_at = ? WHERE user_id = ? AND id = ?")
        .run(nextAt, nextAt, now, userId, reminderId);
    }
    return { reminder: getReminder(userId, reminderId) };
  });
}

function getTrustedContact(userId) {
  const row = database.prepare("SELECT name, contact, consent, share_conversation FROM trusted_contacts WHERE user_id = ?").get(userId);
  return row ? {
    name: row.name, contact: row.contact, consent: Boolean(row.consent),
    shareConversation: Boolean(row.share_conversation),
  } : null;
}

function saveTrustedContact(userId, values) {
  if (!values || typeof values.name !== "string" || !values.name.trim() || values.name.trim().length > 80) {
    throw new Error("Enter your trusted contact’s name.");
  }
  if (typeof values.contact !== "string" || !values.contact.trim() || values.contact.trim().length > 200) {
    throw new Error("Enter a phone number or email address.");
  }
  if (values.consent !== true) {
    throw new Error("Consent is required before saving this contact.");
  }
  const now = Date.now();
  database.prepare(`
    INSERT INTO trusted_contacts (user_id, name, contact, consent, share_conversation, updated_at)
    VALUES (?, ?, ?, 1, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET name = excluded.name, contact = excluded.contact, consent = 1,
      share_conversation = excluded.share_conversation, updated_at = excluded.updated_at
  `).run(userId, values.name.trim(), values.contact.trim(), Number(values.shareConversation === true), now);
  return getTrustedContact(userId);
}

function removeTrustedContact(userId) {
  database.prepare("DELETE FROM trusted_contacts WHERE user_id = ?").run(userId);
}

// ----- SOS: an in-app family alert. Nothing is sent outside SAHAYA; the alert screen offers Call / Message. -----
function normalizeSos(row) {
  return { id: row.id, source: row.source, status: row.status, createdAt: row.created_at, closedAt: row.closed_at };
}

function createSosAlert(userId, source) {
  if (!["button", "voice"].includes(source)) throw new Error("Choose a valid SOS source.");
  const id = crypto.randomUUID();
  const now = Date.now();
  database.prepare("INSERT INTO sos_alerts (id, user_id, source, status, created_at) VALUES (?, ?, ?, 'open', ?)").run(id, userId, source, now);
  return { alert: getSosAlerts(userId)[0], contact: getTrustedContact(userId) };
}

function closeSosAlert(userId, alertId) {
  const result = database.prepare("UPDATE sos_alerts SET status = 'closed', closed_at = ? WHERE user_id = ? AND id = ? AND status = 'open'")
    .run(Date.now(), userId, alertId);
  if (!Number(result.changes)) throw new Error("This alert is not open.");
  return normalizeSos(database.prepare("SELECT * FROM sos_alerts WHERE user_id = ? AND id = ?").get(userId, alertId));
}

function getSosAlerts(userId, limit = 10) {
  return database.prepare("SELECT * FROM sos_alerts WHERE user_id = ? ORDER BY created_at DESC LIMIT ?").all(userId, limit).map(normalizeSos);
}

function deleteAccount(userId) {
  const result = database.prepare("DELETE FROM users WHERE id = ?").run(userId);
  return Number(result.changes) > 0;
}

module.exports = {
  DB_PATH,
  closeSosAlert,
  createSosAlert,
  getSosAlerts,
  createReminder,
  deleteAccount,
  deleteReminder,
  deleteSession,
  deleteTrustedContact: removeTrustedContact,
  getDueReminders,
  getReminders,
  getTrustedContact,
  getUserForSession,
  issueSession,
  login,
  loginOrCreateDemoUser,
  nextOccurrence,
  register,
  resolveReminder,
  saveTrustedContact,
  setReminderPaused,
  updateProfile,
  updateReminder,
  verifyPassword,
};