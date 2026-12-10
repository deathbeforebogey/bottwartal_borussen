// Zeit-Hilfen: Der Fanclub denkt in deutscher Ortszeit, die Datenbank speichert UTC.

const TIME_ZONE = "Europe/Berlin";

// Abstand der Berliner Uhr zu UTC in Millisekunden zu einem Zeitpunkt (Sommer-/Winterzeit).
const berlinOffsetMs = (utcMs) => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: TIME_ZONE,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    })
      .formatToParts(new Date(utcMs))
      .filter((part) => part.type !== "literal")
      .map((part) => [part.type, Number(part.value)])
  );
  const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  return asUtc - Math.floor(utcMs / 1000) * 1000;
};

// "2026-12-20T19:30" (Eingabe aus <input type="datetime-local">, Berliner Zeit) -> ISO in UTC.
// Gibt null zurück, wenn der Wert kein gültiges Datum ist.
const berlinLocalToIso = (value) => {
  const match = String(value || "").match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/);
  if (!match) return null;

  const [, year, month, day, hour, minute] = match.map(Number);
  const naive = Date.UTC(year, month - 1, day, hour, minute);
  if (!Number.isFinite(naive)) return null;

  // Zweimal rechnen, damit die Umstellungstage stimmen.
  let utc = naive - berlinOffsetMs(naive);
  utc = naive - berlinOffsetMs(utc);
  return new Date(utc).toISOString();
};

// ISO (UTC) -> "2026-12-20T19:30" in Berliner Zeit, für <input type="datetime-local">.
const isoToBerlinLocal = (iso) => {
  const ms = new Date(iso).getTime();
  if (!Number.isFinite(ms)) return "";
  return new Date(ms + berlinOffsetMs(ms)).toISOString().slice(0, 16);
};

const formatBerlin = (iso, options = { dateStyle: "full", timeStyle: "short" }) =>
  new Intl.DateTimeFormat("de-DE", { timeZone: TIME_ZONE, ...options }).format(new Date(iso));

// Saison im Format "2026/27"; sie beginnt am 1. Juli.
const seasonOf = (value = new Date()) => {
  const date = new Date(value);
  const local = new Date(date.getTime() + berlinOffsetMs(date.getTime()));
  const start = local.getUTCMonth() >= 6 ? local.getUTCFullYear() : local.getUTCFullYear() - 1;
  return `${start}/${String(start + 1).slice(2)}`;
};

module.exports = { TIME_ZONE, berlinLocalToIso, isoToBerlinLocal, formatBerlin, seasonOf };
