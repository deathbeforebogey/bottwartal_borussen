// Vorverkaufstermine des BVB: liest die Tabelle auf bvb.de aus.
// Die Seite enthält die Tabelle als normales HTML (Spalten: Datum, Anstoß, Gegner, Wettbewerb,
// danach je Vorverkaufsphase eine Spalte, z. B. „Mitglieder-Vorverkauf“ und „Freier Vorverkauf“).
// Ändert der BVB den Aufbau, liefert parsePresalePage() eine leere Liste; dann bleibt die
// gespeicherte Liste unverändert (siehe syncPresales in features/org.js).
const { berlinLocalToIso } = require("./time");

const PRESALE_URL = "https://www.bvb.de/de/de/tickets/ticket-informationen/vorverkaufstermine.html";
const TICKETSHOP_URL = "https://www.ticket-onlineshop.com/ols/bvb/de/home/channel/shop/index/";

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—" };

const decode = (text) =>
  String(text)
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&([a-z]+);/gi, (match, name) => ENTITIES[name.toLowerCase()] ?? match);

const cellText = (html) =>
  decode(String(html).replace(/<[^>]*>/g, " "))
    .replace(/%\/?nb%/g, "")
    .replace(/\s+/g, " ")
    .trim();

const phaseOf = (label) => {
  if (/mitglied/i.test(label)) return "members";
  if (/frei/i.test(label)) return "public";
  return "other";
};

const year = (value) => {
  const number = Number(value);
  return number < 100 ? 2000 + number : number;
};

const pad = (value) => String(value).padStart(2, "0");

// "12.10.26, 12 Uhr (6 Tickets pro Mitglied)" -> { startsAt, hasTime, info }
const parseWhen = (text) => {
  const match = text.match(/(\d{1,2})\.(\d{1,2})\.(\d{2,4})(?:\s*,?\s*(\d{1,2})(?:[:.](\d{2}))?\s*Uhr)?/i);
  if (!match) return null;
  const [, day, month, y, hour, minute] = match;
  const hasTime = hour !== undefined;
  const startsAt = berlinLocalToIso(`${year(y)}-${pad(month)}-${pad(day)}T${pad(hasTime ? hour : 0)}:${pad(minute || 0)}`);
  if (!startsAt) return null;
  const info = (text.match(/\(([^)]*)\)/) || [])[1] || "";
  return { startsAt, hasTime, info: info.trim().slice(0, 120) };
};

const parseKickoff = (date, time) => {
  const d = date.match(/(\d{1,2})\.(\d{1,2})\.(\d{2,4})/);
  if (!d) return null;
  const t = time.match(/(\d{1,2})[:.](\d{2})/);
  if (!t) return null;
  return berlinLocalToIso(`${year(d[3])}-${pad(d[2])}-${pad(d[1])}T${pad(t[1])}:${t[2]}`);
};

const slug = (value) =>
  String(value)
    .toLowerCase()
    .replace(/[äöüß]/g, (char) => ({ ä: "ae", ö: "oe", ü: "ue", ß: "ss" })[char])
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

// Liefert je Spiel und Phase einen Eintrag.
const parsePresalePage = (html) => {
  const entries = [];
  const seen = new Set();
  const tables = String(html).match(/<table[\s\S]*?<\/table>/gi) || [];

  for (const table of tables) {
    const rows = (table.match(/<tr[\s\S]*?<\/tr>/gi) || []).map((row) => (row.match(/<t[dh][^>]*>[\s\S]*?<\/t[dh]>/gi) || []).map(cellText));
    if (rows.length < 2) continue;

    const header = rows[0];
    const col = (pattern) => header.findIndex((label) => pattern.test(label));
    const dateCol = col(/^datum/i);
    const timeCol = col(/anstoß|anstoss/i);
    const teamCol = col(/gegner/i);
    const compCol = col(/wettbewerb/i);
    const phaseCols = header.map((label, index) => ({ label, index })).filter(({ label }) => /vorverkauf/i.test(label));
    if (teamCol < 0 || !phaseCols.length) continue;

    for (const cells of rows.slice(1)) {
      const team = cells[teamCol] || "";
      if (!team) continue;
      const venueMatch = team.match(/\((H|A)\)\s*$/i);
      const opponent = team.replace(/\s*\((H|A)\)\s*$/i, "").trim().slice(0, 80);
      const bvbHome = venueMatch ? venueMatch[1].toUpperCase() === "H" : null;
      const competition = (cells[compCol] || "").slice(0, 60);
      const matchDate = dateCol >= 0 ? cells[dateCol] || "" : "";
      const matchTime = timeCol >= 0 ? cells[timeCol] || "" : "";

      for (const { label, index } of phaseCols) {
        const when = parseWhen(cells[index] || "");
        if (!when) continue;
        const phase = phaseOf(label);
        const key = [slug(opponent), venueMatch ? venueMatch[1].toLowerCase() : "x", slug(competition), phase].join("|").slice(0, 200);
        if (seen.has(key)) continue;
        seen.add(key);
        entries.push({
          key,
          opponent,
          bvb_home: bvbHome,
          competition,
          match_label: [matchDate, matchTime].filter((part) => part && !/^tba$/i.test(part)).join(", ") || "Termin offen",
          kickoff: parseKickoff(matchDate, matchTime),
          phase,
          phase_label: label.replace(/\s*-\s*/g, "-").slice(0, 60),
          starts_at: when.startsAt,
          has_time: when.hasTime,
          info: when.info,
        });
      }
    }
  }

  return entries;
};

const fetchPresales = async () => {
  const response = await fetch(PRESALE_URL, {
    signal: AbortSignal.timeout(15000),
    headers: { "User-Agent": "Mozilla/5.0 (compatible; FanclubKalender/1.0)", Accept: "text/html" },
  });
  if (!response.ok) throw new Error(`bvb.de antwortet mit ${response.status}`);
  return parsePresalePage(await response.text());
};

module.exports = { PRESALE_URL, TICKETSHOP_URL, parsePresalePage, fetchPresales };
