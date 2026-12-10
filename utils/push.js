// Web-Push ohne Inhalt: Der Server weckt nur den Service Worker (sw.js) auf dem Handy,
// der den Text dann selbst unter /api/member/notifications/latest abholt. So muss der Inhalt
// nicht verschlüsselt mitgeschickt werden und bleibt hinter dem Login.
//
// Schlüssel einmalig erzeugen: npm run push:keys  (gibt VAPID_PUBLIC_KEY und VAPID_PRIVATE_KEY aus)
const { log } = require("./log");

const b64url = (bytes) => Buffer.from(bytes).toString("base64url");
const fromB64url = (value) => new Uint8Array(Buffer.from(String(value), "base64url"));

const isConfigured = () => Boolean(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY);
const publicKey = () => process.env.VAPID_PUBLIC_KEY || "";

let signingKey;

const getSigningKey = async () => {
  if (signingKey) return signingKey;

  // Öffentlicher Schlüssel: 65 Bytes (0x04 + x + y), privater: 32 Bytes.
  const pub = fromB64url(process.env.VAPID_PUBLIC_KEY);
  signingKey = await crypto.subtle.importKey(
    "jwk",
    {
      kty: "EC",
      crv: "P-256",
      x: b64url(pub.slice(1, 33)),
      y: b64url(pub.slice(33, 65)),
      d: process.env.VAPID_PRIVATE_KEY,
      ext: true,
    },
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"]
  );
  return signingKey;
};

// Ein Token gilt 12 Stunden je Push-Dienst. Wiederverwenden spart Rechenzeit (Cloudflare Free:
// 10 ms CPU pro Aufruf), denn fast alle Abos liegen bei denselben zwei, drei Diensten.
const tokenCache = new Map();

const vapidHeader = async (endpoint) => {
  const aud = new URL(endpoint).origin;
  const cached = tokenCache.get(aud);
  if (cached && cached.validUntil > Date.now()) return cached.header;

  const exp = Math.floor(Date.now() / 1000) + 12 * 60 * 60;
  const header = b64url(JSON.stringify({ typ: "JWT", alg: "ES256" }));
  const claims = b64url(JSON.stringify({ aud, exp, sub: process.env.VAPID_SUBJECT || "mailto:fanclub@example.org" }));
  const unsigned = `${header}.${claims}`;
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    await getSigningKey(),
    new TextEncoder().encode(unsigned)
  );
  const value = `vapid t=${unsigned}.${b64url(new Uint8Array(signature))}, k=${publicKey()}`;
  // Eine Stunde vor Ablauf neu signieren, damit kein Push mit fast abgelaufenem Token rausgeht.
  tokenCache.set(aud, { header: value, validUntil: (exp - 60 * 60) * 1000 });
  return value;
};

// Nur Push-Dienste der großen Browser annehmen: Der Server soll keine beliebigen URLs aufrufen.
const ALLOWED_PUSH_HOSTS = [
  /(^|\.)push\.services\.mozilla\.com$/,
  /^fcm\.googleapis\.com$/,
  /^android\.googleapis\.com$/,
  /(^|\.)notify\.windows\.com$/,
  /(^|\.)push\.apple\.com$/,
];

const isAllowedEndpoint = (endpoint) => {
  try {
    const url = new URL(endpoint);
    return url.protocol === "https:" && ALLOWED_PUSH_HOSTS.some((pattern) => pattern.test(url.hostname));
  } catch (error) {
    return false;
  }
};

// Schickt einen leeren Push. Gibt "gone" zurück, wenn das Abo nicht mehr existiert.
// ttl: Sekunden, die der Push-Dienst ihn zustellen darf (danach verfällt er, z. B. bei
// Erinnerungen, die nach Vorverkaufsstart nichts mehr nützen). urgency: "high" weckt das Handy sofort.
const sendPush = async (endpoint, { ttl = 86400, urgency = "normal" } = {}) => {
  if (!isConfigured() || !isAllowedEndpoint(endpoint)) return "skipped";

  try {
    const response = await fetch(endpoint, {
      method: "POST",
      signal: AbortSignal.timeout(8000),
      headers: { Authorization: await vapidHeader(endpoint), TTL: String(Math.max(0, Math.round(ttl))), Urgency: urgency, "Content-Length": "0" },
    });

    if (response.status === 404 || response.status === 410) return "gone";
    if (!response.ok) {
      log("warn", "Push abgelehnt", { status: response.status, host: new URL(endpoint).hostname });
      return "failed";
    }
    return "ok";
  } catch (error) {
    log("warn", "Push nicht versendet", { error: error.message });
    return "failed";
  }
};

module.exports = { sendPush, isConfigured, publicKey, isAllowedEndpoint };
