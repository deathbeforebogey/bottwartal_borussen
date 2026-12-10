// Kopiert nur die öffentlichen Dateien nach dist/ (Assets-Ordner für Cloudflare Workers).
// So landen server-core.js, .env.local, supabase/ usw. nie im öffentlichen Upload.
const fs = require("node:fs");
const path = require("node:path");
const { PUBLIC_FILES, PUBLIC_DIRS } = require("../server-core");

const ROOT = path.join(__dirname, "..");
const DIST = path.join(ROOT, "dist");

fs.rmSync(DIST, { recursive: true, force: true });
fs.mkdirSync(DIST, { recursive: true });

PUBLIC_FILES.forEach((file) => {
  fs.mkdirSync(path.dirname(path.join(DIST, file)), { recursive: true });
  fs.copyFileSync(path.join(ROOT, file), path.join(DIST, file));
});

PUBLIC_DIRS.forEach((dir) => {
  fs.cpSync(path.join(ROOT, dir), path.join(DIST, dir), {
    recursive: true,
    filter: (source) => !source.endsWith(".DS_Store"),
  });
});

console.log(`dist/ gebaut: ${PUBLIC_FILES.size} Dateien plus ${PUBLIC_DIRS.join(", ")}`);
