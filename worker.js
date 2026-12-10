// Cloudflare-Workers-Einstieg. Übersetzt zwischen der Fetch-API von Workers und der
// Node-artigen request/response-Schnittstelle, die server-core.js erwartet.
// Öffentliche Dateien kommen aus dem Assets-Ordner (dist/, gebaut von scripts/build-cloudflare.js),
// die Login-Sperre liegt in Supabase (Tabelle rate_limits), damit sie über alle Instanzen gilt.
import core from "./server-core.js";

const { configure, handleRequest, checkConfig, runScheduledJobs, runMinuteJobs, SCHEDULED_STEPS, createDatabaseLimiterStore } = core;

let env;
let configured = false;

const setup = (workerEnv) => {
  env = workerEnv;

  if (configured) return;
  configured = true;

  // Variablen und Secrets dort ablegen, wo der Node-Code sie sucht.
  for (const [key, value] of Object.entries(workerEnv)) {
    if (typeof value === "string" && !process.env[key]) process.env[key] = value;
  }

  configure({
    readPublicFile: async (requestedPath) => {
      const response = await env.ASSETS.fetch(new Request(`https://assets.local${requestedPath}`));

      if (!response.ok) {
        throw new Error(`Datei nicht gefunden: ${requestedPath}`);
      }

      return new Uint8Array(await response.arrayBuffer());
    },
    limiterStore: createDatabaseLimiterStore(),
  });

  checkConfig();
};

const MAX_BODY_BYTES = 100 * 1024;

const toNodeRequest = (request) => {
  const url = new URL(request.url);
  const headers = {};
  request.headers.forEach((value, key) => {
    headers[key] = value;
  });

  return {
    method: request.method,
    url: url.pathname + url.search,
    headers,
    // Cloudflare setzt die echte Besucher-IP; der Header lässt sich von außen nicht fälschen.
    socket: { remoteAddress: request.headers.get("cf-connecting-ip") || "" },
    async *[Symbol.asyncIterator]() {
      if (!request.body) return;
      const reader = request.body.getReader();
      let size = 0;

      while (true) {
        const { done, value } = await reader.read();
        if (done) return;
        size += value.length;
        yield value;
        // server-core prüft die Größe auch; hier zusätzlich nicht endlos weiterlesen.
        if (size > MAX_BODY_BYTES) return;
      }
    },
  };
};

const createNodeResponse = () => {
  const headers = new Map();
  let body = null;
  let finished = false;

  const setHeader = (name, value) => headers.set(name.toLowerCase(), value);

  return {
    statusCode: 200,
    headersSent: false,
    setHeader,
    getHeader: (name) => headers.get(name.toLowerCase()),
    writeHead(status, extraHeaders = {}) {
      this.statusCode = status;
      Object.entries(extraHeaders).forEach(([name, value]) => setHeader(name, value));
      this.headersSent = true;
      return this;
    },
    end(chunk) {
      if (finished) return;
      finished = true;
      this.headersSent = true;
      body = chunk ?? null;
    },
    toResponse() {
      const result = new Headers();
      headers.forEach((value, name) => {
        (Array.isArray(value) ? value : [value]).forEach((item) => result.append(name, String(item)));
      });

      const status = this.statusCode;
      const noBody = status === 204 || status === 304 || (status >= 300 && status < 400 && !body);
      return new Response(noBody ? null : body, { status, headers: result });
    },
  };
};

export default {
  async fetch(request, workerEnv) {
    setup(workerEnv);
    const nodeResponse = createNodeResponse();
    await handleRequest(toNodeRequest(request), nodeResponse);
    return nodeResponse.toResponse();
  },

  // Zwei Cron-Trigger (wrangler.toml), jeder Aufruf mit eigenem Budget von 50 Anfragen nach außen:
  // - "* * * * *": Vorverkauf-Erinnerungen und eine Portion Pushs aus der Warteschlange.
  // - die Schritte der Automatik, je Viertelstunde einer pro Minute (Minute 0 Spielplan,
  //   1 Vorverkaufstermine, 2 Ticket-Erinnerungen, 3 Ticketvergabe … 8 Aufräumen).
  async scheduled(event, workerEnv, context) {
    setup(workerEnv);
    if (event.cron === "* * * * *") {
      context.waitUntil(runMinuteJobs());
      return;
    }
    const step = new Date(event.scheduledTime || Date.now()).getUTCMinutes() % 15;
    if (step < SCHEDULED_STEPS) context.waitUntil(runScheduledJobs(step));
  },
};
