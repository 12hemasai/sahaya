"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const sos = require("../sos-links");

const ANDROID = "Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 Chrome/140.0 Mobile Safari/537.36";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1";
const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15";

test("phone numbers become international; 10-digit Indian numbers get +91", () => {
  for (const [given, expected] of [
    ["9876543210", "+919876543210"], ["98765 43210", "+919876543210"], ["(98765)-43210", "+919876543210"],
    ["09876543210", "+919876543210"], ["919876543210", "+919876543210"], ["+91 98765 43210", "+919876543210"],
    ["+91-098765-43210", "+919876543210"], ["0091 98765 43210", "+919876543210"], ["౯౮౭౬౫౪౩౨౧౦", "+919876543210"],
    ["0863 2345678", "+918632345678"], ["+1 (415) 555-2671", "+14155552671"], ["+44 20 7946 0958", "+442079460958"],
    ["98765 43210, 91234 56789", "+919876543210"],
  ]) assert.equal(sos.cleanPhone(given), expected, given);
});

test("anything that is not a usable phone number is refused", () => {
  for (const given of ["", null, undefined, "12345", "ravi@example.com", "98765 43210 ext 5", "javascript:alert(1)", "9876543210?body=x", "98765+43210", "++919876543210",
    "+91 98765", "+91 98765 432101", "1234567890123456789", "<b>9876543210</b>", "9876543210#", "*99#"]) assert.equal(sos.cleanPhone(given), "", String(given));
});

test("the message has the exact wording, with the location only when there is one", () => {
  assert.equal(sos.sosMessage({ name: "Lakshmi", time: "30 Nov 2026, 8:00 pm" }), "SAHAYA SOS: Lakshmi needs help. Time: 30 Nov 2026, 8:00 pm. Please call now.");
  assert.equal(sos.sosMessage({ name: "లక్ష్మి", time: "8:00 pm", location: { lat: 17.385044, lng: 78.486671 } }),
    "SAHAYA SOS: లక్ష్మి needs help. Time: 8:00 pm. Please call now. Location: https://maps.google.com/?q=17.38504,78.48667");
  assert.match(sos.sosMessage({ name: "", time: "8 pm" }), /^SAHAYA SOS: A SAHAYA user needs help\./);
});

test("bad locations never reach the message", () => {
  for (const location of [null, undefined, {}, { lat: null, lng: null }, { lat: 91, lng: 0 }, { lat: 0, lng: 181 }, { lat: NaN, lng: 1 }, { lat: "17&x=1", lng: 78 }]) assert.equal(sos.mapLink(location), "");
  assert.equal(sos.mapLink({ lat: -33.8688, lng: 151.2093 }), "https://maps.google.com/?q=-33.86880,151.20930");
});

test("Android and iPhone get the right sms: form; all links carry the same message", () => {
  const message = sos.sosMessage({ name: "Lakshmi", time: "8:00 pm", location: { lat: 17.385, lng: 78.4867 } });
  const encoded = encodeURIComponent(message);
  const android = sos.sosLinks({ phone: "98765 43210", message, userAgent: ANDROID });
  assert.deepEqual(android, {
    emergency: "tel:112", phone: "+919876543210", call: "tel:+919876543210",
    sms: `sms:+919876543210?body=${encoded}`, whatsapp: `https://wa.me/919876543210?text=${encoded}`,
  });
  assert.equal(sos.sosLinks({ phone: "9876543210", message, userAgent: IPHONE }).sms, `sms:+919876543210&body=${encoded}`);
  assert.match(sos.sosLinks({ phone: "9876543210", message, userAgent: MAC, maxTouchPoints: 5 }).sms, /&body=/); // iPad
  assert.match(sos.sosLinks({ phone: "9876543210", message, userAgent: MAC, maxTouchPoints: 0 }).sms, /\?body=/);
  assert.equal(new URL(android.whatsapp).searchParams.get("text"), message);
});

test("user text is always escaped and can never change a link", () => {
  const name = "Ravi & Sons?body=hi#x\" onclick=\"alert(1)\r\nBCC: a\u202E\uD800 <script>";
  const message = sos.sosMessage({ name, time: "8:00 pm" });
  assert.doesNotMatch(message, /[\r\n\u202E\uD800]/);
  const links = sos.sosLinks({ phone: "9876543210", message, userAgent: ANDROID });
  for (const link of [links.sms, links.whatsapp]) assert.match(link, /^(?:sms:\+919876543210\?body=|https:\/\/wa\.me\/919876543210\?text=)[A-Za-z0-9%\-_.!~*'()]+$/);
  assert.equal(new URL(links.whatsapp).host, "wa.me");
  assert.equal(sos.cleanText("a".repeat(500)).length, 60);
});

test("without a usable contact only Call 112 remains", () => {
  for (const phone of ["", "ravi@example.com", "12345", undefined]) assert.deepEqual(sos.sosLinks({ phone, message: "x", userAgent: ANDROID }), { emergency: "tel:112" });
});
