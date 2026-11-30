"use strict";
// End-to-end API test for SAHAYA: `npm run test:api`.
// Starts its own servers on spare ports (4193-4199) with throwaway databases and voice caches,
// exercises the /api endpoints over real HTTP, then stops the servers. Needs no keys or services:
// the voice service, Ollama, SerpAPI and Sarvam are replaced by small fakes on ports 8901-8904.
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const APP_DIR = process.argv[2] || path.join(__dirname, "..");
const FAKE_ID = "00000000-0000-4000-8000-000000000000";
const results = [];
function record(name, ok, detail) { results.push({ name, ok, detail }); }
function section(title) { results.push({ section: title }); }

function baseEnv(port, extra = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sahaya-api-"));
  // Every test server gets its own throwaway database and voice cache, never the project's data/ folder.
  const env = { ...process.env, PORT: String(port), HOST: "127.0.0.1", SAHAYA_DB_PATH: path.join(tmp, "test.sqlite"), TTS_CACHE_DIR: path.join(tmp, "tts-cache"), ...extra };
  for (const key of ["SARVAM_API_KEY", "SERPAPI_API_KEY", "SERPAPI_ENDPOINT", "NODE_ENV", "LOCAL_TTS_URL", "TRUST_PROXY", "PUBLIC_ORIGIN",
    "SARVAM_API_BASE", "SARVAM_TRANSLATE_TIMEOUT_MS", "SAHAYA_ALLOW_BROWSER_TTS", "OLLAMA_MODEL", "OLLAMA_TIMEOUT_MS", "SEARCH_TIMEOUT_MS", "LOCAL_TTS_VOICE"]) if (!(key in extra)) delete env[key];
  // A real Ollama may be running on this computer: unless a test asks for one, point at a closed port.
  if (!("OLLAMA_URL" in extra)) env.OLLAMA_URL = "http://127.0.0.1:4188";
  // The tests never use the internet: the free sources point at a closed port unless a test fakes them.
  for (const key of ["OPEN_METEO_GEOCODING_URL", "OPEN_METEO_FORECAST_URL", "WIKIPEDIA_URL"]) if (!(key in extra)) env[key] = "http://127.0.0.1:4188";
  for (const key of ["SAHAYA_AI", "OLLAMA_STATUS_URL", "FREE_SOURCES_TIMEOUT_MS", "WIKIPEDIA_USER_AGENT"]) if (!(key in extra)) delete env[key];
  return { env, tmp };
}

function startServer(port, extraEnv) {
  const { env, tmp } = baseEnv(port, extraEnv);
  const child = spawn(process.execPath, ["server.js"], { cwd: APP_DIR, env, stdio: ["ignore", "pipe", "pipe"] });
  const server = { child, tmp, log: "", base: `http://127.0.0.1:${port}`, exitCode: null };
  child.stdout.on("data", (d) => { server.log += d; });
  child.stderr.on("data", (d) => { server.log += d; });
  server.exited = new Promise((resolve) => child.on("exit", (code) => { server.exitCode = code; resolve(code); }));
  server.ready = (async () => {
    for (let i = 0; i < 50; i++) {
      if (server.exitCode !== null) throw new Error(`server exited with code ${server.exitCode}`);
      try { await fetch(server.base + "/api/health"); return; } catch { await new Promise((r) => setTimeout(r, 200)); }
    }
    throw new Error("server did not start");
  })();
  server.ready.catch(() => {}); // refusal tests never await `ready`; callers that do still see the rejection

  server.stop = () => { child.kill(); setTimeout(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} }, 400); };
  return server;
}

class Client {
  constructor(base) { this.base = base; this.cookie = ""; }
  async call(method, url, body, { origin = true, headers: extra = {} } = {}) {
    const headers = { ...extra };
    if (origin) headers.Origin = this.base;
    if (this.cookie) headers.Cookie = this.cookie;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const res = await fetch(this.base + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const set = res.headers.get("set-cookie");
    if (set) this.cookie = set.split(";")[0].endsWith("=") ? "" : set.split(";")[0];
    const type = res.headers.get("content-type") || "";
    const isText = type.includes("json") || type.includes("text");
    const text = isText ? await res.text() : "";
    const bytes = isText ? null : Buffer.from(await res.arrayBuffer());
    let json; try { json = JSON.parse(text); } catch { json = null; }
    return { status: res.status, json, text, bytes, setCookie: set, type, headers: res.headers };
  }
}

async function check(name, promise, expectStatus, extra) {
  try {
    const r = await promise;
    let ok = Array.isArray(expectStatus) ? expectStatus.includes(r.status) : r.status === expectStatus;
    let note = "";
    if (ok && extra) { const e = extra(r); if (e !== true) { ok = false; note = ` — ${e}`; } }
    const msg = r.json?.error ? ` "${r.json.error}"` : "";
    record(name, ok, `${r.status}${msg}${note}`);
    return r;
  } catch (error) {
    record(name, false, `threw ${error.message}`);
    return null;
  }
}

// Every endpoint that reads or changes account data. Each must answer 401 without a session.
const DATA_ENDPOINTS = [
  ["GET", "/api/integrations"],
  ["GET", "/api/profile"],
  ["PATCH", "/api/profile", { name: "X" }],
  ["DELETE", "/api/account", { password: "whatever123" }],
  ["GET", "/api/reminders"],
  ["POST", "/api/reminders", { title: "x" }],
  ["GET", "/api/reminders/due"],
  ["PUT", `/api/reminders/${FAKE_ID}`, { title: "x" }],
  ["DELETE", `/api/reminders/${FAKE_ID}`],
  ["POST", `/api/reminders/${FAKE_ID}/resolve`, { action: "taken" }],
  ["POST", `/api/reminders/${FAKE_ID}/pause`],
  ["POST", `/api/reminders/${FAKE_ID}/resume`],
  ["GET", "/api/trusted-contact"],
  ["PUT", "/api/trusted-contact", { name: "x", contact: "y", consent: true }],
  ["DELETE", "/api/trusted-contact"],
  ["POST", "/api/chat", { messages: [{ role: "user", content: "hi" }] }],
  ["POST", "/api/voice/speech", { text: "hi" }],
  ["POST", "/api/voice/cancel", { session: "page-12345", turn: 1 }],
  ["POST", "/api/voice/transcribe", { audioBase64: "eA==", mimeType: "audio/webm" }],
  ["GET", "/api/sos"],
  ["POST", "/api/sos", { source: "voice" }],
  ["POST", `/api/sos/${FAKE_ID}/close`, {}],
];

async function normalModeTests() {
  section("SAHAYA API");
  const server = startServer(4199, {});
  try {
    await server.ready;
    const base = server.base;
    const a = new Client(base);
    const b = new Client(base);
    const anon = new Client(base);
    const userA = `tester-${Date.now().toString(36)}`;
    const passA = "Correct horse 123";

    await check("GET / serves the app page with the app shell hidden", anon.call("GET", "/"), 200,
      (r) => /id="appShell"\s+hidden/.test(r.text) || "app shell is not hidden by default");
    await check("Page CSP allows same-origin and blob: audio", fetch(base + "/").then((r) => ({ status: r.status, csp: r.headers.get("content-security-policy") })), 200,
      (r) => /media-src 'self' blob:/.test(r.csp) || r.csp);
    await check("app.js is sent gzip-compressed and decompresses to the real file", fetch(base + "/app.js", { headers: { "Accept-Encoding": "gzip" } })
      .then(async (r) => ({ status: r.status, encoding: r.headers.get("content-encoding"), body: await r.text() })), 200,
      (r) => (r.encoding === "gzip" && r.body === fs.readFileSync(path.join(APP_DIR, "app.js"), "utf8")) || `encoding ${r.encoding}`);
    await check("GET /api/health → 200 even with no AI; says AI is not set up", anon.call("GET", "/api/health"), 200,
      (r) => (r.json?.status === "ok" && r.json.available === false && /not set up/i.test(r.json.message)) || JSON.stringify(r.json));

    // Pre-recorded voice clips (public/audio/)
    await check("GET /audio/manifest.json → 200 JSON", anon.call("GET", "/audio/manifest.json"), 200,
      (r) => (r.type.includes("json") && typeof r.json?.phrases === "object") || r.text);
    await check("GET /audio/<missing>.mp3 → 404", anon.call("GET", "/audio/not-recorded-yet.mp3"), 404);
    await check("GET /audio/..%2Fserver.js (path traversal) → 404", anon.call("GET", "/audio/..%2Fserver.js"), 404);
    await check("GET /audio/x.wav (not an allowed type) → 404", anon.call("GET", "/audio/x.wav"), 404);
    await check("GET /tts-phrases.json is not served → 404", anon.call("GET", "/tts-phrases.json"), 404);
    await check("No HSTS header over plain HTTP", fetch(base + "/").then((r) => ({ status: r.status, hsts: r.headers.get("strict-transport-security") })), 200,
      (r) => r.hsts === null || r.hsts);

    // Signed-out access
    await check("GET /api/session without login → 401", anon.call("GET", "/api/session"), 401);
    for (const [method, url, body] of DATA_ENDPOINTS) {
      await check(`${method} ${url.replace(FAKE_ID, ":id")} without login → 401`, anon.call(method, url, body), 401);
    }
    await check("POST without Origin header → 403", anon.call("POST", "/api/register", { username: "nobody1", password: "long enough pass", name: "X" }, { origin: false }), 403);

    // Public welcome voice
    await check("GET /api/welcome-voice is public; Telugu by default; no server voice, no browser voice", anon.call("GET", "/api/welcome-voice"), 200,
      (r) => (r.json?.text === "వాణికి స్వాగతం" && r.json?.provider === "none" && r.json?.browserFallback === false) || JSON.stringify(r.json));
    await check("GET /api/welcome-voice?lang=en → English text", anon.call("GET", "/api/welcome-voice?lang=en"), 200,
      (r) => r.json?.text === "Welcome to Vani" || JSON.stringify(r.json));
    await check("GET /api/welcome-voice/audio with no server voice → 503, no browser fallback", anon.call("GET", "/api/welcome-voice/audio"), 503,
      (r) => r.json?.fallback === null || JSON.stringify(r.json));

    // Credential rules
    await check("Register username 'abc' (3 chars) → 400", anon.call("POST", "/api/register", { username: "abc", password: passA, name: "A" }), 400, (r) => /username/i.test(r.json?.error) || "wrong error");
    await check("Register passphrase of 7 chars → 400", anon.call("POST", "/api/register", { username: "abcd", password: "1234567", name: "A" }), 400, (r) => /passphrase/i.test(r.json?.error) || "wrong error");
    await check("Register 4-char username + 8-char passphrase → 201", anon.call("POST", "/api/register", { username: `u${Date.now().toString(36).slice(-3)}`, password: "12345678", name: "Edge" }), 201);

    // Main account
    await check("Register valid account → 201; cookie HttpOnly, not Secure over plain HTTP", a.call("POST", "/api/register", { username: userA, password: passA, name: "Amma", age: 70 }), 201,
      (r) => (r.setCookie?.includes("HttpOnly") && r.setCookie.includes("SameSite=Strict") && !/;\s*Secure/.test(r.setCookie)) || r.setCookie);
    await check("Register same username again → 409", anon.call("POST", "/api/register", { username: userA.toUpperCase(), password: passA, name: "Dup" }), 409, (r) => /already in use/i.test(r.json?.error) || "raw DB error leaked");
    await check("GET /api/session → 200", a.call("GET", "/api/session"), 200, (r) => (r.json?.user?.username === userA && !("demoMode" in r.json)) || JSON.stringify(r.json));

    await check("GET /api/integrations has speechToText.mode, no secrets, no prescription", a.call("GET", "/api/integrations"), 200, (r) =>
      (r.json?.speechToText?.mode === "short audio upload, not realtime streaming" && !("prescriptionScanning" in r.json)) || JSON.stringify(r.json));

    await check("GET /api/profile → 200", a.call("GET", "/api/profile"), 200);
    await check("PATCH /api/profile → 200", a.call("PATCH", "/api/profile", { name: "Amma Garu", age: 72, preferences: { fontScale: 1.2, highContrast: true, speechRate: 0.9, voiceEnabled: true } }), 200,
      (r) => (r.json?.profile?.name === "Amma Garu" && r.json.profile.language === "en-IN") || JSON.stringify(r.json?.profile));

    // Reminders
    const rem = { title: "Take BP tablet", medicine: "BP tablet", frequency: "daily", scheduledAt: Date.now() + 3_600_000, timezone: "Asia/Kolkata" };
    await check("Create reminder in the past → 400", a.call("POST", "/api/reminders", { ...rem, scheduledAt: Date.now() - 1000 }), 400);
    await check("Create reminder with blank title → 400", a.call("POST", "/api/reminders", { ...rem, title: " " }), 400);
    const created = await check("Create reminder → 201", a.call("POST", "/api/reminders", rem), 201);
    const id = created?.json?.reminder?.id;
    await check("List reminders → 1 item", a.call("GET", "/api/reminders"), 200, (r) => r.json?.reminders?.length === 1 || `got ${r.json?.reminders?.length}`);
    await check("Edit reminder (PUT) → 200", a.call("PUT", `/api/reminders/${id}`, { ...rem, title: "Take BP tablet after breakfast" }), 200,
      (r) => r.json?.reminder?.title === "Take BP tablet after breakfast" || "title not updated");
    await check("Pause reminder → 200", a.call("POST", `/api/reminders/${id}/pause`), 200, (r) => r.json?.reminder?.status === "paused" || `status ${r.json?.reminder?.status}`);
    await check("Resume reminder → 200", a.call("POST", `/api/reminders/${id}/resume`), 200, (r) => r.json?.reminder?.status === "active" || `status ${r.json?.reminder?.status}`);
    await check("Resolve reminder with invalid action → 400", a.call("POST", `/api/reminders/${id}/resolve`, { action: "explode" }), 400);
    await check("Snooze for 5 minutes → next alert in 5 minutes", a.call("POST", `/api/reminders/${id}/resolve`, { action: "snoozed", minutes: 5 }), 200,
      (r) => (Math.abs(r.json?.reminder?.nextAt - r.json?.reminder?.updatedAt - 5 * 60_000) < 2000) || JSON.stringify(r.json));
    await check("Snooze for 500 minutes → 400", a.call("POST", `/api/reminders/${id}/resolve`, { action: "snoozed", minutes: 500 }), 400);
    await check("Resolve reminder as taken → 200", a.call("POST", `/api/reminders/${id}/resolve`, { action: "taken" }), 200);
    await check("GET /api/reminders/due → 200", a.call("GET", "/api/reminders/due"), 200);

    // Privacy between accounts
    await check("Register second account → 201", b.call("POST", "/api/register", { username: `${userA}-b`, password: passA, name: "Other" }), 201);
    await check("Second account sees 0 reminders", b.call("GET", "/api/reminders"), 200, (r) => r.json?.reminders?.length === 0 || `sees ${r.json?.reminders?.length}`);
    await check("Second account can't edit first's reminder", b.call("PUT", `/api/reminders/${id}`, { ...rem, title: "hijack" }), [400, 403, 404]);
    await check("Second account can't delete first's reminder", b.call("DELETE", `/api/reminders/${id}`), [400, 403, 404]);
    await check("First account's reminder still intact", a.call("GET", "/api/reminders"), 200,
      (r) => r.json?.reminders?.[0]?.title === "Take BP tablet after breakfast" || "reminder was changed");

    // Trusted contact
    await check("Save trusted contact without consent → 400", a.call("PUT", "/api/trusted-contact", { name: "Daughter", contact: "98765 43210", consent: false, shareConversation: false }), 400);
    await check("Save trusted contact with consent → 200", a.call("PUT", "/api/trusted-contact", { name: "Daughter", contact: "98765 43210", consent: true, shareConversation: true }), 200);
    await check("Get trusted contact → 200", a.call("GET", "/api/trusted-contact"), 200, (r) => r.json?.contact?.name === "Daughter" || "missing");

    // SOS family alert
    const sos = await check("SOS by voice → 201 with the trusted contact", a.call("POST", "/api/sos", { source: "voice" }), 201,
      (r) => (r.json?.alert?.status === "open" && r.json.alert.source === "voice" && r.json.contact?.name === "Daughter") || JSON.stringify(r.json));
    await check("The SOS contact's number becomes a safe +91 link", Promise.resolve({ status: 200 }), 200, () => {
      const links = require("../sos-links").sosLinks({ phone: sos.json.contact.contact, message: "x", userAgent: "Android" });
      return links.call === "tel:+919876543210" || JSON.stringify(links);
    });
    await check("sos-links.js is served to the page", anon.call("GET", "/sos-links.js"), 200, (r) => /cleanPhone/.test(r.text) || "missing");
    await check("The page may ask for location and microphone, nothing else", fetch(base + "/").then((r) => ({ status: r.status, policy: r.headers.get("permissions-policy") })), 200,
      (r) => r.policy === "microphone=(self), camera=(), geolocation=(self)" || r.policy);
    await check("SOS history lists the open alert", a.call("GET", "/api/sos"), 200, (r) => r.json?.alerts?.[0]?.status === "open" || JSON.stringify(r.json));
    await check("Second account can't see or close the alert", b.call("POST", `/api/sos/${sos?.json?.alert?.id}/close`, {}), 400);
    await check("Close SOS (I'm OK) → 200", a.call("POST", `/api/sos/${sos?.json?.alert?.id}/close`, {}), 200, (r) => r.json?.alert?.status === "closed" || JSON.stringify(r.json));
    await check("Second account can't see the contact", b.call("GET", "/api/trusted-contact"), 200, (r) => r.json?.contact == null || "leaked");
    await check("Delete trusted contact → 200", a.call("DELETE", "/api/trusted-contact"), 200, (r) => r.json?.contact === null || "not cleared");

    // Providers that are not configured / not running
    await check("Chat with no messages → 400", a.call("POST", "/api/chat", { messages: [] }), 400);
    await check("Chat with no AI and no search → 200 polite \"reminders and SOS\" message", a.call("POST", "/api/chat", { messages: [{ role: "user", content: "Hello VANI" }] }), 200,
      (r) => (r.json?.notice === "unavailable" && r.json.path === "unavailable" && /SOS/.test(r.json.reply)) || JSON.stringify(r.json));
    await check("Weather with no key and no internet → honest Telugu message, nothing invented", a.call("POST", "/api/chat", { messages: [{ role: "user", content: "ఈరోజు వాతావరణం ఎలా ఉంది?" }] }), 200,
      (r) => (r.json?.path === "weather-failed" && r.json.language === "te" && /చూడలేకపోయాను/.test(r.json.reply) && !/\d/.test(r.json.reply)) || JSON.stringify(r.json));
    await check("Speech with no server voice → 503, no browser fallback", a.call("POST", "/api/voice/speech", { text: "Hello" }), 503,
      (r) => r.json?.fallback === null || JSON.stringify(r.json));
    await check("Integrations report AI not set up and search key not set", a.call("GET", "/api/integrations"), 200,
      (r) => (r.json?.ai?.setUp === false && r.json.search?.configured === false) || JSON.stringify({ ai: r.json?.ai, search: r.json?.search }));
    await check("Integrations report no server voice, browser voice off by default", a.call("GET", "/api/integrations"), 200,
      (r) => (r.json?.textToSpeech?.configured === false && r.json.textToSpeech.browserFallback === false) || JSON.stringify(r.json?.textToSpeech));
    await check("Transcribe without SARVAM_API_KEY → error", a.call("POST", "/api/voice/transcribe", { audioBase64: Buffer.from("x").toString("base64"), mimeType: "audio/webm" }), [400, 503]);
    await check("Unknown API endpoint → 404", a.call("GET", "/api/does-not-exist"), 404);

    // Logout / login / delete
    await check("Delete reminder → 200", a.call("DELETE", `/api/reminders/${id}`), 200);
    await check("Logout → 200", a.call("POST", "/api/logout"), 200);
    await check("Session after logout → 401", a.call("GET", "/api/session"), 401);
    await check("Data after logout → 401", a.call("GET", "/api/reminders"), 401);
    await check("Login with wrong passphrase → 401", a.call("POST", "/api/login", { username: userA, password: "wrong passphrase" }), 401);
    await check("Login (username in caps) → 200", a.call("POST", "/api/login", { username: userA.toUpperCase(), password: passA }), 200);
    await check("Delete account with wrong passphrase → 401", a.call("DELETE", "/api/account", { password: "wrong passphrase" }), 401);
    await check("Delete account → 200", a.call("DELETE", "/api/account", { password: passA }), 200);
    await check("Login to deleted account → 401", anon.call("POST", "/api/login", { username: userA, password: passA }), 401);
    await check("Try Demo button (POST /api/demo-login) still works → 200", new Client(base).call("POST", "/api/demo-login", {}), 200,
      (r) => r.json?.user?.username === "sahaya_demo" || JSON.stringify(r.json));
  } catch (error) {
    record("normal-mode run", false, `${error.message}\n${server.log}`);
  } finally {
    server.stop();
  }
}

// A stand-in for tts-service: answers POST /synthesize with a small MP3-looking clip and counts calls.
function startFakeVoiceService(port) {
  const http = require("node:http");
  const service = { calls: [] };
  service.server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => { body += d; });
    req.on("end", () => {
      if (req.method === "GET" && req.url === "/health") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: "ok" }));
      } else if (req.method === "POST" && req.url === "/synthesize") {
        service.calls.push(JSON.parse(body));
        const clip = Buffer.concat([Buffer.from("ID3"), Buffer.alloc(200, 7)]);
        res.writeHead(200, { "Content-Type": "audio/mpeg", "Content-Length": clip.length });
        res.end(clip);
      } else {
        res.writeHead(404); res.end();
      }
    });
  });
  return new Promise((resolve) => service.server.listen(port, "127.0.0.1", () => resolve(service)));
}

async function serverVoiceTests() {
  section("Server voice (fake local voice service)");
  const voice = await startFakeVoiceService(8901);
  const server = startServer(4197, { LOCAL_TTS_URL: "http://127.0.0.1:8901" });
  try {
    await server.ready;
    const anon = new Client(server.base);
    const user = new Client(server.base);
    for (let i = 0; i < 25 && !/Voice:/.test(server.log); i++) await new Promise((resolve) => setTimeout(resolve, 200));
    await check("Server log names the voice order", Promise.resolve({ status: 200 }), 200,
      () => /Voice: Indic Parler-TTS \(self-hosted\)\r?\n/.test(server.log) || server.log);
    await check("GET /api/welcome-voice → provider server", anon.call("GET", "/api/welcome-voice"), 200, (r) => r.json?.provider === "server" || JSON.stringify(r.json));
    await check("GET /api/welcome-voice/audio (signed out) → 200 audio/mpeg from local", anon.call("GET", "/api/welcome-voice/audio"), 200,
      (r) => (r.type === "audio/mpeg" && r.headers.get("x-tts-provider") === "local" && r.bytes?.length === 203) || `${r.type} ${r.headers.get("x-tts-provider")}`);
    await user.call("POST", "/api/demo-login", {});
    await check("Integrations list the local voice", user.call("GET", "/api/integrations"), 200,
      (r) => (r.json?.textToSpeech?.configured === true && r.json.textToSpeech.providers?.[0]?.id === "local") || JSON.stringify(r.json?.textToSpeech));
    const before = voice.calls.length;
    await check("POST /api/voice/speech → 200 audio/mpeg, cache miss", user.call("POST", "/api/voice/speech", { text: "Your BP tablet is due now." }), 200,
      (r) => (r.type === "audio/mpeg" && r.headers.get("x-tts-cache") === "miss") || `${r.type} ${r.headers.get("x-tts-cache")}`);
    await check("Same text again → cache hit, not regenerated", user.call("POST", "/api/voice/speech", { text: "Your  BP tablet is due now. " }), 200,
      () => voice.calls.length === before + 1 || `voice service called ${voice.calls.length - before} times`);
    await check("Local voice service receives the voice description and mp3 format", Promise.resolve({ status: 200 }), 200,
      () => (voice.calls.at(-1)?.format === "mp3" && typeof voice.calls.at(-1)?.voice === "string") || JSON.stringify(voice.calls.at(-1)));
    await check("Cancel earlier speech → 200, even if the voice service does not know it", user.call("POST", "/api/voice/cancel", { session: "page-12345", turn: 2 }), 200);
    await check("Cancel with nonsense → 200, nothing breaks", user.call("POST", "/api/voice/cancel", { session: 5, turn: "x" }), 200);
    await check("Speech text over 2,500 characters → 400", user.call("POST", "/api/voice/speech", { text: "x".repeat(2501) }), 400);
    await check("Generated audio is cached on disk", Promise.resolve({ status: 200 }), 200, () => {
      const dir = path.join(server.tmp, "tts-cache");
      const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".mp3")) : [];
      return files.length >= 2 || `files: ${files.join(", ")}`;
    });
  } catch (error) {
    record("server-voice run", false, `${error.message}\n${server.log}`);
  } finally {
    server.stop();
    voice.server.close();
  }

  section("Voice service down");
  const down = startServer(4196, { LOCAL_TTS_URL: "http://127.0.0.1:4189" });
  try {
    await down.ready;
    const user = new Client(down.base);
    await user.call("POST", "/api/demo-login", {});
    await check("Speech when the voice service is unreachable → 503, no browser fallback", user.call("POST", "/api/voice/speech", { text: "Hello" }), 503,
      (r) => r.json?.fallback === null || JSON.stringify(r.json));
    await check("Welcome audio when the voice service is unreachable → 503", new Client(down.base).call("GET", "/api/welcome-voice/audio"), 503);
    await check("Welcome voice → none when the service is down (clips still play)", new Client(down.base).call("GET", "/api/welcome-voice"), 200,
      (r) => r.json?.provider === "none" || JSON.stringify(r.json));
  } catch (error) {
    record("voice-down run", false, `${error.message}\n${down.log}`);
  } finally {
    down.stop();
  }
}

async function dockerDefaultsTests() {
  section("Docker defaults, no optional profiles (voice and AI hosts do not exist)");
  const server = startServer(4193, { HOST: "0.0.0.0", LOCAL_TTS_URL: "http://tts:8001", OLLAMA_URL: "http://ollama:11434", OLLAMA_MODEL: "qwen3:1.7b" });
  try {
    await server.ready;
    await new Promise((resolve) => setTimeout(resolve, 2500)); // let the startup status lines print
    await check("Starts and logs what is not set up", Promise.resolve({ status: 200 }), 200,
      () => (/not reachable/.test(server.log) && /AI chat .*not set up/.test(server.log) && /search key not set/.test(server.log)) || server.log);
    await check("Welcome screen is served", new Client(server.base).call("GET", "/"), 200, (r) => /welcomeTitleAuth/.test(r.text) || "no welcome markup");
    await check("Welcome voice → none (voice profile not running; the recorded clip plays)", new Client(server.base).call("GET", "/api/welcome-voice"), 200,
      (r) => r.json?.provider === "none" || JSON.stringify(r.json));
    const user = new Client(server.base);
    await check("Register works", user.call("POST", "/api/register", { username: `dock-${Date.now().toString(36)}`, password: "Correct horse 123", name: "Docker" }), 201);
    const started = Date.now();
    const speech = await check("Speech → 503 quickly, no browser fallback", user.call("POST", "/api/voice/speech", { text: "Hello" }), 503,
      (r) => (r.json?.fallback === null && Date.now() - started < 5000) || `${Date.now() - started} ms ${JSON.stringify(r.json)}`);
    await check("Chat → polite \"reminders and SOS\" message", user.call("POST", "/api/chat", { messages: [{ role: "user", content: "How do I make a video call?" }] }), 200,
      (r) => (r.json?.notice === "unavailable" && r.json.language === "en") || JSON.stringify(r.json));
    await check("News with no key → honest line about the search key", user.call("POST", "/api/chat", { messages: [{ role: "user", content: "What is the latest news today?" }] }), 200,
      (r) => (r.json?.path === "live-needs-key" && /without the search key/.test(r.json.reply)) || JSON.stringify(r.json));
    await check("Reminders work", user.call("POST", "/api/reminders", { title: "Take BP tablet", medicine: "BP tablet", frequency: "daily", scheduledAt: Date.now() + 3_600_000, timezone: "Asia/Kolkata" }), 201);
    await check("Server is still healthy after all of that", new Client(server.base).call("GET", "/api/health"), 200);
    void speech;
  } catch (error) {
    record("docker-defaults run", false, `${error.message}
${server.log}`);
  } finally {
    server.stop();
  }
}

// Small HTTP fakes. `mode` can be changed between requests: "ok", "error" (HTTP 500) or "slow".
function startFake(port, handle) {
  const http = require("node:http");
  const fake = { mode: "ok", calls: [] };
  fake.server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => { body += d; });
    req.on("end", () => {
      const send = (status, payload) => {
        if (res.writableEnded) return;
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(payload));
      };
      handle(fake, req, body, send);
    });
  });
  fake.close = () => new Promise((resolve) => { fake.server.closeAllConnections?.(); fake.server.close(resolve); });
  return new Promise((resolve) => fake.server.listen(port, "127.0.0.1", () => resolve(fake)));
}

// Ollama stand-in: /api/tags lists the model; /api/chat answers in the language the system prompt asks for.
function startFakeOllama(port, model) {
  return startFake(port, (fake, req, body, send) => {
    if (req.method === "GET" && req.url === "/api/tags") return send(200, { models: [{ name: model, model }] });
    if (req.method === "POST" && req.url === "/api/chat") {
      const request = JSON.parse(body);
      fake.calls.push(request);
      if (fake.mode === "error") return send(500, { error: "model crashed" });
      if (fake.mode === "slow") return setTimeout(() => send(200, { message: { content: "too late" } }), 3000);
      const usedSearch = request.messages.some((m) => m.role === "system" && m.content.startsWith("Web results:"));
      const content = `<think>thinking</think>${usedSearch ? "According to the web results, here is the answer." : "Here is a general answer."}${/health question/.test(request.messages[0].content) ? " Take 500 mg daily. Eat beef." : ""} ఇది తప్పు. **Second sentence.**`;
      return send(200, { message: { role: "assistant", content } });
    }
    send(404, {});
  });
}

// SerpAPI stand-in.
function startFakeSearch(port) {
  return startFake(port, (fake, req, body, send) => {
    if (req.method !== "GET" || !req.url.startsWith("/search.json")) return send(404, {});
    fake.calls.push(new URL(req.url, "http://x").searchParams);
    if (fake.mode === "error") return send(500, { error: "search broke" });
    if (fake.mode === "slow") return setTimeout(() => send(200, { organic_results: [] }), 3000);
    send(200, { organic_results: [
      { title: "Weather today", link: "https://weather.example/vijayawada", snippet: "Vijayawada is sunny today at 31 degrees. Light rain is possible in the evening." },
      { title: "Forecast", link: "https://forecast.example/ap", snippet: "Coastal Andhra stays warm this week." },
    ] });
  });
}

// Sarvam translation stand-in. mode "ok", "error", "slow", or "answer-error" (only en -> te fails).
function startFakeSarvam(port) {
  return startFake(port, (fake, req, body, send) => {
    if (req.method !== "POST" || req.url !== "/translate") return send(404, {});
    const request = JSON.parse(body);
    fake.calls.push(request);
    const toTelugu = request.target_language_code === "te-IN";
    if (fake.mode === "error" || (fake.mode === "answer-error" && toTelugu)) return send(500, { error: { message: "translate broke" } });
    if (fake.mode === "slow") return setTimeout(() => send(200, { translated_text: "too late" }), 3000);
    const questions = [[/వాతావరణ/, "What is the weather today?"], [/షుగర్/, "What should people with diabetes eat?"], [/OTP/, "Can I share my OTP?"], [/తిరుపతి/, "Where is Tirupati?"]];
    send(200, { translated_text: toTelugu ? ["ఇది అనువదించిన జవాబు.", ...(request.input.match(/\d+/g) || [])].join(" ") : (questions.find(([pattern]) => pattern.test(request.input))?.[1] || "How do I send a photo on WhatsApp?") });
  });
}

// What judges get from "docker compose up": no keys. Weather and facts from fakes of the free sources.
async function freeSourceTests() {
  section("No keys: free weather and facts, and the AI getting ready (fakes)");
  const MODEL = "qwen3:1.7b";
  const ollama = await startFakeOllama(8902, MODEL);
  const net = await startFake(8906, (fake, req, body, send) => {
    const url = new URL(req.url, "http://x");
    fake.calls.push({ path: url.pathname, query: url.searchParams, agent: req.headers["user-agent"] });
    if (fake.mode === "error") return send(500, {});
    if (fake.mode === "slow") return setTimeout(() => send(200, {}), 3000);
    if (url.pathname === "/geo") return send(200, { results: url.searchParams.get("name") === "Nowhere" ? [] : [{ name: url.searchParams.get("name"), latitude: 16.5, longitude: 80.6 }] });
    if (url.pathname === "/forecast") return send(200, { current: { temperature_2m: 30.6, relative_humidity_2m: 46, weather_code: 3 }, daily: { weather_code: [3, 61], temperature_2m_max: [31, 29], temperature_2m_min: [20, 19], precipitation_probability_max: [5, 70] } });
    if (url.pathname === "/w/rest.php/v1/search/page") return send(200, { pages: [{ key: "A._P._J._Abdul_Kalam", title: "A. P. J. Abdul Kalam" }] });
    if (url.pathname.startsWith("/api/rest_v1/page/summary/")) return send(200, { type: "standard", title: "A. P. J. Abdul Kalam", extract: "Abdul Kalam was an Indian aerospace engineer and president of India." });
    send(404, {});
  });
  const status = await startFake(8907, (fake, req, body, send) => send(200, { phase: "downloading-model", percent: 43.9, model: MODEL }));
  const free = { OPEN_METEO_GEOCODING_URL: "http://127.0.0.1:8906/geo", OPEN_METEO_FORECAST_URL: "http://127.0.0.1:8906/forecast", WIKIPEDIA_URL: "http://127.0.0.1:8906", FREE_SOURCES_TIMEOUT_MS: "800" };
  const ask = (client, content, language = "en") => client.call("POST", "/api/chat", { language, messages: [{ role: "user", content }] });

  const server = startServer(4194, { ...free, OLLAMA_URL: "http://127.0.0.1:8902", OLLAMA_MODEL: "auto", OLLAMA_STATUS_URL: "http://127.0.0.1:8907" });
  try {
    await server.ready;
    const user = new Client(server.base);
    await user.call("POST", "/api/demo-login", {});
    await check("OLLAMA_MODEL=auto uses the model that is installed", user.call("GET", "/api/health"), 200, (r) => (r.json?.available === true && r.json.model === MODEL) || JSON.stringify(r.json));
    await check("Weather (English) → measured numbers, Open-Meteo link, AI not used", ask(user, "What is the weather in Hyderabad today?"), 200,
      (r) => (r.json?.path === "weather" && r.json.reply.startsWith("In Hyderabad it is 31°C now, cloudy.") && r.json.sources[0].link === "https://open-meteo.com/" && ollama.calls.length === 0) || JSON.stringify(r.json));
    await check("Weather (Telugu) → fixed Telugu sentences, no translation needed", ask(user, "ఈరోజు విజయవాడ వాతావరణం ఎలా ఉంది?", "te"), 200,
      (r) => (r.json?.path === "weather" && r.json.reply.startsWith("విజయవాడలో ఇప్పుడు 31 డిగ్రీల") && ollama.calls.length === 0) || JSON.stringify(r.json));
    const before = net.calls.length;
    await check("Same weather again → from the cache", ask(user, "Hyderabad weather"), 200, (r) => (r.json?.path === "weather" && net.calls.length === before) || JSON.stringify(r.json));
    await check("Unknown place → honest message", ask(user, "What is the weather in Nowhere?"), 200, (r) => (r.json?.path === "weather-failed" && !/\d/.test(r.json.reply)) || JSON.stringify(r.json));
    await check("General fact → Wikipedia summary given to the AI, shown as the source", ask(user, "Who was APJ Abdul Kalam?"), 200,
      (r) => (r.json?.path === "wikipedia+ai" && /wiki\/A\._P\._J\._Abdul_Kalam$/.test(r.json.sources[0].link) && ollama.calls.at(-1).model === MODEL && JSON.stringify(ollama.calls.at(-1).messages).includes("aerospace engineer") && !/may not have/.test(r.json.reply)) || JSON.stringify(r.json));
    record("Wikipedia is told clearly who is asking", net.calls.some((c) => c.path.includes("summary") && /^SahayaVoiceCompanion/.test(c.agent)), "");
    await check("Telugu question without translation → English after the fixed Telugu line", ask(user, "వాట్సాప్‌లో ఫోటో ఎలా పంపాలి?", "te"), 200, (r) => r.json?.reply.startsWith("ఈ సమాధానం ఇంగ్లీష్‌లో ఉంది. ") || JSON.stringify(r.json));
    const aiCalls = ollama.calls.length;
    await check("Gold price (English and Telugu) → honest line, the AI is not asked", ask(user, "What is the gold price today?"), 200, (r) => (r.json?.path === "live-needs-key" && ollama.calls.length === aiCalls) || JSON.stringify(r.json));
    await check("…బంగారం ధర ఎంత?", ask(user, "బంగారం ధర ఎంత?", "te"), 200, (r) => (r.json?.path === "live-needs-key" && /సెర్చ్ కీ లేకుండా/.test(r.json.reply) && ollama.calls.length === aiCalls) || JSON.stringify(r.json));
    ollama.mode = "error";
    await check("AI down → the Wikipedia text itself", ask(user, "Who was Abdul Kalam?"), 200, (r) => (r.json?.path === "wikipedia-only" && /aerospace engineer/.test(r.json.reply)) || JSON.stringify(r.json));
    ollama.mode = "ok";
    for (const mode of ["error", "slow"]) {
      net.mode = mode;
      const started = Date.now();
      await check(`Free sources ${mode} → honest weather message, quickly`, ask(user, mode === "error" ? "weather in Guntur" : "weather in Nellore"), 200, (r) => (r.json?.path === "weather-failed" && Date.now() - started < 2500) || JSON.stringify(r.json));
    }
  } catch (error) {
    record("free-sources run", false, `${error.message}\n${server.log}`);
  } finally {
    server.stop();
    await server.exited;
  }

  net.mode = "ok";
  const starting = startServer(4193, { ...free, OLLAMA_MODEL: "auto", OLLAMA_STATUS_URL: "http://127.0.0.1:8907" });
  try {
    await starting.ready;
    const user = new Client(starting.base);
    await check("While the AI downloads, the app works: register", user.call("POST", "/api/register", { username: `wait-${Date.now().toString(36)}`, password: "Correct horse 123", name: "Wait" }), 201);
    await check("Health says the AI is getting ready (43%)", user.call("GET", "/api/health"), 200, (r) => (r.json?.status === "ok" && r.json.available === false && r.json.gettingReady === true && r.json.percent === 43) || JSON.stringify(r.json));
    await check("A question meanwhile → clear Telugu message with the percent", ask(user, "రామాయణం ఎవరు రాశారు?", "te"), 200, (r) => (r.json?.path === "ai-getting-ready" && /సిద్ధమవుతోంది \(43 శాతం/.test(r.json.reply) && /SOS/.test(r.json.reply)) || JSON.stringify(r.json));
    await check("…and in English", ask(user, "How do I make a video call?"), 200, (r) => /getting ready \(43% downloaded\)/.test(r.json?.reply) || JSON.stringify(r.json));
    await check("Weather already works", ask(user, "weather in Guntur"), 200, (r) => r.json?.path === "weather" || JSON.stringify(r.json));
    await check("Reminders already work", user.call("POST", "/api/reminders", { title: "BP tablet", medicine: "BP", frequency: "daily", scheduledAt: Date.now() + 3_600_000, timezone: "Asia/Kolkata" }), 201);
    await check("SOS already works", user.call("POST", "/api/sos", { source: "button" }), 201);
  } catch (error) {
    record("ai-getting-ready run", false, `${error.message}\n${starting.log}`);
  } finally {
    starting.stop();
    await starting.exited;
  }

  const off = startServer(4198, { ...free, OLLAMA_URL: "http://127.0.0.1:8902", OLLAMA_STATUS_URL: "http://127.0.0.1:8907", SAHAYA_AI: "off" });
  try {
    await off.ready;
    const user = new Client(off.base);
    await user.call("POST", "/api/demo-login", {});
    const calls = ollama.calls.length;
    await check("SAHAYA_AI=off → the AI is never asked; weather still works", ask(user, "How do I make a video call?"), 200, (r) => (r.json?.path === "unavailable" && ollama.calls.length === calls) || JSON.stringify(r.json));
    await check("…weather", ask(user, "weather in Guntur"), 200, (r) => r.json?.path === "weather" || JSON.stringify(r.json));
  } catch (error) {
    record("ai-off run", false, `${error.message}\n${off.log}`);
  } finally {
    off.stop();
    await off.exited;
    await ollama.close();
    await net.close();
    await status.close();
  }
}

// The welcome page's Try Demo button, as a browser on localhost and a phone on a tunnel link send it.
async function tryDemoTests() {
  section("Try Demo button");
  const http = require("node:http");
  const server = startServer(4194, {});
  // fetch() ignores a custom Host header, so this uses node:http.
  const raw = (method, url, headers) => new Promise((resolve, reject) => {
    const body = method === "POST" ? "{}" : "";
    const request = http.request(server.base + url, { method, headers: { ...(body ? { "Content-Type": "application/json", "Content-Length": 2 } : {}), ...headers } }, (response) => {
      let text = "";
      response.on("data", (d) => { text += d; });
      response.on("end", () => {
        let json = null;
        try { json = JSON.parse(text); } catch { /* not JSON */ }
        resolve({ status: response.statusCode, json, setCookie: response.headers["set-cookie"]?.[0] || "" });
      });
    });
    request.on("error", reject);
    request.end(body);
  });
  try {
    await server.ready;
    const visitor = new Client(server.base);
    await check("Try Demo on a fresh, zero-key server → 200 and signed in", visitor.call("POST", "/api/demo-login", {}), 200,
      (r) => (r.json?.user?.username === "sahaya_demo" && /HttpOnly/.test(r.setCookie || "") && !/;\s*Secure/.test(r.setCookie)) || JSON.stringify(r.json));
    await check("The demo session works on the next request", visitor.call("GET", "/api/session"), 200, (r) => r.json?.user?.username === "sahaya_demo" || JSON.stringify(r.json));
    await check("Try Demo by a second visitor → 200", new Client(server.base).call("POST", "/api/demo-login", {}), 200, (r) => r.json?.user?.username === "sahaya_demo" || JSON.stringify(r.json));
    const tunnel = { Host: "quiet-river.trycloudflare.com", Origin: "https://quiet-river.trycloudflare.com", "X-Forwarded-Proto": "https", "X-Forwarded-For": "203.0.113.9" };
    const phone = await check("Try Demo through an HTTPS tunnel link → 200 with a cookie", raw("POST", "/api/demo-login", tunnel), 200,
      (r) => (/sahaya_session=/.test(r.setCookie) && r.json?.user?.username === "sahaya_demo") || JSON.stringify(r));
    await check("The phone's session works through the tunnel", raw("GET", "/api/session", { ...tunnel, Cookie: (phone?.setCookie || "").split(";")[0] }), 200);
    await check("Try Demo sent by another website → 403", raw("POST", "/api/demo-login", { ...tunnel, Origin: "https://evil.example" }), 403);
    for (const [method, url, status] of [["GET", "/api/session", 401], ["POST", "/api/demo-login", 200], ["POST", "/api/logout", 200], ["GET", "/api/reminders", 401]]) {
      await check(`Damaged cookie on ${method} ${url} → ${status}, no crash`, raw(method, url, { Origin: server.base, Cookie: "other=%; sahaya_session=%E0%A4%A" }), status);
    }
    await check("The server is still running after the damaged cookies", visitor.call("GET", "/api/session"), 200);
    const source = fs.readFileSync(path.join(APP_DIR, "app.js"), "utf8");
    record("app.js only calls its own server (relative URLs)", !/(?:fetch|api)\(\s*["'`](?:https?:)?\/\//.test(source) && !/localhost:\d|127\.0\.0\.1/.test(source), "");
    const strings = fs.readFileSync(path.join(APP_DIR, "i18n.js"), "utf8");
    record("A friendly unreachable-server message exists in English and Telugu", /serverUnreachable: \{ en: "SAHAYA can’t be reached[^"]+", te: "[ఀ-౿][^"]+"/.test(strings) && /serverUnreachable/.test(source), "");
  } catch (error) {
    record("try-demo run", false, `${error.message}\n${server.log}`);
  } finally {
    server.stop();
    await server.exited;
  }
}

async function teluguTranslationTests() {
  const MODEL = "qwen3:4b-instruct";
  const ollama = await startFakeOllama(8902, MODEL);
  const search = await startFakeSearch(8903);
  const sarvam = await startFakeSarvam(8904);
  const DOCTOR = "దయచేసి మీ డాక్టర్‌ను సంప్రదించండి.";
  const OTP = "గుర్తుంచుకోండి: OTP, PIN ఎవరికీ చెప్పకండి.";
  const NOTE = "గమనిక: ఈ సమాధానంలో ఈరోజు తాజా సమాచారం ఉండకపోవచ్చు."; // no search key on that server
  section("Telugu through English with Sarvam translation (fakes)");
  const server = startServer(4194, {
    OLLAMA_URL: "http://127.0.0.1:8902", OLLAMA_MODEL: MODEL, OLLAMA_TIMEOUT_MS: "1500",
    SERPAPI_API_KEY: "fake-test-key-123", SERPAPI_ENDPOINT: "http://127.0.0.1:8903/search.json", SEARCH_TIMEOUT_MS: "1000",
    SARVAM_API_KEY: "fake-sarvam-key-123", SARVAM_API_BASE: "http://127.0.0.1:8904", SARVAM_TRANSLATE_TIMEOUT_MS: "700",
  });
  const ask = (client, content, language = "te", earlier = []) => client.call("POST", "/api/chat", { language, messages: [...earlier, { role: "user", content }] });
  try {
    await server.ready;
    const user = new Client(server.base);
    await user.call("POST", "/api/demo-login", {});
    const first = await check("Telugu question → English for Ollama → Telugu answer", ask(user, "వాట్సాప్‌లో ఫోటో ఎలా పంపాలి?"), 200, (r) =>
      (r.json?.path === "search+ai" && r.json.language === "te" && r.json.translation === "ok" && r.json.reply === "ఇది అనువదించిన జవాబు." && r.json.searchText?.[0] === "How do I send a photo on WhatsApp?"
        && ollama.calls.at(-1).messages.at(-1).content === "How do I send a photo on WhatsApp?" && /everyday English/.test(ollama.calls.at(-1).messages[0].content)) || JSON.stringify(r.json));
    await check("Follow-up keeps the context in English, with nothing in Telugu sent to Ollama", ask(user, "తర్వాత ఏం చేయాలి?", "te", [{ role: "user", content: "వాట్సాప్‌లో ఫోటో ఎలా పంపాలి?" }, { role: "assistant", content: first?.json?.reply || "x" }]), 200, () =>
      (ollama.calls.at(-1).messages.length === 5 && !/[ఀ-౿]/.test(JSON.stringify(ollama.calls.at(-1).messages.slice(1)))) || JSON.stringify(ollama.calls.at(-1).messages));
    await check("Live question → English search, Telugu answer, sources kept", ask(user, "ఈరోజు వాతావరణం ఎలా ఉంది?"), 200, (r) =>
      (r.json?.path === "search+ai" && r.json.reply === "ఇది అనువదించిన జవాబు." && r.json.sources?.length === 2 && search.calls.at(-1).get("hl") === "en" && search.calls.at(-1).get("q") === "What is the weather today?") || JSON.stringify(r.json));
    await check("Health question → exact Telugu doctor line, never sent to Sarvam", ask(user, "షుగర్ ఉన్నవాళ్లు ఏం తినాలి?"), 200, (r) =>
      (r.json?.reply === `ఇది అనువదించిన జవాబు. ${DOCTOR}` && !sarvam.calls.some((c) => /consult|సంప్రదించండి/i.test(c.input)) && !/500 mg/.test(sarvam.calls.at(-1).input)) || JSON.stringify(r.json));
    await check("OTP question → exact Telugu safety line, never sent to Sarvam", ask(user, "OTP ఎవరికైనా చెప్పవచ్చా?"), 200, (r) =>
      (r.json?.reply === `ఇది అనువదించిన జవాబు. ${OTP}` && !sarvam.calls.some((c) => c.input.includes("గుర్తుంచుకోండి") || c.input.includes("Remember:"))) || JSON.stringify(r.json));
    const searched = search.calls.length;
    await check("Same question again → stored search results, no new search", ask(user, "ఈరోజు వాతావరణం ఎలా ఉంది?"), 200, (r) =>
      (r.json?.path === "search+ai" && r.json.sources.length === 2 && search.calls.length === searched) || `${search.calls.length - searched} searches`);
    await check("Greeting → not searched", ask(user, "నమస్తే వాణి"), 200, (r) => (r.json?.path === "ai" && !r.json.searchText && search.calls.length === searched) || JSON.stringify(r.json));
    await check("News → English and the original Telugu are both searched, and both shown", ask(user, "తాజా వార్తలు ఏమిటి?"), 200, (r) =>
      (r.json?.searchText?.length === 2 && r.json.searchText[1] === "తాజా వార్తలు ఏమిటి?" && search.calls.at(-1).get("hl") === "te" && r.json.sources.length === 2) || JSON.stringify(r.json));
    await check("Telugu in English letters → searched exactly as said, answered in Telugu", ask(user, "ivala vatavaranam ela undi"), 200, (r) =>
      (r.json?.searchText?.[0] === "ivala vatavaranam ela undi" && r.json.reply.startsWith("ఇది అనువదించిన జవాబు.")) || JSON.stringify(r.json));
    const before = sarvam.calls.length;
    await check("English question → answered in English, Sarvam not used", ask(user, "How do I make a video call?", "en"), 200, (r) =>
      (r.json?.language === "en" && !r.json.translation && sarvam.calls.length === before) || JSON.stringify(r.json));
    ollama.mode = "error";
    await check("Ollama down + search OK → translated snippets inside fixed Telugu lines", ask(user, "ఈరోజు వాతావరణం ఎలా ఉంది?"), 200, (r) =>
      (r.json?.path === "search-only" && r.json.reply === "ఇంటర్నెట్‌లో దొరికిన సమాచారం: ఇది అనువదించిన జవాబు. 31. పూర్తి వివరాలకు కింది లింకులు చూడండి." && r.json.sources.length === 2) || JSON.stringify(r.json));
    search.mode = "error";
    await check("Ollama and search down → the fixed Telugu message", ask(user, "తిరుపతి ఎక్కడ ఉంది?"), 200, (r) =>
      (r.json?.path === "unavailable" && /SOS/.test(r.json.reply) && /రిమైండర్లు/.test(r.json.reply)) || JSON.stringify(r.json));
    ollama.mode = "ok";
    search.mode = "ok";
    sarvam.mode = "answer-error";
    await check("Answer not translated → English after a Telugu line, safety line still Telugu", ask(user, "OTP ఎవరికైనా చెప్పవచ్చా?"), 200, (r) =>
      (r.json?.translation === "answer-failed" && r.json.reply.startsWith("ఈ సమాధానం ఇంగ్లీష్‌లో ఉంది. According to the web results") && r.json.reply.endsWith(OTP)) || JSON.stringify(r.json));
    const callsBefore = sarvam.calls.length;
    sarvam.mode = "ok";
    await check("After a failure Sarvam is left alone for a while (no delay, no repeated calls)", ask(user, "వాట్సాప్‌లో ఫోటో ఎలా పంపాలి?"), 200, (r) =>
      (r.json?.translation === "question-failed" && sarvam.calls.length === callsBefore && r.json.reply.startsWith("ఈ సమాధానం ఇంగ్లీష్‌లో ఉంది.")) || JSON.stringify(r.json));
    for (const mode of ["error", "slow"]) {
      sarvam.mode = mode;
      const started = Date.now();
      await check(`Sarvam ${mode} → safe fallback: English after the fixed Telugu line`, ask(user, "వాట్సాప్‌లో ఫోటో ఎలా పంపాలి?"), 200, (r) =>
        (r.json?.path === "search+ai" && r.json.translation === "question-failed" && r.json.reply.startsWith("ఈ సమాధానం ఇంగ్లీష్‌లో ఉంది. According to the web results") && Date.now() - started < 2500) || JSON.stringify(r.json));
    }
    for (const line of server.log.split("\n").filter((l) => /Telugu translation/.test(l)).slice(0, 1)) record("The log says why a translation failed", /sarvam: /.test(line), line.slice(0, 120));
    record("The Sarvam key never appears in the server log", !server.log.includes("fake-sarvam-key-123"), "");
  } catch (error) {
    record("telugu-translation run", false, `${error.message}\n${server.log}`);
  } finally {
    server.stop();
  }

  // IndicTrans2 in the voice service, with Sarvam behind it.
  const http = require("node:http");
  const indic = { mode: "ok", calls: [] };
  indic.server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => { body += d; });
    req.on("end", () => {
      const send = (status, json) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(json)); };
      if (req.url === "/health") return send(200, { status: "ok" });
      if (req.url !== "/translate") return send(404, {});
      const request = JSON.parse(body);
      indic.calls.push(request);
      if (indic.mode === "loading") return send(503, { detail: "Translation is loading." });
      send(200, { ms: 3, translated_text: request.target === "en-IN" ? "What should people with diabetes eat?" : "ఇది స్థానిక అనువాదం." });
    });
  });
  await new Promise((resolve) => indic.server.listen(8905, "127.0.0.1", resolve));
  const withLocal = startServer(4197, { OLLAMA_URL: "http://127.0.0.1:8902", OLLAMA_MODEL: MODEL, LOCAL_TTS_URL: "http://127.0.0.1:8905", SARVAM_API_KEY: "fake-sarvam-key-123", SARVAM_API_BASE: "http://127.0.0.1:8904" });
  try {
    await withLocal.ready;
    const user = new Client(withLocal.base);
    await user.call("POST", "/api/demo-login", {});
    sarvam.mode = "ok";
    const sarvamBefore = sarvam.calls.length;
    await check("IndicTrans2 is used first; exact doctor line added; Sarvam not called", ask(user, "షుగర్ ఉన్నవాళ్లు ఏం తినాలి?"), 200, (r) =>
      (r.json?.translator === "indictrans2" && r.json.reply === `ఇది స్థానిక అనువాదం. ${DOCTOR} ${NOTE}` && sarvam.calls.length === sarvamBefore && r.json.timings?.aiMs >= 0 && r.json.timings.questionMs >= 0
        && !indic.calls.some((c) => /సంప్రదించండి|consult/i.test(c.text) || /beef|500 mg/.test(c.text))) || JSON.stringify(r.json));
    indic.mode = "loading";
    await check("IndicTrans2 still loading → Sarvam", ask(user, "షుగర్ ఉన్నవాళ్లు ఏం తినాలి?"), 200, (r) =>
      (r.json?.translator === "sarvam" && r.json.reply === `ఇది అనువదించిన జవాబు. ${DOCTOR} ${NOTE}`) || JSON.stringify(r.json));
  } catch (error) {
    record("indictrans2 run", false, `${error.message}\n${withLocal.log}`);
  } finally {
    withLocal.stop();
    await withLocal.exited;
    indic.server.closeAllConnections?.();
    indic.server.close();
  }

  const noKey = startServer(4198, { OLLAMA_URL: "http://127.0.0.1:8902", OLLAMA_MODEL: MODEL, SARVAM_API_BASE: "http://127.0.0.1:8904" });
  try {
    await noKey.ready;
    const user = new Client(noKey.base);
    await user.call("POST", "/api/demo-login", {});
    sarvam.mode = "ok";
    const before = sarvam.calls.length;
    await check("No SARVAM_API_KEY → safe fallback, Sarvam never called", ask(user, "వాట్సాప్‌లో ఫోటో ఎలా పంపాలి?"), 200, (r) =>
      (r.json?.reply.startsWith("ఈ సమాధానం ఇంగ్లీష్‌లో ఉంది. Here is a general answer.") && !r.json.translation && sarvam.calls.length === before) || JSON.stringify(r.json));
  } catch (error) {
    record("no-sarvam-key run", false, `${error.message}\n${noKey.log}`);
  } finally {
    noKey.stop();
    await ollama.close();
    await search.close();
    await sarvam.close();
  }
}

async function chatFallbackTests() {
  const MODEL = "qwen3:4b-instruct";
  const ollama = await startFakeOllama(8902, MODEL);
  const search = await startFakeSearch(8903);
  const ask = (client, content, language = "te") => client.call("POST", "/api/chat", { language, messages: [{ role: "user", content }] });

  section("Answers: Ollama + SerpAPI and every fallback (fakes)");
  const server = startServer(4194, {
    OLLAMA_URL: "http://127.0.0.1:8902", OLLAMA_MODEL: MODEL, OLLAMA_TIMEOUT_MS: "1500",
    SERPAPI_API_KEY: "fake-test-key-123", SERPAPI_ENDPOINT: "http://127.0.0.1:8903/search.json", SEARCH_TIMEOUT_MS: "1000",
  });
  try {
    await server.ready;
    const user = new Client(server.base);
    await user.call("POST", "/api/demo-login", {});

    await check("Telugu question, no translation → searched as said, fixed Telugu line, then the AI's English; its own Telugu is never shown", ask(user, "వాట్సాప్‌లో ఫోటో ఎలా పంపాలి?"), 200,
      (r) => (r.json?.path === "search+ai" && r.json.language === "te" && r.json.reply.startsWith("ఈ సమాధానం ఇంగ్లీష్‌లో ఉంది. According to the web results") && r.json.reply.endsWith("Second sentence.") && !r.json.reply.includes("తప్పు") && r.json.searchText?.[0] === "వాట్సాప్‌లో ఫోటో ఎలా పంపాలి?") || JSON.stringify(r.json));
    await check("The prompt asks for English only and 2–4 short sentences", Promise.resolve({ status: 200 }), 200,
      () => (/Never write in Telugu script/.test(ollama.calls.at(-1)?.messages[0].content) && /2 to 4 short/.test(ollama.calls.at(-1).messages[0].content) && ollama.calls.at(-1).think === false) || JSON.stringify(ollama.calls.at(-1)?.messages[0]));
    await check("Health question → doctor line added, dose and meat sentences removed", ask(user, "What is diabetes?", "en"), 200,
      (r) => (r.json?.path === "search+ai" && r.json.searchText?.[0] === "What is diabetes?" && /Please consult your doctor\.$/.test(r.json.reply) && !/500 mg|beef/.test(r.json.reply)) || JSON.stringify(r.json));
    await check("Telugu health question → \"దయచేసి మీ డాక్టర్‌ను సంప్రదించండి\"", ask(user, "షుగర్ వ్యాధి అంటే ఏమిటి?"), 200,
      (r) => (/దయచేసి మీ డాక్టర్‌ను సంప్రదించండి\.$/.test(r.json?.reply)) || JSON.stringify(r.json));

    const searchesBefore = search.calls.length;
    await check("Live-info question → SerpAPI, then Ollama summarises, with sources", ask(user, "ఈరోజు విజయవాడ వాతావరణం ఎలా ఉంది?"), 200,
      (r) => (r.json?.path === "search+ai" && r.json.reply.startsWith("ఈ సమాధానం ఇంగ్లీష్‌లో ఉంది. According to the web results") && r.json.sources?.length === 2 && search.calls.length === searchesBefore + 1) || JSON.stringify(r.json));
    await check("Telugu search asks SerpAPI for Telugu results (hl=te, gl=in)", Promise.resolve({ status: 200 }), 200,
      () => (search.calls.at(-1)?.get("hl") === "te" && search.calls.at(-1).get("gl") === "in") || String(search.calls.at(-1)));

    ollama.mode = "error";
    await check("Ollama down + search OK → answer from the snippets, with sources", ask(user, "What is today's weather in Vijayawada?", "en"), 200,
      (r) => (r.json?.path === "search-only" && /Vijayawada is sunny today/.test(r.json.reply) && r.json.sources?.length === 2) || JSON.stringify(r.json));
    ollama.mode = "slow";
    const slowStart = Date.now();
    await check("Ollama too slow (timeout) + search OK → snippets, without waiting long", ask(user, "Gold price today", "en"), 200,
      (r) => (r.json?.path === "search-only" && Date.now() - slowStart < 2800) || `${Date.now() - slowStart} ms ${JSON.stringify(r.json)}`);

    ollama.mode = "ok";
    search.mode = "error";
    await check("Search failing + Ollama OK → Ollama only, with \"may not have today's information\"", ask(user, "ఈరోజు బంగారం ధర ఎంత?"), 200,
      (r) => (r.json?.path === "ai" && r.json.search === "failed" && r.json.reply.endsWith("గమనిక: ఈ సమాధానంలో ఈరోజు తాజా సమాచారం ఉండకపోవచ్చు.") && r.json.sources.length === 0) || JSON.stringify(r.json));
    search.mode = "slow";
    const searchSlowStart = Date.now();
    await check("Search too slow (timeout) → Ollama only, with the note", ask(user, "Latest news", "en"), 200,
      (r) => (r.json?.path === "ai" && r.json.search === "failed" && /may not have today’s latest information\.$/.test(r.json.reply) && Date.now() - searchSlowStart < 2800) || `${Date.now() - searchSlowStart} ms ${JSON.stringify(r.json)}`);

    search.mode = "error";
    ollama.mode = "error";
    await check("Both down → polite message offering reminders and SOS (Telugu)", ask(user, "ఈరోజు వార్తలు ఏమిటి?"), 200,
      (r) => (r.json?.path === "unavailable" && r.json.notice === "unavailable" && /రిమైండర్లు/.test(r.json.reply) && /SOS/.test(r.json.reply)) || JSON.stringify(r.json));
    await check("General question with Ollama down → polite message (English)", ask(user, "How do I make a video call?", "en"), 200,
      (r) => (r.json?.path === "unavailable" && /reminders/.test(r.json.reply) && /SOS/.test(r.json.reply)) || JSON.stringify(r.json));
    ollama.mode = "ok";
    search.mode = "ok";
    await check("Ollama back → answers again", ask(user, "Tell me a story", "en"), 200, (r) => r.json?.path === "ai" || JSON.stringify(r.json));
  } catch (error) {
    record("chat-fallback run", false, `${error.message}\n${server.log}`);
  } finally {
    server.stop();
  }

  section("Answers without a search key; browser voice switched on");
  const noKey = startServer(4198, { OLLAMA_URL: "http://127.0.0.1:8902", OLLAMA_MODEL: MODEL, OLLAMA_TIMEOUT_MS: "1500", SAHAYA_ALLOW_BROWSER_TTS: "true",
    SERPAPI_API_KEY: "PASTE_SERPAPI_KEY_HERE", SERPAPI_ENDPOINT: "http://127.0.0.1:8903/search.json" });
  try {
    await noKey.ready;
    const user = new Client(noKey.base);
    await user.call("POST", "/api/demo-login", {});
    const searchesBefore = search.calls.length;
    await check("SerpAPI unset + price question → honest line, never invented; SerpAPI and the AI never called", ask(user, "What is the gold price today?", "en"), 200,
      (r) => (r.json?.path === "live-needs-key" && !/\d/.test(r.json.reply) && search.calls.length === searchesBefore) || JSON.stringify(r.json));
    await check("SerpAPI unset + general question → Ollama, with the note", ask(user, "How do I make a video call now?", "en"), 200,
      (r) => (r.json?.path === "ai" && r.json.search === "not-set" && /may not have today’s latest information\.$/.test(r.json.reply)) || JSON.stringify(r.json));
    await check("Placeholder key PASTE_SERPAPI_KEY_HERE counts as not set", Promise.resolve({ status: 200 }), 200,
      () => /Web search: search key not set/.test(noKey.log) || noKey.log);
    await check("SAHAYA_ALLOW_BROWSER_TTS=true → browser fallback reported", user.call("POST", "/api/voice/speech", { text: "Hello" }), 503,
      (r) => r.json?.fallback === "browser" || JSON.stringify(r.json));
  } catch (error) {
    record("no-search-key run", false, `${error.message}\n${noKey.log}`);
  } finally {
    noKey.stop();
    await ollama.close();
    await search.close();
  }
}

async function productionTests() {
  section("Behind an HTTPS reverse proxy (TRUST_PROXY + PUBLIC_ORIGIN)");
  const PUBLIC = "https://sahaya.example.com";
  const server = startServer(4195, { PUBLIC_ORIGIN: PUBLIC, TRUST_PROXY: "true" });
  try {
    await server.ready;
    const proxied = (ip) => ({ origin: false, headers: { Origin: PUBLIC, "X-Forwarded-For": ip, "X-Forwarded-Proto": "https", "X-Forwarded-Host": "sahaya.example.com" } });
    await check("HSTS header when the proxy reports HTTPS", fetch(server.base + "/", { headers: { "X-Forwarded-Proto": "https" } }).then((r) => ({ status: r.status, hsts: r.headers.get("strict-transport-security") })), 200,
      (r) => /max-age=\d+/.test(r.hsts || "") || r.hsts);
    await check("No HSTS when the proxy reports plain HTTP", fetch(server.base + "/", { headers: { "X-Forwarded-Proto": "http" } }).then((r) => ({ status: r.status, hsts: r.headers.get("strict-transport-security") })), 200,
      (r) => r.hsts === null || r.hsts);
    await check("Register from PUBLIC_ORIGIN → 201 with Secure cookie", new Client(server.base).call("POST", "/api/register", { username: `prod-${Date.now().toString(36)}`, password: "Correct horse 123", name: "Prod" }, proxied("203.0.113.5")), 201,
      (r) => (/;\s*Secure/.test(r.setCookie || "") && /HttpOnly/.test(r.setCookie)) || r.setCookie);
    await check("Write from another origin → 403", new Client(server.base).call("POST", "/api/login", { username: "x", password: "y" }, { origin: false, headers: { Origin: "https://evil.example" } }), 403);
    await check("Write from the internal address (not PUBLIC_ORIGIN) → 403", new Client(server.base).call("POST", "/api/login", { username: "x", password: "y" }), 403);
    let last;
    for (let i = 0; i < 21; i++) last = await new Client(server.base).call("POST", "/api/login", { username: "nobody", password: "wrong passphrase" }, proxied("203.0.113.10"));
    record("21st failed login from one client (X-Forwarded-For) → 429", last.status === 429, String(last.status));
    await check("A different client behind the same proxy is not blocked → 401", new Client(server.base).call("POST", "/api/login", { username: "nobody", password: "wrong passphrase" }, proxied("203.0.113.11")), 401);
  } catch (error) {
    record("production run", false, `${error.message}\n${server.log}`);
  } finally {
    server.stop();
  }
}

(async () => {
  await normalModeTests();
  await serverVoiceTests();
  await dockerDefaultsTests();
  await chatFallbackTests();
  await teluguTranslationTests();
  await freeSourceTests();
  await tryDemoTests();
  await productionTests();

  const rows = results.filter((r) => !r.section);
  const width = Math.max(...rows.map((r) => r.name.length));
  for (const r of results) {
    if (r.section) console.log(`\n== ${r.section} ==`);
    else console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name.padEnd(width)}  ${r.detail}`);
  }
  const failed = rows.filter((r) => !r.ok).length;
  console.log(`\n${rows.length - failed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
})();
