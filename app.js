"use strict";

const reminderIntents = window.SahayaReminderIntents;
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

// ----- Voice sources, in order: pre-recorded clip → server voice → browser voice (last fallback) -----
const GREETING_PHRASE = "Hello! I’m VANI. Ask me about your phone, WhatsApp, or anything else.";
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

function pickBrowserVoice() {
  const voices = window.speechSynthesis.getVoices();
  return voices.find((voice) => voice.lang === LOCALE)
    || voices.find((voice) => voice.lang?.startsWith("en-"))
    || null;
}

function createBrowserUtterance(text, rate = 0.9) {
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = LOCALE;
  utterance.rate = rate;
  utterance.voice = pickBrowserVoice();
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
  elements.welcomeMuteLabel.textContent = muted ? "Unmute" : "Mute";
  elements.welcomeMuteButton.title = muted ? "Turn the welcome voice back on" : "Mute the welcome voice";
  const needsTap = welcomeVoice.waitingForTap && !muted;
  elements.welcomeVoiceButton.classList.toggle("needs-tap", needsTap);
  elements.welcomeVoiceLabel.textContent = needsTap ? "Tap to hear" : "Play welcome";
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
  if (event.target?.closest?.("#quickDemoButton, #welcomeVoiceControls")) return;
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
  const utterance = createBrowserUtterance(welcomeVoice.text);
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

  // 1. Pre-recorded clip, 2. audio generated by the server voice.
  const source = welcomeVoice.recordedUrl || (welcomeVoice.provider === "server" ? "/api/welcome-voice/audio" : null);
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
  const response = await fetch(path, {
    ...options,
    headers,
    credentials: "same-origin",
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error("No response was received from the SAHAYA server. Please try again.");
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

function applyEnglishLabels() {
  document.documentElement.lang = "en";
  document.title = "SAHAYA — VANI Companion";
  elements.microphoneButton.textContent = sarvamListening ? "Listening (tap to stop)" : "Start talking";
  if (profile) {
    document.querySelector("#welcomeTitle").textContent = `Hello, ${profile.name}!`;
    document.querySelector("#accountStatusText").textContent = `Signed in as ${profile.username}`;
  }
  updateOrbStatus();
  renderReminders();
}

function setVaniState(state) {
  document.body.dataset.vaniState = state;
  updateOrbStatus();
}

function updateOrbStatus() {
  const state = document.body.dataset.vaniState || "idle";
  const label = {
    idle: "Tap to start talking",
    listening: "Listening… speak in English",
    processing: "VANI is thinking…",
    speaking: "VANI is speaking…",
    error: "There is a microphone or voice issue",
  }[state] || "Tap to start talking";
  elements.orbStatus.textContent = label;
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
async function fetchServerSpeech(text, playbackId) {
  const cachedUrl = ttsCache.get(text);
  if (cachedUrl) return cachedUrl;
  const controller = new AbortController();
  speechController = controller;
  setVaniState("processing");
  const response = await fetch("/api/voice/speech", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "audio/mpeg, audio/wav, application/json" },
    credentials: "same-origin",
    body: JSON.stringify({ text, language: LOCALE }),
    signal: controller.signal,
  });
  if (!response.ok) {
    let payload;
    try { payload = await response.json(); } catch { payload = null; }
    throw new Error(payload?.error || "The server voice is unavailable.");
  }
  const audioBlob = await response.blob();
  if (playbackId !== speechPlaybackId) return null;
  const audioUrl = URL.createObjectURL(audioBlob);
  if (text.length <= 220 && ttsCache.size < 30) ttsCache.set(text, audioUrl);
  return audioUrl;
}

// Plays a clip URL (pre-recorded file or server audio). Rejects if it cannot play.
async function playSpeechUrl(audioUrl, playbackId) {
  speechAudioUrl = audioUrl;
  speechAudio = new Audio(audioUrl);
  speechAudio.onplay = () => setVaniState("speaking");
  speechAudio.onended = () => finishSpeechPlayback(playbackId);
  speechAudio.onerror = () => finishSpeechPlayback(playbackId);
  await speechAudio.play();
}

function speakWithBrowserVoice(text, playbackId) {
  window.speechSynthesis.cancel();
  const utterance = createBrowserUtterance(text, Number(profile?.preferences?.speechRate) || 0.9);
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

// Speaks `text`, trying in order: a pre-recorded clip (public/audio/), the server voice, then the
// browser's own voice. `preferredPhrase` names a fixed phrase whose recording may be played instead
// (for example the generic greeting instead of a greeting that includes the person's name).
async function speak(text, { preferredPhrase = "" } = {}) {
  if (profile?.preferences?.voiceEnabled === false) return;
  const cleanText = String(text || "").trim();
  if (!cleanText) return;

  const playbackId = ++speechPlaybackId;
  speechController?.abort();
  speechController = null;
  clearSpeechAudio();
  cancelBrowserSpeech();

  try {
    // 1. Pre-recorded clip
    const recordedUrl = (await prerecordedUrl(preferredPhrase)) || (await prerecordedUrl(cleanText));
    if (playbackId !== speechPlaybackId) return;
    if (recordedUrl) {
      try {
        await playSpeechUrl(recordedUrl, playbackId);
        return;
      } catch (error) {
        if (playbackId !== speechPlaybackId) return;
        clearSpeechAudio();
        console.warn("Pre-recorded clip could not play:", error.message);
      }
    }
    // 2. Server voice (only when one is configured and reachable)
    if (integrationStatus.textToSpeech?.configured && integrationStatus.textToSpeech.ready !== false) {
      try {
        const audioUrl = await fetchServerSpeech(cleanText, playbackId);
        if (playbackId !== speechPlaybackId || !audioUrl) return;
        await playSpeechUrl(audioUrl, playbackId);
        return;
      } catch (error) {
        if (playbackId !== speechPlaybackId || error.name === "AbortError") return;
        clearSpeechAudio();
        console.warn("Server voice failed, falling back to the browser voice:", error.message);
      }
    }
  } finally {
    if (playbackId === speechPlaybackId) speechController = null;
  }

  // 3. Browser voice (last fallback)
  if (playbackId !== speechPlaybackId) return;
  if (integrationStatus.textToSpeech?.browserFallback !== false && "speechSynthesis" in window) {
    speakWithBrowserVoice(cleanText, playbackId);
    return;
  }
  setVaniState(sarvamListening ? "listening" : "idle");
  if (!missingVoiceNoticeShown) {
    missingVoiceNoticeShown = true;
    showToast("VANI’s voice is not available. Set LOCAL_TTS_URL or SARVAM_API_KEY on the server.");
  }
}

function stopSpeaking() {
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

function addMessage(role, text, { loading = false, sources = [] } = {}) {
  const article = document.createElement("article");
  article.className = `message ${role === "user" ? "user-message" : "assistant-message"}${loading ? " loading-message" : ""}`;
  if (loading) article.dataset.loading = "true";
  const paragraph = document.createElement("p");
  paragraph.textContent = text;
  article.append(paragraph);
  if (sources.length) {
    const list = document.createElement("ul");
    list.className = "message-sources";
    sources.forEach((source) => {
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
  elements.conversation.scrollTop = elements.conversation.scrollHeight;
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
  const freqMap = { once: "Once", daily: "Daily", weekly: "Weekly" };
  const title = values.medicine ? `${values.title} · ${values.medicine}` : values.title;
  elements.reminderReviewSummary.hidden = false;
  elements.reminderReviewSummary.textContent = `${title} — ${formatTime(values.scheduledAt)} (${freqMap[values.frequency] || "Once"})`;
}

function openReminderDialog(reminder = null, defaults = {}) {
  reminderEditId = reminder?.id || null;
  elements.reminderForm.reset();
  document.querySelector("#reminderTitleInput").value = reminder?.title || defaults.title || "";
  document.querySelector("#medicineNameInput").value = reminder?.medicine || defaults.medicine || "";
  document.querySelector("#reminderFrequencyInput").value = reminder?.frequency || defaults.frequency || "once";
  const nextAt = reminder?.nextAt || defaults.scheduledAt;
  document.querySelector("#reminderTimeInput").value = nextAt ? new Date(nextAt).toTimeString().slice(0, 5) : "";
  document.querySelector("#reminderDialogTitle").textContent = reminder ? "Edit Reminder" : "Add Reminder";
  document.querySelector("#reminderTimezone").textContent = `Time zone: ${Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Kolkata"}`;
  updateReminderReview();
  elements.reminderDialog.showModal();
  document.querySelector("#reminderTitleInput").focus();
}

function createReminderElement(reminder) {
  const article = document.createElement("article");
  article.className = `reminder-item${reminder.status === "paused" ? " is-paused" : ""}`;
  const details = document.createElement("div");
  details.className = "reminder-details";
  const title = document.createElement("strong");
  title.textContent = reminder.title;
  details.append(title);
  if (reminder.medicine) {
    const medicine = document.createElement("span");
    medicine.textContent = `Medicine: ${reminder.medicine}`;
    details.append(medicine);
  }
  const freqMap = { once: "Once", daily: "Daily", weekly: "Weekly" };
  const schedule = document.createElement("small");
  schedule.textContent = `${reminder.nextAt ? formatTime(reminder.nextAt) : "Completed"} · ${freqMap[reminder.frequency] || "Once"}`;
  details.append(schedule);
  if (reminder.status === "paused") {
    const paused = document.createElement("small");
    paused.className = "reminder-paused-label";
    paused.textContent = "Paused";
    details.append(paused);
  }
  article.append(details);
  const actions = document.createElement("div");
  actions.className = "reminder-actions";
  [
    { action: "edit", label: "Edit" },
    { action: reminder.status === "paused" ? "resume" : "pause", label: reminder.status === "paused" ? "Resume" : "Pause" },
    { action: "delete", label: "Delete" },
  ].forEach(({ action, label }) => {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.reminderAction = action;
    button.dataset.reminderId = reminder.id;
    button.textContent = label;
    actions.append(button);
  });
  article.append(actions);
  return article;
}

function renderReminders() {
  if (!profile) return;
  const open = reminders.filter((reminder) => ["active", "paused"].includes(reminder.status));
  const sorted = open.sort((a, b) => {
    if (a.status !== b.status) return a.status === "active" ? -1 : 1;
    return (a.nextAt ?? Number.MAX_SAFE_INTEGER) - (b.nextAt ?? Number.MAX_SAFE_INTEGER);
  });
  elements.reminderList.replaceChildren();
  if (!sorted.length) {
    const empty = document.createElement("p");
    empty.className = "empty-reminders";
    empty.textContent = "No reminders yet. Use the button above to add one.";
    elements.reminderList.append(empty);
  } else {
    sorted.forEach((reminder) => elements.reminderList.append(createReminderElement(reminder)));
  }

  elements.reminderHistory.replaceChildren();
  if (!reminderHistory.length) {
    const empty = document.createElement("p");
    empty.className = "empty-reminders";
    empty.textContent = "No reminder history yet.";
    elements.reminderHistory.append(empty);
    return;
  }
  reminderHistory.slice(0, 12).forEach((entry) => {
    const item = document.createElement("p");
    item.className = "history-item";
    const action = entry.action === "taken" ? "Completed" : entry.action === "skipped" ? "Skipped" : "Snoozed for 10 minutes";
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

function showNextDueReminder() {
  if (elements.dueDialog.open || !dueQueue.length) return;
  currentDueReminder = dueQueue.shift();
  elements.dueReminderText.textContent = `It’s time for: ${currentDueReminder.title}`;
  elements.dueDialog.showModal();
  void speak(elements.dueReminderText.textContent);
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

async function finishCurrentReminder(action) {
  if (!currentDueReminder) return;
  const reminder = currentDueReminder;
  try {
    await api(`/api/reminders/${reminder.id}/resolve`, { method: "POST", body: { action } });
    currentDueReminder = null;
    elements.dueDialog.close();
    stopSpeaking();
    await loadReminders();
    const message = action === "taken"
      ? "All right, I’ve marked it as completed."
      : action === "skipped"
        ? "All right, I’ve skipped this reminder."
        : "All right, I’ll remind you again in 10 minutes.";
    showToast(message);
    if (action !== "snoozed") appendLocalReply(message);
  } catch (error) {
    showToast(error.message);
  }
  showNextDueReminder();
}

async function loadIntegrationStatus() {
  const status = await api("/api/integrations");
  integrationStatus = { ...integrationStatus, ...status };
  renderServiceStatus();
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
    ["Web search", integrationStatus.search?.configured ? { ok: true, text: "Ready" } : { ok: false, text: "Search key not set." }],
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
  conversation.splice(0, conversation.length);
  elements.conversation.replaceChildren();
  elements.reminderList.replaceChildren();
  elements.reminderHistory.replaceChildren();
  elements.safetyAlertBanner.hidden = true;
  elements.familyForm.reset();
  elements.profileForm.reset();
  if (elements.dueDialog.open) elements.dueDialog.close();
  if (elements.reminderDialog.open) elements.reminderDialog.close();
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
    const greeting = `Hello, ${user.name}! I’m VANI. Ask me about your phone, WhatsApp, or anything else.`;
    addMessage("assistant", greeting);
    void loadIntegrationStatus().then(() => speak(greeting, { preferredPhrase: GREETING_PHRASE })).catch((error) => showToast(error.message));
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
  if (nextView === "family") void loadFamilyContact();
}

async function sendMessage(text) {
  const message = text.trim();
  if (!message || requestPending || !profile) return;
  requestPending = true;
  stopSpeaking();
  conversation.push({ role: "user", content: message });
  addMessage("user", message);
  updateSafetyBanner(message);
  elements.messageInput.value = "";
  setVaniState("processing");

  if (reminderIntents.hasReminderQuery(message)) {
    try {
      await loadReminders();
      navigate("reminders");
      const upcoming = reminders.filter((item) => item.status === "active" && item.nextAt !== null);
      const reply = upcoming.length
        ? `Here are your reminders:\n${upcoming.slice(0, 5).map((item) => `${item.title}: ${formatTime(item.nextAt)}`).join("\n")}`
        : "You don’t have any upcoming reminders.";
      appendLocalReply(reply);
    } catch (error) {
      showToast(error.message);
    } finally {
      requestPending = false;
    }
    return;
  }

  if (reminderIntents.isReminderCancellation(message)) {
    try {
      await loadReminders();
      const active = reminders.filter((item) => ["active", "paused"].includes(item.status));
      if (!active.length) appendLocalReply("There are no reminders to cancel.");
      else if (active.length === 1 && window.confirm(`Delete this reminder: ${active[0].title}?`)) {
        await api(`/api/reminders/${active[0].id}`, { method: "DELETE" });
        await loadReminders();
        appendLocalReply("The reminder was deleted.");
      } else {
        navigate("reminders");
        appendLocalReply("You have several reminders. Choose the one you want to cancel from the list.");
      }
    } catch (error) {
      showToast(error.message);
    } finally {
      requestPending = false;
    }
    return;
  }

  if (reminderIntents.hasReminderIntent(message)) {
    const parsed = reminderIntents.parseReminderCommand(message);
    if (parsed.invalidTime) {
      appendLocalReply("I couldn’t understand the time. Please choose the correct time below.");
      navigate("reminders");
      openReminderDialog(null, { title: "My reminder", medicine: parsed.medicine || "", frequency: parsed.frequency || "once" });
    } else {
      openReminderDialog(null, parsed);
      const summary = elements.reminderReviewSummary.textContent || parsed.title;
      appendLocalReply(parsed.scheduledAt
        ? `${summary} — does this look right? Confirm below.`
        : "Choose when you’d like to be reminded.");
    }
    requestPending = false;
    return;
  }

  const loadingMessage = addMessage("assistant", "One moment while I prepare an answer…", { loading: true });
  try {
    const result = await api("/api/chat", {
      method: "POST",
      body: { language: LOCALE, messages: conversation.slice(-12) },
    });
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
    addMessage("assistant", result.reply, { sources: Array.isArray(result.sources) ? result.sources : [] });
    updateSafetyBanner(result.reply);
    void speak(result.reply);
  } catch (error) {
    loadingMessage.remove();
    conversation.pop();
    const reply = "Sorry, I couldn’t get an answer just now. Please try again.";
    addMessage("assistant", reply);
    showToast(error.message);
    setVaniState(sarvamListening ? "listening" : "idle");
  } finally {
    requestPending = false;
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
    });
    if (result.transcript && result.transcript.trim()) {
      void sendMessage(result.transcript);
    } else {
      setVaniState(sarvamListening ? "listening" : "idle");
    }
  } catch (error) {
    setVaniState(sarvamListening ? "listening" : "error");
    showToast(error.message);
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
    showToast(error.name === "NotAllowedError" ? "Microphone permission was denied." : `Microphone issue: ${error.message}`);
  }
}

function toggleListening() {
  if (isSpeakingNow()) {
    stopSpeaking();
    return;
  }
  if (recognitionEnabled && sarvamListening) {
    stopContinuousListening();
    applyEnglishLabels();
    setVaniState("idle");
    showToast("Microphone stopped.");
    return;
  }
  recognitionEnabled = true;
  void startSarvamListening();
}

function stopContinuousListening() {
  recognitionEnabled = false;
  sarvamListening = false;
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
  document.querySelector("#registrationProgress").textContent = isName ? "1 / 2 · Your name" : "2 / 2 · Your age";
  document.querySelector("#registrationPrompt").textContent = isName ? "What should we call you?" : "How old are you? (Optional)";
  const answer = document.querySelector("#registrationAnswer");
  answer.value = isName ? registrationName : registrationAge ?? "";
  answer.type = isName ? "text" : "number";
  answer.min = isName ? "" : "18";
  answer.max = isName ? "" : "120";
  answer.placeholder = isName ? "Enter your name" : "e.g. 65";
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
  document.querySelector("#reviewLanguage").textContent = "English";
  document.querySelector("#reviewUsername").textContent = registrationCredentials.username;
  setAuthStep("registrationReview");
}

async function loadFamilyContact() {
  if (!profile) return;
  try {
    const result = await api("/api/trusted-contact");
    const contact = result.contact;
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
}

function bindEvents() {
  document.querySelector("#quickDemoButton").addEventListener("click", async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      const result = await api("/api/demo-login", { method: "POST", body: {} });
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

  document.querySelector("#alertFamilyNowButton").addEventListener("click", () => void shareSelectedConversation());
  document.querySelector("#dismissSafetyBanner").addEventListener("click", () => { elements.safetyAlertBanner.hidden = true; });
  document.querySelector("#checkScamButton").addEventListener("click", () => {
    const text = document.querySelector("#scamCheckInput").value.trim();
    const result = document.querySelector("#scamCheckResult");
    result.textContent = text && detectScamRisk(text)
      ? "This message has common scam warning signs. Do not share an OTP, UPI PIN, or password; verify with your bank using its official number."
      : "No common scam warning signs detected. Still verify unexpected requests through an official contact.";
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
      if (reminderEditId) {
        reminders = reminders.map((reminder) => reminder.id === reminderEditId ? result.reminder : reminder);
        showToast("Reminder updated.");
      } else {
        reminders.push(result.reminder);
        showToast("Reminder saved.");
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
      else if (reminderAction === "delete") {
        if (!window.confirm(`Delete this reminder: ${reminder.title}?`)) return;
        await api(`/api/reminders/${reminderId}`, { method: "DELETE" });
        showToast("Reminder deleted.");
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
        recognitionEnabled = true;
        void startSarvamListening();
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