"use strict";

// SOS links: cleans the family phone number and builds the call, SMS, WhatsApp and map links.
// Nothing is sent from here: the links open the phone's own apps with the message ready.
// Used by the page (window.SahayaSosLinks) and by the unit tests.
(function (root) {
  // "98765 43210" -> "+919876543210". Returns "" when it is not a usable phone number.
  function cleanPhone(value) {
    const text = String(value ?? "").replace(/[౦-౯]/g, (digit) => String(digit.charCodeAt(0) - 0x0c66));
    if (/[@A-Za-z]/.test(text)) return "";
    const first = text.split(/[,;/|\n]/).map((part) => part.trim()).find(Boolean) || "";
    const allowed = Array.from(first).every((char) => (char >= "0" && char <= "9") || "+().-".includes(char) || char.trim() === "" || (char.charCodeAt(0) >= 8208 && char.charCodeAt(0) <= 8213));
    if (!allowed || first.split("+").length > 2 || first.indexOf("+") > 0) return "";
    let digits = first.replace(/\D/g, "");
    let international = first.startsWith("+");
    if (!international && digits.startsWith("00")) {
      digits = digits.slice(2);
      international = true;
    }
    if (international) {
      if (/^910[1-9]\d{9}$/.test(digits)) digits = `91${digits.slice(3)}`; // "+91 0 98765 43210"
      if (digits.startsWith("91") && digits.length !== 12) return "";
      return /^[1-9]\d{7,14}$/.test(digits) ? `+${digits}` : "";
    }
    if (/^[1-9]\d{9}$/.test(digits)) return `+91${digits}`; // a 10-digit Indian number
    if (/^0[1-9]\d{9}$/.test(digits)) return `+91${digits.slice(1)}`; // with the trunk 0
    if (/^91[1-9]\d{9}$/.test(digits)) return `+${digits}`; // country code without the +
    return "";
  }

  // Control characters, line breaks, and marks that can reorder text on screen.
  function isUnsafeChar(char) {
    const code = char.codePointAt(0);
    return code < 32 || (code >= 127 && code <= 159) || code === 8232 || code === 8233 || (code >= 8234 && code <= 8238) || (code >= 8294 && code <= 8297);
  }

  // Safe for a one-line message: no control characters, line breaks or broken characters.
  function cleanText(value, limit = 60) {
    const chars = Array.from(String(value ?? "")).filter((char) => !(char.length === 1 && char.charCodeAt(0) >= 55296 && char.charCodeAt(0) <= 57343));
    const text = chars.map((char) => (isUnsafeChar(char) ? " " : char)).join("").split(" ").filter(Boolean).join(" ");
    return Array.from(text).slice(0, limit).join("").trim();
  }

  function mapLink(location) {
    const lat = Number(location?.lat);
    const lng = Number(location?.lng);
    if (location?.lat === null || location?.lng === null || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return "";
    return `https://maps.google.com/?q=${lat.toFixed(5)},${lng.toFixed(5)}`;
  }

  function sosMessage({ name, time, location } = {}) {
    const map = mapLink(location);
    return `SAHAYA SOS: ${cleanText(name) || "A SAHAYA user"} needs help. Time: ${cleanText(time)}. Please call now.${map ? ` Location: ${map}` : ""}`;
  }

  // iPhone and iPad use "&body=", Android and others use "?body=". An iPad may call itself a Mac.
  function isApplePhone(userAgent, maxTouchPoints = 0) {
    const agent = String(userAgent || "");
    return /iPhone|iPad|iPod/i.test(agent) || (/Macintosh/i.test(agent) && maxTouchPoints > 1);
  }

  // All the links for one SOS. Without a usable phone number only the emergency call is returned.
  function sosLinks({ phone, message, userAgent, maxTouchPoints } = {}) {
    const emergency = "tel:112";
    const number = cleanPhone(phone);
    if (!number) return { emergency };
    const text = encodeURIComponent(cleanText(message, 600));
    return {
      emergency,
      phone: number,
      call: `tel:${number}`,
      sms: `sms:${number}${isApplePhone(userAgent, maxTouchPoints) ? "&" : "?"}body=${text}`,
      whatsapp: `https://wa.me/${number.slice(1)}?text=${text}`,
    };
  }

  const api = { cleanPhone, cleanText, isApplePhone, mapLink, sosLinks, sosMessage };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.SahayaSosLinks = api;
})(typeof window !== "undefined" ? window : globalThis);
