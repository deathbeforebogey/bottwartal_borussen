// Bereitet den Aufnahmeantrag vor: npm run antrag:vorlage
//
// 1. Macht aus vorlagen/aufnahmeantrag.pdf ein JS-Modul (Base64), damit der Server die Vorlage
//    auf Node und auf Cloudflare Workers gleich lesen kann (Workers haben kein Dateisystem).
//    Die Vorlage ist nicht öffentlich: Nur Admins bekommen sie über /api/admin/applications/template.
// 2. Kopiert pdf-lib für den Browser nach vendor/ (das PDF entsteht im Browser des Admins).
//
// Neue Vorlage? PDF ersetzen und das Skript laufen lassen. Die Positionen der Felder stehen
// in application-pdf.js (FIELDS) und müssen dann neu ausgemessen werden.
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const source = path.join(ROOT, "vorlagen", "aufnahmeantrag.pdf");
const target = path.join(ROOT, "features", "application-template.js");
const base64 = fs.readFileSync(source).toString("base64");

fs.writeFileSync(
  target,
  `// NICHT VON HAND ÄNDERN: entsteht mit "npm run antrag:vorlage" aus vorlagen/aufnahmeantrag.pdf.\nmodule.exports = "${base64}";\n`
);
console.log(`features/application-template.js gebaut (${Math.round(base64.length / 1024)} KB).`);

const library = fs
  .readFileSync(path.join(ROOT, "node_modules", "pdf-lib", "dist", "pdf-lib.min.js"), "utf8")
  .replace(/\n\/\/# sourceMappingURL=.*\s*$/, "\n");
const { version } = require("pdf-lib/package.json");
fs.mkdirSync(path.join(ROOT, "vendor"), { recursive: true });
fs.writeFileSync(path.join(ROOT, "vendor", "pdf-lib.min.js"), `/*! pdf-lib ${version} | MIT License | https://github.com/Hopding/pdf-lib */\n${library}`);
console.log(`vendor/pdf-lib.min.js kopiert (pdf-lib ${version}).`);
