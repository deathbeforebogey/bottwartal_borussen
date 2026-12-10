// Startet die Website als Node-Server (lokal mit npm start, auf Render).
// Die Logik steckt in server-core.js; auf Cloudflare läuft sie über worker.js.
const fs = require("node:fs/promises");
const http = require("node:http");
const path = require("node:path");
const { loadEnvFile } = require("./utils/env");

loadEnvFile();

const { configure, handleRequest, checkConfig, runScheduledJobs, runMinuteJobs } = require("./server-core");
const { log } = require("./utils/log");

const ROOT = __dirname;
const PORT = Number(process.env.PORT || 3000);

configure({
  readPublicFile: async (requestedPath) => {
    const absolutePath = path.join(ROOT, requestedPath);

    if (!absolutePath.startsWith(ROOT + path.sep)) {
      throw new Error("Pfad außerhalb des Projektordners.");
    }

    return fs.readFile(absolutePath);
  },
});

const server = http.createServer((request, response) => {
  handleRequest(request, response);
});

server.listen(PORT, () => {
  log("info", `Bottwartal Borussen läuft auf http://127.0.0.1:${PORT}`);
  checkConfig();

  // Automatik nur, wenn ausdrücklich gewünscht (JOBS=1). Auf Cloudflare übernimmt das der
  // Cron-Trigger; lokal soll ein npm start keine Erinnerungs-Mails auslösen.
  if (process.env.JOBS === "1") {
    const run = () => runScheduledJobs().catch((error) => log("error", "Automatik fehlgeschlagen", { error: error.message }));
    setInterval(run, 15 * 60 * 1000);
    run();
    // Vorverkauf-Erinnerungen müssen auf die Minute genau kommen.
    setInterval(() => runMinuteJobs().catch(() => {}), 60 * 1000);
  }
});
