"use strict";

(function () {
  function hasReminderIntent(message) {
    const normalized = message.toLowerCase();
    return /\b(remind me (?:to|at|about|every|tomorrow|daily|weekly)|remember to|set (?:a )?reminder|add (?:a )?reminder|create (?:a )?reminder|need (?:a )?reminder|set an alarm)\b/.test(normalized);
  }

  function isReminderCancellation(message) {
    const normalized = message.toLowerCase();
    return /\b(cancel|delete|remove|stop)\b.*\b(reminder|alarm)\b|\b(reminder|alarm)\b.*\b(cancel|delete|remove|stop)\b/.test(normalized);
  }

  function hasReminderQuery(message) {
    const normalized = message.toLowerCase();
    const asksForList = /\b(what|which|show|list|check|today|upcoming)\b/.test(normalized);
    return asksForList && /\breminders?\b/.test(normalized);
  }

  function requestedFeature(message) {
    const normalized = message.toLowerCase();
    if (/\b(?:show|open|view|list|see|display)\b.*\b(?:my\s+)?(?:medicines?|medications?|drugs?)\b|^\s*my\s+(?:medicines?|medications?)\s*[?.!]*$/.test(normalized)) {
      return "medicine";
    }
    return null;
  }

  function parseReminderCommand(message) {
    const normalized = message.toLowerCase();
    const repeat = /every day|daily|every morning|each morning/.test(normalized)
      ? "daily"
      : /every week|weekly/.test(normalized)
        ? "weekly"
        : "once";
    const timePattern = /(?:\b(?:at|around|by)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?|\b(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.|o'?clock))/i;
    const timeMatch = normalized.match(timePattern);
    let hour = null;
    let minute = 0;
    let timeWasClear = false;

    if (timeMatch) {
      const rawHour = Number(timeMatch[1] || timeMatch[4]);
      minute = Number(timeMatch[2] || timeMatch[5] || 0);
      const marker = `${timeMatch[3] || timeMatch[6] || ""} ${normalized}`;
      if (rawHour > 23 || minute > 59) return { frequency: repeat, invalidTime: true };
      if (/pm|p\.m\.|evening|night/.test(marker)) {
        hour = rawHour < 12 ? rawHour + 12 : rawHour;
        timeWasClear = true;
      } else if (/am|a\.m\.|morning/.test(marker)) {
        hour = rawHour === 12 ? 0 : rawHour;
        timeWasClear = true;
      } else if (/afternoon/.test(marker)) {
        hour = rawHour < 12 ? rawHour + 12 : rawHour;
        timeWasClear = true;
      } else if (rawHour > 12) {
        hour = rawHour;
        timeWasClear = true;
      } else {
        hour = rawHour;
      }
    }

    const tomorrow = /\btomorrow\b/.test(normalized);
    let scheduledAt = null;
    if (timeMatch && timeWasClear) {
      const date = new Date();
      date.setSeconds(0, 0);
      date.setHours(hour, minute, 0, 0);
      if (tomorrow || date.getTime() <= Date.now()) date.setDate(date.getDate() + 1);
      scheduledAt = date.getTime();
    }

    let title = "";
    const englishTask = normalized.match(/\b(?:remind me to|remember to|set (?:a )?reminder to)\s+(.+?)(?=\s+\b(?:at|around|by|every|daily|tomorrow)\b|$)/i);
    if (englishTask) title = englishTask[1].replace(/[,.!?]+$/g, "").trim();
    const medicineIntent = /medicine|medication|tablet|pill|dose/.test(normalized);
    if (!title && medicineIntent) title = "Take medicine";
    if (!title) title = "My reminder";
    const namedMedicine = message.match(/\b(?:take|have|use)\s+(?:my\s+)?([a-z][a-z0-9 -]{1,39}?)\s+(?:tablet|pill|medicine|medication)\b/i);

    return {
      title: title.slice(0, 100),
      medicine: namedMedicine ? namedMedicine[1].trim().slice(0, 80) : "",
      frequency: repeat,
      scheduledAt,
      invalidTime: Boolean(timeMatch && (
        Number(timeMatch[1] || timeMatch[4]) > 23
        || Number(timeMatch[2] || timeMatch[5] || 0) > 59
      )),
    };
  }

  // ---------------------------------------------------------------------------------------------
  // Voice commands in English, Telugu and mixed Telugu-English ("8 ki BP tablet gurthu cheyyi").
  // The English functions above are unchanged; detectVoiceCommand() adds SOS, taken, snooze,
  // list-today, edit and delete-by-name, and Telugu / mixed phrasing for the core commands.
  // ---------------------------------------------------------------------------------------------

  const TELUGU_DIGITS = { "౦": "0", "౧": "1", "౨": "2", "౩": "3", "౪": "4", "౫": "5", "౬": "6", "౭": "7", "౮": "8", "౯": "9" };

  // Speech recognition often writes times in words: "తొమ్మిది గంటలకు", "ఎనిమిదిన్నరకి", "ఏడింటికి".
  const TELUGU_NUMBERS = {
    "ఒకటి": 1, "ఒక": 1, "ఒంటి": 1, "రెండు": 2, "మూడు": 3, "నాలుగు": 4, "ఐదు": 5, "అయిదు": 5, "ఆరు": 6, "ఏడు": 7, "ఎనిమిది": 8, "తొమ్మిది": 9,
    "పది": 10, "పదకొండు": 11, "పన్నెండు": 12, "పదిహేను": 15, "ఇరవై": 20, "ఇరవై ఐదు": 25, "ముప్పై": 30, "ముప్పయి": 30, "నలభై": 40, "నలభై ఐదు": 45, "యాభై": 50, "అరవై": 60,
  };
  const TELUGU_CLOCK = { "రెండింటి": 2, "మూడింటి": 3, "నాలుగింటి": 4, "ఐదింటి": 5, "అయిదింటి": 5, "ఆరింటి": 6, "ఏడింటి": 7, "ఎనిమిదింటి": 8, "తొమ్మిదింటి": 9, "పదింటి": 10, "పదకొండింటి": 11, "పన్నెండింటి": 12 };
  const longestFirst = (words) => Object.keys(words).sort((a, b) => b.length - a.length).join("|");
  const NUMBER_BEFORE_UNIT = new RegExp(`(?<![\u0C00-\u0C7F])(${longestFirst(TELUGU_NUMBERS)})(?=\\s*(?:గంట|నిమిష))`, "g");
  const HALF_PAST = new RegExp(`(?<![\u0C00-\u0C7F])(${longestFirst(TELUGU_NUMBERS)})న్నర(?:\\s*గంటల)?\\s*(?:కు|కి)`, "g");
  const CLOCK = new RegExp(`(?<![\u0C00-\u0C7F])(${longestFirst(TELUGU_CLOCK)})(?:కి|కు)`, "g");

  function numberWordsToDigits(text) {
    return text
      .replace(HALF_PAST, (_, word) => `${TELUGU_NUMBERS[word]}:30 కి`)
      .replace(CLOCK, (_, word) => `${TELUGU_CLOCK[word]} గంటలకు`)
      .replace(NUMBER_BEFORE_UNIT, (word) => String(TELUGU_NUMBERS[word]))
      .replace(/(\d{1,2})\s*గంటల\s*(\d{1,2})\s*నిమిషాల(?:కు|కి)/g, (_, hour, minute) => `${hour}:${minute.padStart(2, "0")} కి`);
  }

  function normalize(message) {
    return numberWordsToDigits(String(message || "").replace(/[౦-౯]/g, (digit) => TELUGU_DIGITS[digit]))
      .replace(/[‘’]/g, "'")
      .toLowerCase()
      .replace(/[,!?।]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  // Telugu script is not a "word" character for \b, so Telugu alternatives avoid \b.
  const TE_ADD = /gurthu\s*(?:cheyyi|cheyy?andi|chey|cheyu|pettu|pettandi)|gurtu\s*(?:cheyyi|chey|pettu)|గుర్తు\s*(?:చేయి|చేయండి|చెయ్యి|చెయ్యండి|పెట్టు|పెట్టండి)|\bremind\s*(?:cheyyi|cheyandi|chey)\b|\breminder\s*(?:pettu|pettandi|set\s*cheyyi)\b|రిమైండర్\s*(?:పెట్టు|పెట్టండి|జోడించు)/;
  const TE_TAKEN = /\bves(?:u)?kunn?aa?(?:nu)?\b|\bteesukunn?aa?(?:nu)?\b|\btisukunn?aa?(?:nu)?\b|\bteeskunnaa?\b|వేసుకున్నా|తీసుకున్నా/;
  const EN_TAKEN = /\b(?:i(?:'ve| have)? (?:took|taken|had)|i took|mark(?:ed)? (?:it |that |this |the reminder )?(?:as )?(?:taken|done|completed)|already taken)\b/;
  const MINUTES = /(\d{1,3})\s*(?:nimishalu|nimishala|nimishaala|nimisham|నిమిషాలు|నిమిషాల|నిమిషం|minutes?|mins?)/;
  const LATER = /\btarvatha\b|\btarwata\b|\btaruvatha\b|\btharvatha\b|తర్వాత|తరువాత|\blater\b/;
  const EN_SNOOZE = /\bsnooze\b|\bremind me (?:again )?later\b|\bremind me again in \d+/;
  const TE_LIST = /(?:\bivv?ala\b|\bee\s?roju\b|ఈరోజు|ఈ రోజు|ఇవాళ|ఇవ్వాళ|\bnaa\b|నా).*(?:\breminders?\b|\bgurthulu\b|\bgurtulu\b|గుర్తులు|రిమైండర్)|(?:\breminders?\b|\bgurthulu\b|గుర్తులు|రిమైండర్లు)\s*(?:enti|emiti|evi|chupinchu|cheppu|ఏంటి|ఏమిటి|ఏవి|చూపించు|చెప్పు)/;
  // Includes Telugu-script spellings, because te-IN speech recognition writes "tablet" as టాబ్లెట్.
  const MEDICINE_WORD = /tablets?|maatra|matra|pills?|మాత్రలు|మాత్ర|టాబ్లెట్|ట్యాబ్లెట్|mandulu|mandu|మందులు|మందు|medicines?|insulin|ఇన్సులిన్|injection/;
  const SOS_WORDS = new Set(["sos", "help", "emergency", "sahayam", "sahaayam", "kapadandi", "kaapaadandi", "kapaadandi", "సహాయం", "కాపాడండి", "అత్యవసరం", "హెల్ప్"]);
  const SOS_FILLER = new Set(["vani", "వాణి", "please", "me", "i", "need", "it's", "its", "an", "a", "naaku", "naku", "నాకు", "kavali", "kaavali", "కావాలి", "cheyyandi", "cheyandi", "cheyyi", "చేయండి", "చెయ్యండి", "andi", "ra", "now", "urgent", "urgently", "call", "for"]);

  function isSos(normalized) {
    if (/\bcall (?:my )?family\b|\bit'?s an emergency\b/.test(normalized)) return true;
    const tokens = normalized.replace(/[.]/g, " ").split(" ").filter(Boolean);
    if (!tokens.length || tokens.length > 7) return false;
    return tokens.some((token) => SOS_WORDS.has(token)) && tokens.every((token) => SOS_WORDS.has(token) || SOS_FILLER.has(token));
  }

  function titleCaseShort(word) {
    return word.length <= 3 ? word.toUpperCase() : word.charAt(0).toUpperCase() + word.slice(1);
  }

  // The medicine named before "tablet" / "maatra" ("BP tablet", "sugar maatra").
  function medicineQuery(normalized) {
    const latin = normalized.match(/([a-z][a-z0-9-]{0,20})\s+(?:tablets?|maatra|matra|pills?|medicine|మాత్ర|టాబ్లెట్|ట్యాబ్లెట్)/);
    if (latin && !/^(?:my|the|a|naa|na|ki|ku|tarvatha)$/.test(latin[1])) return latin[1];
    // Telugu-script name: "బిపి టాబ్లెట్", "షుగర్ మాత్ర"
    const telugu = normalized.match(/([ఀ-౿]{2,14})\s+(?:టాబ్లెట్|ట్యాబ్లెట్|మాత్ర)/);
    if (telugu && !/^(?:నా|ఈ|ఆ|కి|కు|తర్వాత)$/.test(telugu[1])) return telugu[1];
    return "";
  }

  const PERIODS = [
    { pattern: /\budayam\b|\bpodd?h?una\b|ఉదయం|పొద్దున|\bmorning\b|\bam\b|\ba\.m\./, kind: "am" },
    { pattern: /\bmadhyahnam\b|\bmadhyanam\b|మధ్యాహ్నం|\bafternoon\b/, kind: "afternoon" },
    { pattern: /\bsayantram\b|\bsaayantram\b|సాయంత్రం|\bevening\b/, kind: "pm" },
    { pattern: /\bra(?:a)?thri\b|\bratri\b|రాత్రి|\bnight\b|\bpm\b|\bp\.m\./, kind: "pm" },
  ];

  // Telugu / mixed reminder: "8 ki BP tablet gurthu cheyyi", "రాత్రి 8 గంటలకు మందులు గుర్తు చేయి",
  // "10 nimishalu tarvatha BP tablet gurthu cheyyi". `locale` picks the title language.
  function parseTeluguReminder(message, { locale = "te", now = Date.now() } = {}) {
    const normalized = normalize(message);
    const frequency = /\bprath?i\s?roju\b|\broju\b|\brojuu\b|రోజూ|ప్రతిరోజూ|ప్రతి రోజు|\bdaily\b|\bevery day\b/.test(normalized)
      ? "daily"
      : /\bprath?i\s?vaaram\b|ప్రతి వారం|\bweekly\b/.test(normalized) ? "weekly" : "once";

    let scheduledAt = null;
    let invalidTime = false;
    let assumedPeriod = false;
    const relative = normalized.match(MINUTES);
    const time = normalized.match(/(\d{1,2})(?:[:.](\d{2}))?\s*(?:\bki\b|\bku\b|\bkki\b|\bganta(?:la)?\s?(?:ki|ku)\b|\bgantalaki\b|\bgantalaku\b|గంటలకు|గంటలకి|గంటకు|కి|కు|\bam\b|\bpm\b|a\.m\.|p\.m\.|\bo'?clock\b)|\bat (\d{1,2})(?::(\d{2}))?/);
    if (relative && LATER.test(normalized)) {
      const minutes = Number(relative[1]);
      if (minutes >= 1 && minutes <= 24 * 60) scheduledAt = now + minutes * 60_000;
      else invalidTime = true;
    } else if (time) {
      const hour = Number(time[1] ?? time[3]);
      const minute = Number(time[2] ?? time[4] ?? 0);
      if (hour > 23 || minute > 59) {
        invalidTime = true;
      } else {
        const period = PERIODS.find((entry) => entry.pattern.test(normalized))?.kind;
        const tomorrow = /\brepu\b|రేపు|\btomorrow\b/.test(normalized);
        const at = (h, dayOffset = 0) => {
          const date = new Date(now);
          date.setHours(h, minute, 0, 0);
          date.setDate(date.getDate() + dayOffset);
          return date.getTime();
        };
        let candidates;
        if (hour > 12 || hour === 0) candidates = [hour];
        else if (period === "am") candidates = [hour === 12 ? 0 : hour];
        else if (period === "pm" || period === "afternoon") candidates = [hour === 12 ? 12 : hour + 12];
        else {
          // No morning/evening word: the next upcoming time with that hour (confirmed in the review dialog).
          candidates = hour === 12 ? [12] : [hour, hour + 12];
          assumedPeriod = true;
        }
        const times = candidates.flatMap((h) => [at(h, tomorrow ? 1 : 0), at(h, tomorrow ? 2 : 1)]).filter((value) => value > now + 30_000);
        scheduledAt = Math.min(...times);
      }
    }

    const te = locale === "te";
    let title = "";
    let medicine = "";
    const name = medicineQuery(normalized);
    if (name) {
      medicine = titleCaseShort(name);
      title = te ? `${medicine} మాత్ర వేసుకోవాలి` : `Take ${medicine} tablet`;
    } else if (MEDICINE_WORD.test(normalized)) {
      title = te ? "మందులు వేసుకోవాలి" : "Take medicine";
    } else {
      // Whatever is left after removing the time, the command and filler words.
      const leftover = normalized
        .replace(TE_ADD, " ")
        .replace(MINUTES, " ")
        .replace(/(\d{1,2})(?:[:.]\d{2})?\s*(?:ki|ku|kki|gantalaki|gantalaku|గంటలకు|గంటలకి|am|pm)?/g, " ")
        .replace(/\b(?:vani|naaku|naku|ani|please|tarvatha|ki|ku|repu|roju|udayam|sayantram|ratri|rathri|madhyahnam|at)\b|నాకు|అని|తర్వాత|రేపు|రోజూ|ఉదయం|సాయంత్రం|రాత్రి|వాణి/g, " ")
        .replace(/\s+/g, " ")
        .trim();
      if (leftover && leftover.split(" ").length <= 8) title = leftover.charAt(0).toUpperCase() + leftover.slice(1);
    }
    if (!title) title = te ? "నా రిమైండర్" : "My reminder";
    return { title: title.slice(0, 100), medicine: medicine.slice(0, 80), frequency, scheduledAt, invalidTime, assumedPeriod };
  }

  // Parses an English time phrase like "9 pm", "7:30 am" (for "move my BP reminder to 9 pm").
  function parseClearTime(text, now = Date.now()) {
    const match = normalize(text).match(/(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)/);
    if (!match) return { scheduledAt: null, invalidTime: false };
    const hour = Number(match[1]);
    const minute = Number(match[2] || 0);
    if (hour > 12 || hour === 0 || minute > 59) return { scheduledAt: null, invalidTime: true };
    const isPm = /p/.test(match[3]);
    const date = new Date(now);
    date.setHours(isPm ? (hour % 12) + 12 : hour % 12, minute, 0, 0);
    if (date.getTime() <= now) date.setDate(date.getDate() + 1);
    return { scheduledAt: date.getTime(), invalidTime: false };
  }

  // Returns the command a message asks for, or null when it is not a reminder/SOS command.
  //   { type: "sos" }
  //   { type: "taken",  query }
  //   { type: "snooze", minutes, query }
  //   { type: "list" }
  //   { type: "delete", query }
  //   { type: "edit",   query, scheduledAt, invalidTime }
  //   { type: "add",    parsed, language: "en" | "te" }
  function detectVoiceCommand(message, { locale = "en", now = Date.now() } = {}) {
    const normalized = normalize(message);
    if (!normalized) return null;
    if (isSos(normalized)) return { type: "sos" };
    if (EN_TAKEN.test(normalized) || TE_TAKEN.test(normalized)) return { type: "taken", query: medicineQuery(normalized) };

    const relative = normalized.match(MINUTES);
    const hasTask = Boolean(medicineQuery(normalized)) || MEDICINE_WORD.test(normalized);
    if (EN_SNOOZE.test(normalized) || (relative && LATER.test(normalized) && !hasTask) || (/^(?:konchem\s+)?(?:tarvatha|తర్వాత)\s*(?:gurthu\s*cheyyi|గుర్తు\s*చేయి)?$/.test(normalized))) {
      const minutes = relative ? Math.min(120, Math.max(1, Number(relative[1]))) : 10;
      return { type: "snooze", minutes, query: medicineQuery(normalized) };
    }

    if (hasReminderQuery(message) || (TE_LIST.test(normalized) && !TE_ADD.test(normalized))) return { type: "list" };

    if (isReminderCancellation(message)) {
      const named = normalized.match(/\b(?:cancel|delete|remove|stop)\s+(?:my\s+|the\s+)?(.+?)\s*(?:reminder|alarm)s?\b/);
      const query = named && !/^(?:my|the|a|this|that)?$/.test(named[1]) ? named[1] : "";
      return { type: "delete", query };
    }

    const edit = normalized.match(/\b(?:change|move|reschedule|shift)\s+(?:my\s+|the\s+)?(?:(.+?)\s+)?(?:reminder|alarm|tablet|medicine)\s+to\s+(.+)$/);
    if (edit) return { type: "edit", query: edit[1] || "", ...parseClearTime(edit[2], now) };

    if (hasReminderIntent(message)) return { type: "add", parsed: parseReminderCommand(message), language: "en" };
    if (TE_ADD.test(normalized)) return { type: "add", parsed: parseTeluguReminder(message, { locale, now }), language: "te" };
    return null;
  }

  window.SahayaReminderIntents = {
    hasReminderIntent,
    hasReminderQuery,
    isReminderCancellation,
    parseReminderCommand,
    requestedFeature,
    detectVoiceCommand,
    parseTeluguReminder,
  };
})();
