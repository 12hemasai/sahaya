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

  window.SahayaReminderIntents = {
    hasReminderIntent,
    hasReminderQuery,
    isReminderCancellation,
    parseReminderCommand,
    requestedFeature,
  };
})();
