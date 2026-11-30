"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { afterEach, test } = require("node:test");
const { createTts, detectAudioType } = require("../tts");

const MP3 = Buffer.concat([Buffer.from("ID3"), Buffer.alloc(64, 1)]);
const WAV = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WAVE"), Buffer.alloc(64, 2)]);
const originalSarvamKey = process.env.SARVAM_API_KEY;

afterEach(() => {
  if (originalSarvamKey === undefined) delete process.env.SARVAM_API_KEY;
  else process.env.SARVAM_API_KEY = originalSarvamKey;
});

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "sahaya-tts-"));
}

// A fake network: the local voice service and Sarvam, each able to succeed or fail.
function fakeFetch({ local = "ok", sarvam = "ok" } = {}) {
  const calls = { local: [], sarvam: [] };
  const fetchImpl = async (url, options) => {
    if (String(url).startsWith("http://127.0.0.1:8001")) {
      calls.local.push(JSON.parse(options.body));
      if (local === "down") throw new TypeError("fetch failed");
      if (local === "error") return new Response("boom", { status: 500 });
      if (local === "not-audio") return new Response("<html>hi</html>", { status: 200 });
      return new Response(MP3, { status: 200 });
    }
    if (String(url) === "https://api.sarvam.ai/text-to-speech") {
      calls.sarvam.push(JSON.parse(options.body));
      if (sarvam === "error") return new Response(JSON.stringify({ error: { message: "quota" } }), { status: 429 });
      return new Response(JSON.stringify({ audios: [WAV.toString("base64")] }), { status: 200 });
    }
    throw new Error(`unexpected URL ${url}`);
  };
  return { fetchImpl, calls };
}

test("detects audio formats by their first bytes", () => {
  assert.equal(detectAudioType(MP3), "audio/mpeg");
  assert.equal(detectAudioType(WAV), "audio/wav");
  assert.equal(detectAudioType(Buffer.from([0xff, 0xfb, 0x90, 0x00])), "audio/mpeg");
  assert.equal(detectAudioType(Buffer.from("OggS....")), "audio/ogg");
  assert.equal(detectAudioType(Buffer.from("<html>")), null);
});

test("reports no server voice and refuses to synthesize when nothing is configured", async () => {
  const tts = createTts({ env: {}, fetchImpl: fakeFetch().fetchImpl });
  assert.deepEqual(tts.status(), { configured: false, ready: false, providers: [], browserFallback: false, languages: ["te-IN", "en-IN"] });
  await assert.rejects(tts.synthesize("Hello"), { statusCode: 503, message: /LOCAL_TTS_URL or SARVAM_API_KEY/ });
  // The browser's voice is off unless it is switched on explicitly.
  assert.equal(createTts({ env: { SAHAYA_ALLOW_BROWSER_TTS: "false" } }).status().browserFallback, false);
  assert.equal(createTts({ env: { SAHAYA_ALLOW_BROWSER_TTS: "true" } }).status().browserFallback, true);
});

test("uses the local voice service first and caches by text", async () => {
  const { fetchImpl, calls } = fakeFetch();
  process.env.SARVAM_API_KEY = "test-key";
  const tts = createTts({ env: { LOCAL_TTS_URL: "http://127.0.0.1:8001/", SARVAM_API_KEY: "test-key" }, fetchImpl });
  assert.deepEqual(tts.status().providers.map((provider) => provider.id), ["local", "sarvam"]);

  const first = await tts.synthesize("  Welcome   to Vani ");
  assert.equal(first.provider, "local");
  assert.equal(first.contentType, "audio/mpeg");
  assert.equal(first.cached, false);
  assert.equal(calls.local[0].text, "Welcome to Vani", "text is normalized");
  assert.equal(calls.local[0].format, "mp3");

  const second = await tts.synthesize("Welcome to Vani");
  assert.equal(second.cached, true);
  assert.equal(calls.local.length, 1, "repeated phrase is not regenerated");
  assert.equal(calls.sarvam.length, 0);
});

test("falls back to Sarvam when the local voice service fails or returns non-audio", async () => {
  process.env.SARVAM_API_KEY = "test-key";
  for (const local of ["down", "error", "not-audio"]) {
    const { fetchImpl, calls } = fakeFetch({ local });
    const tts = createTts({ env: { LOCAL_TTS_URL: "http://127.0.0.1:8001", SARVAM_API_KEY: "test-key" }, fetchImpl });
    const result = await tts.synthesize("Good morning");
    assert.equal(result.provider, "sarvam", `local=${local}`);
    assert.equal(result.contentType, "audio/wav");
    assert.equal(calls.local.length, 1);
    assert.equal(calls.sarvam.length, 1);
  }
});

test("returns 503 when every server voice fails", async () => {
  process.env.SARVAM_API_KEY = "test-key";
  const { fetchImpl } = fakeFetch({ local: "down", sarvam: "error" });
  const tts = createTts({ env: { LOCAL_TTS_URL: "http://127.0.0.1:8001", SARVAM_API_KEY: "test-key" }, fetchImpl });
  await assert.rejects(tts.synthesize("Hello"), { statusCode: 503, message: /not available/ });
  await assert.rejects(tts.synthesize("   "), { statusCode: 400 });
  await assert.rejects(tts.synthesize("x".repeat(2501)), { statusCode: 400 });
});

test("caches by text and voice, on disk across restarts", async () => {
  const cacheDir = tempDir();
  try {
    const first = fakeFetch();
    const env = { LOCAL_TTS_URL: "http://127.0.0.1:8001", LOCAL_TTS_VOICE: "Voice A" };
    await createTts({ env, fetchImpl: first.fetchImpl, cacheDir }).synthesize("Take your tablet");
    assert.equal(fs.readdirSync(cacheDir).filter((file) => file.endsWith(".mp3")).length, 1);

    // A new server process with the same voice reuses the disk cache, even if the service is down.
    const restarted = fakeFetch({ local: "down" });
    const cached = await createTts({ env, fetchImpl: restarted.fetchImpl, cacheDir }).synthesize("Take your tablet");
    assert.equal(cached.cached, true);
    assert.deepEqual(cached.audio, MP3);
    assert.equal(restarted.calls.local.length, 0);

    // A different voice is a different cache entry.
    const otherVoice = fakeFetch();
    const fresh = await createTts({ env: { ...env, LOCAL_TTS_VOICE: "Voice B" }, fetchImpl: otherVoice.fetchImpl, cacheDir }).synthesize("Take your tablet");
    assert.equal(fresh.cached, false);
    assert.equal(otherVoice.calls.local[0].voice, "Voice B");
  } finally {
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
});

test("reports a voice service that is not running and skips it instead of retrying every sentence", async () => {
  process.env.SARVAM_API_KEY = "";
  const { fetchImpl, calls } = fakeFetch({ local: "down" });
  const healthFetch = async (url, options) => {
    if (String(url).endsWith("/health")) throw new TypeError("fetch failed");
    return fetchImpl(url, options);
  };
  const tts = createTts({ env: { LOCAL_TTS_URL: "http://127.0.0.1:8001" }, fetchImpl: healthFetch });
  assert.equal(tts.status().ready, true, "unknown until checked");
  const status = await tts.refreshHealth();
  assert.equal(status.configured, true);
  assert.equal(status.ready, false);
  assert.equal(status.providers[0].available, false);
  await assert.rejects(tts.synthesize("Hello"), { statusCode: 503, message: /not available/ });
  assert.equal(calls.local.length, 0, "a service known to be down is not called");
});

test("generates a phrase once when it is requested several times at the same moment", async () => {
  const { fetchImpl, calls } = fakeFetch();
  const tts = createTts({ env: { LOCAL_TTS_URL: "http://127.0.0.1:8001" }, fetchImpl });
  const results = await Promise.all([tts.synthesize("Hello"), tts.synthesize("Hello"), tts.synthesize("Hello")]);
  assert.equal(calls.local.length, 1);
  assert.ok(results.every((result) => result.contentType === "audio/mpeg"));
});

test("the same sentence is generated once and then served from the cache, in memory and on disk", async () => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "sahaya-tts-repeat-"));
  let calls = 0;
  const fetchImpl = async () => { calls += 1; return new Response(Buffer.concat([Buffer.from("ID3"), Buffer.alloc(64, 1)]), { status: 200 }); };
  const env = { LOCAL_TTS_URL: "http://127.0.0.1:8001" };
  const tts = createTts({ env, fetchImpl, cacheDir });
  assert.equal((await tts.synthesize("ప్రతిరోజూ నడవండి.")).cached, false);
  assert.equal((await tts.synthesize("ప్రతిరోజూ  నడవండి.")).cached, true);
  assert.equal((await createTts({ env, fetchImpl, cacheDir }).synthesize("ప్రతిరోజూ నడవండి.")).cached, true);
  assert.equal(calls, 1);
  fs.rmSync(cacheDir, { recursive: true, force: true });
});

test("a reply replaced by a newer one is cancelled without marking the voice as down", async () => {
  const bodies = [];
  let status = 409;
  const fetchImpl = async (_url, options) => {
    bodies.push(JSON.parse(options.body));
    return status === 200 ? new Response(Buffer.concat([Buffer.from("ID3"), Buffer.alloc(64, 1)]), { status: 200 }) : new Response("{}", { status });
  };
  const tts = createTts({ env: { LOCAL_TTS_URL: "http://127.0.0.1:8001" }, fetchImpl });
  await assert.rejects(tts.synthesize("పాత జవాబు.", { session: "page-1234", turn: 3 }), { statusCode: 409 });
  assert.deepEqual([bodies[0].session, bodies[0].turn], ["page-1234", 3]);
  status = 200;
  assert.equal((await tts.synthesize("కొత్త జవాబు.", { session: "page-1234", turn: 4 })).provider, "local");
  await tts.synthesize("Welcome");
  assert.equal("session" in bodies[2], false);
});
