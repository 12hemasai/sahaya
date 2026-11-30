"use strict";

// English / తెలుగు interface text.
// - Static page text: English lives in index.html; STATIC_TE gives the Telugu for each element.
//   Switching back restores the English that was in the page.
// - Text that app.js creates (replies, labels, prompts): STRINGS[key] = { en, te }.
// The chosen language is remembered on this device.
(function () {
  const STORAGE_KEY = "sahaya.language";

  // [CSS selector, Telugu text, attribute?]. Attribute "html" sets trusted markup written here.
  const STATIC_TE = [
    // Top bar
    [".brand-copy small", "ఇంట్లో మీ తోడు"],
    [".nav-link[data-view-link='home']", "హోమ్"],
    [".nav-link[data-view-link='reminders']", "రిమైండర్లు"],
    [".nav-link[data-view-link='family']", "కుటుంబ భద్రత"],
    [".nav-link[data-view-link='profile']", "ప్రొఫైల్"],
    [".back-button", "వెనక్కి", "aria-label"],
    // Home
    ["#homeView .eyebrow", '<span class="eyebrow-dot"></span>మీ వాయిస్ తోడు · వాణి', "html"],
    ["#welcomeSubtitle", "ఫోన్ వాడటం, వాట్సాప్, వీడియో కాల్స్, UPI చెల్లింపులు లేదా అనుమానాస్పద సందేశాల గురించి నన్ను అడగండి."],
    ["#voiceOrb", "వాణితో మాట్లాడండి", "aria-label"],
    ["#chatTitle", "సంభాషణ"],
    ["#newConversationButton", "కొత్త సంభాషణ"],
    ["#microphoneHelp", "అడిగినప్పుడు మైక్రోఫోన్‌ను అనుమతించండి."],
    [".topic-card[data-topic-prompt*='WhatsApp'] .topic-label", "వాట్సాప్ ఫోటోలు"],
    [".topic-card[data-topic-prompt*='video'] .topic-label", "వీడియో కాల్స్"],
    [".topic-card[data-topic-prompt*='UPI'] .topic-label", "UPI భద్రత"],
    [".topic-card[data-topic-prompt*='scams'] .topic-label", "మోసాల జాగ్రత్త"],
    ["#safetyAlertTitle", "భద్రతా సూచన"],
    ["#alertFamilyNowButton", "కుటుంబానికి తెలియజేయండి"],
    ["#dismissSafetyBanner", "సరే"],
    ["#manualEntry summary", "టైప్ చేసి అడగాలనుకుంటున్నారా?"],
    ["#textInput", "మీ ప్రశ్నను ఇక్కడ టైప్ చేయండి...", "placeholder"],
    ["#sendButton", "పంపండి"],
    // Reminders
    ["#remindersView .eyebrow", "మందులు & రోజువారీ షెడ్యూల్"],
    ["#remindersTitle", "రిమైండర్లు"],
    ["#remindersView .screen-description", "మందులు, అపాయింట్‌మెంట్లు, ముఖ్యమైన పనుల గురించి వాణి గుర్తు చేస్తుంది."],
    ["#openReminderModal", "+ రిమైండర్ జోడించండి"],
    ["#enableNotificationsButton", "నోటిఫికేషన్లు ఆన్ చేయండి"],
    ["#remindersView .history-section h2", "గత రిమైండర్లు"],
    // Family
    ["#familyView .eyebrow", "కుటుంబ భద్రత & సహాయం"],
    ["#familyTitle", "కుటుంబ భద్రత"],
    ["#familyView .screen-description", "అనుమానాస్పద కాల్స్, OTP మోసాలు లేదా అత్యవసర సమయాల్లో సహాయం కోసం నమ్మకమైన వ్యక్తిని భద్రపరచండి."],
    ["#familyView .scan-panel > strong", "అనుమానాస్పద సందేశం లేదా లింక్‌ను తనిఖీ చేయండి"],
    ["#familyView .scan-panel .quiet-note", "సందేశం లేదా లింక్‌ను అతికించండి. సాధారణ మోస సంకేతాల కోసం వాణి తనిఖీ చేస్తుంది."],
    ["#scamCheckInput", "సందేశం లేదా లింక్‌ను ఇక్కడ అతికించండి...", "placeholder"],
    ["#checkScamButton", "తనిఖీ చేయండి"],
    ["label[for='trustedName']", "నమ్మకమైన వ్యక్తి పేరు"],
    ["label[for='trustedPhone']", "ఫోన్ నంబర్"],
    ["label[for='trustedEmail']", "ఈమెయిల్ (ఐచ్చికం)"],
    ["#trustedContactConsent + span", "ఈ నమ్మకమైన వ్యక్తి వివరాలు భద్రపరచడానికి నేను అంగీకరిస్తున్నాను."],
    ["#trustedConversationConsent + span", "నేను ఎంచుకున్నప్పుడు సంభాషణ భాగాన్ని ఈ వ్యక్తితో పంచుకోవడానికి అనుమతిస్తున్నాను."],
    ["#familyForm .primary-button", "కుటుంబ వివరాలు భద్రపరచండి"],
    ["#sendTestAlertButton", "పరీక్ష సందేశం పంపండి"],
    // Profile
    ["#profileView .eyebrow", "వ్యక్తిగత సెట్టింగులు"],
    ["#profileTitle", "ప్రొఫైల్ & వాయిస్ సెట్టింగులు"],
    ["#profileView > .screen-description", "అక్షరాల పరిమాణం, మాట్లాడే వేగం, గట్టిగా చదవడం మీకు నచ్చినట్లు మార్చుకోండి."],
    ["label[for='profileName']", "మీ పేరు"],
    ["label[for='preferredName']", "వాణి మిమ్మల్ని ఏమని పిలవాలి?"],
    ["label[for='fontScale'] .label-text", "అక్షరాల పరిమాణం:"],
    ["label[for='speechRate'] .label-text", "మాట్లాడే వేగం:"],
    ["#autoSpeak + span", "వాణి సమాధానాలను గట్టిగా చదవాలి"],
    ["#highContrast + span", "అధిక కాంట్రాస్ట్ మోడ్"],
    ["#profileForm .primary-button", "సెట్టింగులు భద్రపరచండి"],
    ["#serviceStatusTitle", "సేవలు"],
    [".service-status > .quiet-note", "SAHAYA సర్వర్‌లో నడిచే ఐచ్చిక భాగాలు. రిమైండర్లు, లాగిన్, SOS ఇవి లేకుండానే పనిచేస్తాయి."],
    ["#logoutButton", "లాగ్ అవుట్"],
    [".footer span:first-child", "SAHAYA · వాణి తోడు"],
    [".footer span:last-child", "మీ డిజిటల్ భద్రత & రోజువారీ తోడు"],
    // Welcome / sign-in
    [".welcome-eyebrow", "సహాయ · మీ వాయిస్ తోడు"],
    ["#welcomeTitleAuth", 'నమస్తే! నేను <span class="welcome-name">వాణి</span>', "html"],
    ["#authGreeting", "మీ ఫోన్, వాట్సాప్, UPI చెల్లింపులు లేదా మరేదైనా వాణిని అడగండి. నేను సహాయం చేస్తాను."],
    [".welcome-topics li:nth-child(1) .topic-text", "ఫోన్ సహాయం"],
    [".welcome-topics li:nth-child(2) .topic-text", "వాట్సాప్"],
    [".welcome-topics li:nth-child(3) .topic-text", "సురక్షిత UPI"],
    [".welcome-topics li:nth-child(4) .topic-text", "రిమైండర్లు"],
    ["#quickDemoButton .demo-text", "డెమో చూడండి"],
    ["#quickDemoButton .demo-note", "నమోదు అవసరం లేదు"],
    ["#beginRegistration", "ఖాతా తెరవండి"],
    ["#beginLogin", "లాగిన్"],
    [".welcome-trust .trust-text", "మీ గోప్యతకు రక్షణ · సంభాషణలు భద్రపరచబడవు"],
    ["#registrationAnswerForm .primary-button", "కొనసాగించండి"],
    ["#previousQuestion", "వెనక్కి"],
    ["#skipAge", "దాటవేయండి"],
    ["#registrationCredentials .step-indicator", "ఖాతా వివరాలు"],
    ["#registrationCredentials h1", "మీ ఖాతాను సృష్టించండి"],
    ["label[for='newUsername']", "యూజర్‌నేమ్ (కనీసం 4 అక్షరాలు)"],
    ["label[for='newPassword']", "పాస్‌ఫ్రేజ్ (కనీసం 8 అక్షరాలు)"],
    ["#credentialsForm .primary-button", "చూసి నిర్ధారించండి"],
    ["#backToQuestions", "వెనక్కి"],
    ["#registrationReview .step-indicator", "సరిచూడండి"],
    ["#registrationReview h1", "మీ వివరాలు సరిచూడండి"],
    ["#reviewName", "పేరు", "dt"],
    ["#reviewAge", "వయస్సు", "dt"],
    ["#reviewLanguage", "భాష", "dt"],
    ["#reviewUsername", "యూజర్‌నేమ్", "dt"],
    ["#confirmRegistration", "ఖాతా సృష్టించండి"],
    ["#editRegistration", "మార్చండి"],
    ["#loginStep h1", "మళ్లీ స్వాగతం"],
    ["#loginStep > p", "మీ యూజర్‌నేమ్, పాస్‌ఫ్రేజ్ నమోదు చేయండి."],
    ["label[for='loginUsername']", "యూజర్‌నేమ్"],
    ["label[for='loginPassword']", "పాస్‌ఫ్రేజ్"],
    ["#loginForm .primary-button", "లాగిన్"],
    ["#loginBack", "వెనక్కి"],
    // Reminder dialog
    ["label[for='reminderTitleInput']", "దేని గురించి గుర్తు చేయాలి?"],
    ["#reminderTitleInput", "ఉదా: ఉదయం మందు వేసుకోవాలి", "placeholder"],
    ["label[for='medicineNameInput']", "మందు (ఐచ్చికం)"],
    ["label[for='reminderTimeInput']", "సమయం"],
    ["label[for='reminderFrequencyInput']", "పునరావృతం"],
    ["#reminderFrequencyInput option[value='daily']", "ప్రతి రోజు"],
    ["#reminderFrequencyInput option[value='once']", "ఒక్కసారి"],
    ["#reminderFrequencyInput option[value='weekly']", "ప్రతి వారం"],
    ["#reminderForm .primary-button", "రిమైండర్ భద్రపరచండి"],
    ["#closeReminderDialog", "రద్దు చేయండి"],
    // Due reminder dialog
    ["#dueTitle", "రిమైండర్ సమయం అయింది"],
    ["#completeDueReminder", "తీసుకున్నాను"],
    ["#snoozeDueReminder", "10 నిమిషాల తర్వాత గుర్తు చేయండి"],
    ["#dueSkip", "వదిలేయండి"],
    // SOS
    ["#sosButton .sos-label", "సహాయం"],
    ["#sosButton", "అత్యవసర సహాయం: కుటుంబానికి హెచ్చరిక చూపించండి", "aria-label"],
    ["#sosTitle", "కుటుంబ హెచ్చరిక"],
    ["#sosEmergencyNote", "ప్రాణాపాయం ఉంటే వెంటనే 112కి కాల్ చేయండి."],
    ["#sosCancelButton", "నేను బాగానే ఉన్నాను"],
    ["#sosHistoryTitle", "ఇటీవలి SOS హెచ్చరికలు"],
    ["#sosHistoryNote", "కుటుంబ హెచ్చరిక చూపించడానికి “సహాయం”, “SOS” అని చెప్పండి, లేదా ఎరుపు SOS బటన్ నొక్కండి."],
    // Language & Simple mode
    ["#simpleModeToggle .simple-text", "సులభ మోడ్"],
  ];

  // Text created by app.js. {name} placeholders are filled from params.
  const STRINGS = {
    micStart: { en: "Talk to Vani", te: "వాణితో మాట్లాడండి" },
    nextReminder: { en: "Next reminder", te: "తదుపరి రిమైండర్" },
    nextReminderNone: { en: "No reminders yet", te: "ఇంకా రిమైండర్లు లేవు" },
    nextReminderAdd: { en: "Tap here to add one", te: "జోడించడానికి ఇక్కడ నొక్కండి" },
    todayAt: { en: "Today at {time}", te: "ఈరోజు {time}కి" },
    micStop: { en: "Listening (tap to stop)", te: "వింటున్నాను (ఆపడానికి నొక్కండి)" },
    orbIdle: { en: "Tap to start talking", te: "మాట్లాడటానికి నొక్కండి" },
    orbListening: { en: "Listening…", te: "వింటున్నాను…" },
    orbProcessing: { en: "Thinking…", te: "ఆలోచిస్తున్నాను…" },
    orbSpeaking: { en: "VANI is speaking…", te: "వాణి మాట్లాడుతోంది…" },
    orbVoiceLoading: { en: "VANI is getting ready to speak…", te: "వాణి మాట్లాడటానికి సిద్ధమవుతోంది…" },
    voicePreparing: { en: "🔊 VANI is getting ready to speak…", te: "🔊 వాణి మాట్లాడటానికి సిద్ధమవుతోంది…" },
    thinking: { en: "Thinking…", te: "ఆలోచిస్తున్నాను…" },
    voiceUnavailable: { en: "VANI’s voice is not set up on this server, so answers are shown as text.", te: "ఈ సర్వర్‌లో వాణి గొంతు ఇంకా సిద్ధం కాలేదు, అందుకే సమాధానాలు అక్షరాలుగా చూపిస్తున్నాను." },
    serverUnreachable: { en: "SAHAYA can’t be reached right now. Please check your internet, wait a moment and try again.", te: "సహాయ సర్వర్‌ను చేరుకోలేకపోతున్నాం. దయచేసి ఇంటర్నెట్ చూసుకుని, కాసేపాగి మళ్లీ ప్రయత్నించండి." },
    chatFailed: { en: "Sorry, I couldn’t get an answer just now. Please try again.", te: "క్షమించండి, ఇప్పుడు సమాధానం రాలేదు. దయచేసి మళ్లీ ప్రయత్నించండి." },
    orbError: { en: "There is a microphone or voice issue", te: "మైక్రోఫోన్ లేదా వాయిస్‌లో సమస్య ఉంది" },
    helloName: { en: "Hello, {name}!", te: "నమస్తే, {name} గారు!" },
    signedInAs: { en: "Signed in as {username}", te: "{username}గా లాగిన్ అయ్యారు" },
    greeting: { en: "Hello, {name}! I’m VANI. Ask me about your phone, WhatsApp, or anything else.", te: "నమస్తే {name} గారు! నేను వాణి. ఫోన్, వాట్సాప్ లేదా మరేదైనా అడగండి." },
    welcomeSpoken: { en: "Welcome to Vani", te: "వాణికి స్వాగతం" },
    welcomePlay: { en: "Play welcome", te: "స్వాగతం వినండి" },
    welcomeTap: { en: "Tap to hear", te: "వినడానికి నొక్కండి" },
    welcomeMute: { en: "Mute", te: "మ్యూట్" },
    welcomeUnmute: { en: "Unmute", te: "అన్‌మ్యూట్" },
    regProgressName: { en: "1 / 2 · Your name", te: "1 / 2 · మీ పేరు" },
    regProgressAge: { en: "2 / 2 · Your age", te: "2 / 2 · మీ వయస్సు" },
    regPromptName: { en: "What should we call you?", te: "మిమ్మల్ని ఏమని పిలవాలి?" },
    regPromptAge: { en: "How old are you? (Optional)", te: "మీ వయస్సు ఎంత? (ఐచ్చికం)" },
    regPlaceholderName: { en: "Enter your name", te: "మీ పేరు రాయండి" },
    regPlaceholderAge: { en: "e.g. 65", te: "ఉదా: 65" },
    // Reminders list and dialogs
    remEdit: { en: "Edit", te: "మార్చండి" },
    remPause: { en: "Pause", te: "ఆపండి" },
    remResume: { en: "Resume", te: "మళ్లీ ప్రారంభించండి" },
    remDelete: { en: "Delete", te: "తొలగించండి" },
    remTaken: { en: "Taken", te: "తీసుకున్నాను" },
    remSnooze: { en: "Snooze 10 min", te: "10 నిమిషాలు ఆగండి" },
    remPaused: { en: "Paused", te: "ఆపివేయబడింది" },
    remCompleted: { en: "Completed", te: "పూర్తయింది" },
    remMedicine: { en: "Medicine: {name}", te: "మందు: {name}" },
    freqOnce: { en: "Once", te: "ఒక్కసారి" },
    freqDaily: { en: "Daily", te: "ప్రతి రోజు" },
    freqWeekly: { en: "Weekly", te: "ప్రతి వారం" },
    remEmpty: { en: "No reminders yet. Use the button above to add one.", te: "ఇంకా రిమైండర్లు లేవు. పై బటన్‌తో ఒకటి జోడించండి." },
    remHistoryEmpty: { en: "No reminder history yet.", te: "గత రిమైండర్లు ఇంకా లేవు." },
    histTaken: { en: "Completed", te: "తీసుకున్నారు" },
    histSkipped: { en: "Skipped", te: "వదిలేశారు" },
    histSnoozed: { en: "Snoozed", te: "వాయిదా వేశారు" },
    dialogAdd: { en: "Add Reminder", te: "రిమైండర్ జోడించండి" },
    dialogEdit: { en: "Edit Reminder", te: "రిమైండర్ మార్చండి" },
    timeZone: { en: "Time zone: {zone}", te: "టైమ్ జోన్: {zone}" },
    dueMessage: { en: "It’s time for: {title}", te: "సమయం అయింది: {title}" },
    // VANI's replies to reminder commands
    listToday: { en: "Today you have: {items}.", te: "ఈరోజు మీ రిమైండర్లు: {items}." },
    listNextOnly: { en: "Nothing more today. Next: {item}.", te: "ఈరోజు ఇంకేమీ లేవు. తదుపరి: {item}." },
    listNone: { en: "You don’t have any upcoming reminders.", te: "మీకు రాబోయే రిమైండర్లు లేవు." },
    confirmReminder: { en: "{summary} — does this look right? Confirm below.", te: "{summary} — ఇది సరైనదేనా? కింద నిర్ధారించండి." },
    chooseTime: { en: "Choose when you’d like to be reminded.", te: "ఏ సమయానికి గుర్తు చేయాలో కింద ఎంచుకోండి." },
    timeNotUnderstood: { en: "I couldn’t understand the time. Please choose the correct time below.", te: "సమయం అర్థం కాలేదు. దయచేసి కింద సరైన సమయాన్ని ఎంచుకోండి." },
    markedTaken: { en: "All right, I’ve marked {title} as taken.", te: "సరే, {title} తీసుకున్నట్లు గుర్తించాను." },
    markedTakenDue: { en: "All right, I’ve marked it as completed.", te: "సరే, తీసుకున్నట్లు గుర్తించాను." },
    markedSkippedDue: { en: "All right, I’ve skipped this reminder.", te: "సరే, ఈ రిమైండర్‌ను వదిలేశాను." },
    snoozed: { en: "All right, I’ll remind you about {title} again in {minutes} minutes.", te: "సరే, {minutes} నిమిషాల తర్వాత {title} గురించి మళ్లీ గుర్తు చేస్తాను." },
    nothingToSnooze: { en: "There’s no reminder ringing right now to snooze.", te: "ఇప్పుడు మోగుతున్న రిమైండర్ ఏదీ లేదు." },
    nothingToMark: { en: "I couldn’t find a reminder for that. Please choose it from the list.", te: "దానికి రిమైండర్ దొరకలేదు. దయచేసి జాబితాలో ఎంచుకోండి." },
    whichReminder: { en: "You have several reminders. Choose the one you mean from the list.", te: "చాలా రిమైండర్లు ఉన్నాయి. మీరు అనుకున్న దాన్ని జాబితాలో ఎంచుకోండి." },
    noRemindersToCancel: { en: "There are no reminders to cancel.", te: "తొలగించడానికి రిమైండర్లు లేవు." },
    deleteConfirm: { en: "Delete this reminder: {title}?", te: "ఈ రిమైండర్ తొలగించాలా: {title}?" },
    reminderDeleted: { en: "The reminder was deleted.", te: "రిమైండర్ తొలగించబడింది." },
    reminderSaved: { en: "Reminder set: {title}, {time}{repeat}.", te: "రిమైండర్ పెట్టాను: {title}, {time}{repeat}." },
    dayToday: { en: "today", te: "ఈరోజు" },
    dayTomorrow: { en: "tomorrow", te: "రేపు" },
    chatYou: { en: "You", te: "మీరు" },
    chatVani: { en: "VANI", te: "వాణి" },
    searchedFor: { en: "Searched: {text}", te: "వెతికినది: {text}" },
    aiGettingReady: { en: "🧠 The AI is downloading and getting ready{percent}. Reminders and SOS already work.", te: "🧠 AI డౌన్‌లోడ్ అవుతూ సిద్ధమవుతోంది{percent}. రిమైండర్లు, SOS ఇప్పుడే పనిచేస్తాయి." },
    aiReadyNow: { en: "The AI is ready. You can ask anything.", te: "AI సిద్ధంగా ఉంది. ఏదైనా అడగవచ్చు." },
    chatReplay: { en: "Listen again", te: "మళ్లీ వినండి" },
    reminderUpdated: { en: "Done. {title} is now at {time}.", te: "సరే. {title} ఇప్పుడు {time}కి." },
    editNeedTime: { en: "What time should I move it to? Choose it below.", te: "ఏ సమయానికి మార్చాలి? కింద ఎంచుకోండి." },
    // Voice input
    micNeedsHttps: { en: "The microphone only works on https:// or http://localhost. You can still type or tap.", te: "మైక్రోఫోన్ https:// లేదా http://localhost లోనే పనిచేస్తుంది. మీరు టైప్ చేయవచ్చు లేదా నొక్కవచ్చు." },
    micUnsupported: { en: "Voice input isn’t available in this browser. Please use Chrome or Edge, or type instead.", te: "ఈ బ్రౌజర్‌లో వాయిస్ ఇన్‌పుట్ లేదు. Chrome లేదా Edge వాడండి, లేదా టైప్ చేయండి." },
    micDenied: { en: "The microphone is blocked. Allow it in the browser’s address bar, then tap again. You can also type below.", te: "మైక్రోఫోన్‌కు అనుమతి లేదు. బ్రౌజర్ అడ్రస్ బార్‌లో అనుమతించి, మళ్లీ నొక్కండి. కింద టైప్ కూడా చేయవచ్చు." },
    micNotFound: { en: "No microphone was found. Please connect one, or type below.", te: "మైక్రోఫోన్ కనిపించలేదు. ఒకటి కనెక్ట్ చేయండి, లేదా కింద టైప్ చేయండి." },
    micNothingHeard: { en: "I didn’t hear anything. Please tap and speak a little louder, or type below.", te: "నాకు ఏమీ వినిపించలేదు. మళ్లీ నొక్కి కొంచెం గట్టిగా మాట్లాడండి, లేదా కింద టైప్ చేయండి." },
    micAllow: { en: "Please tap “Allow” to let VANI hear you.", te: "వాణి వినడానికి దయచేసి “Allow” నొక్కండి." },
    micNetwork: { en: "Speech recognition needs an internet connection in this browser. You can type instead.", te: "ఈ బ్రౌజర్‌లో మాటలు గుర్తించడానికి ఇంటర్నెట్ కావాలి. మీరు టైప్ చేయవచ్చు." },
    micStopped: { en: "Microphone stopped.", te: "మైక్రోఫోన్ ఆపబడింది." },
    // SOS
    sosAlertTitle: { en: "Family alert", te: "కుటుంబ హెచ్చరిక" },
    sosWithContact: { en: "{user} needs help. Contact {contact} now.", te: "{user} గారికి సహాయం కావాలి. ఇప్పుడే {contact}ని సంప్రదించండి." },
    sosNoContact: { en: "{user} needs help. No trusted contact is saved yet: add one in Family Safety.", te: "{user} గారికి సహాయం కావాలి. ఇంకా నమ్మకమైన వ్యక్తి వివరాలు లేవు: కుటుంబ భద్రతలో జోడించండి." },
    sosSpoken: { en: "Help is on the way. Showing your family alert now. If you are in danger, call 112.", te: "సహాయం కోసం కుటుంబ హెచ్చరిక చూపిస్తున్నాను. ప్రమాదంలో ఉంటే 112కి కాల్ చేయండి." },
    sosLocationLooking: { en: "📍 Finding your location…", te: "📍 మీ లొకేషన్ చూస్తున్నాను…" },
    sosLocationAdded: { en: "📍 Your location is in the message.", te: "📍 మీ లొకేషన్ మెసేజ్‌లో చేర్చాను." },
    sosLocationWithout: { en: "The message is ready without your location.", te: "లొకేషన్ లేకుండా మెసేజ్ సిద్ధంగా ఉంది." },
    sosBadPhone: { en: "Please check the phone number. Example: 98765 43210.", te: "ఫోన్ నంబర్ సరిచూడండి. ఉదాహరణ: 98765 43210." },
    sosCopied: { en: "SOS message copied. Paste it in WhatsApp or SMS.", te: "SOS సందేశం కాపీ అయింది. వాట్సాప్ లేదా SMSలో పేస్ట్ చేయండి." },
    sosClosed: { en: "Glad you are okay. The family alert was closed.", te: "మీరు బాగున్నందుకు సంతోషం. కుటుంబ హెచ్చరిక మూసివేయబడింది." },
    sosRecorded: { en: "Alert recorded at {time}", te: "{time}కి హెచ్చరిక నమోదైంది" },
    sosHistoryEmpty: { en: "No SOS alerts yet.", te: "ఇంకా SOS హెచ్చరికలు లేవు." },
    sosHistoryItem: { en: "{time} · {source} · {status}", te: "{time} · {source} · {status}" },
    sosSourceVoice: { en: "by voice", te: "మాటతో" },
    sosSourceButton: { en: "SOS button", te: "SOS బటన్" },
    sosStatusOpen: { en: "open", te: "తెరిచి ఉంది" },
    sosStatusClosed: { en: "closed", te: "మూసివేయబడింది" },
    languageName: { en: "English", te: "తెలుగు" },
    simpleOn: { en: "Simple mode is on: large text and only the main buttons.", te: "సులభ మోడ్ ఆన్: పెద్ద అక్షరాలు, ముఖ్యమైన బటన్లు మాత్రమే." },
    simpleOff: { en: "Simple mode is off.", te: "సులభ మోడ్ ఆఫ్." },
  };

  // Telugu is the default; English only once someone has chosen it on this device.
  let language = "te";
  try { language = localStorage.getItem(STORAGE_KEY) === "en" ? "en" : "te"; } catch { /* storage unavailable */ }

  function t(key, params = {}, lang = language) {
    const entry = STRINGS[key];
    const text = entry ? entry[lang] ?? entry.en : key;
    return text.replace(/\{(\w+)\}/g, (_, name) => (params[name] ?? "").toString());
  }

  function applyStatic() {
    for (const [selector, telugu, attribute] of STATIC_TE) {
      document.querySelectorAll(selector).forEach((element) => {
        if (attribute === "html") {
          if (element.dataset.enHtml === undefined) element.dataset.enHtml = element.innerHTML;
          element.innerHTML = language === "te" ? telugu : element.dataset.enHtml;
        } else if (attribute === "dt") {
          // The <dt> label next to a review value.
          const label = element.closest("div")?.querySelector("dt");
          if (!label) return;
          if (label.dataset.en === undefined) label.dataset.en = label.textContent;
          label.textContent = language === "te" ? telugu : label.dataset.en;
        } else if (attribute) {
          const store = `en${attribute.replace(/(^|-)(\w)/g, (_, __, c) => c.toUpperCase())}`;
          if (element.dataset[store] === undefined) element.dataset[store] = element.getAttribute(attribute) || "";
          element.setAttribute(attribute, language === "te" ? telugu : element.dataset[store]);
        } else {
          if (element.dataset.en === undefined) element.dataset.en = element.textContent;
          element.textContent = language === "te" ? telugu : element.dataset.en;
        }
      });
    }
  }

  function apply() {
    document.documentElement.lang = language === "te" ? "te" : "en";
    applyStatic();
    document.querySelectorAll("[data-set-language]").forEach((button) => {
      const active = button.dataset.setLanguage === language;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-pressed", String(active));
    });
  }

  function setLanguage(next) {
    language = next === "te" ? "te" : "en";
    try { localStorage.setItem(STORAGE_KEY, language); } catch { /* remembered for this page only */ }
    apply();
    document.dispatchEvent(new CustomEvent("sahaya:language", { detail: { language } }));
  }

  window.SahayaI18n = {
    t,
    apply,
    setLanguage,
    get language() { return language; },
    get speechLocale() { return language === "te" ? "te-IN" : "en-IN"; },
  };
})();
