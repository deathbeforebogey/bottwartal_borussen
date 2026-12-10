// Vorschau der E-Mail-Vorlagen aus mail-templates.js.
//
//   npm run mail:preview            schreibt mail-preview.html und öffnet sie im Browser
//   npm run mail:preview -- --send  schickt zusätzlich eine Test-Mail an NOTIFY_EMAIL
//
// Test-Mails gehen ausschließlich an NOTIFY_EMAIL, nie an andere Adressen.

const fs = require("node:fs");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { loadEnvFile } = require("../utils/env");
const { joinRequestMail } = require("../mail-templates");

loadEnvFile();

const SITE_URL = (process.env.SITE_URL || "https://bottwartal-borussen.michaelnuernberg.workers.dev").replace(/\/$/, "");

const mail = joinRequestMail({
  name: "Max Mustermann",
  email: "max.mustermann@example.com",
  message: "Hallo zusammen, ich wohne seit Kurzem in Beilstein und würde gern mit euch zu den Spielen fahren.\nBis bald!",
  siteUrl: SITE_URL,
});

const outFile = path.join(__dirname, "..", "mail-preview.html");
fs.writeFileSync(outFile, mail.html);
console.log(`Betreff: ${mail.subject}\nVorschau: ${outFile}`);

if (!process.argv.includes("--no-open")) {
  execFile("open", [outFile], () => {});
}

if (process.argv.includes("--send")) {
  const to = process.env.NOTIFY_EMAIL;
  const apiKey = process.env.RESEND_API_KEY;

  if (!to || !apiKey) {
    console.error("RESEND_API_KEY und NOTIFY_EMAIL in .env.local eintragen.");
    process.exitCode = 1;
  } else {
    fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: process.env.NOTIFY_FROM || "Bottwartal Borussen <onboarding@resend.dev>",
        to: [to],
        subject: `[Vorschau] ${mail.subject}`,
        text: mail.text,
        html: mail.html,
      }),
    })
      .then(async (response) => console.log(response.ok ? `Test-Mail an ${to} verschickt.` : `Fehler: ${await response.text()}`))
      .catch((error) => console.error(`Fehler: ${error.message}`));
  }
}
