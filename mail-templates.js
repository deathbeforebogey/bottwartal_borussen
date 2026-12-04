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

module.exports = { joinRequestMail, escapeHtml };
