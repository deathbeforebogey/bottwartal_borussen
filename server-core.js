// Die eigentliche Website-Logik, unabhängig vom Hoster.
// server.js startet sie als Node-Server (lokal, Render), worker.js auf Cloudflare Workers.
// Plattformabhängig sind nur das Lesen der öffentlichen Dateien und der Speicher für
// die Login-Sperre; beides kommt über configure().
const crypto = require("node:crypto");
const path = require("node:path");
const {
  createSupabaseAdminClient,
  createSupabaseClient,
  createSupabaseClientForSession,
  isSupabaseUnavailable,
} = require("./utils/supabase-node");
const { log } = require("./utils/log");
const { joinRequestMail, contactMail, accountDeletedMail } = require("./mail-templates");
const { sendMail, notifyAddresses } = require("./utils/mailer");
const { TICKETSHOP_URL } = require("./utils/presale");
const { berlinLocalToIso, isoToBerlinLocal } = require("./utils/time");
const { createOrg } = require("./features/org");
const { createApplications } = require("./features/applications");

const platform = {
  // Liest eine öffentliche Datei ("/index.html") und wirft einen Fehler, wenn es sie nicht gibt.
  readPublicFile: async () => {
    throw new Error("readPublicFile ist nicht konfiguriert.");
  },
  limiterStore: null,
};

const configure = (options) => Object.assign(platform, options);

const ACCESS_COOKIE = "bwb_sb_access";
const REFRESH_COOKIE = "bwb_sb_refresh";
const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 7;
const SUPABASE_UNAVAILABLE_MESSAGE =
  "Der Mitglieder-Dienst ist gerade nicht erreichbar. Bitte später erneut versuchen.";

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".webmanifest": "application/manifest+json; charset=utf-8",
};

const IS_PRODUCTION = process.env.NODE_ENV === "production";

// Alles wird von der eigenen Domain geladen: keine Google-Fonts- oder Spielplan-Abrufe
// aus dem Browser, damit keine IP-Adressen von Besuchern an Dritte gehen (DSGVO).
const SECURITY_HEADERS = {
  "Content-Security-Policy": [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "font-src 'self'",
    "img-src 'self' data:",
    "connect-src 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    ...(IS_PRODUCTION ? ["upgrade-insecure-requests"] : []),
  ].join("; "),
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  // Standort nur für den Check-in im Stadion, und nur auf der eigenen Seite.
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(self), payment=(), usb=()",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  ...(IS_PRODUCTION ? { "Strict-Transport-Security": "max-age=31536000; includeSubDomains" } : {}),
};

const send = (response, status, body, headers = {}) => {
  response.writeHead(status, { ...SECURITY_HEADERS, ...headers });
  response.end(body);
};

// API-Antworten enthalten oft persönliche Daten: standardmäßig nicht zwischenspeichern.
const sendJson = (response, status, data, headers = {}) => {
  send(response, status, JSON.stringify(data), {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...headers,
  });
};

const parseCookies = (request) =>
  Object.fromEntries(
    (request.headers.cookie || "")
      .split(";")
      .map((cookie) => cookie.trim())
      .filter(Boolean)
      .map((cookie) => {
        const index = cookie.indexOf("=");
        return [cookie.slice(0, index), decodeURIComponent(cookie.slice(index + 1))];
      })
  );

const MAX_BODY_BYTES = 100 * 1024;

const httpError = (statusCode, message) => Object.assign(new Error(message), { statusCode });

const readJsonBody = async (request) => {
  // Nur echtes JSON annehmen: HTML-Formulare fremder Seiten können kein JSON senden.
  if (!/^application\/json\b/i.test(request.headers["content-type"] || "")) {
    throw httpError(415, "Ungültige Anfrage.");
  }

  const chunks = [];
  let size = 0;

  for await (const chunk of request) {
    size += chunk.length;

    if (size > MAX_BODY_BYTES) {
      throw httpError(413, "Anfrage zu groß.");
    }

    chunks.push(chunk);
  }

  if (!chunks.length) {
    return {};
  }

  try {
    request.jsonBody = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    return request.jsonBody;
  } catch (error) {
    throw httpError(400, "Ungültige Anfrage.");
  }
};

// Schreibende Anfragen nur von der eigenen Seite annehmen (Schutz vor CSRF).
const isSameOrigin = (request) => {
  const origin = request.headers.origin;
  const fetchSite = request.headers["sec-fetch-site"];

  // Moderne Browser verraten, ob die Anfrage von einer fremden Seite stammt.
  if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
    return false;
  }

  if (!origin) {
    return true;
  }

  try {
    return new URL(origin).host === request.headers.host;
  } catch (error) {
    return false;
  }
};

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RSVP_STATUSES = new Set(["yes", "maybe", "no"]);

const getTodayInBerlin = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Berlin" });

// X-Forwarded-For kann jeder Client selbst setzen. Nur hinter einem eigenen Proxy
// (TRUST_PROXY=1 beim Hoster) ist der Header vertrauenswürdig; sonst ließe sich die
// Login-Sperre mit wechselnden Fantasie-IPs umgehen.
const getClientIp = (request) =>
  (process.env.TRUST_PROXY === "1" &&
    String(request.headers["x-forwarded-for"] || "").split(",")[0].trim()) ||
  request.socket.remoteAddress ||
  "";

// Für Logs: "max.mustermann@web.de" -> "ma***@web.de"
const maskEmail = (email = "") => String(email).replace(/^(.{0,2})[^@]*@/, "$1***@");

// Speicher für die Login-Sperre im Arbeitsspeicher (Node-Server). Auf Cloudflare Workers
// gibt es mehrere, kurzlebige Instanzen; dort zählt die Datenbank (createDatabaseLimiterStore).
// add() ändert den Zähler und gibt den neuen Stand zurück, ohne Pause dazwischen.
const createMemoryStore = () => {
  const entries = new Map();

  return {
    add: async (key, delta, windowMs) => {
      const now = Date.now();

      // Alte Einträge gelegentlich aufräumen, damit die Liste nicht wächst.
      if (entries.size > 5000) {
        entries.forEach((entry, mapKey) => {
          if (now > entry.expiresAt) entries.delete(mapKey);
        });
      }

      const entry = entries.get(key);
      const next =
        entry && now <= entry.expiresAt
          ? { count: Math.max(entry.count + delta, 0), expiresAt: entry.expiresAt }
          : { count: Math.max(delta, 0), expiresAt: now + windowMs };
      entries.set(key, next);
      return next.count;
    },
    delete: async (key) => {
      entries.delete(key);
    },
  };
};

// Zählt Versuche je Schlüssel in einem Zeitfenster (Schutz gegen Passwort-Raten).
// Gezählt wird VOR dem Versuch: Erst lesen und später schreiben ließe gleichzeitige
// Anfragen alle durch, weil sie denselben alten Stand sehen.
const createLimiter = (name, maxAttempts, windowMs = 15 * 60 * 1000) => {
  const store = () => (platform.limiterStore ||= createMemoryStore());
  const storeKey = (key) => `limit:${name}:${key}`;

  return {
    // Zählt einen Versuch; true heißt: zu viele, abweisen.
    hit: async (key) => (await store().add(storeKey(key), 1, windowMs)) > maxAttempts,
    // Einen gezählten Versuch zurücknehmen (geglückt oder Störung bei Supabase).
    undo: (key) => store().add(storeKey(key), -1, windowMs),
    clear: (key) => store().delete(storeKey(key)),
  };
};

// Login: 10 Fehlversuche je IP+Konto, 30 je IP (viele Konten durchprobieren),
// 20 je Konto (verteilte Angriffe über viele IPs) in 15 Minuten.
const loginByIpAndEmail = createLimiter("login-ip-email", 10);
const loginByIp = createLimiter("login-ip", 30);
const loginByEmail = createLimiter("login-email", 20);
const passwordChangeByUser = createLimiter("password", 5);
const accountDeleteByUser = createLimiter("account-delete", 5);

const PASSWORD_MIN_LENGTH = 10;
const PASSWORD_MAX_LENGTH = 72;

const validatePassword = (password) => {
  if (password.length < PASSWORD_MIN_LENGTH) {
    return `Das Passwort braucht mindestens ${PASSWORD_MIN_LENGTH} Zeichen.`;
  }

  if (password.length > PASSWORD_MAX_LENGTH) {
    return `Das Passwort darf höchstens ${PASSWORD_MAX_LENGTH} Zeichen haben.`;
  }

  return "";
};

// Anzeigenamen: 2–40 Zeichen, keine Steuerzeichen.
const cleanDisplayName = (value) =>
  String(value || "")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 40);

// Nur Anker, interne Pfade, http(s) und mailto zulassen, keine javascript:-Links.
const isSafeUrl = (url = "") => /^(#|\/(?![/\\])|https?:\/\/|mailto:)/i.test(String(url).trim());

const setAuthCookies = (response, session) => {
  const secure = IS_PRODUCTION ? "; Secure" : "";
  response.setHeader("Set-Cookie", [
    `${ACCESS_COOKIE}=${encodeURIComponent(session.access_token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_MAX_AGE_SECONDS}${secure}`,
    `${REFRESH_COOKIE}=${encodeURIComponent(session.refresh_token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_MAX_AGE_SECONDS}${secure}`,
  ]);
};

const clearAuthCookies = (response) => {
  response.setHeader("Set-Cookie", [
    `${ACCESS_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`,
    `${REFRESH_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`,
  ]);
};

const getSupabaseForRequest = async (request, response) => {
  const cookies = parseCookies(request);
  const accessToken = cookies[ACCESS_COOKIE];
  const refreshToken = cookies[REFRESH_COOKIE];

  if (!accessToken || !refreshToken) {
    return { supabase: createSupabaseClient(), user: null };
  }

  const { supabase, session, error } = await createSupabaseClientForSession(accessToken, refreshToken);

  // Bei einem Supabase-Ausfall die Cookies behalten, damit niemand unnötig ausgeloggt wird.
  if (isSupabaseUnavailable(error)) {
    log("error", "Supabase nicht erreichbar (Session)", { error: error.message });
    throw httpError(503, SUPABASE_UNAVAILABLE_MESSAGE);
  }

  // setSession prüft den Token bereits bei Supabase, session.user ist also verifiziert.
  if (!session?.user) {
    clearAuthCookies(response);
    return { supabase, user: null };
  }

  // Supabase vergibt beim Erneuern einen neuen Refresh-Token; der alte wird ungültig.
  if (session.access_token !== accessToken || session.refresh_token !== refreshToken) {
    setAuthCookies(response, session);
  }

  response.userId = session.user.id;
  return { supabase, user: session.user };
};

// Nur app_metadata ist vertrauenswürdig: user_metadata kann jeder Nutzer selbst ändern.
const isAdminUser = (user) =>
  user?.app_metadata?.role === "admin" || user?.app_metadata?.is_admin === true;

const requireAdmin = async (request, response) => {
  const auth = await getSupabaseForRequest(request, response);

  if (!auth.user) {
    sendJson(response, 401, { error: "Nicht eingeloggt" });
    return null;
  }

  if (!isAdminUser(auth.user)) {
    sendJson(response, 403, { error: "Keine Admin-Berechtigung" });
    return null;
  }

  const admin = createSupabaseAdminClient();

  if (!admin) {
    sendJson(response, 503, {
      error: "SUPABASE_SERVICE_ROLE_KEY fehlt auf dem Server.",
    });
    return null;
  }

  return { ...auth, admin };
};

// Die ID kommt immer aus der URL und muss eine UUID sein.
const getPathId = (pathname, prefix) => {
  const id = pathname.slice(prefix.length).replace(/^\//, "");

  if (!UUID_PATTERN.test(id)) {
    throw httpError(400, "Ungültige ID.");
  }

  return id;
};

const AUDIT_RESOURCES = {
  sections: "Startseiten-Block",
  content: "Texte",
  articles: "Artikel",
  events: "Termin",
  users: "Mitglied",
  requests: "Mitgliedsantrag",
  applications: "Aufnahmeantrag",
  games: "Spiel",
  rounds: "Ticketvergabe",
  trips: "Fahrt",
  points: "Punkte",
  fees: "Beitrag",
  polls: "Abstimmung",
  notify: "Nachricht",
  jobs: "Automatik",
};
const AUDIT_ACTIONS = { POST: "angelegt", PUT: "geändert", DELETE: "gelöscht" };

// Protokolliert jede erfolgreiche Änderung im Adminbereich (wer, was, wann). Passwörter nie.
const writeAuditLog = async ({ admin, user }, request, response, pathname) => {
  const [, , , resource, targetId] = pathname.split("/");
  const body = request.jsonBody || {};
  const details = {};

  if (resource === "users") {
    if (body.role) details.role = body.role;
    if (body.password) details.passwordChanged = true;
    if (Array.isArray(body.functions)) details.functions = body.functions;
  }

  const entry = {
    actor_id: user.id,
    actor_email: user.email,
    action: response.auditAction || AUDIT_ACTIONS[request.method] || request.method,
    target_type: AUDIT_RESOURCES[resource] || resource,
    target_id: targetId || response.auditTargetId || null,
    target_label:
      response.auditLabel ||
      body.title ||
      body.email ||
      (Array.isArray(body.items) ? body.items.map((item) => item.key).join(", ") : "") ||
      "",
    details,
  };

  log("info", `Admin: ${entry.target_type} ${entry.action}`, { by: user.email, target: entry.target_label });

  const { error } = await admin.from("admin_audit_log").insert(entry);

  if (error) {
    log("error", "Protokolleintrag konnte nicht gespeichert werden", { error: error.message });
  }
};

const handleAdminApi = async (request, response, pathname) => {
  if (!pathname.startsWith("/api/admin/")) {
    return false;
  }

  const adminAuth = await requireAdmin(request, response);

  if (!adminAuth) {
    return true;
  }

  await routeAdminRequest(request, response, pathname, adminAuth);

  if (request.method !== "GET" && response.statusCode < 400) {
    await writeAuditLog(adminAuth, request, response, pathname);
  }

  return true;
};

// Details nur ins Server-Log; der Browser bekommt keine Datenbank-Interna zu sehen.
const sendServerError = (response, error, context = "Datenbankfehler") => {
  log("error", context, { error: error.message, code: error.code });
  const missingTable = error.code === "42P01" || error.code === "PGRST205";
  sendJson(response, 500, {
    error: missingTable
      ? "Tabelle fehlt. Bitte supabase/setup.sql in Supabase ausführen."
      : "Speichern oder Laden ist fehlgeschlagen. Details stehen im Server-Log.",
  });
};

// Termin aus dem Formular: Zeitpunkt kommt als "2026-12-20T19:30" (Berliner Zeit).
// Tag, Monat und Uhrzeit als Text füllt die Datenbank selbst (Trigger in Migration 002).
const eventValues = (body) => {
  const startsAt = berlinLocalToIso(body.starts_at);
  const title = String(body.title || "").trim().slice(0, 120);

  if (!startsAt) throw httpError(400, "Bitte Datum und Uhrzeit angeben.");
  if (!title) throw httpError(400, "Der Termin braucht einen Titel.");

  return {
    starts_at: startsAt,
    title,
    description: String(body.description || "").trim().slice(0, 2000),
    location: String(body.location || "").trim().slice(0, 120),
  };
};

const validateSectionBody = (body) => {
  if (!String(body.title || "").trim()) {
    throw httpError(400, "Der Block braucht einen Titel.");
  }

  if (body.button_url && !isSafeUrl(body.button_url)) {
    throw httpError(400, "Button-Link muss mit #, /, https:// oder mailto: beginnen.");
  }
};

// --- Mitgliedsanträge und Einladungslinks ----------------------------------------
//
// Interessenten stellen auf der Startseite einen Antrag. Ein Admin schaltet ihn frei;
// dabei entsteht ein Konto ohne bekanntes Passwort und ein Einladungslink, den der Admin
// z. B. per WhatsApp weitergibt. Über den Link legt das Mitglied sein Passwort selbst fest.
// Derselbe Mechanismus dient zum Zurücksetzen vergessener Passwörter.
//
// In der Datenbank steht nur ein SHA-256-Hash des Links; wer die Tabelle liest, kann
// damit kein Konto übernehmen.

const LINK_LIFETIME_MS = { invite: 14 * 24 * 60 * 60 * 1000, reset: 3 * 24 * 60 * 60 * 1000 };
const REQUEST_RETENTION_DAYS = 90;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const hashToken = (token) => crypto.createHash("sha256").update(String(token)).digest("hex");

// Erzeugt einen neuen Link; ältere Links desselben Kontos werden dabei ungültig.
const createAccountLink = async (admin, userId, purpose) => {
  const token = crypto.randomBytes(32).toString("base64url");
  await admin.from("account_links").delete().eq("user_id", userId);
  const { error } = await admin.from("account_links").insert({
    token_hash: hashToken(token),
    user_id: userId,
    purpose,
    expires_at: new Date(Date.now() + LINK_LIFETIME_MS[purpose]).toISOString(),
  });

  if (error) throw error;

  // Der Token steht hinter dem #: so landet er nie in Server- oder Proxy-Logs.
  return { path: `/willkommen.html#${token}`, purpose, expiresAt: Date.now() + LINK_LIFETIME_MS[purpose] };
};

// Konten von Freigeschalteten bekommen ein zufälliges Passwort, das niemand kennt.
const randomPassword = () => crypto.randomBytes(36).toString("base64url").slice(0, 48);

const isEmailTaken = (error) =>
  error?.code === "email_exists" || /already (been )?registered/i.test(error?.message || "");

const getSiteOrigin = (request) => {
  const proto = IS_PRODUCTION ? "https" : "http";
  return `${proto}://${request.headers.host}`;
};

// Benachrichtigung an den Fanclub (NOTIFY_EMAIL) per Resend, siehe utils/mailer.js.
// Ohne RESEND_API_KEY und NOTIFY_EMAIL passiert nichts; der Antrag ist trotzdem im Adminbereich sichtbar.
const sendNotification = async ({ subject, text, html, replyTo, skip = false }) => {
  if (skip) return;
  await sendMail({ to: notifyAddresses(), subject, text, html, replyTo });
};

// Höchstens 5 Anträge je IP und Stunde.
const joinRequestsByIp = createLimiter("join-ip", 5, 60 * 60 * 1000);
// Höchstens 20 Antrags-Mails am Tag, egal von wie vielen IPs: Das Postfach des Fanclubs
// lässt sich so nicht fluten. Weitere Anträge landen trotzdem im Adminbereich.
const joinMailsPerDay = createLimiter("join-mail", 20, 24 * 60 * 60 * 1000);
// Kontaktformular: höchstens 5 Nachrichten je IP und Stunde, 30 Mails am Tag insgesamt.
const contactByIp = createLimiter("contact-ip", 5, 60 * 60 * 1000);
const contactMailsPerDay = createLimiter("contact-mail", 30, 24 * 60 * 60 * 1000);

// Legt ein Mitgliedskonto ohne bekanntes Passwort an und gibt den Einladungslink zurück.
// Gibt es die Adresse schon, kommt ein 409 mit Hinweis, was stattdessen zu tun ist.
const createInvitedMember = async (admin, { name, email }, alreadyHint = "Schick bei Bedarf unter „Mitglieder“ einen neuen Link.") => {
  const { data: created, error } = await admin.auth.admin.createUser({
    email,
    password: randomPassword(),
    email_confirm: true,
    user_metadata: { display_name: cleanDisplayName(name) || email },
    app_metadata: { role: "member" },
  });

  if (isEmailTaken(error)) {
    throw httpError(409, `Für diese E-Mail gibt es schon ein Konto. ${alreadyHint}`);
  }

  if (error) throw error;

  return createAccountLink(admin, created.user.id, "invite");
};

const getRequestId = (pathname, suffix = "") => {
  const match = pathname.match(new RegExp(`^/api/admin/requests/([^/]+)${suffix}$`));

  if (!match || !UUID_PATTERN.test(match[1])) {
    throw httpError(400, "Ungültige ID.");
  }

  return match[1];
};

const routeAdminRequest = async (request, response, pathname, adminAuth) => {
  const { admin, user: currentUser } = adminAuth;

  if (await applications.handleAdmin(request, response, pathname, adminAuth)) {
    return true;
  }

  if (pathname === "/api/admin/requests" && request.method === "GET") {
    // Alte, liegengebliebene Anträge automatisch löschen (Datensparsamkeit).
    const cutoff = new Date(Date.now() - REQUEST_RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();
    await admin.from("membership_requests").delete().lt("created_at", cutoff);

    const { data, error } = await admin
      .from("membership_requests")
      .select("id, name, email, message, created_at")
      .order("created_at", { ascending: true });

    if (error) {
      sendServerError(response, error);
      return true;
    }

    sendJson(response, 200, data);
    return true;
  }

  if (/^\/api\/admin\/requests\/[^/]+\/approve$/.test(pathname) && request.method === "POST") {
    const id = getRequestId(pathname, "/approve");
    const { data: joinRequest, error: loadError } = await admin
      .from("membership_requests")
      .select("id, name, email")
      .eq("id", id)
      .maybeSingle();

    if (loadError) {
      sendServerError(response, loadError);
      return true;
    }

    if (!joinRequest) {
      sendJson(response, 404, { error: "Antrag nicht gefunden. Vielleicht hat ihn schon jemand bearbeitet." });
      return true;
    }

    const link = await createInvitedMember(admin, joinRequest, "Lehne den Antrag ab und schick bei Bedarf unter „Mitglieder“ einen neuen Link.");
    await admin.from("membership_requests").delete().eq("id", id);

    response.auditAction = "freigeschaltet";
    response.auditLabel = joinRequest.email;
    sendJson(response, 201, { ...link, name: joinRequest.name, email: joinRequest.email });
    return true;
  }

  if (pathname.startsWith("/api/admin/requests/") && request.method === "DELETE") {
    const id = getRequestId(pathname);
    const { data: deleted, error } = await admin.from("membership_requests").delete().eq("id", id).select("email");

    if (error) {
      sendServerError(response, error);
      return true;
    }

    response.auditAction = "abgelehnt";
    response.auditLabel = deleted?.[0]?.email;
    sendJson(response, 200, { ok: true });
    return true;
  }

  // Neuer Einladungs- bzw. Zurücksetzen-Link für ein bestehendes Konto.
  if (/^\/api\/admin\/users\/[^/]+\/link$/.test(pathname) && request.method === "POST") {
    const id = pathname.split("/")[4];

    if (!UUID_PATTERN.test(id)) {
      throw httpError(400, "Ungültige ID.");
    }

    const { data: userData, error: userError } = await admin.auth.admin.getUserById(id);

    if (userError || !userData.user) {
      sendJson(response, 404, { error: "Mitglied nicht gefunden." });
      return true;
    }

    const purpose = userData.user.last_sign_in_at ? "reset" : "invite";
    const link = await createAccountLink(admin, id, purpose);

    response.auditAction = purpose === "invite" ? "eingeladen" : "Link zum Zurücksetzen erstellt";
    response.auditLabel = userData.user.email;
    sendJson(response, 201, {
      ...link,
      name: userData.user.user_metadata?.display_name || "",
      email: userData.user.email,
    });
    return true;
  }

  if (pathname === "/api/admin/audit" && request.method === "GET") {
    const { data, error } = await admin
      .from("admin_audit_log")
      .select("created_at, actor_email, action, target_type, target_label, details")
      .order("created_at", { ascending: false })
      .limit(100);

    if (error) {
      sendServerError(response, error, "Protokoll konnte nicht geladen werden");
      return true;
    }

    sendJson(response, 200, data, { "Cache-Control": "no-store" });
    return true;
  }

  if (pathname === "/api/admin/content" && request.method === "GET") {
    const { data, error } = await admin
      .from("site_content")
      .select("key, label, value")
      .order("key");

    if (error) {
      sendServerError(response, error);
      return true;
    }

    sendJson(response, 200, data, { "Cache-Control": "no-store" });
    return true;
  }

  if (pathname === "/api/admin/sections" && request.method === "GET") {
    const { data, error } = await admin
      .from("site_sections")
      .select("id, sort_order, type, eyebrow, title, body, button_label, button_url, visible, updated_at")
      .order("sort_order", { ascending: true });

    if (error) {
      sendServerError(response, error);
      return true;
    }

    sendJson(response, 200, data, { "Cache-Control": "no-store" });
    return true;
  }

  if (pathname === "/api/admin/sections" && request.method === "POST") {
    const body = await readJsonBody(request);
    validateSectionBody(body);
    const { data, error } = await admin
      .from("site_sections")
      .insert({
        sort_order: Number(body.sort_order || 100),
        type: body.type || "highlight",
        eyebrow: body.eyebrow || "",
        title: body.title,
        body: body.body || "",
        button_label: body.button_label || "",
        button_url: body.button_url || "",
        visible: Boolean(body.visible),
      })
      .select()
      .single();

    if (error) {
      sendServerError(response, error);
      return true;
    }

    sendJson(response, 201, data);
    return true;
  }

  if (pathname.startsWith("/api/admin/sections/") && request.method === "PUT") {
    const id = getPathId(pathname, "/api/admin/sections");
    const body = await readJsonBody(request);
    validateSectionBody(body);
    const { data, error } = await admin
      .from("site_sections")
      .update({
        sort_order: Number(body.sort_order || 100),
        type: body.type || "highlight",
        eyebrow: body.eyebrow || "",
        title: body.title,
        body: body.body || "",
        button_label: body.button_label || "",
        button_url: body.button_url || "",
        visible: Boolean(body.visible),
        updated_at: new Date().toISOString(),
      })
      .eq("id", id)
      .select()
      .single();

    if (error) {
      sendServerError(response, error);
      return true;
    }

    sendJson(response, 200, data);
    return true;
  }

  if (pathname.startsWith("/api/admin/sections/") && request.method === "DELETE") {
    const id = getPathId(pathname, "/api/admin/sections");
    const { data: deleted, error } = await admin.from("site_sections").delete().eq("id", id).select("title");
    response.auditLabel = deleted?.[0]?.title;

    if (error) {
      sendServerError(response, error);
      return true;
    }

    sendJson(response, 200, { ok: true });
    return true;
  }

  if (pathname === "/api/admin/content" && request.method === "PUT") {
    const body = await readJsonBody(request);
    const rows = Array.isArray(body.items) ? body.items : [];
    const { data, error } = await admin
      .from("site_content")
      .upsert(
        rows.map((item) => ({
          key: item.key,
          label: item.label || item.key,
          value: item.value || "",
          updated_at: new Date().toISOString(),
        })),
        { onConflict: "key" }
      )
      .select("key, label, value");

    if (error) {
      sendServerError(response, error);
      return true;
    }

    sendJson(response, 200, data);
    return true;
  }

  if (pathname === "/api/admin/articles" && request.method === "GET") {
    const { data, error } = await admin
      .from("articles")
      .select("id, title, excerpt, body, published, created_at, updated_at")
      .order("created_at", { ascending: false });

    if (error) {
      sendServerError(response, error);
      return true;
    }

    sendJson(response, 200, data, { "Cache-Control": "no-store" });
    return true;
  }

  if (pathname === "/api/admin/articles" && request.method === "POST") {
    const body = await readJsonBody(request);
    const { data, error } = await admin
      .from("articles")
      .insert({
        title: body.title,
        excerpt: body.excerpt,
        body: body.body,
        published: Boolean(body.published),
      })
      .select()
      .single();

    if (error) {
      sendServerError(response, error);
      return true;
    }

    sendJson(response, 201, data);
    return true;
  }

  if (pathname.startsWith("/api/admin/articles/") && request.method === "PUT") {
    const body = await readJsonBody(request);
    const id = getPathId(pathname, "/api/admin/articles");
    const { data, error } = await admin
      .from("articles")
      .update({
        title: body.title,
        excerpt: body.excerpt,
        body: body.body,
        published: Boolean(body.published),
        updated_at: new Date().toISOString(),
      })
      .eq("id", id)
      .select()
      .single();

    if (error) {
      sendServerError(response, error);
      return true;
    }

    sendJson(response, 200, data);
    return true;
  }

  if (pathname.startsWith("/api/admin/articles/") && request.method === "DELETE") {
    const id = getPathId(pathname, "/api/admin/articles");
    const { data: deleted, error } = await admin.from("articles").delete().eq("id", id).select("title");
    response.auditLabel = deleted?.[0]?.title;

    if (error) {
      sendServerError(response, error);
      return true;
    }

    sendJson(response, 200, { ok: true });
    return true;
  }

  if (pathname === "/api/admin/events" && request.method === "GET") {
    const { data, error } = await admin
      .from("member_events")
      .select("id, starts_at, event_date, event_time, title, description, location")
      .order("starts_at", { ascending: true });

    if (error) {
      sendServerError(response, error);
      return true;
    }

    sendJson(response, 200, data.map((event) => ({ ...event, starts_at_local: isoToBerlinLocal(event.starts_at) })), { "Cache-Control": "no-store" });
    return true;
  }

  if (pathname === "/api/admin/events" && request.method === "POST") {
    const body = await readJsonBody(request);
    const { data, error } = await admin
      .from("member_events")
      .insert(eventValues(body))
      .select()
      .single();

    if (error) {
      sendServerError(response, error);
      return true;
    }

    sendJson(response, 201, data);
    return true;
  }

  if (pathname.startsWith("/api/admin/events/") && request.method === "PUT") {
    const body = await readJsonBody(request);
    const id = getPathId(pathname, "/api/admin/events");
    const { data, error } = await admin
      .from("member_events")
      .update(eventValues(body))
      .eq("id", id)
      .select()
      .single();

    if (error) {
      sendServerError(response, error);
      return true;
    }

    sendJson(response, 200, data);
    return true;
  }

  if (pathname.startsWith("/api/admin/events/") && request.method === "DELETE") {
    const id = getPathId(pathname, "/api/admin/events");
    const { data: deleted, error } = await admin.from("member_events").delete().eq("id", id).select("title");
    response.auditLabel = deleted?.[0]?.title;

    if (error) {
      sendServerError(response, error);
      return true;
    }

    sendJson(response, 200, { ok: true });
    return true;
  }

  if (pathname === "/api/admin/users" && request.method === "GET") {
    const { data, error } = await admin.auth.admin.listUsers({ perPage: 1000 });

    if (error) {
      sendServerError(response, error);
      return true;
    }

    // Aufgaben (Vorstand, Ticketwart …) stehen in profiles; fehlt die Spalte noch, ohne sie.
    const profiles = await org.loadProfiles(admin).catch(() => new Map());

    sendJson(
      response,
      200,
      data.users.map((user) => ({
        id: user.id,
        email: user.email,
        displayName: user.user_metadata?.display_name || "",
        created_at: user.created_at,
        last_sign_in_at: user.last_sign_in_at,
        role: user.app_metadata?.role || "member",
        functions: profiles.get(user.id)?.functions || [],
      })),
      { "Cache-Control": "no-store" }
    );
    return true;
  }

  // Konto direkt anlegen (ohne Antrag): Das Mitglied bekommt einen Einladungslink.
  if (pathname === "/api/admin/users" && request.method === "POST") {
    const body = await readJsonBody(request);
    const email = String(body.email || "").trim().toLowerCase();

    if (!EMAIL_PATTERN.test(email) || email.length > 254) {
      sendJson(response, 400, { error: "Bitte eine gültige E-Mail-Adresse eingeben." });
      return true;
    }

    const { data, error } = await admin.auth.admin.createUser({
      email,
      password: randomPassword(),
      email_confirm: true,
      user_metadata: { display_name: cleanDisplayName(body.displayName) || email },
      app_metadata: { role: body.role === "admin" ? "admin" : "member" },
    });

    if (isEmailTaken(error)) {
      sendJson(response, 409, { error: "Für diese E-Mail gibt es schon ein Konto." });
      return true;
    }

    if (error) {
      sendServerError(response, error);
      return true;
    }

    const link = await createAccountLink(admin, data.user.id, "invite");
    response.auditTargetId = data.user.id;

    if (Array.isArray(body.functions) && body.functions.length) {
      await org.setFunctions(admin, data.user.id, body.functions).catch((setError) =>
        log("warn", "Aufgaben konnten nicht gespeichert werden", { error: setError.message })
      );
    }
    sendJson(response, 201, {
      ...link,
      id: data.user.id,
      email: data.user.email,
      name: data.user.user_metadata?.display_name || "",
    });
    return true;
  }

  if (pathname.startsWith("/api/admin/users/") && request.method === "PUT") {
    const id = getPathId(pathname, "/api/admin/users");
    const body = await readJsonBody(request);

    if (body.password) {
      const passwordError = validatePassword(String(body.password));

      if (passwordError) {
        sendJson(response, 400, { error: passwordError });
        return true;
      }
    }

    if (id === currentUser.id && body.role && body.role !== "admin") {
      sendJson(response, 400, { error: "Du kannst dir die Admin-Rolle nicht selbst entziehen." });
      return true;
    }

    const { data: existingUserData, error: getUserError } = await admin.auth.admin.getUserById(id);

    if (getUserError || !existingUserData.user) {
      sendJson(response, 404, { error: "Mitglied nicht gefunden." });
      return true;
    }

    const existingUser = existingUserData.user;
    const updates = {};

    if (body.email) updates.email = body.email;
    if (body.password) updates.password = body.password;
    if (body.role) {
      updates.app_metadata = {
        ...(existingUser.app_metadata || {}),
        role: body.role === "admin" ? "admin" : "member",
      };
    }
    if (Object.prototype.hasOwnProperty.call(body, "displayName")) {
      updates.user_metadata = {
        ...(existingUser.user_metadata || {}),
        display_name: cleanDisplayName(body.displayName) || body.email || existingUser.email,
      };
    }

    const { data, error } = await admin.auth.admin.updateUserById(id, updates);

    if (error) {
      sendServerError(response, error);
      return true;
    }

    // Mitgliederliste und Zusagen zeigen den neuen Namen ebenfalls.
    if (updates.user_metadata?.display_name) {
      await syncDisplayName(admin, id, updates.user_metadata.display_name);
    }

    const functions = Array.isArray(body.functions) ? await org.setFunctions(admin, id, body.functions) : undefined;

    sendJson(response, 200, {
      id: data.user.id,
      email: data.user.email,
      displayName: data.user.user_metadata?.display_name || "",
      role: data.user.app_metadata?.role || "member",
      functions,
    });
    return true;
  }

  if (pathname.startsWith("/api/admin/users/") && request.method === "DELETE") {
    const id = getPathId(pathname, "/api/admin/users");

    if (id === currentUser.id) {
      sendJson(response, 400, { error: "Du kannst dein eigenes Konto nicht löschen." });
      return true;
    }

    const { data: userToDelete } = await admin.auth.admin.getUserById(id);
    response.auditLabel = userToDelete?.user?.email;
    const { error } = await admin.auth.admin.deleteUser(id);

    if (error) {
      sendServerError(response, error);
      return true;
    }

    sendJson(response, 200, { ok: true });
    return true;
  }

  sendJson(response, 404, { error: "Admin-Endpunkt nicht gefunden" });
  return true;
};

// Name in Profil und bisherigen Zusagen nachziehen. Fehlt die Tabelle noch, nur loggen.
const syncDisplayName = async (client, userId, displayName) => {
  const results = await Promise.all([
    client.from("profiles").update({ display_name: displayName, updated_at: new Date().toISOString() }).eq("id", userId),
    client.from("event_rsvps").update({ display_name: displayName }).eq("user_id", userId),
  ]);

  results.forEach(({ error }) => {
    if (error) log("warn", "Anzeigename konnte nicht überall aktualisiert werden", { error: error.message });
  });
};

// Spielplan serverseitig von OpenLigaDB holen und zwischenspeichern.
// So sieht OpenLigaDB nie die IP-Adressen der Besucher.
const BVB_TEAM_ID = 7;
const SEASON_TTL_MS = 10 * 60 * 1000;
const SEASON_LIVE_TTL_MS = 60 * 1000;
const LIVE_WINDOW_MS = 2.5 * 60 * 60 * 1000;
const COMPETITIONS = [
  { key: "bl", shortcut: "bl1", name: "Bundesliga" },
  { key: "pokal", shortcut: "dfb", name: "DFB-Pokal" },
  { key: "cl", shortcut: "ucl", name: "Champions League" },
];
const seasonCache = new Map();

const getBundesligaSeason = (date = new Date()) =>
  date.getMonth() >= 6 ? date.getFullYear() : date.getFullYear() - 1;

const fetchOpenLiga = async (path) => {
  const response = await fetch(`https://api.openligadb.de/${path}`, {
    signal: AbortSignal.timeout(8000),
    headers: { Accept: "application/json" },
  });

  if (!response.ok) {
    throw new Error(`OpenLigaDB ${path}: ${response.status}`);
  }

  const data = await response.json();
  return Array.isArray(data) ? data : [];
};

const cleanText = (value, max) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const teamLabel = (team) => cleanText(team?.shortName || team?.teamName || "offen", 40);
const toGoals = (value) => (Number.isInteger(value) && value >= 0 && value < 100 ? value : null);

// Endstand bzw. aktuellen Zwischenstand aus OpenLigaDB-Daten lesen.
const readScore = (match) => {
  const results = Array.isArray(match.matchResults) ? match.matchResults : [];
  const final = [...results].sort((a, b) => (b.resultOrderID ?? 0) - (a.resultOrderID ?? 0))[0];
  const goals = Array.isArray(match.goals) ? match.goals : [];
  const lastGoal = goals[goals.length - 1];
  const source = match.matchIsFinished ? final || lastGoal : lastGoal || final;
  const home = toGoals(source?.pointsTeam1 ?? source?.scoreTeam1);
  const away = toGoals(source?.pointsTeam2 ?? source?.scoreTeam2);
  return home === null || away === null ? null : { home, away };
};

const normalizeMatch = (match, competition, now) => {
  const kickoff = new Date(match.matchDateTimeUTC || match.matchDateTime).getTime();
  if (!Number.isFinite(kickoff)) return null;

  const bvbHome = match.team1?.teamId === BVB_TEAM_ID;
  let score = readScore(match);
  let status = "upcoming";

  if (match.matchIsFinished) status = "finished";
  else if (kickoff <= now && now - kickoff < LIVE_WINDOW_MS) status = "live";
  else if (kickoff <= now) status = "pending";

  if (status === "upcoming") score = null;
  if (status === "live" && !score) score = { home: 0, away: 0 };

  return {
    id: Number(match.matchID) || 0,
    competition: competition.key,
    competitionName: competition.name,
    round: cleanText(match.group?.groupName, 40).replace(/(\d+)\.\s*/, "$1. "),
    kickoff: new Date(kickoff).toISOString(),
    home: teamLabel(match.team1),
    away: teamLabel(match.team2),
    bvbHome,
    venue: cleanText(match.location?.locationCity || match.location?.locationStadium, 60),
    status,
    score,
  };
};

const loadSeason = async (season = getBundesligaSeason()) => {
  const cached = seasonCache.get(season);
  if (cached && Date.now() - cached.at < cached.ttl) return cached.value;

  const [table, ...competitions] = await Promise.allSettled([
    fetchOpenLiga(`getbltable/bl1/${season}`),
    ...COMPETITIONS.map((competition) => fetchOpenLiga(`getmatchdata/${competition.shortcut}/${season}`)),
  ]);

  if (competitions.every((result) => result.status === "rejected")) {
    // Lieber einen etwas älteren Stand zeigen als gar keinen.
    if (cached) return cached.value;
    throw new Error("Spielplan nicht erreichbar");
  }

  const now = Date.now();
  const matches = competitions
    .flatMap((result, index) =>
      result.status === "fulfilled"
        ? result.value
            .filter((match) => match.team1?.teamId === BVB_TEAM_ID || match.team2?.teamId === BVB_TEAM_ID)
            .map((match) => normalizeMatch(match, COMPETITIONS[index], now))
        : []
    )
    .filter(Boolean)
    .sort((a, b) => a.kickoff.localeCompare(b.kickoff));

  const tableRows = table.status === "fulfilled" ? table.value : [];
  const bvbIndex = tableRows.findIndex((row) => row.teamInfoId === BVB_TEAM_ID);
  const bvbRow = tableRows[bvbIndex];
  const standing =
    bvbRow && Number(bvbRow.matches) > 0
      ? {
          position: bvbIndex + 1,
          points: Number(bvbRow.points) || 0,
          played: Number(bvbRow.matches) || 0,
        }
      : null;

  const value = {
    season: `${season}/${String(season + 1).slice(2)}`,
    updatedAt: new Date(now).toISOString(),
    incomplete: competitions.some((result) => result.status === "rejected"),
    standing,
    matches,
  };

  const hasLive = matches.some((match) => match.status === "live");
  seasonCache.set(season, { at: now, ttl: hasLive ? SEASON_LIVE_TTL_MS : SEASON_TTL_MS, value });
  return value;
};

// Nächstes Spiel über alle Wettbewerbe. Im Sommer ggf. schon die neue Saison.
const loadNextMatch = async () => {
  const season = getBundesligaSeason();
  const pickNext = (data) =>
    data.matches.find(
      (match) => match.status === "upcoming" || match.status === "live"
    );

  let next = pickNext(await loadSeason(season));
  if (!next) {
    try {
      next = pickNext(await loadSeason(season + 1));
    } catch (error) {
      next = null;
    }
  }

  const value = next
    ? {
        home: next.home,
        away: next.away,
        bvbAtHome: next.bvbHome,
        kickoff: next.kickoff,
        competition: next.competitionName,
        round: next.round,
        venue: next.venue,
      }
    : null;

  return { match: value };
};

// Kalenderdatei (RFC 5545) mit allen Spielen der Saison.
const icsEscape = (value) => String(value).replace(/[\;,]/g, (char) => `\\${char}`).replace(/\r?\n/g, "\\n");
const icsDate = (iso) => iso.replace(/[-:]/g, "").replace(/\.\d{3}/, "");
const icsFold = (line) => {
  const chunks = [];
  let rest = line;
  while (Buffer.byteLength(rest) > 73) {
    let cut = 73;
    while (Buffer.byteLength(rest.slice(0, cut)) > 73) cut -= 1;
    chunks.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  chunks.push(rest);
  return chunks.join("\r\n ");
};

const buildSeasonCalendar = (data) => {
  const stamp = icsDate(data.updatedAt);
  const events = data.matches.flatMap((match) => {
    const start = icsDate(match.kickoff);
    const end = icsDate(new Date(new Date(match.kickoff).getTime() + 2 * 60 * 60 * 1000).toISOString());
    const result = match.score && match.status === "finished" ? ` ${match.score.home}:${match.score.away}` : "";
    return [
      "BEGIN:VEVENT",
      `UID:openligadb-${match.id}@bottwartal-borussen`,
      `DTSTAMP:${stamp}`,
      `DTSTART:${start}`,
      `DTEND:${end}`,
      `SUMMARY:${icsEscape(`${match.home} – ${match.away}${result}`)}`,
      `DESCRIPTION:${icsEscape([match.competitionName, match.round].filter(Boolean).join(" · "))}`,
      ...(match.venue ? [`LOCATION:${icsEscape(match.venue)}`] : []),
      "END:VEVENT",
    ];
  });

  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Bottwartal Borussen//Spielplan//DE",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${icsEscape(`BVB Spielplan ${data.season}`)}`,
    "X-WR-TIMEZONE:Europe/Berlin",
    ...events,
    "END:VCALENDAR",
    "",
  ]
    .map(icsFold)
    .join("\r\n");
};

const requireMember = async (request, response) => {
  const auth = await getSupabaseForRequest(request, response);

  if (!auth.user) {
    sendJson(response, 401, { error: "Nicht eingeloggt" });
    return null;
  }

  return auth;
};

// Tickets, Fahrten, Check-in, Punkte, Beiträge, Abstimmungen, Push: features/org.js
const org = createOrg({
  sendJson,
  readJsonBody,
  httpError,
  getSupabaseForRequest,
  isAdminUser,
  sendServerError,
  createSupabaseAdminClient,
  loadSeason,
  writeAuditLog,
  getSiteOrigin,
  SECURITY_HEADERS,
});

const applications = createApplications({
  sendJson,
  send,
  readJsonBody,
  httpError,
  sendServerError,
  createSupabaseAdminClient,
  createLimiter,
  getClientIp,
  getSiteOrigin,
  getTodayInBerlin,
  sendNotification,
  createInvitedMember,
  maskEmail,
  SUPABASE_UNAVAILABLE_MESSAGE,
});

const handleApi = async (request, response, pathname) => {
  const handledAdminApi = await handleAdminApi(request, response, pathname);

  if (handledAdminApi) {
    return true;
  }

  if (await org.handle(request, response, pathname)) {
    return true;
  }

  // Aufnahmeantrag über den persönlichen Link (features/applications.js).
  if (await applications.handlePublic(request, response, pathname)) {
    return true;
  }

  // Antrag "Mitglied werden" von der Startseite.
  if (pathname === "/api/site/join-request" && request.method === "POST") {
    const body = await readJsonBody(request);

    // Verstecktes Feld, das nur Bots ausfüllen: so tun, als hätte alles geklappt.
    if (String(body.website || "").trim()) {
      log("warn", "Antrag von Bot verworfen");
      sendJson(response, 200, { ok: true });
      return true;
    }

    const name = cleanDisplayName(body.name);
    const email = String(body.email || "").trim().toLowerCase();
    const message = String(body.message || "").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").trim().slice(0, 1000);

    if (name.length < 2) {
      sendJson(response, 400, { error: "Bitte gib deinen Namen an." });
      return true;
    }

    if (!EMAIL_PATTERN.test(email) || email.length > 254) {
      sendJson(response, 400, { error: "Bitte gib eine gültige E-Mail-Adresse an." });
      return true;
    }

    const ip = getClientIp(request);

    if (await joinRequestsByIp.hit(ip)) {
      sendJson(response, 429, { error: "Zu viele Anfragen. Bitte versuch es später noch einmal." });
      return true;
    }

    const admin = createSupabaseAdminClient();

    if (!admin) {
      sendJson(response, 503, { error: SUPABASE_UNAVAILABLE_MESSAGE });
      return true;
    }

    // Gibt es zu der Adresse schon einen offenen Antrag, bleibt er unverändert: Sonst könnte
    // jeder, der die Adresse kennt, Name und Nachricht eines fremden Antrags überschreiben.
    // Die Antwort ist dieselbe, damit niemand herausfinden kann, wer schon angefragt hat.
    const { data: inserted, error } = await admin
      .from("membership_requests")
      .upsert({ name, email, message }, { onConflict: "email", ignoreDuplicates: true })
      .select("id");

    if (error) {
      sendServerError(response, error, "Antrag konnte nicht gespeichert werden");
      return true;
    }

    if (!inserted?.length) {
      log("info", "Mitgliedsantrag doppelt, ignoriert", { email: maskEmail(email) });
      sendJson(response, 200, { ok: true });
      return true;
    }

    log("info", "Neuer Mitgliedsantrag", { email: maskEmail(email) });
    // Adressen unter example.com sind Testanträge (npm run check): keine Mail auslösen.
    // Aussehen und Text der Mail: mail-templates.js
    const isTest = email.endsWith("@example.com");
    const tooManyMails = !isTest && (await joinMailsPerDay.hit("all"));

    if (tooManyMails) {
      log("warn", "Mail zum Mitgliedsantrag ausgelassen (Tagesgrenze erreicht)", { email: maskEmail(email) });
    }

    await sendNotification({
      skip: isTest || tooManyMails,
      replyTo: email,
      ...joinRequestMail({ name, email, message, siteUrl: getSiteOrigin(request) }),
    });

    sendJson(response, 200, { ok: true });
    return true;
  }

  // Kontaktformular: wird nicht gespeichert, nur per Mail an den Fanclub geschickt.
  if (pathname === "/api/site/contact" && request.method === "POST") {
    const body = await readJsonBody(request);

    if (String(body.website || "").trim()) {
      log("warn", "Kontaktnachricht von Bot verworfen");
      sendJson(response, 200, { ok: true });
      return true;
    }

    const name = cleanDisplayName(body.name);
    const email = String(body.email || "").trim().toLowerCase();
    const message = String(body.message || "").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").trim().slice(0, 2000);

    if (name.length < 2) {
      sendJson(response, 400, { error: "Bitte gib deinen Namen an." });
      return true;
    }

    if (!EMAIL_PATTERN.test(email) || email.length > 254) {
      sendJson(response, 400, { error: "Bitte gib eine gültige E-Mail-Adresse an." });
      return true;
    }

    if (message.length < 10) {
      sendJson(response, 400, { error: "Bitte schreib uns ein paar Worte mehr." });
      return true;
    }

    if (await contactByIp.hit(getClientIp(request))) {
      sendJson(response, 429, { error: "Zu viele Nachrichten. Bitte versuch es später noch einmal." });
      return true;
    }

    if (await contactMailsPerDay.hit("all")) {
      log("warn", "Kontaktnachricht abgewiesen (Tagesgrenze erreicht)", { email: maskEmail(email) });
      sendJson(response, 429, { error: "Heute sind schon sehr viele Nachrichten eingegangen. Bitte versuch es morgen noch einmal." });
      return true;
    }

    // Die Nachricht wird nirgends gespeichert: Klappt der Versand nicht, ehrlich einen Fehler melden.
    const sent = await sendMail({ to: notifyAddresses(), replyTo: email, ...contactMail({ name, email, message, siteUrl: getSiteOrigin(request) }) });

    if (!sent) {
      sendJson(response, 503, { error: "Deine Nachricht konnte gerade nicht verschickt werden. Bitte versuch es später noch einmal." });
      return true;
    }

    log("info", "Kontaktnachricht verschickt", { email: maskEmail(email) });
    sendJson(response, 200, { ok: true });
    return true;
  }

  // Einladungs- oder Zurücksetzen-Link prüfen, bevor das Formular erscheint.
  if (pathname === "/api/account/link" && (request.method === "POST" || request.method === "PUT")) {
    const body = await readJsonBody(request);
    const token = String(body.token || "");
    const admin = createSupabaseAdminClient();

    if (!admin) {
      sendJson(response, 503, { error: SUPABASE_UNAVAILABLE_MESSAGE });
      return true;
    }

    const { data: link, error: linkError } = token.length >= 20 && token.length <= 100
      ? await admin.from("account_links").select("token_hash, user_id, purpose, expires_at").eq("token_hash", hashToken(token)).maybeSingle()
      : { data: null, error: null };

    if (linkError) {
      sendServerError(response, linkError);
      return true;
    }

    if (!link || new Date(link.expires_at).getTime() < Date.now()) {
      sendJson(response, 410, {
        error: "Dieser Link ist abgelaufen oder wurde schon benutzt. Bitte frag beim Fanclub nach einem neuen Link.",
      });
      return true;
    }

    const { data: userData, error: userError } = await admin.auth.admin.getUserById(link.user_id);

    if (userError || !userData.user) {
      sendJson(response, 410, { error: "Zu diesem Link gibt es kein Konto mehr." });
      return true;
    }

    const account = userData.user;

    // POST: nur prüfen und anzeigen, für wen der Link ist.
    if (request.method === "POST") {
      sendJson(response, 200, {
        purpose: link.purpose,
        email: account.email,
        displayName: account.user_metadata?.display_name || "",
      });
      return true;
    }

    // PUT: Passwort festlegen und direkt einloggen.
    const password = String(body.password || "");
    const passwordError = validatePassword(password);

    if (passwordError) {
      sendJson(response, 400, { error: passwordError });
      return true;
    }

    const { error: updateError } = await admin.auth.admin.updateUserById(account.id, { password });

    if (updateError) {
      sendServerError(response, updateError, "Passwort konnte nicht gesetzt werden");
      return true;
    }

    await admin.from("account_links").delete().eq("user_id", account.id);

    const client = createSupabaseClient();
    const { data: signIn, error: signInError } = await client.auth.signInWithPassword({
      email: account.email,
      password,
    });

    if (signInError || !signIn.session) {
      log("warn", "Anmelden nach Passwort-Festlegung fehlgeschlagen", { error: signInError?.message });
      sendJson(response, 200, { ok: true, authenticated: false });
      return true;
    }

    // Alle anderen Geräte abmelden: Wurde das Konto übernommen, fliegt der Fremde damit raus.
    const { error: signOutError } = await client.auth.signOut({ scope: "others" });

    if (signOutError) {
      log("warn", "Andere Sitzungen konnten nicht beendet werden", { error: signOutError.message });
    }

    setAuthCookies(response, signIn.session);
    response.userId = account.id;
    log("info", link.purpose === "invite" ? "Konto aktiviert" : "Passwort zurückgesetzt", { user: account.id.slice(0, 8) });
    sendJson(response, 200, { ok: true, authenticated: true });
    return true;
  }

  // Für Uptime-Monitoring: prüft, ob die Datenbank erreichbar ist.
  if (pathname === "/api/health" && request.method === "GET") {
    let ok = false;

    try {
      const { error } = await createSupabaseClient()
        .from("site_content")
        .select("key", { head: true, count: "exact" });
      ok = !error;

      if (error) {
        log("error", "Health-Check: Datenbank nicht erreichbar", { error: error.message });
      }
    } catch (error) {
      log("error", "Health-Check: Supabase-Konfiguration fehlt", { error: error.message });
    }

    sendJson(response, ok ? 200 : 503, { ok, database: ok ? "erreichbar" : "nicht erreichbar" }, {
      "Cache-Control": "no-store",
    });
    return true;
  }

  if (pathname === "/api/session" && request.method === "GET") {
    const { user } = await getSupabaseForRequest(request, response);
    const staff = user ? await org.getStaffForUser(user) : null;
    sendJson(response, 200, {
      authenticated: Boolean(user),
      user: user
        ? {
            id: user.id,
            email: user.email,
            displayName: user.user_metadata?.display_name || user.email,
            isAdmin: isAdminUser(user),
            // Aufgaben im Verein und die Bereiche der Verwaltung, die jemand sieht.
            functions: staff.functions,
            areas: staff.areas,
            canManage: isAdminUser(user) || staff.areas.length > 0,
          }
        : null,
    });
    return true;
  }

  if (pathname === "/api/site/content" && request.method === "GET") {
    const supabase = createSupabaseClient();
    const { data, error } = await supabase.from("site_content").select("key, value");

    // Die Startseite zeigt dann ihre eingebauten Standardtexte.
    if (error) {
      log("error", "Seitentexte konnten nicht geladen werden", { error: error.message });
      sendJson(response, 200, {});
      return true;
    }

    sendJson(response, 200, Object.fromEntries(data.map((item) => [item.key, item.value])));
    return true;
  }

  if (pathname === "/api/site/sections" && request.method === "GET") {
    const supabase = createSupabaseClient();
    const { data, error } = await supabase
      .from("site_sections")
      .select("id, sort_order, type, eyebrow, title, body, button_label, button_url")
      .eq("visible", true)
      .order("sort_order", { ascending: true });

    if (error) {
      log("error", "Startseiten-Blöcke konnten nicht geladen werden", { error: error.message });
      sendJson(response, 200, []);
      return true;
    }

    sendJson(response, 200, data);
    return true;
  }

  if (pathname === "/api/site/articles" && request.method === "GET") {
    const supabase = createSupabaseClient();
    const { data, error } = await supabase
      .from("articles")
      .select("id, title, excerpt, body, created_at")
      .eq("published", true)
      .order("created_at", { ascending: false })
      .limit(6);

    if (error) {
      log("error", "Artikel konnten nicht geladen werden", { error: error.message });
      sendJson(response, 503, { error: "Meldungen konnten nicht geladen werden." });
      return true;
    }

    sendJson(response, 200, data, { "Cache-Control": "no-store" });
    return true;
  }

  if (pathname === "/api/login" && request.method === "POST") {
    const body = await readJsonBody(request);
    const email = String(body.email || body.username || "").trim().toLowerCase();
    const password = String(body.password || "");
    const ip = getClientIp(request);
    const limitKey = `${ip}|${email}`;

    if (!email || !password || email.length > 254 || password.length > 200) {
      sendJson(response, 400, { error: "Bitte E-Mail und Passwort eingeben." });
      return true;
    }

    // Jeder Versuch zählt sofort; ein geglückter wird danach wieder abgezogen.
    const blocked = await Promise.all([loginByIpAndEmail.hit(limitKey), loginByIp.hit(ip), loginByEmail.hit(email)]);
    const undoAttempt = () => Promise.all([loginByIpAndEmail.undo(limitKey), loginByIp.undo(ip), loginByEmail.undo(email)]);

    if (blocked.some(Boolean)) {
      log("warn", "Login gesperrt (zu viele Fehlversuche)", { email: maskEmail(email), ip });
      sendJson(response, 429, {
        error: "Zu viele Fehlversuche. Bitte warte 15 Minuten und versuche es dann erneut.",
      });
      return true;
    }

    let result;

    try {
      result = await createSupabaseClient().auth.signInWithPassword({ email, password });
    } catch (error) {
      await undoAttempt();
      log("error", "Login fehlgeschlagen: Supabase-Konfiguration", { error: error.message });
      sendJson(response, 503, { error: SUPABASE_UNAVAILABLE_MESSAGE });
      return true;
    }

    const { data, error } = result;

    if (isSupabaseUnavailable(error)) {
      await undoAttempt();
      log("error", "Login fehlgeschlagen: Supabase nicht erreichbar", { error: error.message });
      sendJson(response, 503, { error: SUPABASE_UNAVAILABLE_MESSAGE });
      return true;
    }

    if (error || !data.session) {
      log("warn", "Login abgelehnt", { email: maskEmail(email), ip, reason: error?.message });
      sendJson(response, 401, { error: "E-Mail oder Passwort ist falsch." });
      return true;
    }

    await Promise.all([loginByIpAndEmail.clear(limitKey), loginByIp.undo(ip), loginByEmail.undo(email)]);
    setAuthCookies(response, data.session);
    log("info", "Login erfolgreich", { user: data.user.id.slice(0, 8) });
    sendJson(response, 200, { authenticated: true });
    return true;
  }

  if (pathname === "/api/logout" && request.method === "POST") {
    // Auch wenn Supabase gerade nicht erreichbar ist: lokal immer ausloggen.
    try {
      const { supabase } = await getSupabaseForRequest(request, response);
      await supabase.auth.signOut();
    } catch (error) {
      log("warn", "Abmelden bei Supabase fehlgeschlagen", { error: error.message });
    }

    clearAuthCookies(response);
    sendJson(response, 200, { authenticated: false });
    return true;
  }

  if (pathname === "/api/member/terms" && request.method === "GET") {
    const { supabase, user } = await getSupabaseForRequest(request, response);

    if (!user) {
      sendJson(response, 401, { error: "Nicht eingeloggt" });
      return true;
    }

    // Vergangene Termine ausblenden.
    const { data, error } = await supabase
      .from("member_events")
      .select("id, starts_at, event_date, day, month, event_time, title, description, location")
      .gte("event_date", getTodayInBerlin())
      .order("starts_at", { ascending: true });

    if (error) {
      log("error", "Termine konnten nicht geladen werden", { error: error.message });
      sendJson(response, 500, { error: "Termine konnten nicht geladen werden." });
      return true;
    }

    // Fehlt die Tabelle event_rsvps noch, werden die Termine trotzdem angezeigt.
    const { data: rsvpData, error: rsvpError } = data.length
      ? await supabase
          .from("event_rsvps")
          .select("event_id, user_id, display_name, status, comment")
          .in("event_id", data.map((event) => event.id))
          .order("updated_at", { ascending: true })
      : { data: [], error: null };

    if (rsvpError) {
      log("warn", "Zusagen konnten nicht geladen werden", { error: rsvpError.message });
    }

    const rsvps = rsvpError ? [] : rsvpData;

    // Namen aktuell aus den Profilen; der in der Zusage gespeicherte Name ist nur Ersatz.
    const { data: profileRows } = rsvps.length
      ? await supabase.from("profiles").select("id, display_name").in("id", [...new Set(rsvps.map((rsvp) => rsvp.user_id))])
      : { data: [] };
    const names = new Map((profileRows || []).map((profile) => [profile.id, profile.display_name]));

    sendJson(
      response,
      200,
      data.map((event) => ({
        id: event.id,
        date: event.event_date,
        day: event.day,
        month: event.month,
        time: event.event_time,
        startsAt: event.starts_at,
        location: event.location || "",
        title: event.title,
        description: event.description,
        rsvpEnabled: !rsvpError,
        rsvps: rsvps
          .filter((rsvp) => rsvp.event_id === event.id)
          .map((rsvp) => ({
            name: names.get(rsvp.user_id) || rsvp.display_name,
            status: rsvp.status,
            comment: rsvp.comment,
            isMe: rsvp.user_id === user.id,
          })),
      })),
      { "Cache-Control": "no-store" }
    );
    return true;
  }

  const rsvpMatch = pathname.match(/^\/api\/member\/terms\/([^/]+)\/rsvp$/);

  if (rsvpMatch && request.method === "PUT") {
    const { supabase, user } = await getSupabaseForRequest(request, response);

    if (!user) {
      sendJson(response, 401, { error: "Nicht eingeloggt" });
      return true;
    }

    const eventId = rsvpMatch[1];
    const body = await readJsonBody(request);
    const status = String(body.status || "");
    const comment = String(body.comment || "").trim().slice(0, 300);

    if (!UUID_PATTERN.test(eventId) || !RSVP_STATUSES.has(status)) {
      sendJson(response, 400, { error: "Ungültige Angaben." });
      return true;
    }

    // Läuft mit der Session des Mitglieds: RLS erlaubt nur die eigene Antwort.
    const { error } = await supabase.from("event_rsvps").upsert(
      {
        event_id: eventId,
        user_id: user.id,
        display_name: user.user_metadata?.display_name || user.email,
        status,
        comment,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "event_id,user_id" }
    );

    if (error) {
      log("error", "Zusage konnte nicht gespeichert werden", { error: error.message, event: eventId });
      sendJson(response, 500, { error: "Antwort konnte nicht gespeichert werden." });
      return true;
    }

    log("info", "Zusage gespeichert", { user: user.id.slice(0, 8), event: eventId, status });
    sendJson(response, 200, { ok: true });
    return true;
  }

  if (pathname === "/api/site/season" && request.method === "GET") {
    try {
      sendJson(response, 200, await loadSeason(), { "Cache-Control": "public, max-age=60" });
    } catch (error) {
      log("warn", "Spielplan nicht verfügbar", { error: error.message });
      sendJson(response, 503, { error: "Spielplan gerade nicht erreichbar." });
    }
    return true;
  }

  if (pathname === "/api/site/season.ics" && request.method === "GET") {
    try {
      const data = await loadSeason();
      response.writeHead(200, {
        ...SECURITY_HEADERS,
        "Content-Type": "text/calendar; charset=utf-8",
        "Content-Disposition": `attachment; filename="bvb-spielplan-${data.season.replace("/", "-")}.ics"`,
        "Cache-Control": "public, max-age=600",
      });
      response.end(buildSeasonCalendar(data));
    } catch (error) {
      log("warn", "Kalender nicht verfügbar", { error: error.message });
      sendJson(response, 503, { error: "Spielplan gerade nicht erreichbar." });
    }
    return true;
  }

  // Kurzer Weg zum BVB-Ticketshop: Ziel der Vorverkaufs-Benachrichtigungen (der Service Worker
  // öffnet nur Adressen dieser Seite).
  if (pathname === "/ticketshop" && request.method === "GET") {
    response.writeHead(302, { ...SECURITY_HEADERS, Location: TICKETSHOP_URL, "Cache-Control": "no-store" });
    response.end();
    return true;
  }

  if (pathname === "/api/site/next-match" && request.method === "GET") {
    try {
      sendJson(response, 200, await loadNextMatch(), { "Cache-Control": "public, max-age=300" });
    } catch (error) {
      log("warn", "Nächstes Spiel nicht verfügbar", { error: error.message });
      sendJson(response, 503, { error: "Spielplan gerade nicht erreichbar." });
    }
    return true;
  }

  // Mitgliederliste: Anzeigename, Aufgaben und Fanclub-Angaben aus dem Profil, keine E-Mail-Adressen.
  if (pathname === "/api/member/roster" && request.method === "GET") {
    const auth = await requireMember(request, response);
    if (!auth) return true;

    // Ältere Datenbanken haben die neueren Spalten noch nicht: dann mit weniger Angaben.
    const columnSets = ["id, display_name, functions, club_since, founding_member", "id, display_name, functions", "id, display_name"];
    let data = null;
    let error = null;
    for (const columns of columnSets) {
      ({ data, error } = await auth.supabase.from("profiles").select(columns).order("display_name", { ascending: true }));
      if (!error) break;
    }

    if (error) {
      log("error", "Mitgliederliste konnte nicht geladen werden", { error: error.message });
      sendJson(response, 503, { error: "Die Mitgliederliste ist noch nicht eingerichtet." });
      return true;
    }

    sendJson(
      response,
      200,
      data.map((profile) => ({
        name: profile.display_name,
        functions: (profile.functions || []).map((fn) => org.FUNCTION_LABELS[fn]).filter(Boolean),
        clubSince: profile.club_since || null,
        foundingMember: Boolean(profile.founding_member),
        isMe: profile.id === auth.user.id,
      }))
    );
    return true;
  }

  if (pathname === "/api/member/profile" && request.method === "PUT") {
    const auth = await requireMember(request, response);
    if (!auth) return true;

    const body = await readJsonBody(request);
    const displayName = cleanDisplayName(body.displayName);

    if (displayName.length < 2) {
      sendJson(response, 400, { error: "Der Anzeigename braucht mindestens 2 Zeichen." });
      return true;
    }

    // Beitrittsjahr im Fanclub: leer oder ein Jahr bis heute.
    const rawSince = String(body.clubSince ?? "").trim();
    const clubSince = rawSince ? Number(rawSince) : null;
    if (clubSince !== null && (!Number.isInteger(clubSince) || clubSince < 1900 || clubSince > new Date().getFullYear())) {
      sendJson(response, 400, { error: "Bitte ein gültiges Jahr für „Mitglied seit“ eintragen." });
      return true;
    }
    const foundingMember = Boolean(body.foundingMember);

    const { error } = await auth.supabase.auth.updateUser({ data: { display_name: displayName } });

    if (error) {
      log("error", "Profil konnte nicht gespeichert werden", { error: error.message });
      sendJson(response, 500, { error: "Profil konnte nicht gespeichert werden." });
      return true;
    }

    // Mit der Session des Mitglieds: RLS und Spaltenrechte erlauben nur die eigenen Angaben.
    await syncDisplayName(auth.supabase, auth.user.id, displayName);
    const { error: clubError } = await auth.supabase
      .from("profiles")
      .update({ club_since: clubSince, founding_member: foundingMember, updated_at: new Date().toISOString() })
      .eq("id", auth.user.id);

    if (clubError) {
      log("error", "Fanclub-Angaben konnten nicht gespeichert werden", { error: clubError.message });
      sendJson(response, 500, { error: "Name gespeichert, „Mitglied seit“ aber nicht. Ist Migration 009 eingespielt?" });
      return true;
    }

    log("info", "Profil geändert", { user: auth.user.id.slice(0, 8) });
    sendJson(response, 200, { displayName, clubSince, foundingMember });
    return true;
  }

  if (pathname === "/api/member/password" && request.method === "PUT") {
    const auth = await requireMember(request, response);
    if (!auth) return true;

    const userKey = auth.user.id;
    const body = await readJsonBody(request);
    const currentPassword = String(body.currentPassword || "");
    const newPassword = String(body.newPassword || "");
    const passwordError = validatePassword(newPassword);

    if (passwordError) {
      sendJson(response, 400, { error: passwordError });
      return true;
    }

    if (newPassword === currentPassword) {
      sendJson(response, 400, { error: "Das neue Passwort muss sich vom alten unterscheiden." });
      return true;
    }

    if (await passwordChangeByUser.hit(userKey)) {
      sendJson(response, 429, { error: "Zu viele Versuche. Bitte warte 15 Minuten." });
      return true;
    }

    // Altes Passwort bestätigen lassen: Ein offen gelassenes Gerät reicht nicht zum Kontoübernehmen.
    const verifier = createSupabaseClient();
    const { error: verifyError } = await verifier.auth.signInWithPassword({
      email: auth.user.email,
      password: currentPassword,
    });

    if (isSupabaseUnavailable(verifyError)) {
      await passwordChangeByUser.undo(userKey);
      throw httpError(503, SUPABASE_UNAVAILABLE_MESSAGE);
    }

    if (verifyError) {
      sendJson(response, 400, { error: "Das aktuelle Passwort stimmt nicht." });
      return true;
    }

    const { error } = await auth.supabase.auth.updateUser({ password: newPassword });

    if (error) {
      log("error", "Passwort konnte nicht geändert werden", { error: error.message });
      sendJson(response, 500, { error: "Passwort konnte nicht geändert werden." });
      return true;
    }

    // Alle anderen Geräte abmelden (auch die eben zur Prüfung erzeugte Sitzung).
    const { error: signOutError } = await auth.supabase.auth.signOut({ scope: "others" });

    if (signOutError) {
      log("warn", "Andere Sitzungen konnten nicht beendet werden", { error: signOutError.message });
    }

    await passwordChangeByUser.clear(userKey);
    log("info", "Passwort geändert", { user: auth.user.id.slice(0, 8) });
    sendJson(response, 200, { ok: true });
    return true;
  }

  // Eigenes Konto löschen. Profil, Zusagen, Anträge, Check-ins, Punkte, Beiträge und
  // Push-Abos hängen per "on delete cascade" am Konto und verschwinden mit.
  if (pathname === "/api/member/account/delete" && request.method === "POST") {
    const auth = await requireMember(request, response);
    if (!auth) return true;

    const userKey = auth.user.id;
    const body = await readJsonBody(request);
    const password = String(body.password || "");

    if (body.confirm !== "LÖSCHEN") {
      sendJson(response, 400, { error: "Bitte tippe LÖSCHEN zur Bestätigung ein." });
      return true;
    }

    if (await accountDeleteByUser.hit(userKey)) {
      sendJson(response, 429, { error: "Zu viele Versuche. Bitte warte 15 Minuten." });
      return true;
    }

    // Passwort bestätigen lassen: Ein offen gelassenes Gerät reicht nicht zum Löschen.
    const { error: verifyError } = await createSupabaseClient().auth.signInWithPassword({
      email: auth.user.email,
      password,
    });

    if (isSupabaseUnavailable(verifyError)) {
      await accountDeleteByUser.undo(userKey);
      throw httpError(503, SUPABASE_UNAVAILABLE_MESSAGE);
    }

    if (verifyError) {
      sendJson(response, 400, { error: "Das Passwort stimmt nicht." });
      return true;
    }

    const admin = createSupabaseAdminClient();

    // Der letzte Admin darf nicht gehen, sonst kann niemand mehr den Verein verwalten.
    if (isAdminUser(auth.user)) {
      const { data: list, error: listError } = await admin.auth.admin.listUsers({ perPage: 1000 });
      if (listError) throw listError;
      const otherAdmins = list.users.filter((user) => user.id !== auth.user.id && isAdminUser(user));

      if (!otherAdmins.length) {
        sendJson(response, 409, { error: "Du bist der einzige Admin. Mach erst ein anderes Mitglied zum Admin, dann kannst du dein Konto löschen." });
        return true;
      }
    }

    const name = auth.user.user_metadata?.display_name || auth.user.email;
    const { error: deleteError } = await admin.auth.admin.deleteUser(auth.user.id);

    if (deleteError) {
      sendServerError(response, deleteError, "Konto konnte nicht gelöscht werden");
      return true;
    }

    // Alten Mitgliedsantrag gleich mit entfernen (Datensparsamkeit).
    const { error: requestError } = await admin.from("membership_requests").delete().eq("email", auth.user.email.toLowerCase());
    if (requestError) log("warn", "Mitgliedsantrag nach Kontolöschung nicht entfernt", { error: requestError.message });

    await accountDeleteByUser.clear(userKey);
    clearAuthCookies(response);
    log("info", "Konto vom Mitglied gelöscht", { user: auth.user.id.slice(0, 8) });

    await sendNotification({
      skip: auth.user.email.endsWith("@example.com"),
      ...accountDeletedMail({ name, email: auth.user.email, siteUrl: getSiteOrigin(request) }),
    });

    sendJson(response, 200, { ok: true });
    return true;
  }

  if (pathname.startsWith("/api/")) {
    sendJson(response, 404, { error: "API-Endpunkt nicht gefunden" });
    return true;
  }

  return false;
};

// Nur diese Dateien sind öffentlich. Alles andere (.env.local, .git, server.js, ...) bleibt verborgen.
const PUBLIC_FILES = new Set([
  "/index.html",
  "/login.html",
  "/members.html",
  "/admin.html",
  "/impressum.html",
  "/datenschutz.html",
  "/kontakt.html",
  "/kontakt.js",
  "/404.html",
  "/spielplan.html",
  "/willkommen.html",
  "/willkommen.js",
  "/antrag.html",
  "/antrag.js",
  "/signature-pad.js",
  "/application-pdf.js",
  "/vendor/pdf-lib.min.js",
  "/app.css",
  "/scoreboard.js",
  "/spielplan.js",
  "/script.js",
  "/nav.js",
  "/auth.js",
  "/members.js",
  "/members-org.js",
  "/admin.js",
  "/admin-org.js",
  "/sw.js",
  "/manifest.webmanifest",
]);
const PUBLIC_DIRS = ["/assets/"];

const isPublicPath = (requestedPath) =>
  PUBLIC_FILES.has(requestedPath) || PUBLIC_DIRS.some((dir) => requestedPath.startsWith(dir));

const serveStatic = async (request, response, pathname) => {
  let requestedPath;

  try {
    requestedPath = path.posix.normalize(decodeURIComponent(pathname === "/" ? "/index.html" : pathname === "/spielplan" ? "/spielplan.html" : pathname));
  } catch (error) {
    send(response, 400, "Bad request", { "Content-Type": "text/plain; charset=utf-8" });
    return;
  }

  if (!isPublicPath(requestedPath) || requestedPath.includes("..")) {
    await sendNotFound(response);
    return;
  }

  if (requestedPath === "/members.html" || requestedPath === "/admin.html") {
    const { user } = await getSupabaseForRequest(request, response);

    const canEnter =
      user && (requestedPath === "/members.html" || isAdminUser(user) || (await org.getStaffForUser(user)).areas.length > 0);

    if (canEnter) {
      const file = await platform.readPublicFile(requestedPath);
      send(response, 200, file, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      return;
    }

    send(response, 302, "", { Location: `/login.html?next=${encodeURIComponent(requestedPath)}` });
    return;
  }

  try {
    const file = await platform.readPublicFile(requestedPath);
    const extension = path.posix.extname(requestedPath);
    const contentType = mimeTypes[extension] || "application/octet-stream";
    // Schriften und Bilder ändern sich praktisch nie; HTML, CSS und JS immer neu prüfen.
    const cacheControl = [".woff2", ".jpeg", ".jpg", ".png", ".svg", ".ico"].includes(extension)
      ? "public, max-age=604800"
      : "no-cache";
    // Logo und Schriften dürfen auch außerhalb der Seite geladen werden (Bilder in E-Mails).
    const crossOrigin = requestedPath.startsWith("/assets/") ? { "Cross-Origin-Resource-Policy": "cross-origin" } : {};
    send(response, 200, file, { "Content-Type": contentType, "Cache-Control": cacheControl, ...crossOrigin });
  } catch (error) {
    await sendNotFound(response);
  }
};

const sendNotFound = async (response) => {
  try {
    const page = await platform.readPublicFile("/404.html");
    send(response, 404, page, { "Content-Type": "text/html; charset=utf-8" });
  } catch (error) {
    send(response, 404, "Not found", { "Content-Type": "text/plain; charset=utf-8" });
  }
};

const isPageOrApi = (pathname) => pathname.startsWith("/api/") || pathname === "/" || pathname.endsWith(".html");

// Bearbeitet eine Anfrage im Node-Stil (request/response). Unter Node kommen die echten
// Objekte von node:http, auf Cloudflare baut worker.js gleichwertige Hüllen.
const handleRequest = async (request, response) => {
  const startedAt = Date.now();
  const { pathname } = new URL(request.url, `http://${request.headers.host}`);

  try {
    if (pathname.startsWith("/api/") && request.method !== "GET" && !isSameOrigin(request)) {
      sendJson(response, 403, { error: "Anfrage von fremder Seite abgelehnt." });
      return;
    }

    const handled = await handleApi(request, response, pathname);

    if (!handled) {
      await serveStatic(request, response, pathname);
    }
  } catch (error) {
    if (response.headersSent) {
      log("error", "Fehler nach dem Senden der Antwort", { path: pathname, error: error.message });
      response.end();
      return;
    }

    const status = error.statusCode || 500;

    if (!error.statusCode) {
      log("error", "Unerwarteter Serverfehler", { path: pathname, error: error.stack || error.message });
    }

    const message = error.statusCode ? error.message : "Serverfehler. Bitte später erneut versuchen.";

    if (pathname.startsWith("/api/")) {
      sendJson(response, status, { error: message });
    } else {
      send(response, status, message, { "Content-Type": "text/plain; charset=utf-8" });
    }
  } finally {
    // Ein Log-Eintrag pro Seiten- und API-Aufruf; CSS, JS und Bilder nur bei Fehlern.
    if (isPageOrApi(pathname) || response.statusCode >= 400) {
      log(response.statusCode >= 500 ? "error" : "info", `${request.method} ${pathname}`, {
        status: response.statusCode,
        ms: Date.now() - startedAt,
        user: response.userId?.slice(0, 8),
      });
    }
  }
};

// Beim Start einmal melden, wenn Zugangsdaten fehlen.
const checkConfig = () => {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY) {
    log("error", "Supabase URL oder Publishable Key fehlt. Login und Mitgliederbereich funktionieren nicht.");
  }

  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) {
    log("warn", "SUPABASE_SERVICE_ROLE_KEY fehlt. Der Adminbereich funktioniert nicht.");
  }

  if (!process.env.SITE_URL) {
    log("warn", "SITE_URL fehlt. Links in automatischen Mails (Cron) zeigen dann ins Leere.");
  }

  if (process.env.MAIL_MODE !== "live") {
    log("info", "Mail-Testmodus: Alle Mails gehen nur an NOTIFY_EMAIL (MAIL_MODE=live schaltet echte Mails ein).");
  }
};

// Automatik (Erinnerungen, Vergabe, Listen per Mail). Läuft auf Cloudflare per Cron
// (wrangler.toml), dort ein Schritt pro Aufruf (only = 0 … SCHEDULED_STEPS - 1);
// unter Node mit JOBS=1 alle 15 Minuten komplett (server.js).
const runScheduledJobs = (only = null) => org.runScheduledJobs((process.env.SITE_URL || "").replace(/\/$/, ""), { only });
const SCHEDULED_STEPS = org.SCHEDULED_STEPS;
// Jede Minute: Vorverkauf-Erinnerungen (15 und 2 Minuten vor Start) und Pushs verschicken.
const runMinuteJobs = () => org.runMinuteJobs();

// Login-Sperre in Supabase (Tabelle rate_limits) für Cloudflare: Dort gibt es mehrere Instanzen
// ohne gemeinsamen Speicher, und KV erlaubt im Gratis-Plan nur 1.000 Schreibvorgänge am Tag.
// Kann Supabase nicht antworten, zählt die Instanz im Speicher weiter, statt Logins zu blockieren.
const createDatabaseLimiterStore = () => {
  const fallback = createMemoryStore();
  const attempt = async (action, backup) => {
    const admin = createSupabaseAdminClient();
    if (!admin) return backup();
    try {
      return await action(admin);
    } catch (error) {
      log("warn", "Login-Sperre: Datenbank nicht erreichbar", { error: error.message });
      return backup();
    }
  };
  const fail = (error) => {
    if (error) throw error;
  };
  // Schlüssel enthalten IP und E-Mail; in der Datenbank steht nur ihr Hash.
  const hashed = (key) => crypto.createHash("sha256").update(key).digest("hex");

  return {
    // Zählen und neuen Stand lesen in einer Anweisung (Funktion aus Migration 010).
    add: (key, delta, windowMs) =>
      attempt(async (admin) => {
        const { data, error } = await admin.rpc("rate_limit_add", {
          p_key: hashed(key),
          p_delta: delta,
          p_window_seconds: Math.ceil(windowMs / 1000),
        });
        fail(error);
        return Number(data) || 0;
      }, () => fallback.add(key, delta, windowMs)),
    delete: (key) =>
      attempt(async (admin) => {
        fail((await admin.from("rate_limits").delete().eq("key", hashed(key))).error);
      }, () => fallback.delete(key)),
  };
};

module.exports = {
  configure,
  handleRequest,
  checkConfig,
  runScheduledJobs,
  runMinuteJobs,
  SCHEDULED_STEPS,
  createDatabaseLimiterStore,
  createAccountLink,
  randomPassword,
  PUBLIC_FILES,
  PUBLIC_DIRS,
};
