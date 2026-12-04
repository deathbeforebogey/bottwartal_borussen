// Startet die Website als Node-Server (lokal mit npm start, auf Render).
// Die Logik steckt in server-core.js; auf Cloudflare läuft sie über worker.js.
const fs = require("node:fs/promises");
const http = require("node:http");
const path = require("node:path");
const { loadEnvFile } = require("./utils/env");

loadEnvFile();

const { configure, handleRequest, checkConfig } = require("./server-core");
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
});
