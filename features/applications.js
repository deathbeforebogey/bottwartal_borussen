// Aufnahmeanträge: der Papierantrag als geschützter Online-Ablauf.
//
// 1. Ein Admin legt nach dem Kennenlernen einen Antrag an (aus einer Anfrage oder von Hand).
//    Dabei entsteht ein persönlicher Link /antrag.html#<token>, 14 Tage gültig, nur einmal nutzbar.
//    Ohne diesen Link gibt es kein Formular: Die Seite allein zeigt nichts und liefert keine Daten.
// 2. Die Person füllt den Antrag aus und unterschreibt auf dem Bildschirm. Danach ist der Link weg.
// 3. Ein Admin prüft und unterschreibt für den Vorstand. Der Browser des Admins füllt damit die
//    Vorlage (vorlagen/aufnahmeantrag.pdf) aus, siehe application-pdf.js; das PDF geht an den BVB.
// 4. Auf Wunsch legt derselbe Klick wie bei „Freischalten“ das Konto mit Einladungslink an.
//
// Verwaltung: /api/admin/applications/...  (nur Admins, jede Änderung im Protokoll)
// Antragsteller: /api/application          (nur mit gültigem Link)
//
// Datensparsamkeit: In der Datenbank steht nur der Hash des Links. Fertige Anträge werden
// 90 Tage nach der Unterschrift des Vorstands gelöscht, abgelaufene Links nach 30 Tagen.
const crypto = require("node:crypto");
const { log } = require("../utils/log");
const { notice } = require("../mail-templates");
const TEMPLATE_BASE64 = require("./application-template");

const LINK_LIFETIME_MS = 14 * 24 * 60 * 60 * 1000;
const EXPIRED_KEEP_DAYS = 30;
const DONE_KEEP_DAYS = 90;
const MAX_SIGNATURE_BYTES = 60 * 1024;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Alles, was die Verwaltung in der Liste braucht; Unterschriften nur in der Einzelansicht.
const LIST_COLUMNS =
  "id, status, expires_at, invited_name, invited_email, created_at, first_name, last_name, city, applicant_email, submitted_at, board_signed_on, completed_at, account_created_at";
const DETAIL_COLUMNS = `${LIST_COLUMNS}, street, postal_code, phone, applicant_signed_on, applicant_signature`;

const hashToken = (token) => crypto.createHash("sha256").update(String(token)).digest("hex");
const daysAgo = (days) => new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

// Eine Zeile Text: Steuerzeichen raus, Leerraum zusammenfassen, Länge begrenzen.
const cleanLine = (value, max) =>
  String(value ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// Unterschrift als PNG (data:image/png;base64,…), nicht zu groß und wirklich ein PNG mit
// vernünftigen Maßen. Kein volles Dekodieren: das kostet auf Cloudflare zu viel Rechenzeit.
const checkSignature = (dataUrl) => {
  const match = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ""));
  const bytes = match ? Buffer.from(match[1], "base64") : null;

  if (!bytes || bytes.length < 100) return "Bitte unterschreib im Feld.";
  if (bytes.length > MAX_SIGNATURE_BYTES) return "Die Unterschrift ist zu groß. Bitte lösch sie und unterschreib noch einmal.";

  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  const isPng = bytes.subarray(0, 8).equals(PNG_SIGNATURE) && bytes.toString("latin1", 12, 16) === "IHDR";

  if (!isPng || width < 10 || height < 10 || width > 2000 || height > 1000) {
    return "Die Unterschrift konnte nicht gelesen werden. Bitte noch einmal unterschreiben.";
  }

  return "";
};

const createApplications = ({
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
}) => {
  // Links durchprobieren bremsen: 30 Versuche je IP in 15 Minuten.
  const linkChecksByIp = createLimiter("application-ip", 30);

  const newLink = () => {
    const token = crypto.randomBytes(32).toString("base64url");
    const expiresAt = Date.now() + LINK_LIFETIME_MS;
    return {
      token,
      row: { token_hash: hashToken(token), expires_at: new Date(expiresAt).toISOString() },
      // Der Token steht hinter dem #: so landet er nie in Server- oder Proxy-Logs.
      link: { path: `/antrag.html#${token}`, expiresAt },
    };
  };

  const loadApplication = async (admin, id, columns = DETAIL_COLUMNS) => {
    const { data, error } = await admin.from("membership_applications").select(columns).eq("id", id).maybeSingle();
    if (error) throw error;
    if (!data) throw httpError(404, "Antrag nicht gefunden. Vielleicht wurde er schon gelöscht.");
    return data;
  };

  // --- Verwaltung -------------------------------------------------------------------------

  const handleAdmin = async (request, response, pathname, { admin, user }) => {
    if (!pathname.startsWith("/api/admin/applications")) return false;

    const [, , , , id, action] = pathname.split("/");

    // Leere Vorlage für das PDF, das der Browser des Admins ausfüllt (application-pdf.js).
    if (id === "template" && !action && request.method === "GET") {
      send(response, 200, Buffer.from(TEMPLATE_BASE64, "base64"), {
        "Content-Type": "application/pdf",
        "Cache-Control": "private, max-age=3600",
      });
      return true;
    }

    if (id && !UUID_PATTERN.test(id)) throw httpError(400, "Ungültige ID.");

    if (!id && request.method === "GET") {
      // Aufräumen bei jedem Laden der Liste (wie bei den Anfragen).
      await admin.from("membership_applications").delete().eq("status", "invited").lt("expires_at", daysAgo(EXPIRED_KEEP_DAYS));
      await admin.from("membership_applications").delete().eq("status", "submitted").lt("submitted_at", daysAgo(DONE_KEEP_DAYS));
      await admin.from("membership_applications").delete().eq("status", "completed").lt("completed_at", daysAgo(DONE_KEEP_DAYS));

      const { data, error } = await admin
        .from("membership_applications")
        .select(LIST_COLUMNS)
        .order("created_at", { ascending: false });

      if (error) {
        sendServerError(response, error);
        return true;
      }

      sendJson(response, 200, data);
      return true;
    }

    // Neuer Antrag, optional aus einer Anfrage von der Startseite (die dann erledigt ist).
    if (!id && request.method === "POST") {
      const body = await readJsonBody(request);
      let name = cleanLine(body.name, 80);
      let email = cleanLine(body.email, 254).toLowerCase();
      const requestId = String(body.requestId || "");

      if (requestId) {
        if (!UUID_PATTERN.test(requestId)) throw httpError(400, "Ungültige Anfrage-ID.");
        const { data: joinRequest, error } = await admin.from("membership_requests").select("name, email").eq("id", requestId).maybeSingle();
        if (error) throw error;
        if (!joinRequest) throw httpError(404, "Anfrage nicht gefunden. Vielleicht hat sie schon jemand bearbeitet.");
        name = cleanLine(joinRequest.name, 80);
        email = joinRequest.email;
      }

      if (!name) throw httpError(400, "Bitte gib an, für wen der Antrag ist.");
      if (email && !EMAIL_PATTERN.test(email)) throw httpError(400, "Die E-Mail-Adresse sieht nicht richtig aus.");

      const { row, link } = newLink();
      const { data, error } = await admin
        .from("membership_applications")
        .insert({ ...row, invited_name: name, invited_email: email, created_by: user.id })
        .select("id")
        .single();

      if (error) {
        sendServerError(response, error, "Antrag konnte nicht angelegt werden");
        return true;
      }

      if (requestId) await admin.from("membership_requests").delete().eq("id", requestId);

      response.auditAction = "Link erstellt";
      response.auditLabel = name;
      response.auditTargetId = data.id;
      sendJson(response, 201, { ...link, id: data.id, name, email });
      return true;
    }

    if (!id) return false;

    // Alles für Prüfung und PDF, auch beide Unterschriften.
    if (!action && request.method === "GET") {
      const application = await loadApplication(admin, id, `${DETAIL_COLUMNS}, board_signed_on, board_signature`);
      sendJson(response, 200, application);
      return true;
    }

    if (!action && request.method === "DELETE") {
      const { data, error } = await admin.from("membership_applications").delete().eq("id", id).select("invited_name");

      if (error) {
        sendServerError(response, error);
        return true;
      }

      response.auditLabel = data?.[0]?.invited_name;
      sendJson(response, 200, { ok: true });
      return true;
    }

    // Neuer Link, solange noch nichts ausgefüllt ist (z. B. abgelaufen oder verloren).
    if (action === "link" && request.method === "POST") {
      const application = await loadApplication(admin, id, "id, status, invited_name, invited_email");

      if (application.status !== "invited") throw httpError(409, "Der Antrag ist schon ausgefüllt.");

      const { row, link } = newLink();
      const { error } = await admin.from("membership_applications").update(row).eq("id", id).eq("status", "invited");

      if (error) {
        sendServerError(response, error);
        return true;
      }

      response.auditAction = "neuer Link";
      response.auditLabel = application.invited_name;
      sendJson(response, 201, { ...link, id, name: application.invited_name, email: application.invited_email });
      return true;
    }

    // Unterschrift des Vorstands: macht den Antrag fertig.
    if (action === "sign" && request.method === "POST") {
      const body = await readJsonBody(request);
      const problem = checkSignature(body.signature);

      if (problem) throw httpError(400, problem);

      const { data, error } = await admin
        .from("membership_applications")
        .update({
          status: "completed",
          board_signature: body.signature,
          board_signed_on: getTodayInBerlin(),
          board_signed_by: user.id,
          completed_at: new Date().toISOString(),
        })
        .eq("id", id)
        .eq("status", "submitted")
        .select("first_name, last_name");

      if (error) {
        sendServerError(response, error);
        return true;
      }

      if (!data?.length) throw httpError(409, "Der Antrag ist noch nicht ausgefüllt oder schon unterschrieben.");

      response.auditAction = "vom Vorstand unterschrieben";
      response.auditLabel = `${data[0].first_name} ${data[0].last_name}`;
      sendJson(response, 200, { ok: true });
      return true;
    }

    // Konto für das neue Mitglied anlegen (wie „Freischalten“ bei den Anfragen).
    if (action === "account" && request.method === "POST") {
      const application = await loadApplication(admin, id, "id, status, first_name, last_name, applicant_email, account_created_at");

      if (application.status !== "completed") throw httpError(409, "Erst muss der Vorstand den Antrag unterschreiben.");

      const name = `${application.first_name} ${application.last_name}`;
      const link = await createInvitedMember(admin, { name, email: application.applicant_email });

      await admin.from("membership_applications").update({ account_created_at: new Date().toISOString() }).eq("id", id);

      response.auditAction = "Konto angelegt";
      response.auditLabel = application.applicant_email;
      sendJson(response, 201, { ...link, name, email: application.applicant_email });
      return true;
    }

    return false;
  };

  // --- Antragsteller (mit Link) -----------------------------------------------------------

  const handlePublic = async (request, response, pathname) => {
    if (pathname !== "/api/application" || (request.method !== "POST" && request.method !== "PUT")) return false;

    const body = await readJsonBody(request);
    const token = String(body.token || "");
    const ip = getClientIp(request);

    if (await linkChecksByIp.hit(ip)) {
      sendJson(response, 429, { error: "Zu viele Versuche. Bitte warte eine Viertelstunde." });
      return true;
    }

    const admin = createSupabaseAdminClient();

    if (!admin) {
      sendJson(response, 503, { error: SUPABASE_UNAVAILABLE_MESSAGE });
      return true;
    }

    const { data: application, error } =
      token.length >= 20 && token.length <= 100
        ? await admin
            .from("membership_applications")
            .select("id, status, expires_at, invited_name, invited_email")
            .eq("token_hash", hashToken(token))
            .maybeSingle()
        : { data: null, error: null };

    if (error) {
      sendServerError(response, error);
      return true;
    }

    if (!application || application.status !== "invited" || new Date(application.expires_at).getTime() < Date.now()) {
      sendJson(response, 410, {
        error: "Dieser Link ist abgelaufen oder wurde schon benutzt. Bitte frag beim Fanclub nach einem neuen Link.",
      });
      return true;
    }

    // Gültige Links zählen nicht gegen die Sperre.
    await linkChecksByIp.undo(ip);

    // POST: Link prüfen und vorausfüllen, was der Fanclub schon weiß.
    if (request.method === "POST") {
      sendJson(response, 200, { name: application.invited_name, email: application.invited_email });
      return true;
    }

    // PUT: Antrag absenden.
    const values = {
      last_name: cleanLine(body.lastName, 80),
      first_name: cleanLine(body.firstName, 80),
      street: cleanLine(body.street, 120),
      postal_code: cleanLine(body.postalCode, 10),
      city: cleanLine(body.city, 80),
      applicant_email: cleanLine(body.email, 254).toLowerCase(),
      phone: cleanLine(body.phone, 40),
    };

    const missing = [
      ["last_name", "Name"],
      ["first_name", "Vorname"],
      ["street", "Straße"],
      ["postal_code", "Postleitzahl"],
      ["city", "Stadt"],
      ["applicant_email", "E-Mail"],
      ["phone", "Telefonnummer"],
    ].filter(([key]) => !values[key]);

    if (missing.length) throw httpError(400, `Bitte noch ausfüllen: ${missing.map(([, label]) => label).join(", ")}.`);
    if (!/^\d{4,5}$/.test(values.postal_code)) throw httpError(400, "Die Postleitzahl sieht nicht richtig aus.");
    if (!EMAIL_PATTERN.test(values.applicant_email)) throw httpError(400, "Die E-Mail-Adresse sieht nicht richtig aus.");
    if (!/^[+\d][\d\s/()-]{5,}$/.test(values.phone)) throw httpError(400, "Die Telefonnummer sieht nicht richtig aus.");
    if (body.consent !== true) throw httpError(400, "Bitte bestätige, dass du die Satzung kennst.");

    const problem = checkSignature(body.signature);
    if (problem) throw httpError(400, problem);

    // Nur ein Absenden pro Link: Die Bedingung auf status und token_hash fängt Doppelklicks ab.
    const { data: saved, error: saveError } = await admin
      .from("membership_applications")
      .update({
        ...values,
        applicant_signature: body.signature,
        applicant_signed_on: getTodayInBerlin(),
        submitted_at: new Date().toISOString(),
        status: "submitted",
        token_hash: null,
        expires_at: null,
      })
      .eq("id", application.id)
      .eq("status", "invited")
      .select("id");

    if (saveError) {
      sendServerError(response, saveError, "Antrag konnte nicht gespeichert werden");
      return true;
    }

    if (!saved?.length) {
      sendJson(response, 410, { error: "Dieser Antrag wurde schon abgeschickt." });
      return true;
    }

    const fullName = `${values.first_name} ${values.last_name}`;
    log("info", "Aufnahmeantrag ausgefüllt", { email: maskEmail(values.applicant_email) });

    // Hinweis an den Fanclub, ohne Adresse und Telefonnummer in der Mail.
    const siteUrl = getSiteOrigin(request);
    await sendNotification({
      ...notice({
        siteUrl,
        eyebrow: "Aufnahmeantrag",
        title: `${fullName} hat den Antrag ausgefüllt`,
        intro: "Der Aufnahmeantrag ist unterschrieben zurück. Jetzt fehlt nur noch die Unterschrift des Vorstands, danach ist das PDF für den BVB fertig.",
        details: [
          ["Name", fullName],
          ["Ort", values.city],
        ],
        buttonUrl: `${siteUrl}/admin.html#anfragen`,
        buttonLabel: "Antrag ansehen",
      }),
    });

    sendJson(response, 200, { ok: true });
    return true;
  };

  return { handleAdmin, handlePublic };
};

module.exports = { createApplications };
