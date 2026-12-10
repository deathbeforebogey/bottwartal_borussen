// Mailversand über Resend (https://resend.com).
//
// Sicherheitsnetz: Solange MAIL_MODE nicht "live" ist, gehen ALLE Mails nur an NOTIFY_EMAIL.
// Der Betreff zeigt dann, an wen die Mail eigentlich gegangen wäre. Bei Sammel-Mails an viele
// Mitglieder kommt im Testmodus nur eine Beispiel-Mail an. Erst wenn alles passt, in den
// Secrets MAIL_MODE=live setzen.
const { log } = require("./log");

const RESEND_URL = "https://api.resend.com";
const MAX_BATCH = 100;

const isLive = () => process.env.MAIL_MODE === "live";
const sender = () => process.env.NOTIFY_FROM || "Bottwartal Borussen <onboarding@resend.dev>";
const notifyAddresses = () =>
  String(process.env.NOTIFY_EMAIL || "")
    .split(",")
    .map((address) => address.trim())
    .filter(Boolean);

const isConfigured = () => Boolean(process.env.RESEND_API_KEY && notifyAddresses().length);

const post = async (path, payload) => {
  const response = await fetch(`${RESEND_URL}${path}`, {
    method: "POST",
    signal: AbortSignal.timeout(15000),
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    throw new Error(`Resend ${response.status}: ${(await response.text()).slice(0, 300)}`);
  }
};

// Im Testmodus Empfänger umbiegen und im Betreff vermerken.
const route = (message) => {
  const to = (Array.isArray(message.to) ? message.to : [message.to]).filter(Boolean);

  if (isLive()) return { ...message, to };

  // Geht ohnehin nur an NOTIFY_EMAIL (z. B. neuer Mitgliedsantrag): nichts umbiegen.
  if (to.length && to.every((address) => notifyAddresses().includes(address))) return { ...message, to };

  const label = to.length > 2 ? `${to.slice(0, 2).join(", ")} +${to.length - 2}` : to.join(", ");
  return { ...message, to: notifyAddresses(), subject: `[Test → ${label || "niemand"}] ${message.subject}` };
};

const toResend = (message) => ({
  from: sender(),
  to: message.to,
  subject: message.subject,
  text: message.text,
  ...(message.html ? { html: message.html } : {}),
  // Absender ist no-reply@: Antworten landen ohne eigenes replyTo beim Fanclub-Postfach.
  ...(message.replyTo || process.env.NOTIFY_REPLY_TO ? { reply_to: message.replyTo || process.env.NOTIFY_REPLY_TO } : {}),
  ...(message.attachments?.length
    ? {
        attachments: message.attachments.map((file) => ({
          filename: file.filename,
          content: Buffer.from(file.content, "utf8").toString("base64"),
        })),
      }
    : {}),
});

// Eine Mail (auch mit Anhang). Gibt true zurück, wenn sie raus ist.
const sendMail = async (message) => {
  if (!isConfigured()) {
    log("warn", "Mail nicht versendet: RESEND_API_KEY oder NOTIFY_EMAIL fehlt", { subject: message.subject });
    return false;
  }

  const routed = route(message);

  if (!routed.to.length) return false;

  try {
    await post("/emails", toResend(routed));
    log("info", "Mail versendet", { subject: message.subject, to: routed.to.length, live: isLive() });
    return true;
  } catch (error) {
    log("error", "Mail nicht versendet", { subject: message.subject, error: error.message });
    return false;
  }
};

// Viele einzelne Mails (je Mitglied eine), ohne Anhänge. Gibt die Zahl der versendeten zurück.
const sendMany = async (messages) => {
  const list = messages.filter((message) => [].concat(message.to).filter(Boolean).length);
  if (!list.length) return 0;

  if (!isLive()) {
    // Testmodus: eine Beispiel-Mail statt Dutzender an dieselbe Adresse.
    const [first] = list;
    const sent = await sendMail({
      ...first,
      subject: list.length > 1 ? `${first.subject} (Beispiel, insgesamt ${list.length} Mails)` : first.subject,
    });
    return sent ? list.length : 0;
  }

  if (!isConfigured()) return 0;

  let sent = 0;

  for (let index = 0; index < list.length; index += MAX_BATCH) {
    const chunk = list.slice(index, index + MAX_BATCH);
    try {
      await post("/emails/batch", chunk.map((message) => toResend(route(message))));
      sent += chunk.length;
    } catch (error) {
      log("error", "Sammel-Mail nicht versendet", { subject: chunk[0].subject, error: error.message });
    }
  }

  log("info", "Sammel-Mail versendet", { subject: list[0].subject, sent });
  return sent;
};

module.exports = { sendMail, sendMany, isLive, notifyAddresses };
