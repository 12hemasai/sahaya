"use strict";

const reminderIntents = window.SahayaReminderIntents;
const I18n = window.SahayaI18n;
const t = (key, params, lang) => I18n.t(key, params, lang);
const LOCALE = "en-IN";

const elements = {
  appShell: document.querySelector("#appShell"),
  opening: document.querySelector("#opening"),
  authDialog: document.querySelector("#authDialog"),
  authError: document.querySelector("#authError"),
  conversation: document.querySelector("#homeConversation"),
  voiceOrb: document.querySelector("#voiceOrb"),
  microphoneButton: document.querySelector("#microphoneButton"),
  orbStatus: document.querySelector("#orbStatus"),
  chatForm: document.querySelector("#textForm"),
  messageInput: document.querySelector("#textInput"),
  sendButton: document.querySelector("#sendButton"),
  safetyAlertBanner: document.querySelector("#safetyAlertBanner"),
  safetyAlertText: document.querySelector("#safetyAlertText"),
  reminderDialog: document.querySelector("#reminderDialog"),
  reminderForm: document.querySelector("#reminderForm"),
  reminderList: document.querySelector("#reminderList"),
  reminderHistory: document.querySelector("#reminderHistoryList"),
  reminderReviewSummary: document.querySelector("#reminderReviewSummary"),
  dueDialog: document.querySelector("#dueDialog"),
  dueReminderText: document.querySelector("#dueMessage"),
  toast: document.querySelector("#toast"),
  profileForm: document.querySelector("#profileForm"),
  familyForm: document.querySelector("#familyForm"),
  authBrand: document.querySelector("#authBrand"),
  welcomeVoiceControls: document.querySelector("#welcomeVoiceControls"),
  welcomeVoiceButton: document.querySelector("#welcomeVoiceButton"),
  welcomeVoiceLabel: document.querySelector("#welcomeVoiceLabel"),
  welcomeMuteButton: document.querySelector("#welcomeMuteButton"),
  welcomeMuteLabel: document.querySelector("#welcomeMuteLabel"),
  sosDialog: document.querySelector("#sosDialog"),
  sosMessage: document.querySelector("#sosMessage"),
  sosTime: document.querySelector("#sosTime"),
  sosCallButton: document.querySelector("#sosCallButton"),
  sosCallName: document.querySelector("#sosCallName"),
  sosHistoryList: document.querySelector("#sosHistoryList"),
};

const conversation = [];
const ttsCache = new Map();
let profile = null;
let reminders = [];
let reminderHistory = [];
let reminderEditId = null;
let recognitionEnabled = false;
let resumeListeningWhenVisible = false;
let sarvamListening = false;
let microphoneStream = null;
let microphoneAudioContext = null;
let microphoneAnalyser = null;
let audioDetectionTimer;
let speechSegmentRecorder = null;
let speechSegmentChunks = [];
let speechSegmentStartedAt = 0;
let speechLastSoundAt = 0;
let speechActiveMs = 0;
let speechSegmentDetected = false;
let speechAudio = null;
let speechAudioUrl = "";
let speechController = null;
let speechPlaybackId = 0;
let integrationStatus = { speechToText: { configured: false }, textToSpeech: { configured: false } };
let missingVoiceNoticeShown = false;
let requestPending = false;
let dueQueue = [];
let currentDueReminder = null;
let toastTimer;
let reminderTimer;
let serviceWorkerRegistration = null;
let registrationName = "";
let registrationAge = null;
let registrationQuestion = 0;
let registrationCredentials = null;
let lastAlertedReminder = null; // { reminder, at }: what "tablet vesukunna" refers to after an alert
let currentSos = null; // { alert, contact } while the family alert is open
let browserRecognition = null;
let browserRecognitionRestartTimer;
let browserSpeechBroken = false; // this browser's recognition cannot be used (for the rest of the session)
let sarvamSpeechBroken = false; // Sarvam recognition failed, e.g. no credits (for the rest of the session)
let nothingHeardCount = 0;
let vaniErrorKey = ""; // the message to show while the state is "error"

// ----- Voice sources, in order: pre-recorded clip → server voice → browser voice (last fallback) -----
// The greeting includes the person's name; these name-free versions have recorded clips.
const GREETING_PHRASE = {
  en: "Hello! I’m VANI. Ask me about your phone, WhatsApp, or anything else.",
  te: "నమస్తే! నేను వాణి. ఫోన్, వాట్సాప్ లేదా మరేదైనా అడగండి.",
};
let audioManifestPromise = null;
let browserUtterance = null;

// Phrases match regardless of case, spacing and apostrophe style.
function phraseKey(text) {
  return String(text || "").replace(/[‘’]/g, "'").replace(/\s+/g, " ").trim().toLowerCase();
}

// public/audio/manifest.json maps fixed phrases to pre-recorded MP3 files (see npm run audio:generate).
function loadAudioManifest() {
  audioManifestPromise ||= fetch("/audio/manifest.json", { headers: { Accept: "application/json" } })
    .then((response) => (response.ok ? response.json() : { phrases: {} }))
    .then((data) => {
      const phrases = new Map();
      for (const [text, file] of Object.entries(data?.phrases || {})) {
        if (/^[a-z0-9][a-z0-9-]{0,80}\.mp3$/.test(file)) phrases.set(phraseKey(text), `/audio/${file}`);
      }
      return phrases;
    })
    .catch(() => new Map());
  return audioManifestPromise;
}

async function prerecordedUrl(text) {
  if (!text) return null;
  return (await loadAudioManifest()).get(phraseKey(text)) || null;
}

function pickBrowserVoice(lang = LOCALE) {
  const voices = window.speechSynthesis.getVoices();
  const base = lang.slice(0, 2).toLowerCase();
  return voices.find((voice) => voice.lang === lang)
    || voices.find((voice) => voice.lang?.toLowerCase().startsWith(`${base}-`))
    || (base === "en" ? null : voices.find((voice) => voice.lang?.startsWith("en-")))
    || null;
}

function createBrowserUtterance(text, rate = 0.9, lang = LOCALE) {
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = lang;
  utterance.rate = rate;
  utterance.voice = pickBrowserVoice(lang);
  return utterance;
}

function cancelBrowserSpeech() {
  if (!browserUtterance) return;
  browserUtterance = null;
  window.speechSynthesis.cancel();
}

// ----- Welcome voice ("Welcome to Vani") on the signed-out welcome screen -----
const WELCOME_MUTE_KEY = "sahaya.welcomeVoiceMuted";
const welcomeVoice = {
  loaded: false,
  provider: "none", // "server" | "browser" | "none", from /api/welcome-voice
  browserFallback: false,
  recordedUrl: null,
  text: "Welcome to Vani",
  audio: null,
  utterance: null,
  waitingForTap: false,
  mutedFallback: undefined,
};

function isWelcomeMuted() {
  try { return localStorage.getItem(WELCOME_MUTE_KEY) === "true"; } catch { return false; }
}

function setWelcomeMuted(muted) {
  try { localStorage.setItem(WELCOME_MUTE_KEY, String(muted)); } catch { /* storage unavailable: setting lasts for this page only */ }
  welcomeVoice.mutedFallback = muted;
  if (muted) stopWelcomeVoice();
  updateWelcomeVoiceControls();
}

function welcomeMuted() {
  return welcomeVoice.mutedFallback ?? isWelcomeMuted();
}

function welcomeStepVisible() {
  const step = document.querySelector("#welcomeStep");
  return Boolean(elements.authDialog?.open && step && !step.hidden);
}

function updateWelcomeVoiceControls() {
  elements.welcomeVoiceControls.hidden = !welcomeVoiceAvailable();
  const muted = welcomeMuted();
  elements.welcomeMuteButton.setAttribute("aria-pressed", String(muted));
  elements.welcomeMuteButton.classList.toggle("is-muted", muted);
  elements.welcomeMuteLabel.textContent = t(muted ? "welcomeUnmute" : "welcomeMute");
  elements.welcomeMuteButton.title = muted ? "Turn the welcome voice back on" : "Mute the welcome voice";
  const needsTap = welcomeVoice.waitingForTap && !muted;
  elements.welcomeVoiceButton.classList.toggle("needs-tap", needsTap);
  elements.welcomeVoiceLabel.textContent = t(needsTap ? "welcomeTap" : "welcomePlay");
}

function welcomeBrowserVoiceAllowed() {
  return welcomeVoice.browserFallback && "speechSynthesis" in window;
}

function welcomeVoiceAvailable() {
  return Boolean(welcomeVoice.recordedUrl) || welcomeVoice.provider === "server" || welcomeBrowserVoiceAllowed();
}

async function loadWelcomeVoice() {
  if (welcomeVoice.loaded) return;
  try {
    const response = await fetch("/api/welcome-voice", { headers: { Accept: "application/json" } });
    const result = await response.json();
    if (response.ok) {
      welcomeVoice.provider = result.provider;
      welcomeVoice.browserFallback = result.browserFallback === true;
      if (typeof result.text === "string" && result.text) welcomeVoice.text = result.text;
    }
  } catch { /* no server voice information: only a pre-recorded clip can play */ }
  welcomeVoice.recordedUrl = await prerecordedUrl(welcomeVoice.text);
  welcomeVoice.loaded = true;
}

function onWelcomeFirstGesture(event) {
  stopWaitingForWelcomeTap();
  // Leaving the welcome screen (Try Demo) or using the voice buttons handles sound on its own.
  if (event.target?.closest?.("#quickDemoButton, #welcomeVoiceControls, .language-switch")) return;
  void playWelcomeVoice({ userGesture: true });
}

function waitForWelcomeTap() {
  if (welcomeVoice.waitingForTap) return;
  welcomeVoice.waitingForTap = true;
  document.addEventListener("pointerdown", onWelcomeFirstGesture, { capture: true });
  document.addEventListener("keydown", onWelcomeFirstGesture, { capture: true });
  updateWelcomeVoiceControls();
}

function stopWaitingForWelcomeTap() {
  welcomeVoice.waitingForTap = false;
  document.removeEventListener("pointerdown", onWelcomeFirstGesture, { capture: true });
  document.removeEventListener("keydown", onWelcomeFirstGesture, { capture: true });
  updateWelcomeVoiceControls();
}

function stopWelcomeVoice() {
  stopWaitingForWelcomeTap();
  if (welcomeVoice.audio) {
    welcomeVoice.audio.pause();
    welcomeVoice.audio.currentTime = 0;
  }
  if (welcomeVoice.utterance && "speechSynthesis" in window) {
    window.speechSynthesis.cancel();
    welcomeVoice.utterance = null;
  }
}

function speakWelcomeWithBrowser({ userGesture = false } = {}) {
  if (!welcomeBrowserVoiceAllowed()) return;
  // speechSynthesis fails silently before the person has interacted with the page, so wait for a tap.
  if (!userGesture && navigator.userActivation && !navigator.userActivation.hasBeenActive) {
    waitForWelcomeTap();
    return;
  }
  window.speechSynthesis.cancel();
  const telugu = I18n.language === "te";
  const utterance = telugu
    ? createBrowserUtterance(t("welcomeSpoken", {}, "te"), 0.9, "te-IN")
    : createBrowserUtterance(welcomeVoice.text);
  utterance.onerror = (event) => {
    if (event.error === "not-allowed") waitForWelcomeTap();
  };
  welcomeVoice.utterance = utterance;
  window.speechSynthesis.speak(utterance);
}

async function playWelcomeVoice({ userGesture = false } = {}) {
  if (welcomeMuted() || !welcomeStepVisible()) return;
  await loadWelcomeVoice();
  updateWelcomeVoiceControls();
  if (welcomeMuted() || !welcomeStepVisible()) return;

  // 1. Pre-recorded clip in the chosen language ("వాణికి స్వాగతం" / "Welcome to Vani"),
  // 2. audio generated by the server voice in that language.
  const recorded = (await prerecordedUrl(t("welcomeSpoken", {}, I18n.language))) || welcomeVoice.recordedUrl;
  const source = recorded || (welcomeVoice.provider === "server" ? `/api/welcome-voice/audio?lang=${I18n.language}` : null);
  if (source) {
    if (!welcomeVoice.audio || welcomeVoice.audio.dataset.source !== source) {
      welcomeVoice.audio = new Audio(source);
      welcomeVoice.audio.dataset.source = source;
    }
    welcomeVoice.audio.currentTime = 0;
    try {
      await welcomeVoice.audio.play(); // rejects with NotAllowedError if the browser blocks autoplay
      return;
    } catch (error) {
      if (error.name === "NotAllowedError") {
        waitForWelcomeTap();
        return;
      }
      welcomeVoice.audio = null; // the clip or the server voice failed: fall back to the browser voice
    }
  }

  // 3. The browser's own voice, as the last fallback.
  speakWelcomeWithBrowser({ userGesture });
}

async function startWelcomeVoice() {
  await loadWelcomeVoice();
  updateWelcomeVoiceControls();
  await playWelcomeVoice();
}

function showToast(message) {
  elements.toast.textContent = message;
  elements.toast.hidden = false;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => { elements.toast.hidden = true; }, 5000);
}

async function api(path, options = {}) {
  const headers = new Headers(options.headers || {});
  headers.set("Accept", "application/json");
  if (options.body !== undefined) headers.set("Content-Type", "application/json");
  const unreachable = () => Object.assign(new Error(t("serverUnreachable")), { unreachable: true });
  let response;
  try {
    // Always a relative path, so requests go to the server this page came from.
    response = await fetch(path, {
      ...options,
      headers,
      credentials: "same-origin",
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
  } catch {
    throw unreachable(); // "Failed to fetch": the server is off or restarting, or there is no internet
  }
  let result;
  try {
    result = await response.json();
  } catch {
    throw unreachable(); // not our server's JSON, for example a tunnel's error page
  }
  if (!response.ok) {
    if (response.status === 401 && profile && !path.includes("/login") && !path.includes("/demo-login")) {
      stopContinuousListening();
      stopSpeaking();
      profile = null;
      showAuth("loginStep");
      throw new Error("Your session has expired. Please sign in again.");
    }
    throw new Error(typeof result.error === "string" ? result.error : "The request could not be completed.");
  }
  return result;
}

// Re-applies every visible label in the chosen language (English / తెలుగు).
function applyEnglishLabels() {
  I18n.apply();
  document.title = "SAHAYA — VANI Companion";
  document.querySelector("#microphoneLabel").textContent = t(sarvamListening ? "micStop" : "micStart");
  if (profile) {
    document.querySelector("#welcomeTitle").textContent = t("helloName", { name: profile.name });
    document.querySelector("#accountStatusText").textContent = t("signedInAs", { username: profile.username });
  }
  updateOrbStatus();
  renderAiBanner();
  document.querySelectorAll(".message-name").forEach((name) => { name.textContent = t(name.dataset.speaker); });
  document.querySelectorAll(".replay-button").forEach((button) => { button.textContent = `🔊 ${t("chatReplay")}`; });
  renderReminders();
  updateWelcomeVoiceControls();
  if (!document.querySelector("#registrationQuestions")?.hidden) updateRegistrationQuestion();
}

// Speaks a translated message in the chosen language, in VANI's voice (clip, then voice service).
// `preferredPhrase` may be a { en, te } pair: the fixed phrase whose clip can be played instead.
function speakLocalized(key, params = {}, options = {}) {
  const lang = I18n.language;
  const preferred = options.preferredPhrase;
  void speak(t(key, params, lang), {
    lang: I18n.speechLocale,
    preferredPhrase: typeof preferred === "object" && preferred ? preferred[lang] || "" : preferred || "",
  });
}

// Shows VANI's reply in the chosen language and reads it aloud.
function reply(key, params = {}, options = {}) {
  const text = t(key, params);
  conversation.push({ role: "assistant", content: text });
  addMessage("assistant", text);
  speakLocalized(key, params, options);
}

function setVaniState(state) {
  document.body.dataset.vaniState = state;
  updateOrbStatus();
}

function updateOrbStatus() {
  const state = document.body.dataset.vaniState || "idle";
  const key = { idle: "orbIdle", listening: "orbListening", processing: "orbProcessing", speaking: "orbSpeaking", voiceLoading: "orbVoiceLoading", error: "orbError" }[state] || "orbIdle";
  elements.orbStatus.textContent = t(state === "error" && vaniErrorKey ? vaniErrorKey : key);
}

// Stops listening and says on screen why, in the chosen language. Typing still works.
function showMicProblem(key) {
  stopContinuousListening();
  vaniErrorKey = key;
  applyEnglishLabels();
  setVaniState("error");
  showToast(t(key));
}

// VANI must not hear herself: recognition stops while she speaks and restarts afterwards.
function pauseBrowserRecognition() {
  if (!browserRecognition) return;
  browserRecognition.pausedByVani = true;
  try { browserRecognition.abort(); } catch { /* already stopped */ }
}

function isSpeakingNow() {
  return Boolean((speechAudio && !speechAudio.paused) || (browserUtterance && window.speechSynthesis.speaking));
}

function clearSpeechAudio() {
  if (!speechAudio) return;
  speechAudio.onplay = null;
  speechAudio.onended = null;
  speechAudio.onerror = null;
  speechAudio.pause();
  speechAudio.removeAttribute("src");
  speechAudio.load();
  speechAudio = null;
  if (speechAudioUrl && !Array.from(ttsCache.values()).includes(speechAudioUrl)) {
    URL.revokeObjectURL(speechAudioUrl);
  }
  speechAudioUrl = "";
}

function finishSpeechPlayback(playbackId) {
  if (playbackId !== speechPlaybackId) return;
  clearSpeechAudio();
  setVaniState(sarvamListening ? "listening" : "idle");
}

// Fetches audio for `text` from the server voice (local Parler-TTS, then Sarvam). Returns an object URL.
// All sentences of one reply share one AbortController, so stopping VANI cancels the whole reply.
const speechSession = (crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`).slice(0, 36);
async function fetchServerSpeech(text, playbackId) {
  const cachedUrl = ttsCache.get(text);
  if (cachedUrl) return cachedUrl;
  if (playbackId !== speechPlaybackId) return null;
  speechController ||= new AbortController();
  const response = await fetch("/api/voice/speech", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "audio/mpeg, audio/wav, application/json" },
    credentials: "same-origin",
    body: JSON.stringify({ text, language: I18n.speechLocale, session: speechSession, turn: playbackId }),
    signal: speechController.signal,
  });
  if (!response.ok) {
    let payload;
    try { payload = await response.json(); } catch { payload = null; }
    throw new Error(payload?.error || "The server voice is unavailable.");
  }
  const audioBlob = await response.blob();
  if (playbackId !== speechPlaybackId) return null;
  const audioUrl = URL.createObjectURL(audioBlob);
  if (text.length <= 240 && ttsCache.size < 80) ttsCache.set(text, audioUrl);
  return audioUrl;
}

function speakWithBrowserVoice(text, playbackId, lang = LOCALE) {
  window.speechSynthesis.cancel();
  const utterance = createBrowserUtterance(text, Number(profile?.preferences?.speechRate) || 0.9, lang);
  const finish = () => {
    if (browserUtterance === utterance) browserUtterance = null;
    if (playbackId === speechPlaybackId) setVaniState(sarvamListening ? "listening" : "idle");
  };
  utterance.onstart = () => { if (playbackId === speechPlaybackId) setVaniState("speaking"); };
  utterance.onend = finish;
  utterance.onerror = finish;
  browserUtterance = utterance;
  window.speechSynthesis.speak(utterance);
}

// Splits a reply into sentences for the voice service, so the first one can play while the rest are
// generated. Very short pieces are joined to the next one; long ones are cut at commas or spaces.
function splitIntoSentences(text, maxLength = 110, firstLength = 34) {
  const pieces = String(text || "")
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?।|])\s+|(?<=\n)/)
    .map((piece) => piece.trim())
    .filter(Boolean);
  const sentences = [];
  for (const piece of pieces) {
    let rest = piece;
    while (rest.length > maxLength) {
      const comma = rest.lastIndexOf(", ", maxLength);
      const cut = comma > maxLength / 3 ? comma : rest.lastIndexOf(" ", maxLength);
      const at = cut > maxLength / 3 ? cut + 1 : maxLength;
      sentences.push(rest.slice(0, at).trim());
      rest = rest.slice(at).trim();
    }
    const last = sentences[sentences.length - 1];
    if (last && last.length < 12 && last.length + rest.length < maxLength) sentences[sentences.length - 1] = `${last} ${rest}`;
    else if (rest) sentences.push(rest);
  }
  // A short opening phrase, so VANI starts speaking sooner while the rest is prepared. Fixed sentences
  // have recorded clips and are not cut.
  const first = sentences[0] || "";
  if (first.length > firstLength + 16) {
    const comma = first.lastIndexOf(", ", firstLength);
    const cut = comma > 14 ? comma + 1 : first.lastIndexOf(" ", firstLength);
    if (cut > 14) sentences.splice(0, 1, first.slice(0, cut).trim(), first.slice(cut).trim());
  }
  return sentences;
}

// Plays one clip URL and resolves when it has finished (or rejects if it cannot play).
function playClipToEnd(audioUrl, playbackId) {
  return new Promise((resolve, reject) => {
    speechAudioUrl = audioUrl;
    const audio = new Audio(audioUrl);
    speechAudio = audio;
    audio.onplay = () => {
      pauseBrowserRecognition();
      hideVoiceLoading();
      if (playbackId === speechPlaybackId) setVaniState("speaking");
    };
    audio.onended = () => resolve();
    audio.onerror = () => reject(new Error("The voice clip could not play."));
    audio.play().catch(reject);
  });
}

// While VANI's voice is being generated, the text is already on screen; the newest bubble and the
// status line say that she is getting ready to speak.
function showVoiceLoading(playbackId) {
  if (playbackId !== speechPlaybackId) return;
  setVaniState("voiceLoading");
  const bubbles = elements.conversation.querySelectorAll(".assistant-message:not(.loading-message)");
  const bubble = bubbles[bubbles.length - 1];
  if (!bubble || bubble.querySelector(".voice-note")) return;
  const note = document.createElement("small");
  note.className = "voice-note";
  note.textContent = t("voicePreparing");
  bubble.querySelector("p").after(note);
  scrollConversation();
}

function hideVoiceLoading() {
  elements.conversation.querySelectorAll(".voice-note").forEach((note) => note.remove());
}

// A configured voice service is always tried: if it is still starting, the server answers 503 at
// once, and the next reply tries again (so VANI starts speaking as soon as the service is up).
function serverVoiceUsable() {
  return Boolean(integrationStatus.textToSpeech?.configured);
}

function browserVoiceAllowed() {
  return integrationStatus.textToSpeech?.browserFallback === true && "speechSynthesis" in window;
}

function voiceUnavailableNotice() {
  if (missingVoiceNoticeShown) return;
  missingVoiceNoticeShown = true;
  showToast(t("voiceUnavailable"));
}

// Speaks `text` in VANI's voice (Lalitha):
//   1. a pre-recorded clip (public/audio/) for fixed phrases, in Telugu or English;
//   2. otherwise the voice service, sentence by sentence: the first sentence plays as soon as it is
//      ready and the next one is generated while it plays (every sentence is cached on the server);
//   3. the browser's own voice only when the server allows it (SAHAYA_ALLOW_BROWSER_TTS=true).
// When the voice is slow or down, the reply stays on screen and the status line says the voice is loading.
// `preferredPhrase` names a fixed phrase whose clip may be played instead (the generic greeting
// instead of a greeting that includes the person's name).
async function speak(text, { preferredPhrase = "", lang = I18n.speechLocale, force = false } = {}) {
  if (profile?.preferences?.voiceEnabled === false && !force) return; // force: the person tapped replay
  const cleanText = String(text || "").trim();
  if (!cleanText) return;

  hideVoiceLoading();
  const playbackId = ++speechPlaybackId;
  speechController?.abort();
  speechController = null;
  clearSpeechAudio();
  cancelBrowserSpeech();
  const stillCurrent = () => playbackId === speechPlaybackId;

  try {
    // 1. Pre-recorded clip of the whole phrase
    const recordedUrl = (await prerecordedUrl(preferredPhrase)) || (await prerecordedUrl(cleanText));
    if (!stillCurrent()) return;
    if (recordedUrl) {
      try {
        await playClipToEnd(recordedUrl, playbackId);
        if (stillCurrent()) finishSpeechPlayback(playbackId);
        return;
      } catch (error) {
        if (!stillCurrent()) return;
        clearSpeechAudio();
        console.warn("Pre-recorded clip could not play:", error.message);
      }
    }

    // 2. The voice service, one sentence at a time
    if (serverVoiceUsable()) {
      let sentences = splitIntoSentences(cleanText);
      const whole = splitIntoSentences(cleanText, 110, 1000);
      if (whole[0] && (await prerecordedUrl(whole[0]))) sentences = whole;
      if (!stillCurrent()) return;
      const audioFor = new Map();
      let failed = false;
      const fetchSentence = (index) => {
        if (index >= sentences.length) return null;
        if (!audioFor.has(index)) {
          const promise = prerecordedUrl(sentences[index])
            .then((clip) => clip || fetchServerSpeech(sentences[index], playbackId));
          promise.catch(() => {}); // a failure is handled when that sentence's turn comes
          audioFor.set(index, promise);
        }
        return audioFor.get(index);
      };
      try {
        for (let index = 0; index < sentences.length; index += 1) {
          const pending = fetchSentence(index);
          let ready = false;
          const loadingTimer = window.setTimeout(() => { if (!ready) showVoiceLoading(playbackId); }, 700);
          let audioUrl;
          try {
            audioUrl = await pending;
          } catch (error) {
            if (!stillCurrent() || error.name === "AbortError" || index + 1 >= sentences.length || failed) throw error;
            failed = true; // one sentence failed: go on with the next one
            continue;
          } finally {
            ready = true;
            window.clearTimeout(loadingTimer);
          }
          if (!stillCurrent() || !audioUrl) return;
          fetchSentence(index + 1); // generate the next sentence while this one plays
          await playClipToEnd(audioUrl, playbackId);
          if (!stillCurrent()) return;
          clearSpeechAudio();
        }
        finishSpeechPlayback(playbackId);
        return;
      } catch (error) {
        if (!stillCurrent() || error.name === "AbortError") return;
        clearSpeechAudio();
        console.warn("VANI's voice could not speak this reply:", error.message);
      }
    }
  } finally {
    if (stillCurrent()) speechController = null;
  }

  // 3. The browser's voice, only when the server allows it
  if (!stillCurrent()) return;
  hideVoiceLoading();
  if (browserVoiceAllowed()) {
    speakWithBrowserVoice(cleanText, playbackId, lang);
    return;
  }
  setVaniState(serverVoiceUsable() ? "voiceLoading" : (sarvamListening ? "listening" : "idle"));
  if (serverVoiceUsable()) {
    // The voice service is still starting or busy: the text is on screen; try again on the next reply.
    window.setTimeout(() => {
      if (stillCurrent() && document.body.dataset.vaniState === "voiceLoading") setVaniState(sarvamListening ? "listening" : "idle");
    }, 6000);
  } else {
    voiceUnavailableNotice();
  }
}

function stopSpeaking() {
  hideVoiceLoading();
  speechPlaybackId += 1;
  speechController?.abort();
  speechController = null;
  clearSpeechAudio();
  cancelBrowserSpeech();
  if (!requestPending) setVaniState(sarvamListening ? "listening" : "idle");
}

function detectScamRisk(text) {
  return /\b(otp|upi\s*pin|cvv|kyc|lottery|prize|bank\s*account|block|suspend|apk|anydesk|teamviewer|collect\s*request)\b/i.test(text);
}

function updateSafetyBanner(text) {
  if (detectScamRisk(text)) {
    elements.safetyAlertBanner.hidden = false;
  }
}

// The conversation is kept on this page only: a refresh or "New conversation" clears it.
let conversationId = 0;

function scrollConversation() {
  // The newest message in view; a long answer is shown from its beginning, not from its links.
  const box = elements.conversation;
  const last = box.lastElementChild;
  if (last && last.offsetHeight > box.clientHeight - 20) box.scrollTop += last.getBoundingClientRect().top - box.getBoundingClientRect().top - 6;
  else box.scrollTop = box.scrollHeight;
  // Keep the talk button and the status line on screen, with the conversation right below them.
  if (document.body.classList.contains("has-chat") && document.querySelector("#homeView")?.classList.contains("is-active")) {
    document.querySelector(".companion-card").scrollIntoView({ block: "start", behavior: "smooth" });
  }
}

function startNewConversation() {
  conversationId += 1;
  stopSpeaking();
  conversation.splice(0, conversation.length);
  elements.conversation.replaceChildren();
  elements.safetyAlertBanner.hidden = true;
  document.querySelector("#chatPanel").hidden = true;
  document.body.classList.remove("has-chat");
}

// The person's words, shown live while they are still speaking.
function showLiveWords(text) {
  let bubble = elements.conversation.querySelector(".live-message");
  if (!text) {
    bubble?.remove();
    return;
  }
  if (!bubble) {
    bubble = addMessage("user", text);
    bubble.classList.add("live-message");
  }
  bubble.querySelector("p").textContent = text;
  scrollConversation();
}

// A chat bubble: the person's words on the right ("మీరు"), VANI's on the left ("వాణి") with a replay button.
function addMessage(role, text, { loading = false, sources = [], searchText = [] } = {}) {
  const article = document.createElement("article");
  article.className = `message ${role === "user" ? "user-message" : "assistant-message"}${loading ? " loading-message" : ""}`;
  if (loading) article.dataset.loading = "true";
  const name = document.createElement("span");
  name.className = "message-name";
  name.dataset.speaker = role === "user" ? "chatYou" : "chatVani";
  name.textContent = t(name.dataset.speaker);
  const paragraph = document.createElement("p");
  paragraph.textContent = text;
  article.append(name, paragraph);
  document.querySelector("#chatPanel").hidden = false;
  if (role === "user") document.body.classList.add("has-chat");
  if (role !== "user" && !loading) {
    const replay = document.createElement("button");
    replay.type = "button";
    replay.className = "replay-button";
    replay.textContent = `🔊 ${t("chatReplay")}`;
    replay.addEventListener("click", () => void speak(paragraph.textContent, { force: true }));
    article.append(replay);
  }
  if (sources.length) {
    if (searchText.length) {
      const searched = document.createElement("small");
      searched.className = "message-searched";
      searched.textContent = t("searchedFor", { text: searchText.join(" · ") });
      article.append(searched);
    }
    const list = document.createElement("ul");
    list.className = "message-sources";
    sources.slice(0, 3).forEach((source) => {
      let url;
      try { url = new URL(source.link); } catch { return; }
      if (!["http:", "https:"].includes(url.protocol)) return;
      const item = document.createElement("li");
      const link = document.createElement("a");
      link.href = url.toString();
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = source.title;
      item.append(link);
      list.append(item);
    });
    if (list.childElementCount) article.append(list);
  }
  elements.conversation.append(article);
  scrollConversation();
  return article;
}

function appendLocalReply(text, speakReply = true) {
  conversation.push({ role: "assistant", content: text });
  addMessage("assistant", text);
  if (speakReply) void speak(text);
}

function formatTime(timestamp, options = { dateStyle: "medium", timeStyle: "short" }) {
  return new Intl.DateTimeFormat(LOCALE, options).format(new Date(timestamp));
}

function formatLocalDateTime(timestamp) {
  const date = new Date(timestamp);
  const pad = (number) => String(number).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function reminderValuesFromForm() {
  const timeValue = document.querySelector("#reminderTimeInput").value;
  if (!timeValue) return { title: "", medicine: "", frequency: "daily", scheduledAt: Number.NaN, timezone: "Asia/Kolkata" };
  const [hours, minutes] = timeValue.split(":").map(Number);
  const scheduledAt = new Date();
  scheduledAt.setHours(hours, minutes, 0, 0);
  if (scheduledAt.getTime() <= Date.now()) scheduledAt.setDate(scheduledAt.getDate() + 1);
  return {
    title: document.querySelector("#reminderTitleInput").value.trim(),
    medicine: document.querySelector("#medicineNameInput").value.trim(),
    frequency: document.querySelector("#reminderFrequencyInput").value,
    scheduledAt: scheduledAt.getTime(),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Kolkata",
  };
}

function updateReminderReview() {
  const values = reminderValuesFromForm();
  if (!values.title || !Number.isFinite(values.scheduledAt)) {
    elements.reminderReviewSummary.textContent = "";
    return;
  }
  const title = values.medicine && !values.title.includes(values.medicine) ? `${values.title} · ${values.medicine}` : values.title;
  elements.reminderReviewSummary.hidden = false;
  elements.reminderReviewSummary.textContent = `${title} — ${formatTime(values.scheduledAt)} (${frequencyLabel(values.frequency)})`;
}

function openReminderDialog(reminder = null, defaults = {}) {
  reminderEditId = reminder?.id || null;
  elements.reminderForm.reset();
  document.querySelector("#reminderTitleInput").value = reminder?.title || defaults.title || "";
  document.querySelector("#medicineNameInput").value = reminder?.medicine || defaults.medicine || "";
  document.querySelector("#reminderFrequencyInput").value = reminder?.frequency || defaults.frequency || "once";
  const nextAt = reminder?.nextAt || defaults.scheduledAt;
  document.querySelector("#reminderTimeInput").value = nextAt ? new Date(nextAt).toTimeString().slice(0, 5) : "";
  document.querySelector("#reminderDialogTitle").textContent = t(reminder ? "dialogEdit" : "dialogAdd");
  document.querySelector("#reminderTimezone").textContent = t("timeZone", { zone: Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Kolkata" });
  updateReminderReview();
  elements.reminderDialog.showModal();
  document.querySelector("#reminderTitleInput").focus();
}

function frequencyLabel(frequency) {
  return t({ daily: "freqDaily", weekly: "freqWeekly" }[frequency] || "freqOnce");
}

function createReminderElement(reminder) {
  const article = document.createElement("article");
  article.className = `reminder-item${reminder.status === "paused" ? " is-paused" : ""}`;
  article.dataset.reminderId = reminder.id;
  const details = document.createElement("div");
  details.className = "reminder-details";
  const title = document.createElement("strong");
  title.textContent = reminder.title;
  details.append(title);
  if (reminder.medicine && !reminder.title.includes(reminder.medicine)) {
    const medicine = document.createElement("span");
    medicine.textContent = t("remMedicine", { name: reminder.medicine });
    details.append(medicine);
  }
  const schedule = document.createElement("small");
  schedule.textContent = `${reminder.nextAt ? formatTime(reminder.nextAt) : t("remCompleted")} · ${frequencyLabel(reminder.frequency)}`;
  details.append(schedule);
  if (reminder.status === "paused") {
    const paused = document.createElement("small");
    paused.className = "reminder-paused-label";
    paused.textContent = t("remPaused");
    details.append(paused);
  }
  article.append(details);
  const actions = document.createElement("div");
  actions.className = "reminder-actions";
  const active = reminder.status === "active" && reminder.nextAt !== null;
  [
    ...(active ? [{ action: "taken", label: t("remTaken"), primary: true }] : []),
    ...(active && isDueSoon(reminder) ? [{ action: "snooze", label: t("remSnooze") }] : []),
    { action: "edit", label: t("remEdit") },
    { action: reminder.status === "paused" ? "resume" : "pause", label: t(reminder.status === "paused" ? "remResume" : "remPause") },
    { action: "delete", label: t("remDelete") },
  ].forEach(({ action, label, primary }) => {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.reminderAction = action;
    button.dataset.reminderId = reminder.id;
    button.textContent = label;
    if (primary) button.classList.add("is-primary");
    actions.append(button);
  });
  article.append(actions);
  return article;
}

// Home screen card: the next active reminder, in big text.
function renderNextReminder(sorted) {
  const next = sorted.find((reminder) => reminder.status === "active" && reminder.nextAt);
  document.querySelector("#nextReminderLabel").textContent = t("nextReminder");
  document.querySelector("#nextReminderTitle").textContent = next ? next.title : t("nextReminderNone");
  let when = t("nextReminderAdd");
  if (next) {
    const sameDay = new Date(next.nextAt).toDateString() === new Date().toDateString();
    when = sameDay ? t("todayAt", { time: formatClock(next.nextAt) }) : formatTime(next.nextAt);
  }
  document.querySelector("#nextReminderTime").textContent = when;
  document.querySelector("#nextReminderCard").classList.toggle("is-empty", !next);
}

function renderReminders() {
  if (!profile) return;
  const open = reminders.filter((reminder) => ["active", "paused"].includes(reminder.status));
  const sorted = open.sort((a, b) => {
    if (a.status !== b.status) return a.status === "active" ? -1 : 1;
    return (a.nextAt ?? Number.MAX_SAFE_INTEGER) - (b.nextAt ?? Number.MAX_SAFE_INTEGER);
  });
  renderNextReminder(sorted);
  elements.reminderList.replaceChildren();
  if (!sorted.length) {
    const empty = document.createElement("p");
    empty.className = "empty-reminders";
    empty.textContent = t("remEmpty");
    elements.reminderList.append(empty);
  } else {
    sorted.forEach((reminder) => elements.reminderList.append(createReminderElement(reminder)));
  }

  elements.reminderHistory.replaceChildren();
  if (!reminderHistory.length) {
    const empty = document.createElement("p");
    empty.className = "empty-reminders";
    empty.textContent = t("remHistoryEmpty");
    elements.reminderHistory.append(empty);
    return;
  }
  reminderHistory.slice(0, 12).forEach((entry) => {
    const item = document.createElement("p");
    item.className = "history-item";
    const action = t(entry.action === "taken" ? "histTaken" : entry.action === "skipped" ? "histSkipped" : "histSnoozed");
    item.textContent = `${formatTime(entry.occurredAt)} · ${entry.title} · ${action}`;
    elements.reminderHistory.append(item);
  });
}

async function loadReminders() {
  const result = await api("/api/reminders");
  reminders = result.reminders;
  reminderHistory = result.history;
  renderReminders();
}

async function notifyReminder(reminder) {
  if (!("Notification" in window) || Notification.permission !== "granted") return;
  try {
    if (serviceWorkerRegistration) {
      await serviceWorkerRegistration.showNotification("SAHAYA Reminder", {
        body: `Reminder: ${reminder.title}`,
        icon: "/icon.svg",
        tag: `sahaya-${reminder.id}-${reminder.nextAt}`,
        requireInteraction: true,
      });
    } else {
      new Notification("SAHAYA Reminder", { body: `Reminder: ${reminder.title}`, icon: "/icon.svg" });
    }
  } catch (error) {
    console.warn("Notification failed:", error);
  }
}

// A short two-tone chime, so a due reminder is noticed even when spoken replies are off.
function playChime() {
  try {
    const AudioContextType = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextType) return;
    const context = new AudioContextType();
    [880, 660, 880].forEach((frequency, index) => {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0.0001, context.currentTime + index * 0.28);
      gain.gain.exponentialRampToValueAtTime(0.25, context.currentTime + index * 0.28 + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + index * 0.28 + 0.25);
      oscillator.connect(gain).connect(context.destination);
      oscillator.start(context.currentTime + index * 0.28);
      oscillator.stop(context.currentTime + index * 0.28 + 0.26);
    });
    window.setTimeout(() => void context.close().catch(() => {}), 1500);
  } catch { /* no audio output: the dialog and notification still show */ }
}

function showNextDueReminder() {
  if (elements.dueDialog.open || !dueQueue.length) return;
  currentDueReminder = dueQueue.shift();
  lastAlertedReminder = { reminder: currentDueReminder, at: Date.now() };
  elements.dueReminderText.textContent = t("dueMessage", { title: currentDueReminder.title });
  elements.dueDialog.showModal();
  playChime();
  const alerted = currentDueReminder;
  // Speak after the chime, but only if this alert is still showing.
  window.setTimeout(() => {
    if (currentDueReminder === alerted && elements.dueDialog.open) speakLocalized("dueMessage", { title: alerted.title });
  }, 900);
}

async function checkDueReminders() {
  if (!profile || document.hidden) return;
  try {
    const result = await api("/api/reminders/due");
    const existingIds = new Set([currentDueReminder?.id, ...dueQueue.map((item) => item.id)]);
    const freshDue = result.due.filter((item) => !existingIds.has(item.id));
    if (freshDue.length) {
      dueQueue.push(...freshDue);
      await loadReminders();
      for (const reminder of freshDue) void notifyReminder(reminder);
      showNextDueReminder();
    }
  } catch (error) {
    console.error("Due reminders check failed:", error);
  }
}

// Marks a reminder taken / skipped / snoozed, from the alert, the list, or a voice command.
async function resolveReminderAction(reminder, action, { minutes = 10, fromVoice = false } = {}) {
  await api(`/api/reminders/${reminder.id}/resolve`, { method: "POST", body: { action, minutes } });
  if (currentDueReminder?.id === reminder.id) {
    currentDueReminder = null;
    if (elements.dueDialog.open) elements.dueDialog.close();
  }
  if (lastAlertedReminder?.reminder.id === reminder.id) lastAlertedReminder = null;
  stopSpeaking();
  await loadReminders();
  if (action === "snoozed") {
    reply("snoozed", { title: reminder.title, minutes });
  } else if (action === "taken") {
    reply(fromVoice ? "markedTaken" : "markedTakenDue", { title: reminder.title });
  } else {
    reply("markedSkippedDue");
  }
  showToast(t(action === "snoozed" ? "snoozed" : action === "taken" ? "markedTaken" : "markedSkippedDue", { title: reminder.title, minutes }));
  showNextDueReminder();
}

async function finishCurrentReminder(action) {
  if (!currentDueReminder) return;
  try {
    await resolveReminderAction(currentDueReminder, action);
  } catch (error) {
    showToast(error.message);
    showNextDueReminder();
  }
}

async function loadIntegrationStatus() {
  const status = await api("/api/integrations");
  integrationStatus = { ...integrationStatus, ...status };
  renderServiceStatus();
  watchAi();
}

// While the AI is being downloaded (first "docker compose up"), the home screen says so and updates itself.
let aiBannerTimer;
function renderAiBanner() {
  const ai = integrationStatus.ai;
  const banner = document.querySelector("#aiBanner");
  banner.hidden = !ai?.gettingReady;
  if (ai?.gettingReady) banner.textContent = t("aiGettingReady", { percent: ai.percent ? ` (${ai.percent}%)` : "" });
}

function watchAi() {
  window.clearTimeout(aiBannerTimer);
  renderAiBanner();
  if (!profile || !integrationStatus.ai?.gettingReady) return;
  aiBannerTimer = window.setTimeout(async () => {
    try {
      const response = await fetch("/api/health", { headers: { Accept: "application/json" } });
      const ai = await response.json();
      integrationStatus = { ...integrationStatus, ai };
      if (ai.available) {
        showToast(t("aiReadyNow"));
        renderServiceStatus();
      }
    } catch { /* try again */ }
    watchAi();
  }, 5000);
}

// Profile → "Services": shows plainly which optional parts are set up on this server.
function renderServiceStatus() {
  const list = document.querySelector("#serviceStatusList");
  if (!list) return;
  const tts = integrationStatus.textToSpeech || {};
  const browserRecognition = Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
  const rows = [
    ["Natural voice (server)", tts.configured && tts.ready
      ? { ok: true, text: `Ready: ${tts.providers.filter((provider) => provider.available !== false).map((provider) => provider.label).join(", ")}` }
      : { ok: false, text: tts.configured ? "Voice service not reachable. Using this device’s voice." : "Not set up. Using this device’s voice." }],
    ["Listening (speech to text)", integrationStatus.speechToText?.configured
      ? { ok: true, text: "Ready (Sarvam)" }
      : browserRecognition ? { ok: true, text: "Using this browser’s speech recognition" } : { ok: false, text: "Not available in this browser. Use Chrome or Edge, or type instead." }],
    ["AI chat", integrationStatus.ai?.available ? { ok: true, text: `Ready (${integrationStatus.ai.model})` } : { ok: false, text: integrationStatus.ai?.message || "Not set up." }],
    ["Web search", integrationStatus.search?.configured ? { ok: true, text: "Ready" } : { ok: false, text: "Search key not set. Weather comes from Open-Meteo and facts from Wikipedia." }],
  ];
  list.replaceChildren(...rows.map(([name, state]) => {
    const item = document.createElement("li");
    item.className = state.ok ? "service-ok" : "service-off";
    const label = document.createElement("strong");
    label.textContent = name;
    const detail = document.createElement("span");
    detail.textContent = state.text;
    item.append(label, detail);
    return item;
  }));
}

function setAuthStep(step) {
  for (const id of ["welcomeStep", "registrationQuestions", "registrationCredentials", "registrationReview", "loginStep"]) {
    const section = document.querySelector(`#${id}`);
    if (section) section.hidden = id !== step;
  }
  if (elements.authBrand) elements.authBrand.hidden = step === "welcomeStep";
  if (elements.authError) elements.authError.hidden = true;
}

// Removes everything a signed-in user loaded, so nothing is left in the page after sign-out.
function clearAppData() {
  profile = null;
  reminders = [];
  reminderHistory = [];
  dueQueue = [];
  currentDueReminder = null;
  startNewConversation();
  elements.reminderList.replaceChildren();
  elements.reminderHistory.replaceChildren();
  elements.safetyAlertBanner.hidden = true;
  elements.familyForm.reset();
  elements.profileForm.reset();
  if (elements.dueDialog.open) elements.dueDialog.close();
  if (elements.reminderDialog.open) elements.reminderDialog.close();
  if (elements.sosDialog.open) elements.sosDialog.close();
  currentSos = null;
  lastTrustedContact = null;
  lastAlertedReminder = null;
  document.body.classList.remove("sos-active");
  applySimpleMode(false);
}

function showAuth(step = "welcomeStep") {
  document.body.classList.remove("is-authenticated");
  if (elements.appShell) elements.appShell.hidden = true;
  clearAppData();
  if (elements.authDialog && !elements.authDialog.open) elements.authDialog.showModal();
  setAuthStep(step);
  if (step === "loginStep") document.querySelector("#loginUsername").focus();
  if (step === "welcomeStep") void startWelcomeVoice();
}

function showApp(user, { greet = true } = {}) {
  stopWelcomeVoice();
  profile = user;
  if (user.preferences?.voiceEnabled === false) setWelcomeMuted(true);
  document.body.classList.add("is-authenticated");
  reminders = [];
  reminderHistory = [];
  applyEnglishLabels();
  document.body.classList.toggle("high-contrast", Boolean(profile.preferences?.highContrast));
  document.documentElement.style.setProperty("--font-scale", String(profile.preferences?.fontScale || 1));
  applySimpleMode(Boolean(profile.preferences?.simpleMode));
  document.querySelector("#profileName").value = user.name;
  document.querySelector("#preferredName").value = user.name;
  document.querySelector("#fontScale").value = String(user.preferences?.fontScale || 1);
  document.querySelector("#highContrast").checked = Boolean(user.preferences?.highContrast);
  document.querySelector("#speechRate").value = String(user.preferences?.speechRate || 0.88);
  document.querySelector("#autoSpeak").checked = user.preferences?.voiceEnabled !== false;
  document.querySelector("#accountStatusText").textContent = `Signed in as ${user.username}`;
  elements.appShell.hidden = false;
  if (elements.authDialog.open) elements.authDialog.close();
  navigate("home");
  void loadReminders().catch((error) => showToast(error.message));
  void loadFamilyContact();
  if (greet) {
    addMessage("assistant", t("greeting", { name: user.name }));
    void loadIntegrationStatus().then(() => speakLocalized("greeting", { name: user.name }, { preferredPhrase: GREETING_PHRASE })).catch((error) => showToast(error.message));
  } else {
    void loadIntegrationStatus().catch((error) => showToast(error.message));
  }
  void checkDueReminders();
}

function navigate(view) {
  const availableViews = new Set(["home", "reminders", "family", "profile"]);
  const nextView = availableViews.has(view) ? view : "home";
  document.querySelectorAll(".app-view").forEach((section) => {
    const active = section.id === `${nextView}View`;
    section.classList.toggle("is-active", active);
    section.hidden = !active;
  });
  document.querySelectorAll("[data-view-link]").forEach((button) => {
    button.classList.toggle("is-current", button.dataset.viewLink === nextView);
  });
  if (nextView === "reminders") void loadReminders().catch((error) => showToast(error.message));
  if (nextView === "family") {
    void loadFamilyContact();
    void loadSosHistory();
  }
}

// ----- SOS: an in-app family alert. The buttons open the phone's own apps; nothing is sent automatically. -----
const SOS_LOCATION_MS = 5000;
let lastTrustedContact = null; // known even if the server cannot be reached during an SOS
let sosLocationRefused = false; // asked once; a refusal is respected for this page

function contactPhone(contact) {
  return SahayaSosLinks.cleanPhone(contact?.contact);
}

function sosText(state) {
  const time = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short" }).format(state.startedAt).replace(/\s+/g, " ");
  return SahayaSosLinks.sosMessage({ name: profile?.name, time, location: state.location });
}

// Fills in the buttons of the open alert. Called again when the contact or the location arrives.
function renderSos(state) {
  if (currentSos !== state) return;
  const contact = state.contact;
  const links = SahayaSosLinks.sosLinks({ phone: contact?.contact, message: sosText(state), userAgent: navigator.userAgent, maxTouchPoints: navigator.maxTouchPoints });
  const user = profile?.name || "";
  elements.sosMessage.textContent = contact ? t("sosWithContact", { user, contact: contact.name }) : t("sosNoContact", { user });
  elements.sosTime.textContent = t("sosRecorded", { time: formatClock(state.startedAt) });
  for (const [id, href] of [["sosCallButton", links.call], ["sosSmsButton", links.sms], ["sosWhatsappButton", links.whatsapp]]) {
    const button = document.querySelector(`#${id}`);
    button.hidden = !href;
    if (href) button.href = href;
    else button.removeAttribute("href");
  }
  elements.sosCallName.textContent = links.call ? contact.name : "";
  document.querySelector("#sosReadyNote").hidden = !links.call;
  document.querySelector("#sosAddContactButton").hidden = Boolean(links.call);
  document.querySelector("#sosShareButton").hidden = !contact;
  const note = document.querySelector("#sosLocationNote");
  note.hidden = !links.call || !state.locationStatus;
  note.textContent = state.locationStatus ? t(state.locationStatus) : "";
}

// Asks for the location once per page. The alert and its links never wait for it.
function addSosLocation(state) {
  if (!navigator.geolocation || !window.isSecureContext || sosLocationRefused) return;
  const update = (status, location = null) => {
    if (location) state.location = location;
    state.locationStatus = status;
    renderSos(state);
  };
  update("sosLocationLooking");
  const timer = window.setTimeout(() => { if (!state.location) update("sosLocationWithout"); }, SOS_LOCATION_MS);
  try {
    navigator.geolocation.getCurrentPosition((position) => {
      window.clearTimeout(timer);
      update("sosLocationAdded", { lat: position.coords.latitude, lng: position.coords.longitude });
    }, (error) => {
      window.clearTimeout(timer);
      if (error?.code === 1) sosLocationRefused = true;
      update("sosLocationWithout");
    }, { enableHighAccuracy: false, timeout: SOS_LOCATION_MS, maximumAge: 60_000 });
  } catch {
    window.clearTimeout(timer);
    update("sosLocationWithout");
  }
}

async function triggerSos(source = "button") {
  stopSpeaking();
  // The alert opens at once, with what is already known; the server and the location are added when they answer.
  const state = { alert: null, contact: lastTrustedContact, startedAt: Date.now(), location: null, locationStatus: "", closed: false };
  currentSos = state;
  renderSos(state);
  addMessage("assistant", t("sosSpoken")); // also in the conversation
  if (!elements.sosDialog.open) elements.sosDialog.showModal();
  document.body.classList.add("sos-active");
  playChime();
  // Speak after the chime, but only if the alert is still open.
  window.setTimeout(() => {
    if (currentSos === state && elements.sosDialog.open) speakLocalized("sosSpoken");
  }, 700);
  addSosLocation(state);
  try {
    const result = await api("/api/sos", { method: "POST", body: { source }, signal: AbortSignal.timeout(8000) });
    state.alert = result.alert;
    state.contact = result.contact;
    lastTrustedContact = result.contact;
    renderSos(state);
    if (state.closed) await api(`/api/sos/${result.alert.id}/close`, { method: "POST", body: {} });
  } catch { /* the alert is already on screen, with the last known contact */ }
  void loadSosHistory();
}

async function shareSos() {
  if (!currentSos) return;
  const text = sosText(currentSos);
  const contact = currentSos.contact;
  try {
    if (navigator.share) {
      await navigator.share({ title: "SOS", text });
      return;
    }
  } catch (error) {
    if (error.name === "AbortError") return;
  }
  if (contact?.contact.includes("@")) {
    window.location.href = `mailto:${encodeURIComponent(contact.contact).replace("%40", "@")}?subject=SOS&body=${encodeURIComponent(text)}`;
    return;
  }
  try {
    await navigator.clipboard.writeText(text);
    showToast(t("sosCopied"));
  } catch {
    showToast(text);
  }
}

async function closeSos() {
  const alert = currentSos?.alert;
  if (currentSos) currentSos.closed = true; // closed on the server too, if its answer is still on the way
  currentSos = null;
  document.body.classList.remove("sos-active");
  stopSpeaking();
  if (elements.sosDialog.open) elements.sosDialog.close();
  if (alert) {
    try { await api(`/api/sos/${alert.id}/close`, { method: "POST", body: {} }); } catch { /* shown as open in history */ }
  }
  showToast(t("sosClosed"));
  void loadSosHistory();
}

async function loadSosHistory() {
  if (!profile || !elements.sosHistoryList) return;
  try {
    const { alerts } = await api("/api/sos");
    elements.sosHistoryList.replaceChildren(...(alerts.length ? alerts.slice(0, 5).map((alert) => {
      const item = document.createElement("li");
      item.className = alert.status === "open" ? "sos-open" : "";
      item.textContent = t("sosHistoryItem", {
        time: formatTime(alert.createdAt),
        source: t(alert.source === "voice" ? "sosSourceVoice" : "sosSourceButton"),
        status: t(alert.status === "open" ? "sosStatusOpen" : "sosStatusClosed"),
      });
      return item;
    }) : [Object.assign(document.createElement("li"), { textContent: t("sosHistoryEmpty") })]));
  } catch { /* history is optional */ }
}

// ----- Listening: Sarvam (English) or the browser's own speech recognition (English or Telugu) -----
function browserRecognitionSupported() {
  return Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
}

function startBrowserListening() {
  sarvamListening = true; // "listening mode is on" (shared with the Sarvam path)
  applyEnglishLabels();
  setVaniState("listening");
  listenOnceWithBrowser();
}

// Listens for one phrase, sends it, and listens again once VANI has finished speaking.
function listenOnceWithBrowser() {
  window.clearTimeout(browserRecognitionRestartTimer);
  if (!recognitionEnabled || !sarvamListening) return;
  if (isSpeakingNow() || requestPending || document.hidden) {
    browserRecognitionRestartTimer = window.setTimeout(listenOnceWithBrowser, 400);
    return;
  }
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  const recognition = new Recognition();
  recognition.lang = I18n.speechLocale; // te-IN when the Telugu switch is on
  recognition.interimResults = true; // the words appear while the person is still speaking
  recognition.continuous = false;
  recognition.maxAlternatives = 1;
  let fatalError = "";
  let nothingHeard = false;
  let understood = false;
  let aborted = false;
  let heardSoFar = "";
  const send = (words) => {
    understood = true;
    nothingHeardCount = 0;
    showLiveWords("");
    void sendMessage(words);
  };
  // The browser may be waiting for "Allow": say so instead of looking frozen.
  const startTimer = window.setTimeout(() => { if (browserRecognition === recognition) showToast(t("micAllow")); }, 3500);
  recognition.onstart = () => {
    window.clearTimeout(startTimer);
    if (!isSpeakingNow() && document.body.dataset.vaniState !== "voiceLoading") setVaniState("listening");
  };
  recognition.onresult = (event) => {
    const parts = Array.from(event.results || []);
    const transcript = parts.map((part) => part[0]?.transcript || "").join(" ").replace(/\s+/g, " ").trim();
    if (!transcript || understood) return;
    heardSoFar = transcript;
    if (!parts.every((part) => part.isFinal !== false)) {
      showLiveWords(transcript);
      return;
    }
    send(transcript);
  };
  recognition.onnomatch = () => { nothingHeard = true; };
  recognition.onerror = (event) => {
    if (event.error === "not-allowed") fatalError = "micDenied";
    else if (event.error === "audio-capture") fatalError = "micNotFound";
    else if (event.error === "network") fatalError = "micNetwork";
    else if (event.error === "service-not-allowed" || event.error === "language-not-supported") fatalError = "micUnsupported";
    else if (event.error === "no-speech") nothingHeard = true;
    else if (event.error === "aborted") aborted = true; // simply listen again
  };
  recognition.onend = () => {
    window.clearTimeout(startTimer);
    if (browserRecognition === recognition) browserRecognition = null;
    // It ended before confirming the last words: use what was already shown on screen.
    if (!understood && heardSoFar && !fatalError && !recognition.pausedByVani) send(heardSoFar);
    else if (!understood) showLiveWords("");
    if (fatalError) {
      // This browser's recognition does not work here: use Sarvam if that works, otherwise explain.
      if (fatalError === "micNetwork" || fatalError === "micUnsupported") {
        browserSpeechBroken = true;
        if (sarvamSpeechUsable()) {
          stopContinuousListening();
          recognitionEnabled = true;
          void startSarvamListening();
          return;
        }
        browserSpeechBroken = fatalError === "micUnsupported"; // a network problem may pass: try again next time
      }
      showMicProblem(fatalError);
      return;
    }
    // Chrome can also end after hearing a voice with no words and no error: that must not look frozen.
    if (!understood && !aborted && !recognition.pausedByVani) nothingHeard = true;
    if (nothingHeard && recognitionEnabled && sarvamListening) {
      nothingHeardCount += 1;
      if (nothingHeardCount >= 3) {
        showMicProblem("micNothingHeard");
        return;
      }
      showToast(t("micNothingHeard"));
    }
    if (recognitionEnabled && sarvamListening) browserRecognitionRestartTimer = window.setTimeout(listenOnceWithBrowser, 300);
  };
  browserRecognition = recognition;
  try {
    recognition.start();
  } catch {
    browserRecognitionRestartTimer = window.setTimeout(listenOnceWithBrowser, 600);
  }
}

// Sarvam recognition is only a spare: it needs a key with credits, and here it only understands English.
function sarvamSpeechUsable() {
  return Boolean(integrationStatus.speechToText?.configured) && !sarvamSpeechBroken && I18n.language === "en";
}

// Sarvam failed (no credits, error or timeout): use the browser for the rest of the session.
function leaveSarvam() {
  sarvamSpeechBroken = true;
  stopContinuousListening();
  if (browserRecognitionSupported() && !browserSpeechBroken) {
    recognitionEnabled = true;
    startBrowserListening();
  } else showMicProblem("micUnsupported");
}

// Starts listening. The browser's own recognition comes first, in Telugu and in English.
function startListening() {
  if (!window.isSecureContext) {
    showToast(t("micNeedsHttps"));
    return;
  }
  recognitionEnabled = true;
  nothingHeardCount = 0;
  vaniErrorKey = "";
  if (browserRecognitionSupported() && !browserSpeechBroken) startBrowserListening();
  else if (sarvamSpeechUsable()) void startSarvamListening();
  else showMicProblem("micUnsupported");
}

// ----- Reminder commands -----
// A time the way people say it: "రాత్రి 9 గంటలకు", "రేపు ఉదయం 8 గంటల 30 నిమిషాలకు" / "today at 9:00 pm".
function spokenTime(timestamp, now = new Date()) {
  const date = new Date(timestamp);
  const days = Math.round((new Date(date).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / 86_400_000);
  const day = days === 0 ? "" : days === 1 ? t("dayTomorrow") : new Intl.DateTimeFormat(I18n.speechLocale, { day: "numeric", month: "long" }).format(date);
  if (I18n.language !== "te") return `${day || t("dayToday")} at ${formatClock(timestamp)}`;
  const hour = date.getHours();
  const part = hour < 4 ? "రాత్రి" : hour < 12 ? "ఉదయం" : hour < 16 ? "మధ్యాహ్నం" : hour < 19 ? "సాయంత్రం" : "రాత్రి";
  const minutes = date.getMinutes();
  return `${day ? `${day} ` : ""}${part} ${hour % 12 || 12} ${minutes ? `గంటల ${minutes} నిమిషాలకు` : "గంటలకు"}`;
}

function formatClock(timestamp) {
  return new Intl.DateTimeFormat(LOCALE, { timeStyle: "short" }).format(new Date(timestamp));
}

function matchReminders(query, list) {
  const words = String(query || "").toLowerCase().split(/s+/).filter((word) => word.length > 1 && !["my", "the", "naa"].includes(word));
  if (!words.length) return [];
  return list.filter((item) => {
    const haystack = `${item.title} ${item.medicine}`.toLowerCase();
    return words.some((word) => haystack.includes(word));
  });
}

function closestToNow(list) {
  return [...list].sort((a, b) => Math.abs(a.nextAt - Date.now()) - Math.abs(b.nextAt - Date.now()))[0] || null;
}

// Snooze only makes sense for a reminder that is ringing, overdue or due within 15 minutes.
function isDueSoon(reminder) {
  return reminder.nextAt !== null && reminder.nextAt <= Date.now() + 15 * 60_000;
}

// Which reminder "tablet vesukunna" / "snooze" means: the one ringing now, a named one, the one that
// rang recently, the only one due around now, or the only active reminder.
function findReminderFor(query, allActive, { dueOnly = false } = {}) {
  const active = dueOnly
    ? allActive.filter((item) => isDueSoon(item) || item.id === currentDueReminder?.id || item.id === lastAlertedReminder?.reminder.id)
    : allActive;
  if (currentDueReminder && (!query || matchReminders(query, [currentDueReminder]).length)) {
    return active.find((item) => item.id === currentDueReminder.id) || currentDueReminder;
  }
  if (query) {
    const named = matchReminders(query, active);
    if (named.length) return closestToNow(named);
  }
  if (lastAlertedReminder && Date.now() - lastAlertedReminder.at < 2 * 60 * 60_000) {
    const recent = active.find((item) => item.id === lastAlertedReminder.reminder.id);
    if (recent) return recent;
  }
  const aroundNow = active.filter((item) => Math.abs(item.nextAt - Date.now()) <= 90 * 60_000);
  if (aroundNow.length === 1) return aroundNow[0];
  if (active.length === 1) return active[0];
  return null;
}

async function handleReminderCommand(command) {
  if (command.type === "sos") {
    await triggerSos("voice");
    return;
  }
  await loadReminders();
  const active = reminders.filter((item) => item.status === "active" && item.nextAt !== null);
  const openReminders = reminders.filter((item) => ["active", "paused"].includes(item.status));

  if (command.type === "list") {
    // The answer appears in the conversation, so the person stays on this screen.
    const endOfToday = new Date();
    endOfToday.setHours(23, 59, 59, 999);
    const sorted = [...active].sort((a, b) => a.nextAt - b.nextAt);
    const today = sorted.filter((item) => item.nextAt <= endOfToday.getTime());
    if (today.length) reply("listToday", { items: today.slice(0, 6).map((item) => `${item.title} ${formatClock(item.nextAt)}`).join(", ") });
    else if (sorted.length) reply("listNextOnly", { item: `${sorted[0].title}, ${formatTime(sorted[0].nextAt)}` });
    else reply("listNone");
    return;
  }

  if (command.type === "taken" || command.type === "snooze") {
    const snooze = command.type === "snooze";
    const target = findReminderFor(command.query, active, { dueOnly: snooze });
    if (!target) {
      navigate("reminders");
      reply(snooze ? "nothingToSnooze" : active.length > 1 ? "whichReminder" : "nothingToMark");
      return;
    }
    await resolveReminderAction(target, command.type === "taken" ? "taken" : "snoozed", { minutes: command.minutes || 10, fromVoice: true });
    return;
  }

  if (command.type === "delete") {
    if (!openReminders.length) {
      reply("noRemindersToCancel");
      return;
    }
    const targets = command.query ? matchReminders(command.query, openReminders) : openReminders;
    if (targets.length !== 1) {
      navigate("reminders");
      reply("whichReminder");
      return;
    }
    if (!window.confirm(t("deleteConfirm", { title: targets[0].title }))) return;
    await api(`/api/reminders/${targets[0].id}`, { method: "DELETE" });
    await loadReminders();
    reply("reminderDeleted");
    return;
  }

  if (command.type === "edit") {
    const targets = command.query ? matchReminders(command.query, openReminders) : openReminders;
    if (targets.length !== 1) {
      navigate("reminders");
      reply("whichReminder");
      return;
    }
    const target = targets[0];
    if (!command.scheduledAt) {
      navigate("reminders");
      openReminderDialog(target);
      reply("editNeedTime");
      return;
    }
    const result = await api(`/api/reminders/${target.id}`, {
      method: "PUT",
      body: { title: target.title, medicine: target.medicine, frequency: target.frequency, timezone: target.timezone, scheduledAt: command.scheduledAt },
    });
    await loadReminders();
    reply("reminderUpdated", { title: target.title, time: formatTime(result.reminder.nextAt) });
    return;
  }

  if (command.type === "add") {
    const parsed = command.parsed;
    if (parsed.invalidTime) {
      navigate("reminders");
      openReminderDialog(null, { title: parsed.title, medicine: parsed.medicine || "", frequency: parsed.frequency || "once" });
      reply("timeNotUnderstood");
      return;
    }
    // The review dialog shows what was understood; nothing is saved until it is confirmed.
    openReminderDialog(null, parsed);
    if (parsed.scheduledAt) reply("confirmReminder", { summary: elements.reminderReviewSummary.textContent || parsed.title });
    else reply("chooseTime");
  }
}

async function sendMessage(text) {
  const message = text.trim();
  if (!message || requestPending || !profile) return;
  requestPending = true;
  const id = conversationId;
  stopSpeaking();
  // Free the computer for the new answer: speech still being made for the last one is not needed.
  if (serverVoiceUsable()) void api("/api/voice/cancel", { method: "POST", body: { session: speechSession, turn: speechPlaybackId } }).catch(() => {});
  conversation.push({ role: "user", content: message });
  addMessage("user", message);
  updateSafetyBanner(message);
  elements.messageInput.value = "";
  setVaniState("processing");

  // Reminder and SOS commands (English, Telugu, mixed) are handled here; everything else goes to the AI.
  const command = reminderIntents.detectVoiceCommand(message, { locale: I18n.language });
  if (command) {
    try {
      await handleReminderCommand(command);
    } catch (error) {
      showToast(error.message);
    } finally {
      requestPending = false;
      if (!isSpeakingNow() && document.body.dataset.vaniState === "processing") setVaniState(sarvamListening ? "listening" : "idle");
    }
    return;
  }

  const loadingMessage = addMessage("assistant", t("thinking"), { loading: true });
  try {
    const result = await api("/api/chat", {
      method: "POST",
      body: { language: I18n.language, messages: conversation.slice(-12) },
    });
    if (id !== conversationId) return;
    if (typeof result.reply !== "string" || !result.reply.trim()) throw new Error("The AI returned an empty response.");
    loadingMessage.remove();
    if (result.notice) {
      // "AI chat is not set up" / "Search key not set": shown and spoken, but never sent back to the AI.
      conversation.pop();
      addMessage("assistant", result.reply).classList.add("notice-message");
      void speak(result.reply);
      return;
    }
    conversation.push({ role: "assistant", content: result.reply });
    addMessage("assistant", result.reply, {
      sources: Array.isArray(result.sources) ? result.sources : [],
      searchText: Array.isArray(result.searchText) ? result.searchText.filter((item) => typeof item === "string") : [],
    });
    updateSafetyBanner(result.reply);
    void speak(result.reply);
  } catch (error) {
    if (id !== conversationId) return;
    loadingMessage.remove();
    conversation.pop();
    addMessage("assistant", t("chatFailed"));
    showToast(error.message);
    setVaniState(sarvamListening ? "listening" : "idle");
  } finally {
    requestPending = false;
    if (id !== conversationId || document.body.dataset.vaniState === "processing") setVaniState(sarvamListening ? "listening" : "idle");
  }
}

function bytesToBase64(bytes) {
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

function startSpeechSegment() {
  if (!microphoneStream || speechSegmentRecorder || !window.MediaRecorder) return;
  const mimeType = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"]
    .find((candidate) => MediaRecorder.isTypeSupported(candidate));
  try {
    speechSegmentRecorder = mimeType
      ? new MediaRecorder(microphoneStream, { mimeType })
      : new MediaRecorder(microphoneStream);
    speechSegmentChunks = [];
    speechSegmentStartedAt = Date.now();
    speechLastSoundAt = speechSegmentStartedAt;
    speechActiveMs = 100;
    speechSegmentDetected = true;
    const recorder = speechSegmentRecorder;
    recorder.ondataavailable = (event) => {
      if (event.data.size) speechSegmentChunks.push(event.data);
    };
    recorder.onerror = () => {
      if (recorder.state === "recording") recorder.stop();
    };
    recorder.onstop = () => {
      const chunks = speechSegmentChunks;
      const detected = speechSegmentDetected;
      const activeDuration = speechActiveMs;
      speechSegmentChunks = [];
      speechSegmentDetected = false;
      speechActiveMs = 0;
      if (speechSegmentRecorder === recorder) speechSegmentRecorder = null;
      // Credit protection: ignore brief coughs/clicks (< 600ms of sustained speech)
      if (!recognitionEnabled || requestPending || !detected || !chunks.length || activeDuration < 600) {
        if (sarvamListening && !requestPending && !isSpeakingNow()) setVaniState("listening");
        return;
      }
      void transcribeSpeechSegment(new Blob(chunks, { type: recorder.mimeType || "audio/webm" }));
    };
    recorder.start(250);
  } catch (error) {
    speechSegmentRecorder = null;
    speechSegmentChunks = [];
    speechSegmentDetected = false;
    recognitionEnabled = false;
    setVaniState("error");
    showToast(`Microphone issue: ${error.message}`);
  }
}

async function transcribeSpeechSegment(blob) {
  if (blob.size < 1000 || blob.size > 10 * 1024 * 1024) {
    setVaniState(sarvamListening ? "listening" : "idle");
    return;
  }
  try {
    setVaniState("processing");
    const result = await api("/api/voice/transcribe", {
      method: "POST",
      body: {
        audioBase64: bytesToBase64(new Uint8Array(await blob.arrayBuffer())),
        mimeType: blob.type || "audio/webm",
        language: LOCALE,
      },
      signal: AbortSignal.timeout(12_000),
    });
    if (result.transcript && result.transcript.trim()) {
      void sendMessage(result.transcript);
    } else {
      setVaniState(sarvamListening ? "listening" : "idle");
    }
  } catch (error) {
    console.warn("Sarvam speech recognition failed, using the browser:", error.message);
    leaveSarvam();
  }
}

async function startSarvamListening() {
  if (!integrationStatus.speechToText?.configured) {
    recognitionEnabled = false;
    setVaniState("error");
    showToast("Sarvam is not configured. Add SARVAM_API_KEY to .env and restart the server.");
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
    recognitionEnabled = false;
    setVaniState("error");
    showToast("Microphone recording is not available in this browser.");
    return;
  }
  try {
    microphoneStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    if (!recognitionEnabled) {
      microphoneStream.getTracks().forEach((track) => track.stop());
      microphoneStream = null;
      return;
    }
    const AudioContextType = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextType) throw new Error("AudioContext unsupported");
    microphoneAudioContext = new AudioContextType();
    await microphoneAudioContext.resume();
    microphoneAnalyser = microphoneAudioContext.createAnalyser();
    microphoneAnalyser.fftSize = 1024;
    microphoneAudioContext.createMediaStreamSource(microphoneStream).connect(microphoneAnalyser);
    const samples = new Float32Array(microphoneAnalyser.fftSize);
    sarvamListening = true;
    applyEnglishLabels();
    setVaniState("listening");

    audioDetectionTimer = window.setInterval(() => {
      // Echo & credit protection: never capture while VANI is speaking or processing
      if (!sarvamListening || !microphoneAnalyser || document.hidden || isSpeakingNow() || requestPending) {
        if (speechSegmentRecorder?.state === "recording") {
          speechSegmentDetected = false;
          speechSegmentRecorder.stop();
        }
        return;
      }

      microphoneAnalyser.getFloatTimeDomainData(samples);
      let sum = 0;
      for (const sample of samples) sum += sample * sample;
      const volume = Math.sqrt(sum / samples.length);
      const now = Date.now();

      if (volume >= 0.03) {
        speechLastSoundAt = now;
        speechActiveMs += 100;
        if (!speechSegmentRecorder) startSpeechSegment();
      }
      if (speechSegmentRecorder?.state === "recording"
        && (now - speechLastSoundAt >= 1200 || now - speechSegmentStartedAt >= 20_000)) {
        speechSegmentRecorder.stop();
      }
    }, 100);
  } catch (error) {
    stopContinuousListening();
    setVaniState("error");
    vaniErrorKey = error.name === "NotAllowedError" ? "micDenied" : error.name === "NotFoundError" ? "micNotFound" : "micUnsupported";
    updateOrbStatus();
    showToast(t(vaniErrorKey));
  }
}

function toggleListening() {
  // A tap while VANI is speaking means "my turn": she stops and listens.
  if (isSpeakingNow()) {
    stopSpeaking();
    if (!recognitionEnabled || !sarvamListening) startListening();
    return;
  }
  if (recognitionEnabled && sarvamListening) {
    stopContinuousListening();
    applyEnglishLabels();
    setVaniState("idle");
    showToast(t("micStopped"));
    return;
  }
  startListening();
}

function stopContinuousListening() {
  recognitionEnabled = false;
  sarvamListening = false;
  window.clearTimeout(browserRecognitionRestartTimer);
  if (browserRecognition) {
    const recognition = browserRecognition;
    browserRecognition = null;
    recognition.onend = null;
    showLiveWords("");
    try { recognition.abort(); } catch { /* already stopped */ }
  }
  window.clearInterval(audioDetectionTimer);
  audioDetectionTimer = undefined;
  if (speechSegmentRecorder?.state === "recording") {
    speechSegmentDetected = false;
    speechSegmentRecorder.stop();
  }
  speechSegmentRecorder = null;
  speechSegmentChunks = [];
  microphoneStream?.getTracks().forEach((track) => track.stop());
  microphoneStream = null;
  microphoneAnalyser = null;
  if (microphoneAudioContext && microphoneAudioContext.state !== "closed") {
    void microphoneAudioContext.close().catch(() => {});
  }
  microphoneAudioContext = null;
}

function updateRegistrationQuestion() {
  const isName = registrationQuestion === 0;
  document.querySelector("#registrationProgress").textContent = t(isName ? "regProgressName" : "regProgressAge");
  document.querySelector("#registrationPrompt").textContent = t(isName ? "regPromptName" : "regPromptAge");
  const answer = document.querySelector("#registrationAnswer");
  answer.value = isName ? registrationName : registrationAge ?? "";
  answer.type = isName ? "text" : "number";
  answer.min = isName ? "" : "18";
  answer.max = isName ? "" : "120";
  answer.placeholder = t(isName ? "regPlaceholderName" : "regPlaceholderAge");
  answer.required = isName;
  document.querySelector("#skipAge").hidden = isName;
  document.querySelector("#previousQuestion").hidden = isName;
}

function openRegistration() {
  registrationName = "";
  registrationAge = null;
  registrationQuestion = 0;
  registrationCredentials = null;
  setAuthStep("registrationQuestions");
  updateRegistrationQuestion();
}

function showRegistrationReview() {
  document.querySelector("#reviewName").textContent = registrationName;
  document.querySelector("#reviewAge").textContent = registrationAge ?? "—";
  document.querySelector("#reviewLanguage").textContent = t("languageName");
  document.querySelector("#reviewUsername").textContent = registrationCredentials.username;
  setAuthStep("registrationReview");
}

async function loadFamilyContact() {
  if (!profile) return;
  try {
    const result = await api("/api/trusted-contact");
    const contact = result.contact;
    lastTrustedContact = contact || null;
    document.querySelector("#trustedName").value = contact?.name || "";
    document.querySelector("#trustedPhone").value = contact?.contact && !contact.contact.includes("@") ? contact.contact : "";
    document.querySelector("#trustedEmail").value = contact?.contact?.includes("@") ? contact.contact : "";
    document.querySelector("#trustedContactConsent").checked = Boolean(contact?.consent);
    document.querySelector("#trustedConversationConsent").checked = Boolean(contact?.shareConversation);
  } catch (error) {
    showToast(error.message);
  }
}

function formatConversationForSharing() {
  return conversation.slice(-8).map((item) => {
    const speaker = item.role === "user" ? "Me" : "VANI";
    return `${speaker}: ${item.content}`;
  }).join("\n");
}

async function shareSelectedConversation() {
  const result = await api("/api/trusted-contact");
  if (!result.contact?.consent || !result.contact.shareConversation) {
    navigate("family");
    showToast("Save a trusted contact and enable conversation sharing first.");
    return;
  }
  const summary = conversation.length
    ? formatConversationForSharing()
    : "SAHAYA safety alert: I need help with a suspicious message or call.";
  const text = `For ${result.contact.name} (${result.contact.contact}):\n${summary}`;
  try {
    if (navigator.share) {
      await navigator.share({ title: "SAHAYA · VANI update", text });
    } else if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      showToast(`The message for ${result.contact.name} was copied.`);
    } else {
      showToast(`Contact ${result.contact.name} at ${result.contact.contact}.`);
    }
  } catch (error) {
    if (error.name !== "AbortError") showToast(error.message);
  }
}

async function playOpening() {
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  elements.opening.classList.add("is-animating");
  await new Promise((resolve) => window.setTimeout(resolve, reducedMotion ? 150 : 2200));
  elements.opening.classList.add("is-finished");
  await new Promise((resolve) => window.setTimeout(resolve, reducedMotion ? 60 : 350));
  elements.opening.hidden = true;

  // The app shell stays hidden (and nothing is loaded) until the server confirms a valid session.
  try {
    const result = await api("/api/session");
    showApp(result.user);
  } catch {
    applyEnglishLabels();
    showAuth("welcomeStep");
  }
}

function applyPreferencesToPage(preferences) {
  document.body.classList.toggle("high-contrast", Boolean(preferences.highContrast));
  document.documentElement.style.setProperty("--font-scale", String(preferences.fontScale || 1));
  applySimpleMode(Boolean(preferences.simpleMode));
}

// Simple mode: large text, big buttons, only the main controls (talk, reminders, SOS).
function applySimpleMode(on) {
  document.documentElement.classList.toggle("simple-mode", on);
  const toggle = document.querySelector("#simpleModeToggle");
  toggle?.setAttribute("aria-pressed", String(on));
  toggle?.classList.toggle("is-active", on);
}

async function toggleSimpleMode() {
  if (!profile) return;
  const on = !document.documentElement.classList.contains("simple-mode");
  applySimpleMode(on);
  showToast(t(on ? "simpleOn" : "simpleOff"));
  try {
    const result = await api("/api/profile", {
      method: "PATCH",
      body: { name: profile.name, age: profile.age, language: LOCALE, preferences: { simpleMode: on } },
    });
    profile = result.profile;
  } catch (error) {
    showToast(error.message);
  }
}

function bindEvents() {
  document.querySelector("#quickDemoButton").addEventListener("click", async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    elements.authError.hidden = true;
    const signIn = () => api("/api/demo-login", { method: "POST", body: {} });
    try {
      // One quiet retry: the server may just be restarting. Signing in to the demo twice is harmless.
      const result = await signIn().catch(async (error) => {
        if (!error.unreachable) throw error;
        await new Promise((resolve) => window.setTimeout(resolve, 1500));
        return signIn();
      });
      showApp(result.user);
    } catch (error) {
      elements.authError.textContent = error.message;
      elements.authError.hidden = false;
    } finally {
      button.disabled = false;
    }
  });

  elements.welcomeVoiceButton.addEventListener("click", () => {
    if (welcomeMuted()) setWelcomeMuted(false);
    stopWaitingForWelcomeTap();
    void playWelcomeVoice({ userGesture: true });
  });
  elements.welcomeMuteButton.addEventListener("click", () => setWelcomeMuted(!welcomeMuted()));

  document.querySelector("#beginRegistration").addEventListener("click", openRegistration);
  document.querySelector("#beginLogin").addEventListener("click", () => setAuthStep("loginStep"));
  document.querySelector("#loginBack").addEventListener("click", () => setAuthStep("welcomeStep"));

  document.querySelector("#registrationAnswerForm").addEventListener("submit", (event) => {
    event.preventDefault();
    const value = document.querySelector("#registrationAnswer").value.trim();
    if (registrationQuestion === 0) {
      if (!value) {
        showToast("Please enter your name.");
        return;
      }
      registrationName = value.slice(0, 80);
      registrationQuestion = 1;
      updateRegistrationQuestion();
      document.querySelector("#registrationAnswer").focus();
      return;
    }
    const age = Number(value);
    if (value && (!Number.isInteger(age) || age < 18 || age > 120)) {
      showToast("Age must be between 18 and 120.");
      return;
    }
    registrationAge = value ? age : null;
    setAuthStep("registrationCredentials");
    document.querySelector("#newUsername").focus();
  });

  document.querySelector("#previousQuestion").addEventListener("click", () => {
    registrationQuestion = 0;
    updateRegistrationQuestion();
    document.querySelector("#registrationAnswer").focus();
  });

  document.querySelector("#skipAge").addEventListener("click", () => {
    registrationAge = null;
    setAuthStep("registrationCredentials");
    document.querySelector("#newUsername").focus();
  });

  document.querySelector("#backToQuestions").addEventListener("click", () => {
    registrationQuestion = 1;
    setAuthStep("registrationQuestions");
    updateRegistrationQuestion();
  });

  document.querySelector("#credentialsForm").addEventListener("submit", (event) => {
    event.preventDefault();
    const username = document.querySelector("#newUsername").value.trim();
    const password = document.querySelector("#newPassword").value;
    if (password.length < 8) {
      showToast("Passphrase must be at least 8 characters.");
      return;
    }
    registrationCredentials = { username, password };
    showRegistrationReview();
  });

  document.querySelector("#editRegistration").addEventListener("click", () => setAuthStep("registrationCredentials"));
  document.querySelector("#confirmRegistration").addEventListener("click", async () => {
    if (!registrationCredentials) return;
    const button = document.querySelector("#confirmRegistration");
    button.disabled = true;
    try {
      const result = await api("/api/register", {
        method: "POST",
        body: {
          name: registrationName,
          age: registrationAge,
          language: LOCALE,
          username: registrationCredentials.username,
          password: registrationCredentials.password,
        },
      });
      document.querySelector("#newPassword").value = "";
      registrationCredentials = null;
      showApp(result.user);
    } catch (error) {
      elements.authError.textContent = error.message;
      elements.authError.hidden = false;
    } finally {
      button.disabled = false;
    }
  });

  document.querySelector("#loginForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = event.currentTarget.querySelector("button[type='submit']");
    button.disabled = true;
    try {
      const result = await api("/api/login", {
        method: "POST",
        body: {
          username: document.querySelector("#loginUsername").value.trim(),
          password: document.querySelector("#loginPassword").value,
        },
      });
      document.querySelector("#loginPassword").value = "";
      showApp(result.user);
    } catch (error) {
      elements.authError.textContent = error.message;
      elements.authError.hidden = false;
    } finally {
      button.disabled = false;
    }
  });

  document.querySelectorAll("[data-view-link]").forEach((button) => {
    button.addEventListener("click", (event) => {
      event.preventDefault();
      navigate(button.dataset.viewLink);
    });
  });

  document.querySelectorAll("[data-topic-prompt]").forEach((button) => {
    button.addEventListener("click", () => void sendMessage(button.dataset.topicPrompt));
  });

  document.querySelector("#newConversationButton").addEventListener("click", startNewConversation);
  document.querySelector("#alertFamilyNowButton").addEventListener("click", () => void shareSelectedConversation());
  document.querySelector("#dismissSafetyBanner").addEventListener("click", () => { elements.safetyAlertBanner.hidden = true; });
  document.querySelector("#checkScamButton").addEventListener("click", () => {
    const text = document.querySelector("#scamCheckInput").value.trim();
    const result = document.querySelector("#scamCheckResult");
    result.textContent = text && detectScamRisk(text)
      ? "This message has common scam warning signs. Do not share an OTP, UPI PIN, or password; verify with your bank using its official number."
      : "No common scam warning signs detected. Still verify unexpected requests through an official contact.";
  });

  // Language switch (top bar and sign-in card). On the welcome screen the welcome is replayed in the new language.
  document.querySelectorAll("[data-set-language]").forEach((button) => {
    button.addEventListener("click", () => {
      I18n.setLanguage(button.dataset.setLanguage);
      if (welcomeStepVisible() && !welcomeMuted()) void playWelcomeVoice({ userGesture: true });
    });
  });
  document.addEventListener("sahaya:language", () => {
    applyEnglishLabels();
    renderServiceStatus();
    // Restart browser listening so it uses the new language (te-IN / en-IN).
    if (browserRecognition) {
      try { browserRecognition.abort(); } catch { /* restarts on its own */ }
    }
  });

  document.querySelector("#simpleModeToggle").addEventListener("click", () => void toggleSimpleMode());

  // SOS
  document.querySelector("#sosButton").addEventListener("click", () => void triggerSos("button"));
  document.querySelector("#sosShareButton").addEventListener("click", () => void shareSos());
  document.querySelector("#sosCancelButton").addEventListener("click", () => void closeSos());
  document.querySelector("#sosAddContactButton").addEventListener("click", () => {
    // The alert stays recorded as open; only its screen closes.
    currentSos = null;
    document.body.classList.remove("sos-active");
    stopSpeaking();
    elements.sosDialog.close();
    navigate("family");
    document.querySelector("#trustedName").focus();
  });
  elements.sosDialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    void closeSos();
  });

  elements.voiceOrb.addEventListener("click", toggleListening);
  elements.microphoneButton.addEventListener("click", toggleListening);
  elements.chatForm.addEventListener("submit", (event) => {
    event.preventDefault();
    void sendMessage(elements.messageInput.value);
  });

  const reminderInputs = ["#reminderTitleInput", "#medicineNameInput", "#reminderTimeInput", "#reminderFrequencyInput"];
  reminderInputs.forEach((selector) => document.querySelector(selector).addEventListener("input", updateReminderReview));
  document.querySelector("#closeReminderDialog").addEventListener("click", () => elements.reminderDialog.close());
  document.querySelector("#openReminderModal").addEventListener("click", () => openReminderDialog());

  elements.reminderForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const values = reminderValuesFromForm();
    const button = elements.reminderForm.querySelector("button[type='submit']");
    button.disabled = true;
    try {
      const result = reminderEditId
        ? await api(`/api/reminders/${reminderEditId}`, { method: "PUT", body: values })
        : await api("/api/reminders", { method: "POST", body: values });
      // VANI reads the saved reminder back aloud.
      if (reminderEditId) {
        reminders = reminders.map((reminder) => reminder.id === reminderEditId ? result.reminder : reminder);
        reply("reminderUpdated", { title: result.reminder.title, time: formatTime(result.reminder.nextAt) });
      } else {
        reminders.push(result.reminder);
        reply("reminderSaved", { title: result.reminder.title, time: spokenTime(result.reminder.nextAt), repeat: result.reminder.frequency === "once" ? "" : `, ${frequencyLabel(result.reminder.frequency)}` });
      }
      reminderEditId = null;
      elements.reminderDialog.close();
      renderReminders();
      await checkDueReminders();
    } catch (error) {
      showToast(error.message);
    } finally {
      button.disabled = false;
    }
  });

  elements.reminderList.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-reminder-action]");
    if (!button) return;
    const { reminderAction, reminderId } = button.dataset;
    const reminder = reminders.find((item) => item.id === reminderId);
    if (!reminder) return;
    try {
      if (reminderAction === "edit") openReminderDialog(reminder);
      else if (reminderAction === "taken" || reminderAction === "snooze") {
        await resolveReminderAction(reminder, reminderAction === "taken" ? "taken" : "snoozed", { fromVoice: true });
        return;
      } else if (reminderAction === "delete") {
        if (!window.confirm(t("deleteConfirm", { title: reminder.title }))) return;
        await api(`/api/reminders/${reminderId}`, { method: "DELETE" });
        await loadReminders();
        reply("reminderDeleted");
        return;
      } else {
        await api(`/api/reminders/${reminderId}/${reminderAction}`, { method: "POST" });
        showToast(reminderAction === "pause" ? "Reminder paused." : "Reminder resumed.");
      }
      await loadReminders();
    } catch (error) {
      showToast(error.message);
    }
  });

  document.querySelectorAll("[data-notification-settings]").forEach((button) => {
    button.addEventListener("click", async () => {
      if (!("Notification" in window)) {
        showToast("This browser does not support notifications.");
        return;
      }
      const permission = await Notification.requestPermission();
      showToast(permission === "granted" ? "Notifications enabled." : "Notification permission was denied.");
    });
  });
  document.querySelector("#enableNotificationsButton").addEventListener("click", async () => {
    if (!("Notification" in window)) {
      showToast("This browser does not support notifications.");
      return;
    }
    const permission = await Notification.requestPermission();
    showToast(permission === "granted" ? "Notifications enabled." : "Notification permission was denied.");
  });

  document.querySelector("#completeDueReminder").addEventListener("click", () => void finishCurrentReminder("taken"));
  document.querySelector("#snoozeDueReminder").addEventListener("click", () => void finishCurrentReminder("snoozed"));
  document.querySelector("#dueSkip").addEventListener("click", () => void finishCurrentReminder("skipped"));
  elements.dueDialog.addEventListener("cancel", (event) => event.preventDefault());

  elements.familyForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const contact = document.querySelector("#trustedPhone").value.trim() || document.querySelector("#trustedEmail").value.trim();
    if (!document.querySelector("#trustedContactConsent").checked) {
      showToast("Please consent before saving this trusted contact.");
      return;
    }
    if (!contact) {
      showToast("Enter a phone number or email address for your trusted contact.");
      return;
    }
    const phone = document.querySelector("#trustedPhone").value.trim();
    if (phone && !SahayaSosLinks.cleanPhone(phone)) {
      showToast(t("sosBadPhone"));
      document.querySelector("#trustedPhone").focus();
      return;
    }
    try {
      await api("/api/trusted-contact", {
        method: "PUT",
        body: {
          name: document.querySelector("#trustedName").value.trim(),
          contact,
          consent: document.querySelector("#trustedContactConsent").checked,
          shareConversation: document.querySelector("#trustedConversationConsent").checked,
        },
      });
      showToast("Trusted contact saved.");
      await loadFamilyContact();
    } catch (error) {
      showToast(error.message);
    }
  });

  document.querySelector("#sendTestAlertButton").addEventListener("click", () => void shareSelectedConversation());

  elements.profileForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const preferences = {
      fontScale: Number(document.querySelector("#fontScale").value),
      highContrast: document.querySelector("#highContrast").checked,
      speechRate: Number(document.querySelector("#speechRate").value),
      voiceEnabled: document.querySelector("#autoSpeak").checked,
    };
    try {
      const result = await api("/api/profile", {
        method: "PATCH",
        body: {
          name: document.querySelector("#preferredName").value.trim() || document.querySelector("#profileName").value.trim(),
          age: profile.age,
          language: LOCALE,
          preferences,
        },
      });
      profile = result.profile;
      if (profile.preferences?.voiceEnabled === false) setWelcomeMuted(true);
      applyEnglishLabels();
      applyPreferencesToPage(profile.preferences);
      showToast("Your settings were saved.");
    } catch (error) {
      showToast(error.message);
    }
  });

  document.querySelector("#logoutButton").addEventListener("click", async () => {
    try {
      await api("/api/logout", { method: "POST", body: {} });
      stopContinuousListening();
      stopSpeaking();
      showAuth("welcomeStep");
    } catch (error) {
      showToast(error.message);
    }
  });

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      if (sarvamListening) {
        resumeListeningWhenVisible = true;
        stopContinuousListening();
      }
      if (isSpeakingNow()) stopSpeaking();
    } else {
      void checkDueReminders();
      if (resumeListeningWhenVisible) {
        resumeListeningWhenVisible = false;
        startListening();
      }
    }
  });
  window.addEventListener("focus", () => void checkDueReminders());
}

async function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  try {
    serviceWorkerRegistration = await navigator.serviceWorker.register("/sw.js");
    await navigator.serviceWorker.ready;
  } catch (error) {
    console.warn("SW registration failed:", error);
  }
}

async function initialize() {
  applyEnglishLabels();
  bindEvents();
  void registerServiceWorker();
  reminderTimer = window.setInterval(() => void checkDueReminders(), 15_000);
  await playOpening();
}

window.addEventListener("pagehide", () => {
  window.clearInterval(reminderTimer);
  stopContinuousListening();
  stopSpeaking();
});

void initialize();