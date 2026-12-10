// Vorlagen für E-Mails der Website (verschickt über Resend).
//
// Jede Vorlage liefert { subject, text, html }. Die Textversion ist der Ersatz für
// Mailprogramme ohne HTML. Mail-HTML ist eigen: nur Tabellen-Layout und Inline-Styles,
// keine Klassen, kein JavaScript. Webfonts zeigen nur manche Programme (z. B. Apple Mail);
// sonst greift die Ersatzschrift.
//
// Texte anpassen: einfach die Zeichenketten unten ändern, dann `npm run mail:preview`
// zum Ansehen und `npm run cf:deploy` zum Veröffentlichen.

const COLORS = {
  yellow: "#ffe500",
  black: "#000000",
  ink: "#0b0b0a",
  paper: "#f2f2ef",
  white: "#ffffff",
  text: "#0b0b0a",
  muted: "#4c4d45",
  line: "#e2e1da",
};

const FONT_UI = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const FONT_DISPLAY = "Anton, Impact, 'Arial Narrow Bold', 'Arial Narrow', sans-serif";

// Alles, was Besucher eingeben, wird maskiert: sonst ließe sich HTML in die Mail schmuggeln.
const escapeHtml = (value = "") =>
  String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");

const formatDate = (date) =>
  new Intl.DateTimeFormat("de-DE", { dateStyle: "long", timeStyle: "short", timeZone: "Europe/Berlin" }).format(date);

// Grundgerüst: Kopf mit Logo, weiße Karte, Fußzeile.
const layout = ({ siteUrl, preheader, title, body }) => `<!doctype html>
<html lang="de">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="light only" />
    <meta name="supported-color-schemes" content="light" />
    <title>${escapeHtml(title)}</title>
    <style>
      @font-face {
        font-family: "Anton";
        src: url("${siteUrl}/assets/fonts/anton.woff2") format("woff2");
      }
      @media (max-width: 600px) {
        .card { padding: 28px 22px !important; }
        .title { font-size: 34px !important; }
      }
    </style>
  </head>
  <body style="margin:0; padding:0; background:${COLORS.paper};">
    <div style="display:none; max-height:0; overflow:hidden; opacity:0; color:transparent;">${escapeHtml(preheader)}</div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${COLORS.paper};">
      <tr>
        <td align="center" style="padding:32px 12px;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;">
            <tr>
              <td style="background:${COLORS.black}; border-radius:14px 14px 0 0; padding:20px 28px;">
                <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                  <tr>
                    <td style="padding-right:14px;">
                      <img src="${siteUrl}/assets/fanclub-logo.jpeg" width="48" height="48" alt="" style="display:block; border-radius:50%; border:0;" />
                    </td>
                    <td style="font-family:${FONT_UI}; color:${COLORS.white}; font-size:16px; line-height:1.25;">
                      <strong style="font-weight:700;">Bottwartal Borussen</strong><br />
                      <span style="color:${COLORS.yellow}; font-size:13px;">BVB-Fanclub</span>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>
            <tr>
              <td style="background:${COLORS.yellow}; height:6px; line-height:6px; font-size:0;">&nbsp;</td>
            </tr>
            <tr>
              <td class="card" style="background:${COLORS.white}; border-radius:0 0 14px 14px; padding:36px 32px; font-family:${FONT_UI}; color:${COLORS.text};">
                ${body}
              </td>
            </tr>
            <tr>
              <td style="padding:20px 8px; font-family:${FONT_UI}; color:${COLORS.muted}; font-size:12px; line-height:1.5; text-align:center;">
                Automatische Nachricht der Website
                <a href="${siteUrl}" style="color:${COLORS.muted};">${escapeHtml(siteUrl.replace(/^https?:\/\//, ""))}</a>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;

const button = (href, label) => `
  <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin-top:28px;">
    <tr>
      <td style="background:${COLORS.yellow}; border-radius:10px;">
        <a href="${href}" style="display:inline-block; padding:15px 26px; font-family:${FONT_UI}; font-size:16px; font-weight:700; color:${COLORS.black}; text-decoration:none;">${escapeHtml(label)} &rarr;</a>
      </td>
    </tr>
  </table>`;

const detailRow = (label, valueHtml) => `
  <tr>
    <td style="padding:12px 0; border-top:1px solid ${COLORS.line}; width:110px; vertical-align:top; font-size:13px; color:${COLORS.muted};">${escapeHtml(label)}</td>
    <td style="padding:12px 0; border-top:1px solid ${COLORS.line}; vertical-align:top; font-size:15px; color:${COLORS.text}; word-break:break-word; overflow-wrap:anywhere;">${valueHtml}</td>
  </tr>`;

// Benachrichtigung an den Fanclub: neuer Antrag "Mitglied werden".
const joinRequestMail = ({ name, email, message, siteUrl, receivedAt = new Date() }) => {
  const adminUrl = `${siteUrl}/admin.html#anfragen`;
  const subject = `Neuer Mitgliedsantrag: ${name}`;

  const text = [
    `${name} (${email}) möchte Mitglied bei den Bottwartal Borussen werden.`,
    `Eingegangen: ${formatDate(receivedAt)}`,
    message ? `\nNachricht:\n${message}` : "",
    `\nFreischalten oder ablehnen: ${adminUrl}`,
    "\nTipp: Auf diese Mail antworten schreibt direkt an die Person.",
  ].join("\n");

  const body = `
    <p style="margin:0 0 8px; font-size:13px; font-weight:700; letter-spacing:0.08em; text-transform:uppercase; color:${COLORS.muted};">Neue Anfrage</p>
    <h1 class="title" style="margin:0; font-family:${FONT_DISPLAY}; font-weight:400; font-size:40px; line-height:1.05; text-transform:uppercase; color:${COLORS.black};">${escapeHtml(name)} will dabei sein</h1>
    <p style="margin:16px 0 24px; font-size:16px; line-height:1.55; color:${COLORS.muted};">
      Auf der Website ist ein neuer Antrag auf Mitgliedschaft eingegangen.
    </p>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="font-family:${FONT_UI};">
      ${detailRow("Name", `<strong>${escapeHtml(name)}</strong>`)}
      ${detailRow("E-Mail", `<a href="mailto:${escapeHtml(email)}" style="color:${COLORS.text};">${escapeHtml(email)}</a>`)}
      ${detailRow("Eingegangen", escapeHtml(formatDate(receivedAt)))}
    </table>
    ${
      message
        ? `<div style="margin-top:20px; padding:16px 18px; border-left:4px solid ${COLORS.yellow}; background:${COLORS.paper}; border-radius:0 8px 8px 0; font-size:15px; line-height:1.55; color:${COLORS.text}; white-space:pre-line;">${escapeHtml(message)}</div>`
        : ""
    }
    ${button(adminUrl, "Antrag ansehen")}
    <p style="margin:24px 0 0; font-size:13px; line-height:1.5; color:${COLORS.muted};">
      Im Adminbereich unter „Anfragen“ freischalten oder ablehnen. Wer auf diese Mail antwortet, schreibt direkt an ${escapeHtml(name)}.
    </p>`;

  return {
    subject,
    text,
    html: layout({ siteUrl, preheader: `${name} (${email}) möchte Mitglied werden.`, title: subject, body }),
  };
};

// Nachricht aus dem Kontaktformular (kontakt.html). Antworten geht direkt an die Person.
const contactMail = ({ name, email, message, siteUrl, receivedAt = new Date() }) => {
  const subject = `Kontaktformular: Nachricht von ${name}`;

  const text = [
    `${name} (${email}) hat über das Kontaktformular geschrieben.`,
    `Eingegangen: ${formatDate(receivedAt)}`,
    `\nNachricht:\n${message}`,
    "\nAuf diese Mail antworten schreibt direkt an die Person.",
  ].join("\n");

  const body = `
    <p style="margin:0 0 8px; font-size:13px; font-weight:700; letter-spacing:0.08em; text-transform:uppercase; color:${COLORS.muted};">Kontaktformular</p>
    <h1 class="title" style="margin:0; font-family:${FONT_DISPLAY}; font-weight:400; font-size:40px; line-height:1.05; text-transform:uppercase; color:${COLORS.black};">Nachricht von ${escapeHtml(name)}</h1>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:24px; font-family:${FONT_UI};">
      ${detailRow("Name", `<strong>${escapeHtml(name)}</strong>`)}
      ${detailRow("E-Mail", `<a href="mailto:${escapeHtml(email)}" style="color:${COLORS.text};">${escapeHtml(email)}</a>`)}
      ${detailRow("Eingegangen", escapeHtml(formatDate(receivedAt)))}
    </table>
    <div style="margin-top:20px; padding:16px 18px; border-left:4px solid ${COLORS.yellow}; background:${COLORS.paper}; border-radius:0 8px 8px 0; font-size:15px; line-height:1.55; color:${COLORS.text}; white-space:pre-line;">${escapeHtml(message)}</div>
    <p style="margin:24px 0 0; font-size:13px; line-height:1.5; color:${COLORS.muted};">
      Wer auf diese Mail antwortet, schreibt direkt an ${escapeHtml(name)}.
    </p>`;

  return {
    subject,
    text,
    html: layout({ siteUrl, preheader: `${name} (${email}): ${message.slice(0, 80)}`, title: subject, body }),
  };
};

// --- Mails rund um Tickets und Fahrten ---------------------------------------------
//
// Alle folgenden Mails nutzen dasselbe Gerüst: kleine Überschrift, großer Titel, ein Satz,
// optional Details, eine Tabelle und ein Knopf. Die Texte selbst stehen in features/org.js.

const notice = ({ siteUrl, eyebrow, title, intro, details = [], tableHtml = "", tableText = "", buttonUrl, buttonLabel, footnote = "" }) => {
  const text = [
    title,
    "",
    intro,
    details.length ? "" : null,
    ...details.map(([label, value]) => `${label}: ${value}`),
    tableText ? `\n${tableText}` : null,
    buttonUrl ? `\n${buttonLabel}: ${buttonUrl}` : null,
    footnote ? `\n${footnote}` : null,
  ]
    .filter((line) => line !== null)
    .join("\n");

  const body = `
    <p style="margin:0 0 8px; font-size:13px; font-weight:700; letter-spacing:0.08em; text-transform:uppercase; color:${COLORS.muted};">${escapeHtml(eyebrow)}</p>
    <h1 class="title" style="margin:0; font-family:${FONT_DISPLAY}; font-weight:400; font-size:40px; line-height:1.05; text-transform:uppercase; color:${COLORS.black};">${escapeHtml(title)}</h1>
    <p style="margin:16px 0 24px; font-size:16px; line-height:1.55; color:${COLORS.muted}; white-space:pre-line;">${escapeHtml(intro)}</p>
    ${
      details.length
        ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="font-family:${FONT_UI};">
            ${details.map(([label, value]) => detailRow(label, escapeHtml(value))).join("")}
          </table>`
        : ""
    }
    ${tableHtml}
    ${buttonUrl ? button(buttonUrl, buttonLabel) : ""}
    ${footnote ? `<p style="margin:24px 0 0; font-size:13px; line-height:1.5; color:${COLORS.muted};">${escapeHtml(footnote)}</p>` : ""}`;

  return { subject: title, text, html: layout({ siteUrl, preheader: intro.split("\n")[0], title, body }) };
};

// Info an den Vorstand, wenn ein Mitglied sein Konto selbst gelöscht hat.
const accountDeletedMail = ({ name, email, siteUrl, deletedAt = new Date() }) =>
  notice({
    siteUrl,
    eyebrow: "Konto gelöscht",
    title: `${name} hat das Konto gelöscht`,
    intro: "Ein Mitglied hat sein Konto im Mitgliederbereich selbst gelöscht. Profil, Zusagen, Kartenanträge, Fahrten, Check-ins und Punkte sind mit entfernt.",
    details: [
      ["Name", name],
      ["E-Mail", email],
      ["Gelöscht", formatDate(deletedAt)],
    ],
    footnote: "Falls noch Beiträge offen waren oder die Person in Listen außerhalb der Website steht, bitte dort nachziehen.",
  });

// Tabelle für Listen (Vergabe, Fahrt). columns: [{ label, key }], rows: Objekte.
const listTable = (columns, rows) => {
  if (!rows.length) {
    return {
      html: `<p style="margin:20px 0 0; font-size:15px; color:${COLORS.muted};">Niemand auf der Liste.</p>`,
      text: "Niemand auf der Liste.",
    };
  }

  const cell = (value, head) =>
    `<td style="padding:8px 10px 8px 0; border-top:1px solid ${COLORS.line}; font-size:${head ? 12 : 14}px; ${head ? `color:${COLORS.muted}; font-weight:700; text-transform:uppercase; letter-spacing:0.04em;` : `color:${COLORS.text};`} vertical-align:top;">${escapeHtml(value ?? "")}</td>`;

  const html = `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:20px; font-family:${FONT_UI}; border-collapse:collapse;">
      <tr>${columns.map((column) => cell(column.label, true)).join("")}</tr>
      ${rows.map((row) => `<tr>${columns.map((column) => cell(row[column.key])).join("")}</tr>`).join("")}
    </table>`;

  const text = rows.map((row) => columns.map((column) => `${column.label}: ${row[column.key] ?? ""}`).join(" · ")).join("\n");
  return { html, text };
};

module.exports = { joinRequestMail, contactMail, accountDeletedMail, notice, listTable, escapeHtml };
