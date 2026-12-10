// Fasst alle Migrationen zu supabase/setup.sql zusammen: npm run db:bundle
// setup.sql bleibt so eine einzige Datei, die man komplett in den Supabase SQL Editor
// einfügen kann. Jede Migration ist mehrfach ausführbar; schon gelaufene schaden nicht.
const fs = require("node:fs");
const path = require("node:path");

const DIR = path.join(__dirname, "..", "supabase", "migrations");
const files = fs.readdirSync(DIR).filter((file) => /^\d{3}_.+\.sql$/.test(file)).sort();

const header = `-- Komplettes Datenbank-Setup für die Bottwartal Borussen.
-- NICHT VON HAND ÄNDERN: entsteht mit "npm run db:bundle" aus supabase/migrations/.
-- Im Supabase Dashboard unter "SQL Editor" einfügen und ausführen.
-- Kann gefahrlos mehrfach ausgeführt werden: Bestehende Daten bleiben erhalten.
-- Enthält: ${files.join(", ")}
`;

const body = files
  .map((file) => `\n-- ============================================================\n-- ${file}\n-- ============================================================\n\n${fs.readFileSync(path.join(DIR, file), "utf8").trim()}\n`)
  .join("");

fs.writeFileSync(path.join(DIR, "..", "setup.sql"), header + body);
console.log(`supabase/setup.sql gebaut aus ${files.length} Migrationen.`);
