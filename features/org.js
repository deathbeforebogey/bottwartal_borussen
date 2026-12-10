// Organisation im Mitgliederbereich: Spiele, interne Ticketvergabe, Ausfahrten, Check-in im
// Stadion, Treuepunkte, Beiträge, Abstimmungen, Push und die automatischen Mails mit Listen.
//
// Mitglieder-API:  /api/member/...   (eingeloggt)
// Verwaltungs-API: /api/staff/...    (Admin oder passende Aufgabe im Verein, siehe AREAS)
// Automatik:       runScheduledJobs() alle 15 Minuten, runMinuteJobs() jede Minute (Vorverkauf-
//                  Erinnerungen), beides per Cloudflare Cron, siehe wrangler.toml und worker.js
//
// Geschrieben wird mit der Service Role, nachdem der Server Login, Rechte und Fristen geprüft
// hat. Plätze und Nachrücken laufen in Datenbank-Funktionen (supabase/migrations/003_…).
const crypto = require("node:crypto");
const { log } = require("../utils/log");
const { sendMail, sendMany, notifyAddresses } = require("../utils/mailer");
const push = require("../utils/push");
const { findStadium, distanceMeters } = require("../utils/stadiums");
const presale = require("../utils/presale");
const { berlinLocalToIso, isoToBerlinLocal, formatBerlin, seasonOf } = require("../utils/time");
const { notice, listTable } = require("../mail-templates");

// Wer welchen Bereich der Verwaltung sieht. Admins sehen alles.
const AREAS = {
  games: ["vorstand", "ticketwart", "fahrtenwart"],
  tickets: ["vorstand", "ticketwart"],
  trips: ["vorstand", "fahrtenwart"],
  points: ["vorstand", "ticketwart"],
  fees: ["vorstand", "kassenwart"],
  polls: ["vorstand"],
  notify: ["vorstand"],
};
const FUNCTIONS = ["vorstand", "ticketwart", "fahrtenwart", "kassenwart"];
const FUNCTION_LABELS = { vorstand: "Vorstand", ticketwart: "Ticketwart", fahrtenwart: "Fahrtenwart", kassenwart: "Kassenwart" };

const CHECKIN_BEFORE_MS = 3 * 60 * 60 * 1000;
const CHECKIN_AFTER_MS = 3 * 60 * 60 * 1000;
const CHECKIN_RADIUS_M = 1500;
const REMINDER_BEFORE_MS = 48 * 60 * 60 * 1000;
const FINAL_LIST_BEFORE_MS = 24 * 60 * 60 * 1000;
const TRIP_AUTO_FINISH_MS = 3 * 24 * 60 * 60 * 1000;
const GAME_SYNC_EVERY_MS = 6 * 60 * 60 * 1000;
const PRESALE_SYNC_EVERY_MS = 60 * 60 * 1000;
// Pushs pro Cron-Lauf. Cloudflare Free erlaubt 50 Anfragen nach außen pro Aufruf; der Rest des
// Laufs (Vorverkauf prüfen, Warteschlange lesen und leeren) braucht im ungünstigsten Fall etwa 15.
const PUSH_PER_RUN = 30;
// Anzahl der Schritte in runScheduledJobs() (Spielplan … Aufräumen), siehe worker.js.
const SCHEDULED_STEPS = 9;
// Erinnerungen vor Vorverkaufsstart. window: bis wie viele Minuten vorher sie noch rausgeht,
// falls ein Cron-Lauf ausfällt (danach übernimmt die nächste Stufe).
const PRESALE_ALERTS = [
  { pref: "before15", minutes: 15, latest: 5 },
  { pref: "before2", minutes: 2, latest: 0 },
];
const DEFAULT_PRESALE_PUSH = { enabled: true, before15: true, before2: true, members: true, public: true, home: true, away: true };
const PRESALE_PHASE_LABELS = { members: "Mitglieder-Vorverkauf", public: "Freier Vorverkauf", other: "Vorverkauf" };

const DEFAULT_POINT_RULES = { checkin_home: 1, checkin_away: 2, trip: 2, ticket_allocated: 0, window: "season" };
const POINT_WINDOWS = { season: "aktuelle Saison", two_seasons: "aktuelle und letzte Saison", all: "alle Saisons" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const STATUS_LABELS = {
  requested: "beantragt",
  allocated: "Karte",
  waitlist: "Warteliste",
  cancelled: "zurückgegeben",
  registered: "angemeldet",
};

// --- kleine Helfer ---------------------------------------------------------------------

const clean = (value, max) =>
  String(value ?? "")
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "")
    .trim()
    .slice(0, max);

const int = (value, min, max, fallback) => {
  const number = Number.parseInt(value, 10);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
};

const coordinate = (value, limit) => {
  if (value === "" || value === null || value === undefined) return null;
  const number = Number(String(value).replace(",", "."));
  return Number.isFinite(number) && Math.abs(number) <= limit ? number : undefined;
};

const euro = (cents) => (cents ? `${(cents / 100).toFixed(2).replace(".", ",")} €` : "kostenlos");
const gameTitle = (game) => (game ? `${game.home} – ${game.away}` : "");
const when = (iso) => formatBerlin(iso, { weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" }) + " Uhr";

// CSV für Excel (Semikolon, UTF-8 mit BOM, damit Umlaute stimmen).
const toCsv = (columns, rows) => {
  const escape = (value) => {
    const text = String(value ?? "");
    // Formeln am Anfang einer Zelle entschärfen (Excel würde sie ausführen).
    const safe = /^[=+\-@]/.test(text) ? `'${text}` : text;
    return /[";\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
  };
  return `﻿${[columns.map((column) => escape(column.label)).join(";"), ...rows.map((row) => columns.map((column) => escape(row[column.key])).join(";"))].join("\r\n")}\r\n`;
};

const fileSlug = (value) =>
  String(value)
    .toLowerCase()
    .replace(/[äöüß]/g, (char) => ({ ä: "ae", ö: "oe", ü: "ue", ß: "ss" })[char])
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60) || "liste";

const randomKey = () => crypto.randomInt(0, 2 ** 31) / 2 ** 31;

// Datenbank-Funktionen mit "returns setof uuid" liefern je nach Version Strings oder Objekte.
const idList = (rows) => (rows || []).map((row) => (typeof row === "string" ? row : Object.values(row)[0])).filter(Boolean);

const createOrg = (ctx) => {
  const { sendJson, readJsonBody, httpError, getSupabaseForRequest, isAdminUser, sendServerError, createSupabaseAdminClient, loadSeason, writeAuditLog } = ctx;

  const must = ({ data, error }, context) => {
    if (error) {
      error.context = context;
      throw error;
    }
    return data;
  };

  // --- Daten laden ----------------------------------------------------------------------

  const loadProfiles = async (admin) => {
    const rows = must(await admin.from("profiles").select("id, display_name, functions, created_at"), "Profile");
    return new Map(rows.map((row) => [row.id, { id: row.id, name: row.display_name, functions: row.functions || [], createdAt: row.created_at }]));
  };

  const loadEmails = async (admin) => {
    const emails = new Map();
    for (let page = 1; page <= 10; page += 1) {
      const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 1000 });
      if (error) throw error;
      data.users.forEach((user) => emails.set(user.id, user.email));
      if (data.users.length < 1000) break;
    }
    return emails;
  };

  const loadDetails = async (admin, ids) => {
    if (!ids.length) return new Map();
    const rows = must(await admin.from("member_details").select("*").in("user_id", ids), "Angaben");
    return new Map(rows.map((row) => [row.user_id, row]));
  };

  const getSetting = async (admin, key, fallback) => {
    const { data } = await admin.from("settings").select("value").eq("key", key).maybeSingle();
    return { ...fallback, ...(data?.value || {}) };
  };

  const setSetting = async (admin, key, value) =>
    must(await admin.from("settings").upsert({ key, value, updated_at: new Date().toISOString() }, { onConflict: "key" }), "Einstellung");

  const pointRules = (admin) => getSetting(admin, "points", DEFAULT_POINT_RULES);

  const seasonsInWindow = (rules, referenceDate) => {
    const current = seasonOf(referenceDate);
    if (rules.window === "all") return null;
    if (rules.window === "two_seasons") {
      const start = Number(current.slice(0, 4)) - 1;
      return [current, `${start}/${String(start + 1).slice(2)}`];
    }
    return [current];
  };

  // Punktestand aller Mitglieder im Zeitraum der Regeln.
  const pointTotals = async (admin, rules, referenceDate = new Date()) => {
    const seasons = seasonsInWindow(rules, referenceDate);
    let query = admin.from("points_ledger").select("user_id, points");
    if (seasons) query = query.in("season", seasons);
    const rows = must(await query, "Punkte");
    const totals = new Map();
    rows.forEach((row) => totals.set(row.user_id, (totals.get(row.user_id) || 0) + row.points));
    return totals;
  };

  // Automatische Buchung; doppelte (gleiches Mitglied, Quelle, Bezug) werden übersprungen.
  // Gebündelt in zwei Abfragen statt einer je Mitglied (Cloudflare Free: 50 Anfragen pro Lauf).
  const insertPoints = async (admin, entry) => {
    const { error } = await admin.from("points_ledger").insert(entry);
    if (error && error.code !== "23505") {
      log("error", "Punkte konnten nicht gebucht werden", { error: error.message, source: entry.source });
    }
  };

  const awardPoints = async (admin, entries) => {
    const list = entries.filter((entry) => entry.points);
    if (!list.length) return;

    // Alle Einträge eines Aufrufs haben dieselbe Quelle und denselben Bezug.
    const { source, source_ref: ref } = list[0];
    const sameGroup = list.every((entry) => entry.source === source && entry.source_ref === ref);
    if (!sameGroup) {
      for (const entry of list) await insertPoints(admin, entry);
      return;
    }

    const { data: booked } = await admin.from("points_ledger").select("user_id").eq("source", source).eq("source_ref", ref);
    const done = new Set((booked || []).map((row) => row.user_id));
    const fresh = list.filter((entry) => !done.has(entry.user_id));
    if (!fresh.length) return;

    const { error } = await admin.from("points_ledger").insert(fresh);
    if (!error) return;
    if (error.code !== "23505") {
      log("error", "Punkte konnten nicht gebucht werden", { error: error.message, source });
      return;
    }
    // Ein paralleler Lauf war schneller: einzeln nachbuchen, Doppelte überspringen.
    for (const entry of fresh) await insertPoints(admin, entry);
  };

  // --- Benachrichtigen ----------------------------------------------------------------------

  // Push an bestimmte Mitglieder (userIds) oder an alle (null).
  const notifyPush = async (admin, { userIds = null, title, body = "", url = "/members.html", options = {} }) => {
    if (userIds && !userIds.length) return 0;

    const rows = userIds ? userIds.map((userId) => ({ user_id: userId, title, body, url })) : [{ user_id: null, title, body, url }];
    const { error } = await admin.from("notifications").insert(rows);
    if (error) {
      log("warn", "Benachrichtigung nicht gespeichert", { error: error.message });
      return 0;
    }

    if (!push.isConfigured()) return 0;

    // Nicht sofort senden, sondern in die Warteschlange: Cloudflare Free erlaubt nur 50 Anfragen
    // pro Aufruf, und jeder Push ist eine. drainPushQueue() schickt sie jede Minute in Portionen.
    let query = admin.from("push_subscriptions").select("endpoint");
    if (userIds) query = query.in("user_id", userIds);
    const { data: subscriptions } = await query;
    if (!subscriptions?.length) return 0;

    const ttl = options.ttl ?? 86400;
    const expiresAt = new Date(Date.now() + Math.max(0, ttl) * 1000).toISOString();
    const { error: queueError } = await admin
      .from("push_queue")
      .insert(subscriptions.map(({ endpoint }) => ({ endpoint, urgency: options.urgency || "normal", expires_at: expiresAt })));
    if (queueError) {
      log("warn", "Push nicht eingereiht", { error: queueError.message });
      return 0;
    }
    return subscriptions.length;
  };

  // Schickt höchstens `limit` Pushs aus der Warteschlange, dringende zuerst. Den Rest holt der
  // nächste Lauf eine Minute später.
  const drainPushQueue = async (admin, limit = PUSH_PER_RUN) => {
    if (!push.isConfigured()) return 0;

    const nowIso = new Date().toISOString();
    await admin.from("push_queue").delete().lte("expires_at", nowIso);
    const rows = must(
      await admin
        .from("push_queue")
        .select("id, endpoint, urgency, expires_at")
        .gt("expires_at", nowIso)
        .order("urgency", { ascending: true }) // "high" < "low" < "normal" < "very-low"
        .order("id", { ascending: true })
        .limit(limit),
      "Push-Warteschlange"
    );
    if (!rows.length) return 0;

    // Erst austragen, dann senden: Läuft parallel ein zweiter Cron, schickt er sie nicht doppelt.
    must(await admin.from("push_queue").delete().in("id", rows.map((row) => row.id)), "Push-Warteschlange");

    const gone = [];
    let sent = 0;
    await Promise.all(
      rows.map(async (row) => {
        const ttl = Math.max(0, Math.floor((new Date(row.expires_at).getTime() - Date.now()) / 1000));
        const result = await push.sendPush(row.endpoint, { ttl, urgency: row.urgency });
        if (result === "ok") sent += 1;
        if (result === "gone") gone.push(row.endpoint);
      })
    );
    if (gone.length) await admin.from("push_subscriptions").delete().in("endpoint", gone);
    return sent;
  };

  // Je Mitglied eine Mail (wer Mails abbestellt hat, bekommt keine).
  const mailMembers = async (admin, userIds, build) => {
    if (!userIds.length) return 0;
    const [profiles, emails, details] = await Promise.all([loadProfiles(admin), loadEmails(admin), loadDetails(admin, userIds)]);

    const messages = userIds
      .filter((id) => emails.get(id) && details.get(id)?.email_notifications !== false)
      .map((id) => ({ to: emails.get(id), ...build(profiles.get(id) || { name: "" }, id) }));

    return sendMany(messages);
  };

  // Mailadressen der Zuständigen für einen Bereich; ohne Zuständige an NOTIFY_EMAIL.
  const staffEmails = async (admin, area) => {
    const [profiles, emails] = await Promise.all([loadProfiles(admin), loadEmails(admin)]);
    const roles = AREAS[area] || [];
    const addresses = [...profiles.values()]
      .filter((profile) => profile.functions.some((fn) => roles.includes(fn)))
      .map((profile) => emails.get(profile.id))
      .filter(Boolean);
    return addresses.length ? addresses : notifyAddresses();
  };

  // Jede automatische Mail nur einmal: erst eintragen, dann senden; scheitert das Senden,
  // wird der Eintrag wieder gelöscht und der nächste Lauf versucht es erneut.
  const once = async (admin, kind, ref, action) => {
    const { error } = await admin.from("mail_log").insert({ kind, ref: String(ref) });
    if (error) {
      if (error.code !== "23505") log("error", "mail_log nicht beschreibbar", { error: error.message });
      return false;
    }

    try {
      const recipients = await action();
      if (recipients === false) {
        await admin.from("mail_log").delete().eq("kind", kind).eq("ref", String(ref));
        return false;
      }
      await admin.from("mail_log").update({ recipients: Number(recipients) || 0 }).eq("kind", kind).eq("ref", String(ref));
      return true;
    } catch (error) {
      await admin.from("mail_log").delete().eq("kind", kind).eq("ref", String(ref));
      log("error", `Automatik ${kind} fehlgeschlagen`, { error: error.message, ref });
      return false;
    }
  };

  // --- Tickets: Listen und Vergabe --------------------------------------------------------

  const TICKET_COLUMNS = [
    { label: "Nr.", key: "nr" },
    { label: "Name", key: "name" },
    { label: "BVB-Mitgliedsnr.", key: "bvb" },
    { label: "Karten", key: "quantity" },
    { label: "Status", key: "status" },
    { label: "Punkte", key: "points" },
    { label: "Hinweis", key: "comment" },
  ];

  const ticketStatusOrder = { allocated: 0, waitlist: 1, requested: 2, cancelled: 3 };

  const loadRound = async (admin, roundId) => {
    const round = must(await admin.from("ticket_rounds").select("*, games(*)").eq("id", roundId).maybeSingle(), "Ticketvergabe");
    if (!round) throw httpError(404, "Ticketvergabe nicht gefunden.");
    return round;
  };

  const ticketRows = async (admin, round) => {
    const requests = must(await admin.from("ticket_requests").select("*").eq("round_id", round.id), "Anträge");
    const [profiles, details, rules] = await Promise.all([
      loadProfiles(admin),
      loadDetails(admin, requests.map((request) => request.user_id)),
      pointRules(admin),
    ]);
    const totals = await pointTotals(admin, rules, round.games?.kickoff || new Date());

    return requests
      .map((request) => ({
        userId: request.user_id,
        name: profiles.get(request.user_id)?.name || "Unbekannt",
        bvb: details.get(request.user_id)?.bvb_member_number || "",
        quantity: request.quantity,
        statusKey: request.status,
        status: request.status === "waitlist" ? `Warteliste ${request.waitlist_position ?? ""}`.trim() : STATUS_LABELS[request.status],
        position: request.waitlist_position,
        points: request.priority_points ?? totals.get(request.user_id) ?? 0,
        currentPoints: totals.get(request.user_id) || 0,
        comment: request.comment,
        createdAt: request.created_at,
      }))
      .sort(
        (a, b) =>
          ticketStatusOrder[a.statusKey] - ticketStatusOrder[b.statusKey] ||
          (a.position ?? 0) - (b.position ?? 0) ||
          b.points - a.points ||
          a.name.localeCompare(b.name, "de")
      )
      .map((row, index) => ({ ...row, nr: index + 1 }));
  };

  // Vergabe nach Punkten; bei Gleichstand entscheidet eine Losnummer. Wer nicht mehr ganz
  // ins Kontingent passt, kommt auf die Warteliste (in derselben Reihenfolge).
  const allocateRound = async (admin, roundId) => {
    const { data: claimed, error } = await admin
      .from("ticket_rounds")
      .update({ status: "allocated", allocated_at: new Date().toISOString(), updated_at: new Date().toISOString() })
      .eq("id", roundId)
      .eq("status", "open")
      .select("*, games(*)")
      .maybeSingle();

    if (error) throw error;
    if (!claimed) return null;

    const rules = await pointRules(admin);
    const totals = await pointTotals(admin, rules, claimed.games?.kickoff || new Date());
    const requests = must(await admin.from("ticket_requests").select("*").eq("round_id", roundId).eq("status", "requested"), "Anträge");

    const ranked = requests
      .map((request) => ({ ...request, priority_points: totals.get(request.user_id) || 0, lottery_key: randomKey() }))
      .sort((a, b) => b.priority_points - a.priority_points || a.lottery_key - b.lottery_key);

    let used = 0;
    let position = 0;
    const allocated = [];
    const waitlist = [];
    const updatedAt = new Date().toISOString();

    const rows = ranked.map((request) => {
      const fits = used + request.quantity <= claimed.quota;
      if (fits) {
        used += request.quantity;
        allocated.push(request.user_id);
      } else {
        position += 1;
        waitlist.push(request.user_id);
      }
      return {
        ...request,
        status: fits ? "allocated" : "waitlist",
        waitlist_position: fits ? null : position,
        updated_at: updatedAt,
      };
    });

    // Alle Anträge in einer Abfrage schreiben statt einer je Mitglied.
    if (rows.length) must(await admin.from("ticket_requests").upsert(rows, { onConflict: "round_id,user_id" }), "Vergabe");

    if (rules.ticket_allocated) {
      await awardPoints(
        admin,
        allocated.map((userId) => ({
          user_id: userId,
          season: seasonOf(claimed.games?.kickoff || new Date()),
          points: Number(rules.ticket_allocated),
          source: "ticket",
          source_ref: roundId,
          reason: `Karte ${gameTitle(claimed.games)}`,
        }))
      );
    }

    log("info", "Tickets vergeben", { round: roundId, allocated: allocated.length, waitlist: waitlist.length });
    return { round: claimed, allocated, waitlist };
  };

  const sendTicketList = async (admin, round, siteUrl, reason) => {
    const rows = await ticketRows(admin, round);
    const active = rows.filter((row) => row.statusKey !== "cancelled");
    const tickets = active.filter((row) => row.statusKey === "allocated").reduce((sum, row) => sum + row.quantity, 0);
    const table = listTable(TICKET_COLUMNS, active);
    const title = `Ticketliste ${gameTitle(round.games)}`;
    const mail = notice({
      siteUrl,
      eyebrow: reason,
      title,
      intro: `${tickets} von ${round.quota} Karten vergeben, ${active.filter((row) => row.statusKey === "waitlist").length} auf der Warteliste. Die Liste hängt auch als Excel-Datei (CSV) an.`,
      details: [
        ["Spiel", `${gameTitle(round.games)}, ${when(round.games.kickoff)}`],
        ["Antragsschluss", when(round.deadline)],
      ],
      tableHtml: table.html,
      tableText: table.text,
      buttonUrl: `${siteUrl}/admin.html#tickets`,
      buttonLabel: "In der Verwaltung öffnen",
    });

    const sent = await sendMail({
      to: await staffEmails(admin, "tickets"),
      ...mail,
      attachments: [{ filename: `tickets-${fileSlug(gameTitle(round.games))}.csv`, content: toCsv(TICKET_COLUMNS, active) }],
    });
    return sent ? 1 : false;
  };

  const sendTicketResults = async (admin, round, siteUrl) => {
    const rows = await ticketRows(admin, round);
    const byUser = new Map(rows.map((row) => [row.userId, row]));
    const ids = rows.filter((row) => row.statusKey === "allocated" || row.statusKey === "waitlist").map((row) => row.userId);
    const game = gameTitle(round.games);

    const count = await mailMembers(admin, ids, (profile, userId) => {
      const row = byUser.get(userId);
      const got = row.statusKey === "allocated";
      return notice({
        siteUrl,
        eyebrow: "Ticketvergabe",
        title: got ? `Du bist dabei: ${game}` : `Warteliste: ${game}`,
        intro: got
          ? `Hallo ${profile.name}, du bekommst ${row.quantity === 1 ? "eine Karte" : `${row.quantity} Karten`} für ${game}.`
          : `Hallo ${profile.name}, diesmal hat es nicht direkt geklappt. Du stehst auf Platz ${row.position} der Warteliste. Gibt jemand seine Karte zurück, rückst du automatisch nach und bekommst eine Mail.`,
        details: [["Anstoß", when(round.games.kickoff)]],
        buttonUrl: `${siteUrl}/members.html#tickets`,
        buttonLabel: "Im Mitgliederbereich ansehen",
        footnote: got ? "Kannst du doch nicht? Gib die Karte im Mitgliederbereich zurück, dann rückt die Warteliste nach." : "",
      });
    });

    await notifyPush(admin, {
      userIds: ids,
      title: `Ticketvergabe ${game}`,
      body: "Die Karten sind vergeben. Schau nach, ob du dabei bist.",
      url: "/members.html#tickets",
    });
    return count;
  };

  const notifyTicketPromoted = async (admin, round, userIds, siteUrl) => {
    if (!userIds.length) return;
    const game = gameTitle(round.games);
    await mailMembers(admin, userIds, (profile) =>
      notice({
        siteUrl,
        eyebrow: "Nachgerückt",
        title: `Karte für ${game}`,
        intro: `Hallo ${profile.name}, jemand hat eine Karte zurückgegeben. Du bist von der Warteliste nachgerückt.`,
        details: [["Anstoß", when(round.games.kickoff)]],
        buttonUrl: `${siteUrl}/members.html#tickets`,
        buttonLabel: "Im Mitgliederbereich ansehen",
      })
    );
    await notifyPush(admin, { userIds, title: `Nachgerückt: ${game}`, body: "Du hast eine Karte bekommen.", url: "/members.html#tickets" });
  };

  // --- Fahrten: Listen ----------------------------------------------------------------------

  const TRIP_COLUMNS = [
    { label: "Name", key: "name" },
    { label: "Zustieg", key: "stop" },
    { label: "Plätze", key: "seats" },
    { label: "Status", key: "status" },
    { label: "Telefon", key: "phone" },
    { label: "Notfallkontakt", key: "emergency" },
    { label: "Bezahlt", key: "paid" },
    { label: "Hinweis", key: "comment" },
  ];

  const loadTrip = async (admin, tripId) => {
    const trip = must(await admin.from("trips").select("*, games(*)").eq("id", tripId).maybeSingle(), "Fahrt");
    if (!trip) throw httpError(404, "Fahrt nicht gefunden.");
    return trip;
  };

  const tripRows = async (admin, trip) => {
    const signups = must(await admin.from("trip_signups").select("*").eq("trip_id", trip.id).order("queued_at"), "Anmeldungen");
    const [profiles, details] = await Promise.all([loadProfiles(admin), loadDetails(admin, signups.map((signup) => signup.user_id))]);
    let waitPosition = 0;
    const stopOrder = (stop) => {
      const index = trip.stops.indexOf(stop);
      return index === -1 ? 99 : index;
    };

    return signups
      .map((signup) => ({
        userId: signup.user_id,
        name: profiles.get(signup.user_id)?.name || "Unbekannt",
        stop: signup.stop,
        seats: signup.seats,
        statusKey: signup.status,
        position: signup.status === "waitlist" ? (waitPosition += 1) : null,
        phone: details.get(signup.user_id)?.phone || "",
        emergency: details.get(signup.user_id)?.emergency_contact || "",
        paidKey: signup.paid,
        paid: signup.paid ? "ja" : "nein",
        attended: signup.attended,
        comment: signup.comment,
        queuedAt: signup.queued_at,
      }))
      .map((row) => ({ ...row, status: row.statusKey === "waitlist" ? `Warteliste ${row.position}` : STATUS_LABELS[row.statusKey] }))
      .sort(
        (a, b) =>
          ["registered", "waitlist", "cancelled"].indexOf(a.statusKey) - ["registered", "waitlist", "cancelled"].indexOf(b.statusKey) ||
          (a.statusKey === "registered" ? stopOrder(a.stop) - stopOrder(b.stop) || a.name.localeCompare(b.name, "de") : 0)
      );
  };

  const sendTripList = async (admin, trip, siteUrl, reason) => {
    const rows = (await tripRows(admin, trip)).filter((row) => row.statusKey !== "cancelled");
    const seatsTaken = rows.filter((row) => row.statusKey === "registered").reduce((sum, row) => sum + row.seats, 0);
    const table = listTable(TRIP_COLUMNS, rows);
    const mail = notice({
      siteUrl,
      eyebrow: reason,
      title: `Fahrtliste ${trip.title}`,
      intro: `${seatsTaken} von ${trip.seats} Plätzen belegt, ${rows.filter((row) => row.statusKey === "waitlist").length} auf der Warteliste. Die Liste hängt auch als Excel-Datei (CSV) an.`,
      details: [
        ["Abfahrt", when(trip.departure_at)],
        ...(trip.games ? [["Spiel", `${gameTitle(trip.games)}, ${when(trip.games.kickoff)}`]] : []),
        ["Preis", euro(trip.price_cents)],
      ],
      tableHtml: table.html,
      tableText: table.text,
      buttonUrl: `${siteUrl}/admin.html#fahrten`,
      buttonLabel: "In der Verwaltung öffnen",
      footnote: "Telefonnummern und Notfallkontakte sind vertraulich: Liste nach der Fahrt bitte löschen.",
    });

    const sent = await sendMail({
      to: await staffEmails(admin, "trips"),
      ...mail,
      attachments: [{ filename: `fahrt-${fileSlug(trip.title)}.csv`, content: toCsv(TRIP_COLUMNS, rows) }],
    });
    return sent ? 1 : false;
  };

  const notifyTripPromoted = async (admin, trip, userIds, siteUrl) => {
    if (!userIds.length) return;
    await mailMembers(admin, userIds, (profile) =>
      notice({
        siteUrl,
        eyebrow: "Nachgerückt",
        title: `Platz frei: ${trip.title}`,
        intro: `Hallo ${profile.name}, ein Platz ist frei geworden. Du bist von der Warteliste nachgerückt und fährst mit.`,
        details: [["Abfahrt", when(trip.departure_at)]],
        buttonUrl: `${siteUrl}/members.html#tickets`,
        buttonLabel: "Im Mitgliederbereich ansehen",
      })
    );
    await notifyPush(admin, { userIds, title: `Platz frei: ${trip.title}`, body: "Du fährst mit.", url: "/members.html#tickets" });
  };

  const finishTrip = async (admin, trip) => {
    const { data: claimed } = await admin
      .from("trips")
      .update({ status: "done", updated_at: new Date().toISOString() })
      .eq("id", trip.id)
      .neq("status", "done")
      .select("id")
      .maybeSingle();
    if (!claimed) return 0;

    const rules = await pointRules(admin);
    const riders = must(
      await admin.from("trip_signups").select("user_id, attended").eq("trip_id", trip.id).eq("status", "registered"),
      "Anmeldungen"
    ).filter((signup) => signup.attended !== false);

    await admin.from("trip_signups").update({ attended: true }).eq("trip_id", trip.id).eq("status", "registered").is("attended", null);
    await awardPoints(
      admin,
      riders.map((signup) => ({
        user_id: signup.user_id,
        season: seasonOf(trip.departure_at),
        points: Number(rules.trip) || 0,
        source: "trip",
        source_ref: trip.id,
        reason: `Fahrt ${trip.title}`,
      }))
    );
    return riders.length;
  };

  // --- Spiele aus OpenLigaDB übernehmen ------------------------------------------------------

  const syncGames = async (admin, { force = false } = {}) => {
    const state = await getSetting(admin, "games_sync", { at: 0 });
    if (!force && Date.now() - Number(state.at || 0) < GAME_SYNC_EVERY_MS) return null;

    const season = await loadSeason();
    const since = Date.now() - 2 * 24 * 60 * 60 * 1000;
    const matches = season.matches.filter((match) => match.id && new Date(match.kickoff).getTime() >= since);
    const existing = must(
      await admin.from("games").select("id, openliga_id, kickoff, home, away, competition, venue, lat, lng").in("openliga_id", matches.map((match) => match.id)),
      "Spiele"
    );
    const byId = new Map(existing.map((game) => [game.openliga_id, game]));
    // Gesammelt und am Ende in je einer Abfrage geschrieben (beim ersten Abgleich sind es
    // 30 und mehr Spiele, einzeln wären das zu viele Anfragen für einen Cloudflare-Lauf).
    const inserts = [];
    const updates = [];

    for (const match of matches) {
      const values = {
        kickoff: match.kickoff,
        home: match.home,
        away: match.away,
        bvb_home: match.bvbHome,
        competition: [match.competitionName, match.round].filter(Boolean).join(" · ").slice(0, 80),
        venue: match.venue || "",
      };
      const game = byId.get(match.id);

      if (!game) {
        const stadium = match.bvbHome ? findStadium("dortmund") : findStadium(match.home);
        inserts.push({ ...values, openliga_id: match.id, lat: stadium?.lat ?? null, lng: stadium?.lng ?? null, venue: values.venue || stadium?.name || "" });
      } else if (new Date(game.kickoff).getTime() !== new Date(values.kickoff).getTime() || game.home !== values.home || game.away !== values.away) {
        updates.push({ id: game.id, ...values, venue: game.venue || values.venue, updated_at: new Date().toISOString() });
      }
    }

    if (inserts.length) must(await admin.from("games").insert(inserts), "Spiele anlegen");
    // Upsert auf die ID ändert nur die mitgeschickten Spalten (Spezialspiel, Koordinaten bleiben).
    if (updates.length) must(await admin.from("games").upsert(updates, { onConflict: "id" }), "Spiele ändern");

    await setSetting(admin, "games_sync", { at: Date.now() });
    log("info", "Spiele übernommen", { added: inserts.length, changed: updates.length });
    return { added: inserts.length, changed: updates.length };
  };

  // --- BVB-Vorverkauf ------------------------------------------------------------------------

  const presalePrefs = (raw) => {
    const prefs = { ...DEFAULT_PRESALE_PUSH };
    Object.keys(DEFAULT_PRESALE_PUSH).forEach((key) => {
      if (raw && typeof raw[key] === "boolean") prefs[key] = raw[key];
    });
    return prefs;
  };

  const wantsPresale = (prefs, row, alert) =>
    prefs.enabled &&
    prefs[alert.pref] &&
    (row.phase === "other" || prefs[row.phase]) &&
    (row.bvb_home === null || (row.bvb_home ? prefs.home : prefs.away));

  // Termine von bvb.de übernehmen. Findet der Parser nichts (Seite umgebaut, nicht erreichbar),
  // bleibt die gespeicherte Liste stehen.
  const syncPresales = async (admin, { force = false } = {}) => {
    const state = await getSetting(admin, "presale_sync", { at: 0 });
    if (!force && Date.now() - Number(state.at || 0) < PRESALE_SYNC_EVERY_MS) return null;

    let entries;
    try {
      entries = await presale.fetchPresales();
    } catch (error) {
      await setSetting(admin, "presale_sync", { ...state, at: Date.now(), error: error.message });
      throw error;
    }

    if (!entries.length) {
      await setSetting(admin, "presale_sync", { ...state, at: Date.now(), error: "Keine Termine in der Tabelle gefunden" });
      log("warn", "Vorverkaufstabelle leer oder nicht lesbar", { url: presale.PRESALE_URL });
      return { found: 0 };
    }

    const nowIso = new Date().toISOString();
    must(await admin.from("presales").upsert(entries.map((entry) => ({ ...entry, updated_at: nowIso })), { onConflict: "key" }), "Vorverkauf");

    const stored = must(await admin.from("presales").select("key"), "Vorverkauf");
    const current = new Set(entries.map((entry) => entry.key));
    const gone = stored.map((row) => row.key).filter((key) => !current.has(key));
    if (gone.length) must(await admin.from("presales").delete().in("key", gone), "Vorverkauf");

    await setSetting(admin, "presale_sync", { at: Date.now(), okAt: Date.now(), count: entries.length, error: "" });
    return { found: entries.length, removed: gone.length };
  };

  // Läuft jede Minute: Push 15 und 2 Minuten vor Vorverkaufsstart an alle, die das wollen.
  // Starten mehrere Vorverkäufe gleichzeitig, bekommt jedes Mitglied eine gemeinsame Nachricht
  // (der Service Worker holt nur die neueste ab, zwei Pushes würden denselben Text zeigen).
  const runPresaleAlerts = async (admin) => {
    const now = Date.now();
    const rows = must(
      await admin
        .from("presales")
        .select("*")
        .eq("has_time", true)
        .gt("starts_at", new Date(now).toISOString())
        .lte("starts_at", new Date(now + (PRESALE_ALERTS[0].minutes * 60 + 30) * 1000).toISOString()),
      "Vorverkauf"
    );
    let sent = 0;

    for (const alert of PRESALE_ALERTS) {
      const kind = `presale_${alert.minutes}`;
      const due = rows.filter((row) => {
        const remaining = new Date(row.starts_at).getTime() - now;
        return remaining <= (alert.minutes * 60 + 30) * 1000 && remaining > alert.latest * 60 * 1000;
      });

      // Erst eintragen (wie once()), damit kein paralleler Lauf dieselbe Erinnerung schickt.
      const claimed = [];
      for (const row of due) {
        const ref = `${row.key}|${row.starts_at}`;
        const { error } = await admin.from("mail_log").insert({ kind, ref });
        if (!error) claimed.push({ row, ref });
        else if (error.code !== "23505") log("error", "mail_log nicht beschreibbar", { error: error.message });
      }
      if (!claimed.length) continue;

      try {
        const subscriptions = must(await admin.from("push_subscriptions").select("user_id"), "Push-Abos");
        const userIds = [...new Set(subscriptions.map((item) => item.user_id))];
        const details = await loadDetails(admin, userIds);

        // Mitglieder mit denselben passenden Terminen bekommen dieselbe Nachricht.
        const groups = new Map();
        userIds.forEach((id) => {
          const prefs = presalePrefs(details.get(id)?.presale_push);
          const matching = claimed.filter(({ row }) => wantsPresale(prefs, row, alert));
          if (!matching.length) return;
          const signature = matching.map(({ ref }) => ref).join("\n");
          if (!groups.has(signature)) groups.set(signature, { matching, users: [] });
          groups.get(signature).users.push(id);
        });

        const counts = new Map(claimed.map(({ ref }) => [ref, 0]));
        for (const { matching, users } of groups.values()) {
          const first = matching[0].row;
          const remaining = Math.min(...matching.map(({ row }) => new Date(row.starts_at).getTime())) - now;
          const minutes = Math.max(1, Math.round(remaining / 60000));
          const describe = (row) => `${row.opponent}${row.bvb_home === null ? "" : row.bvb_home ? " (Heim)" : " (auswärts)"}`;
          const start = formatBerlin(first.starts_at, { hour: "2-digit", minute: "2-digit" });
          const single = matching.length === 1;

          await notifyPush(admin, {
            userIds: users,
            title: (single ? `In ${minutes} Min.: ${first.phase_label || PRESALE_PHASE_LABELS[first.phase]}` : `In ${minutes} Min.: BVB-Vorverkauf für ${matching.length} Spiele`).slice(0, 120),
            body: (single
              ? [describe(first), first.competition, `Start ${start} Uhr`, first.info]
              : [matching.map(({ row }) => `${describe(row)}, ${row.phase_label || PRESALE_PHASE_LABELS[row.phase]}`).join(" · "), `Start ${start} Uhr`]
            )
              .filter(Boolean)
              .join(" · ")
              .slice(0, 300),
            url: "/ticketshop",
            // Nach dem Start nützt die Erinnerung nichts mehr: dann verwerfen statt verspätet zustellen.
            options: { ttl: Math.ceil(remaining / 1000), urgency: "high" },
          });
          matching.forEach(({ ref }) => counts.set(ref, counts.get(ref) + users.length));
          sent += users.length;
        }

        for (const [ref, recipients] of counts) {
          await admin.from("mail_log").update({ recipients }).eq("kind", kind).eq("ref", ref);
        }
      } catch (error) {
        // Eintrag zurücknehmen, damit der nächste Lauf (eine Minute später) es noch mal versucht.
        for (const { ref } of claimed) await admin.from("mail_log").delete().eq("kind", kind).eq("ref", ref);
        throw error;
      }
    }
    return sent;
  };

  // Für den Cron jede Minute: Vorverkauf-Erinnerungen (auf die Minute genau) und danach eine
  // Portion aus der Push-Warteschlange, damit die Erinnerungen gleich mit rausgehen.
  const runMinuteJobs = async () => {
    const admin = createSupabaseAdminClient();
    if (!admin) return [];
    const summary = [];
    try {
      const queued = await runPresaleAlerts(admin);
      if (queued) summary.push(`Vorverkauf-Erinnerungen: ${queued}`);
    } catch (error) {
      log("error", "Vorverkauf-Erinnerungen fehlgeschlagen", { error: error.message, context: error.context });
    }
    try {
      const sent = await drainPushQueue(admin);
      if (sent) summary.push(`Pushs: ${sent}`);
    } catch (error) {
      log("error", "Push-Warteschlange fehlgeschlagen", { error: error.message, context: error.context });
    }
    return summary;
  };

  // --- Automatik (Cron) --------------------------------------------------------------------

  // Die Schritte unten der Reihe nach. Auf Cloudflare läuft jeder Schritt in einem eigenen
  // Cron-Aufruf (only = Nummer des Schritts), weil ein Aufruf im Gratis-Plan nur 50 Anfragen nach
  // außen machen darf. Ohne only (Node-Server, npm run jobs, Knopf im Adminbereich) laufen alle.
  const runScheduledJobs = async (siteUrl, { forceSync = false, only = null } = {}) => {
    const admin = createSupabaseAdminClient();
    const summary = [];

    if (!admin) {
      log("warn", "Automatik übersprungen: SUPABASE_SERVICE_ROLE_KEY fehlt");
      return summary;
    }

    let index = -1;
    const step = async (name, action) => {
      index += 1;
      if (only !== null && only !== index) return;
      try {
        const result = await action();
        if (result) summary.push(`${name}: ${typeof result === "object" ? JSON.stringify(result) : result}`);
      } catch (error) {
        log("error", `Automatik ${name} fehlgeschlagen`, { error: error.message, context: error.context });
        summary.push(`${name}: Fehler (${error.message})`);
      }
    };

    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    const soonIso = new Date(now + REMINDER_BEFORE_MS).toISOString();

    await step("Spielplan", () => syncGames(admin).catch((error) => (log("warn", "Spielplan nicht übernommen", { error: error.message }), null)));
    await step("Vorverkaufstermine", () => syncPresales(admin, { force: forceSync }).catch((error) => (log("warn", "Vorverkaufstermine nicht übernommen", { error: error.message }), null)));
    // Die Vorverkauf-Erinnerungen laufen jede Minute in runMinuteJobs().

    // 1. Erinnerung 48 Stunden vor Antragsschluss an alle, die noch keine Karte beantragt haben.
    await step("Ticket-Erinnerungen", async () => {
      const rounds = must(await admin.from("ticket_rounds").select("*, games(*)").eq("status", "open").gt("deadline", nowIso).lte("deadline", soonIso), "Vergaben");
      let count = 0;
      for (const round of rounds) {
        await once(admin, "ticket_reminder", round.id, async () => {
          const [profiles, requests] = await Promise.all([
            loadProfiles(admin),
            admin.from("ticket_requests").select("user_id").eq("round_id", round.id).then((result) => must(result, "Anträge")),
          ]);
          const asked = new Set(requests.map((request) => request.user_id));
          const ids = [...profiles.keys()].filter((id) => !asked.has(id));
          const game = gameTitle(round.games);
          await notifyPush(admin, { userIds: ids, title: `Karten für ${game}`, body: `Antragsschluss ${when(round.deadline)}`, url: "/members.html#tickets" });
          count += 1;
          return mailMembers(admin, ids, (profile) =>
            notice({
              siteUrl,
              eyebrow: "Noch zwei Tage",
              title: `Karten für ${game}`,
              intro: `Hallo ${profile.name}, du hast noch keine Karte beantragt. Antragsschluss ist ${when(round.deadline)}.`,
              details: [
                ["Anstoß", when(round.games.kickoff)],
                ["Kontingent", `${round.quota} Karten`],
                ["Pro Person", round.games.is_special ? "1 Karte (Spezialspiel)" : `bis zu ${round.max_per_member}`],
              ],
              buttonUrl: `${siteUrl}/members.html#tickets`,
              buttonLabel: "Karte beantragen",
            })
          );
        });
      }
      return count;
    });

    // 2. Antragsschluss vorbei: vergeben, Liste an die Zuständigen, Ergebnis an die Mitglieder.
    await step("Ticketvergabe", async () => {
      // Eine Vergabe pro Lauf (samt Listen und Mails rund 30 Anfragen); eine zweite, die zur
      // selben Zeit endet, kommt im nächsten Lauf 15 Minuten später dran.
      const due = must(await admin.from("ticket_rounds").select("id").eq("status", "open").lte("deadline", nowIso).order("deadline").limit(1), "Vergaben");
      let count = 0;
      for (const { id } of due) {
        const result = await allocateRound(admin, id);
        if (!result) continue;
        count += 1;
        await afterAllocation(admin, result.round, siteUrl);
      }
      return count;
    });

    // 3. Erinnerung 48 Stunden vor Anmeldeschluss einer Fahrt.
    await step("Fahrt-Erinnerungen", async () => {
      const trips = must(await admin.from("trips").select("*, games(*)").eq("status", "open").gt("deadline", nowIso).lte("deadline", soonIso), "Fahrten");
      let count = 0;
      for (const trip of trips) {
        await once(admin, "trip_reminder", trip.id, async () => {
          const [profiles, signups] = await Promise.all([
            loadProfiles(admin),
            admin.from("trip_signups").select("user_id").eq("trip_id", trip.id).then((result) => must(result, "Anmeldungen")),
          ]);
          const asked = new Set(signups.map((signup) => signup.user_id));
          const ids = [...profiles.keys()].filter((id) => !asked.has(id));
          await notifyPush(admin, { userIds: ids, title: trip.title, body: `Anmeldeschluss ${when(trip.deadline)}`, url: "/members.html#tickets" });
          count += 1;
          return mailMembers(admin, ids, (profile) =>
            notice({
              siteUrl,
              eyebrow: "Noch zwei Tage",
              title: trip.title,
              intro: `Hallo ${profile.name}, fährst du mit? Anmeldeschluss ist ${when(trip.deadline)}.`,
              details: [
                ["Abfahrt", when(trip.departure_at)],
                ["Preis", euro(trip.price_cents)],
                ...(trip.stops.length ? [["Zustieg", trip.stops.join(", ")]] : []),
              ],
              buttonUrl: `${siteUrl}/members.html#tickets`,
              buttonLabel: "Jetzt anmelden",
            })
          );
        });
      }
      return count;
    });

    // 4. Anmeldeschluss vorbei: Fahrt schließen, Liste an die Zuständigen.
    await step("Fahrtlisten", async () => {
      const due = must(await admin.from("trips").select("*, games(*)").eq("status", "open").lte("deadline", nowIso), "Fahrten");
      for (const trip of due) {
        await admin.from("trips").update({ status: "closed", updated_at: nowIso }).eq("id", trip.id).eq("status", "open");
        await once(admin, "trip_list", trip.id, () => sendTripList(admin, trip, siteUrl, "Anmeldeschluss"));
      }
      return due.length;
    });

    // 5. Am Tag vor der Abfahrt: endgültige Liste an die Zuständigen, Erinnerung an alle Mitfahrer.
    await step("Abfahrt morgen", async () => {
      const soon = must(
        await admin
          .from("trips")
          .select("*, games(*)")
          .neq("status", "done")
          .gt("departure_at", nowIso)
          .lte("departure_at", new Date(now + FINAL_LIST_BEFORE_MS).toISOString()),
        "Fahrten"
      );
      for (const trip of soon) {
        await once(admin, "trip_final", trip.id, () => sendTripList(admin, trip, siteUrl, "Abfahrt in 24 Stunden"));
        await once(admin, "trip_riders", trip.id, async () => {
          const rows = (await tripRows(admin, trip)).filter((row) => row.statusKey === "registered");
          const byUser = new Map(rows.map((row) => [row.userId, row]));
          await notifyPush(admin, { userIds: rows.map((row) => row.userId), title: `Morgen: ${trip.title}`, body: `Abfahrt ${when(trip.departure_at)}`, url: "/members.html#tickets" });
          return mailMembers(admin, rows.map((row) => row.userId), (profile, userId) =>
            notice({
              siteUrl,
              eyebrow: "Es geht los",
              title: `Morgen: ${trip.title}`,
              intro: `Hallo ${profile.name}, du bist angemeldet. Hier noch mal alles auf einen Blick.`,
              details: [
                ["Abfahrt", when(trip.departure_at)],
                ...(byUser.get(userId)?.stop ? [["Dein Zustieg", byUser.get(userId).stop]] : []),
                ["Preis", euro(trip.price_cents)],
                ...(trip.notes ? [["Hinweise", trip.notes]] : []),
              ],
              buttonUrl: `${siteUrl}/members.html#tickets`,
              buttonLabel: "Fahrt ansehen",
              footnote: "Kannst du doch nicht? Bitte sofort im Mitgliederbereich absagen, dann rückt jemand nach.",
            })
          );
        });
      }
      return soon.length;
    });

    // 6. Drei Tage nach der Abfahrt: Fahrt abschließen und Punkte vergeben.
    await step("Fahrten abgeschlossen", async () => {
      const old = must(
        await admin.from("trips").select("*").neq("status", "done").lte("departure_at", new Date(now - TRIP_AUTO_FINISH_MS).toISOString()),
        "Fahrten"
      );
      for (const trip of old) await finishTrip(admin, trip);
      return old.length;
    });

    // 7. Abgelaufene Login-Sperren löschen.
    await step("Aufräumen", async () => {
      await admin.from("rate_limits").delete().lt("expires_at", nowIso);
      return null;
    });

    if (only === null || summary.length) log("info", "Automatik gelaufen", { summary: summary.join(" | ") || "nichts zu tun" });
    return summary;
  };

  const afterAllocation = async (admin, round, siteUrl) => {
    await once(admin, "ticket_list", round.id, () => sendTicketList(admin, round, siteUrl, "Vergabe abgeschlossen"));
    if (round.notify_members) {
      await once(admin, "ticket_result", round.id, () => sendTicketResults(admin, round, siteUrl));
    }
  };

  // --- Router ---------------------------------------------------------------------------------

  const routes = [];
  const on = (method, path, handler, area = null) => {
    const pattern = new RegExp(`^${path.replace(/:(\w+)/g, "(?<$1>[^/]+)")}$`);
    routes.push({ method, pattern, handler, area, staff: path.startsWith("/api/staff/") });
  };

  const getStaff = async (admin, user) => {
    const { data } = await admin.from("profiles").select("functions").eq("id", user.id).maybeSingle();
    const functions = data?.functions || [];
    const isAdmin = isAdminUser(user);
    const areas = Object.keys(AREAS).filter((area) => isAdmin || AREAS[area].some((fn) => functions.includes(fn)));
    return { isAdmin, functions, areas };
  };

  const handle = async (request, response, pathname) => {
    if (!pathname.startsWith("/api/member/") && !pathname.startsWith("/api/staff/")) return false;

    const route = routes.find((item) => item.method === request.method && item.pattern.test(pathname));
    if (!route) return false;

    const params = { ...(pathname.match(route.pattern).groups || {}) };
    Object.entries(params).forEach(([key, value]) => {
      if (key.endsWith("Id") && key !== "entryId" && !UUID.test(value)) throw httpError(400, "Ungültige ID.");
    });

    const auth = await getSupabaseForRequest(request, response);
    if (!auth.user) {
      sendJson(response, 401, { error: "Nicht eingeloggt" });
      return true;
    }

    const admin = createSupabaseAdminClient();
    if (!admin) {
      sendJson(response, 503, { error: "SUPABASE_SERVICE_ROLE_KEY fehlt auf dem Server." });
      return true;
    }

    const staff = await getStaff(admin, auth.user);

    if (route.staff && !(route.area === "admin" ? staff.isAdmin : staff.areas.includes(route.area))) {
      sendJson(response, 403, { error: "Dafür fehlt dir die Berechtigung." });
      return true;
    }

    const body = request.method === "GET" || request.method === "DELETE" ? {} : await readJsonBody(request);
    const url = new URL(request.url, "http://localhost");
    const context = { request, response, admin, user: auth.user, staff, params, body, query: url.searchParams, siteUrl: ctx.getSiteOrigin(request) };

    try {
      await route.handler(context);
    } catch (error) {
      if (error.statusCode) throw error;
      sendServerError(response, error, error.context ? `${error.context} fehlgeschlagen` : "Datenbankfehler");
      return true;
    }

    if (route.staff && request.method !== "GET" && response.statusCode < 400) {
      await writeAuditLog({ admin, user: auth.user }, request, response, pathname);
    }

    return true;
  };

  const ok = (response, data = { ok: true }, status = 200) => sendJson(response, status, data);

  // Wer verwaltet, trägt nichts für sich selbst ein (Punkte, Karten, Plätze, Beitrag): Das
  // erledigt jemand anderes. Die eigenen Anträge laufen über den normalen Mitgliederbereich.
  const notSelf = (user, targetId) => {
    if (String(targetId) === user.id) {
      throw httpError(403, "Einträge für dich selbst nimmt bitte jemand anderes aus dem Vorstand vor.");
    }
  };

  // ==== Mitglieder-API =========================================================================

  // Alles für den Tab „Tickets & Fahrten“ und den Check-in in einem Aufruf.
  on("GET", "/api/member/games", async ({ response, admin, user }) => {
    const now = Date.now();
    const horizon = new Date(now + 10 * 24 * 60 * 60 * 1000).toISOString();

    const [games, rounds, trips, profiles] = await Promise.all([
      admin.from("games").select("*").gte("kickoff", new Date(now - CHECKIN_AFTER_MS).toISOString()).order("kickoff").limit(60).then((result) => must(result, "Spiele")),
      admin.from("ticket_rounds").select("*").neq("status", "closed").then((result) => must(result, "Vergaben")),
      admin.from("trips").select("*").neq("status", "done").gte("departure_at", new Date(now - 12 * 60 * 60 * 1000).toISOString()).order("departure_at").then((result) => must(result, "Fahrten")),
      loadProfiles(admin),
    ]);

    const roundIds = rounds.map((round) => round.id);
    const tripIds = trips.map((trip) => trip.id);
    const gameIds = games.map((game) => game.id);

    const [requests, signups, checkins] = await Promise.all([
      roundIds.length ? admin.from("ticket_requests").select("*").in("round_id", roundIds).then((result) => must(result, "Anträge")) : [],
      tripIds.length ? admin.from("trip_signups").select("*").in("trip_id", tripIds).order("queued_at").then((result) => must(result, "Anmeldungen")) : [],
      gameIds.length ? admin.from("checkins").select("game_id, user_id, created_at").in("game_id", gameIds).then((result) => must(result, "Check-ins")) : [],
    ]);

    const name = (id) => profiles.get(id)?.name || "Unbekannt";

    const shapeRound = (round, game) => {
      const list = requests.filter((request) => request.round_id === round.id);
      const mine = list.find((request) => request.user_id === user.id);
      return {
        id: round.id,
        quota: round.quota,
        maxPerMember: game.is_special ? 1 : round.max_per_member,
        deadline: round.deadline,
        status: round.status,
        notes: round.notes,
        requestedTickets: list.filter((request) => request.status !== "cancelled").reduce((sum, request) => sum + request.quantity, 0),
        applicants: list.filter((request) => request.status !== "cancelled").length,
        mine: mine && mine.status !== "cancelled" ? { quantity: mine.quantity, status: mine.status, position: mine.waitlist_position, comment: mine.comment } : null,
        allocated: list.filter((request) => request.status === "allocated").map((request) => ({ name: name(request.user_id), quantity: request.quantity, isMe: request.user_id === user.id })),
        waitlist: list
          .filter((request) => request.status === "waitlist")
          .sort((a, b) => (a.waitlist_position ?? 0) - (b.waitlist_position ?? 0))
          .map((request) => ({ name: name(request.user_id), quantity: request.quantity, isMe: request.user_id === user.id })),
        requested: list.filter((request) => request.status === "requested").map((request) => ({ name: name(request.user_id), quantity: request.quantity, isMe: request.user_id === user.id })),
      };
    };

    const shapeTrip = (trip) => {
      const list = signups.filter((signup) => signup.trip_id === trip.id && signup.status !== "cancelled");
      const mine = list.find((signup) => signup.user_id === user.id);
      const waiting = list.filter((signup) => signup.status === "waitlist");
      return {
        id: trip.id,
        gameId: trip.game_id,
        title: trip.title,
        departureAt: trip.departure_at,
        deadline: trip.deadline,
        seats: trip.seats,
        seatsTaken: list.filter((signup) => signup.status === "registered").reduce((sum, signup) => sum + signup.seats, 0),
        priceCents: trip.price_cents,
        stops: trip.stops,
        notes: trip.notes,
        status: trip.status,
        open: trip.status === "open" && new Date(trip.deadline).getTime() > now,
        mine: mine
          ? { stop: mine.stop, seats: mine.seats, status: mine.status, position: mine.status === "waitlist" ? waiting.indexOf(mine) + 1 : null, paid: mine.paid, comment: mine.comment }
          : null,
        riders: list.filter((signup) => signup.status === "registered").map((signup) => ({ name: name(signup.user_id), seats: signup.seats, stop: signup.stop, comment: signup.comment, isMe: signup.user_id === user.id })),
        waitlist: waiting.map((signup) => ({ name: name(signup.user_id), seats: signup.seats, isMe: signup.user_id === user.id })),
      };
    };

    const result = games
      .map((game) => {
        const kickoff = new Date(game.kickoff).getTime();
        const gameRounds = rounds.filter((round) => round.game_id === game.id);
        const gameTrips = trips.filter((trip) => trip.game_id === game.id);
        const gameCheckins = checkins.filter((checkin) => checkin.game_id === game.id);
        return {
          id: game.id,
          kickoff: game.kickoff,
          home: game.home,
          away: game.away,
          bvbHome: game.bvb_home,
          competition: game.competition,
          venue: game.venue,
          isSpecial: game.is_special,
          specialLabel: game.special_label,
          checkin: {
            possible: game.lat !== null && game.lng !== null,
            opensAt: new Date(kickoff - CHECKIN_BEFORE_MS).toISOString(),
            closesAt: new Date(kickoff + CHECKIN_AFTER_MS).toISOString(),
            open: now >= kickoff - CHECKIN_BEFORE_MS && now <= kickoff + CHECKIN_AFTER_MS,
            mine: gameCheckins.some((checkin) => checkin.user_id === user.id),
            people: gameCheckins.map((checkin) => ({ name: name(checkin.user_id), isMe: checkin.user_id === user.id })),
          },
          rounds: gameRounds.map((round) => shapeRound(round, game)),
          trips: gameTrips.map(shapeTrip),
        };
      })
      .filter((game) => game.rounds.length || game.trips.length || game.kickoff <= horizon);

    ok(response, {
      games: result,
      trips: trips.filter((trip) => !trip.game_id || !games.some((game) => game.id === trip.game_id)).map(shapeTrip),
    });
  });

  on("PUT", "/api/member/tickets/:roundId", async ({ response, admin, user, params, body }) => {
    const round = await loadRound(admin, params.roundId);

    if (round.status !== "open" || new Date(round.deadline).getTime() <= Date.now()) {
      throw httpError(409, "Der Antragsschluss ist vorbei.");
    }

    const max = round.games?.is_special ? 1 : round.max_per_member;
    const quantity = int(body.quantity, 1, 10, 1);

    if (quantity > max) {
      throw httpError(400, max === 1 ? "Bei diesem Spiel gibt es nur eine Karte pro Mitglied." : `Höchstens ${max} Karten pro Mitglied.`);
    }

    must(
      await admin.from("ticket_requests").upsert(
        { round_id: round.id, user_id: user.id, quantity, status: "requested", comment: clean(body.comment, 300), updated_at: new Date().toISOString() },
        { onConflict: "round_id,user_id" }
      ),
      "Antrag"
    );
    log("info", "Karte beantragt", { user: user.id.slice(0, 8), round: round.id, quantity });
    ok(response);
  });

  on("DELETE", "/api/member/tickets/:roundId", async ({ response, admin, user, params, siteUrl }) => {
    const round = await loadRound(admin, params.roundId);
    const ids = idList(must(await admin.rpc("ticket_cancel", { p_round: round.id, p_user: user.id }), "Zurückgeben"));
    await notifyTicketPromoted(admin, round, ids, siteUrl);
    log("info", "Karte zurückgegeben", { user: user.id.slice(0, 8), round: round.id, promoted: ids.length });
    ok(response, { ok: true, promoted: ids.length });
  });

  const tripError = (error) => {
    if (/trip_closed/.test(error.message)) return httpError(409, "Der Anmeldeschluss ist vorbei.");
    if (/not_enough_seats/.test(error.message)) return httpError(409, "So viele Plätze sind nicht mehr frei.");
    if (/trip_not_found/.test(error.message)) return httpError(404, "Fahrt nicht gefunden.");
    return error;
  };

  on("PUT", "/api/member/trips/:tripId", async ({ response, admin, user, params, body }) => {
    const trip = await loadTrip(admin, params.tripId);
    const stop = clean(body.stop, 120);

    if (trip.stops.length && !trip.stops.includes(stop)) {
      throw httpError(400, "Bitte wähle einen Zustieg aus der Liste.");
    }

    const { data, error } = await admin.rpc("trip_join", {
      p_trip: trip.id,
      p_user: user.id,
      p_stop: stop,
      p_seats: int(body.seats, 1, 4, 1),
      p_comment: clean(body.comment, 300),
    });
    if (error) throw tripError(error);
    log("info", "Fahrt angemeldet", { user: user.id.slice(0, 8), trip: trip.id, status: data });
    ok(response, { status: data });
  });

  on("DELETE", "/api/member/trips/:tripId", async ({ response, admin, user, params, siteUrl }) => {
    const trip = await loadTrip(admin, params.tripId);
    const { data, error } = await admin.rpc("trip_leave", { p_trip: trip.id, p_user: user.id });
    if (error) throw tripError(error);
    const ids = idList(data);
    await notifyTripPromoted(admin, trip, ids, siteUrl);
    ok(response, { ok: true, promoted: ids.length });
  });

  // Check-in: Der Standort wird nur hier geprüft und nicht gespeichert.
  on("POST", "/api/member/checkin/:gameId", async ({ response, admin, user, params, body }) => {
    const game = must(await admin.from("games").select("*").eq("id", params.gameId).maybeSingle(), "Spiel");
    if (!game) throw httpError(404, "Spiel nicht gefunden.");

    const kickoff = new Date(game.kickoff).getTime();
    if (Date.now() < kickoff - CHECKIN_BEFORE_MS || Date.now() > kickoff + CHECKIN_AFTER_MS) {
      throw httpError(409, "Einchecken geht ab drei Stunden vor bis drei Stunden nach dem Anstoß.");
    }

    if (game.lat === null || game.lng === null) {
      throw httpError(409, "Für dieses Stadion fehlt noch der Standort. Sag dem Vorstand Bescheid.");
    }

    const lat = Number(body.lat);
    const lng = Number(body.lng);
    const accuracy = Math.min(Math.max(Number(body.accuracy) || 0, 0), 500);

    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
      throw httpError(400, "Standort fehlt.");
    }

    const distance = distanceMeters({ lat, lng }, { lat: game.lat, lng: game.lng });
    if (distance > CHECKIN_RADIUS_M + accuracy) {
      throw httpError(409, `Du bist noch ${distance >= 10000 ? `${Math.round(distance / 1000)} km` : `${(distance / 1000).toFixed(1).replace(".", ",")} km`} vom Stadion entfernt.`);
    }

    const { error } = await admin.from("checkins").insert({ game_id: game.id, user_id: user.id, method: "gps" });
    if (error && error.code !== "23505") throw error;

    const rules = await pointRules(admin);
    const points = Number(game.bvb_home ? rules.checkin_home : rules.checkin_away) || 0;
    await awardPoints(admin, [
      { user_id: user.id, season: seasonOf(game.kickoff), points, source: "checkin", source_ref: game.id, reason: `Im Stadion: ${gameTitle(game)}` },
    ]);

    log("info", "Check-in", { user: user.id.slice(0, 8), game: game.id });
    ok(response, { ok: true, points });
  });

  on("GET", "/api/member/points", async ({ response, admin, user }) => {
    const rules = await pointRules(admin);
    const [totals, profiles, entries] = await Promise.all([
      pointTotals(admin, rules),
      loadProfiles(admin),
      admin.from("points_ledger").select("points, reason, source, season, created_at").eq("user_id", user.id).order("created_at", { ascending: false }).limit(50).then((result) => must(result, "Punkte")),
    ]);

    ok(response, {
      rules,
      windowLabel: POINT_WINDOWS[rules.window] || POINT_WINDOWS.season,
      season: seasonOf(),
      total: totals.get(user.id) || 0,
      entries,
      ranking: [...profiles.values()]
        .map((profile) => ({ name: profile.name, points: totals.get(profile.id) || 0, isMe: profile.id === user.id, functions: profile.functions.map((fn) => FUNCTION_LABELS[fn]) }))
        .sort((a, b) => b.points - a.points || a.name.localeCompare(b.name, "de")),
    });
  });

  on("GET", "/api/member/details", async ({ response, admin, user }) => {
    const { data } = await admin.from("member_details").select("*").eq("user_id", user.id).maybeSingle();
    ok(response, {
      bvbMemberNumber: data?.bvb_member_number || "",
      phone: data?.phone || "",
      emergencyContact: data?.emergency_contact || "",
      hasSeasonTicket: Boolean(data?.has_season_ticket),
      emailNotifications: data ? data.email_notifications !== false : true,
    });
  });

  on("PUT", "/api/member/details", async ({ response, admin, user, body }) => {
    const bvb = clean(body.bvbMemberNumber, 20);
    if (bvb && !/^[0-9A-Za-z\- ]+$/.test(bvb)) throw httpError(400, "Die BVB-Mitgliedsnummer enthält ungültige Zeichen.");

    must(
      await admin.from("member_details").upsert(
        {
          user_id: user.id,
          bvb_member_number: bvb,
          phone: clean(body.phone, 30),
          emergency_contact: clean(body.emergencyContact, 120),
          has_season_ticket: Boolean(body.hasSeasonTicket),
          email_notifications: body.emailNotifications !== false,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "user_id" }
      ),
      "Angaben"
    );
    ok(response);
  });

  on("GET", "/api/member/fees", async ({ response, admin, user }) => {
    const season = seasonOf();
    const settings = await getSetting(admin, "fees", { amount_cents: 0, due: "" });
    const { data } = await admin.from("fee_payments").select("amount_cents, paid_at").eq("user_id", user.id).eq("season", season).maybeSingle();
    ok(response, { season, amountCents: settings.amount_cents, due: settings.due, paid: data || null });
  });

  // Abstimmungen: offene und die der letzten 30 Tage.
  const shapePolls = async (admin, userId, { staffView = false } = {}) => {
    let query = admin.from("polls").select("*").order("created_at", { ascending: false });
    if (!staffView) query = query.or(`closes_at.is.null,closes_at.gt."${new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString()}"`);
    const polls = must(await query.limit(staffView ? 100 : 20), "Abstimmungen");
    if (!polls.length) return [];

    const [votes, profiles] = await Promise.all([
      admin.from("poll_votes").select("poll_id, user_id, option_index").in("poll_id", polls.map((poll) => poll.id)).then((result) => must(result, "Stimmen")),
      loadProfiles(admin),
    ]);

    return polls.map((poll) => {
      const pollVotes = votes.filter((vote) => vote.poll_id === poll.id);
      const voters = new Set(pollVotes.map((vote) => vote.user_id));
      return {
        id: poll.id,
        question: poll.question,
        description: poll.description,
        multiple: poll.multiple,
        anonymous: poll.anonymous,
        closesAt: poll.closes_at,
        closed: Boolean(poll.closes_at && new Date(poll.closes_at).getTime() <= Date.now()),
        createdAt: poll.created_at,
        voters: voters.size,
        mine: pollVotes.filter((vote) => vote.user_id === userId).map((vote) => vote.option_index),
        options: poll.options.map((label, index) => {
          const optionVotes = pollVotes.filter((vote) => vote.option_index === index);
          return {
            label,
            votes: optionVotes.length,
            names: poll.anonymous ? [] : optionVotes.map((vote) => profiles.get(vote.user_id)?.name || "Unbekannt"),
          };
        }),
      };
    });
  };

  on("GET", "/api/member/polls", async ({ response, admin, user }) => ok(response, await shapePolls(admin, user.id)));

  on("PUT", "/api/member/polls/:pollId", async ({ response, admin, user, params, body }) => {
    const poll = must(await admin.from("polls").select("*").eq("id", params.pollId).maybeSingle(), "Abstimmung");
    if (!poll) throw httpError(404, "Abstimmung nicht gefunden.");
    if (poll.closes_at && new Date(poll.closes_at).getTime() <= Date.now()) throw httpError(409, "Die Abstimmung ist schon beendet.");

    const choices = [...new Set((Array.isArray(body.choices) ? body.choices : []).map(Number))].filter(
      (index) => Number.isInteger(index) && index >= 0 && index < poll.options.length
    );
    if (!choices.length) throw httpError(400, "Bitte wähle eine Antwort.");
    if (!poll.multiple && choices.length > 1) throw httpError(400, "Hier geht nur eine Antwort.");

    must(await admin.from("poll_votes").delete().eq("poll_id", poll.id).eq("user_id", user.id), "Stimme");
    must(await admin.from("poll_votes").insert(choices.map((index) => ({ poll_id: poll.id, user_id: user.id, option_index: index }))), "Stimme");
    ok(response);
  });

  // BVB-Vorverkauf: anstehende Termine und eigene Erinnerungs-Einstellungen
  on("GET", "/api/member/presales", async ({ response, admin, user }) => {
    const since = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
    const [rows, details, state] = await Promise.all([
      admin.from("presales").select("*").gte("starts_at", since).order("starts_at").limit(40).then((result) => must(result, "Vorverkauf")),
      admin.from("member_details").select("presale_push").eq("user_id", user.id).maybeSingle(),
      getSetting(admin, "presale_sync", { at: 0, okAt: 0 }),
    ]);
    ok(response, {
      prefs: presalePrefs(details.data?.presale_push),
      syncedAt: state.okAt ? new Date(state.okAt).toISOString() : null,
      source: presale.PRESALE_URL,
      shop: "/ticketshop",
      presales: rows.map((row) => ({
        key: row.key,
        opponent: row.opponent,
        bvbHome: row.bvb_home,
        competition: row.competition,
        match: row.match_label,
        kickoff: row.kickoff,
        phase: row.phase,
        phaseLabel: row.phase_label || PRESALE_PHASE_LABELS[row.phase],
        startsAt: row.starts_at,
        hasTime: row.has_time,
        info: row.info,
      })),
    });
  });

  on("PUT", "/api/member/presale-push", async ({ response, admin, user, body }) => {
    const prefs = presalePrefs(body);
    must(await admin.from("member_details").upsert({ user_id: user.id, presale_push: prefs, updated_at: new Date().toISOString() }, { onConflict: "user_id" }), "Einstellungen");
    ok(response, { prefs });
  });

  // Push-Abo des Geräts
  on("GET", "/api/member/push", async ({ response, admin, user }) => {
    const { count } = await admin.from("push_subscriptions").select("endpoint", { count: "exact", head: true }).eq("user_id", user.id);
    ok(response, { configured: push.isConfigured(), publicKey: push.publicKey(), devices: count || 0 });
  });

  on("POST", "/api/member/push", async ({ response, admin, user, body }) => {
    const endpoint = String(body.endpoint || "");
    if (!push.isAllowedEndpoint(endpoint) || endpoint.length > 1000) throw httpError(400, "Dieses Gerät unterstützt keine Benachrichtigungen.");
    must(await admin.from("push_subscriptions").upsert({ endpoint, user_id: user.id }, { onConflict: "endpoint" }), "Push-Abo");
    ok(response);
  });

  on("PUT", "/api/member/push/remove", async ({ response, admin, user, body }) => {
    must(await admin.from("push_subscriptions").delete().eq("endpoint", String(body.endpoint || "")).eq("user_id", user.id), "Push-Abo");
    ok(response);
  });

  // Der Service Worker holt hier den Text zur gerade angekommenen Benachrichtigung.
  on("GET", "/api/member/notifications/latest", async ({ response, admin, user }) => {
    const { data } = await admin
      .from("notifications")
      .select("title, body, url, created_at")
      .or(`user_id.is.null,user_id.eq.${user.id}`)
      .gte("created_at", new Date(Date.now() - 6 * 60 * 60 * 1000).toISOString())
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    ok(response, data || { title: "Bottwartal Borussen", body: "Es gibt Neuigkeiten im Mitgliederbereich.", url: "/members.html" });
  });

  // ==== Verwaltungs-API ==========================================================================

  on("GET", "/api/staff/me", async ({ response, staff }) => ok(response, { ...staff, functionLabels: FUNCTION_LABELS }));

  on(
    "GET",
    "/api/staff/members",
    async ({ response, admin }) => {
      const profiles = await loadProfiles(admin);
      ok(response, [...profiles.values()].sort((a, b) => a.name.localeCompare(b.name, "de")));
    },
    "games"
  );

  // --- Spiele ---
  const gameValues = (body) => {
    const values = {};
    if ("kickoff" in body) {
      const iso = berlinLocalToIso(body.kickoff);
      if (!iso) throw httpError(400, "Bitte Datum und Uhrzeit des Anstoßes angeben.");
      values.kickoff = iso;
    }
    if ("home" in body) values.home = clean(body.home, 60);
    if ("away" in body) values.away = clean(body.away, 60);
    if ("bvb_home" in body) values.bvb_home = Boolean(body.bvb_home);
    if ("competition" in body) values.competition = clean(body.competition, 80);
    if ("venue" in body) values.venue = clean(body.venue, 80);
    if ("is_special" in body) values.is_special = Boolean(body.is_special);
    if ("special_label" in body) values.special_label = clean(body.special_label, 40);
    if ("lat" in body || "lng" in body) {
      const lat = coordinate(body.lat, 90);
      const lng = coordinate(body.lng, 180);
      if (lat === undefined || lng === undefined || (lat === null) !== (lng === null)) throw httpError(400, "Breiten- und Längengrad bitte beide als Zahl angeben, z. B. 51.4926 und 7.4519.");
      values.lat = lat;
      values.lng = lng;
    }
    if (values.home === "" || values.away === "") throw httpError(400, "Heim- und Gastmannschaft angeben.");
    return values;
  };

  on(
    "GET",
    "/api/staff/games",
    async ({ response, admin, query }) => {
      const past = query.get("past") === "1";
      const since = new Date(Date.now() - (past ? 120 : 2) * 24 * 60 * 60 * 1000).toISOString();
      const [games, rounds, trips, checkins] = await Promise.all([
        admin.from("games").select("*").gte("kickoff", since).order("kickoff").limit(200).then((result) => must(result, "Spiele")),
        admin.from("ticket_rounds").select("id, game_id, status, quota, deadline").then((result) => must(result, "Vergaben")),
        admin.from("trips").select("id, game_id, title, status, departure_at").then((result) => must(result, "Fahrten")),
        admin.from("checkins").select("game_id").then((result) => must(result, "Check-ins")),
      ]);
      ok(
        response,
        games.map((game) => ({
          ...game,
          kickoffLocal: isoToBerlinLocal(game.kickoff),
          rounds: rounds.filter((round) => round.game_id === game.id),
          trips: trips.filter((trip) => trip.game_id === game.id),
          checkins: checkins.filter((checkin) => checkin.game_id === game.id).length,
        }))
      );
    },
    "games"
  );

  on(
    "POST",
    "/api/staff/games/sync",
    async ({ response, admin }) => {
      const result = await syncGames(admin, { force: true });
      response.auditLabel = `${result.added} neu, ${result.changed} geändert`;
      ok(response, result);
    },
    "games"
  );

  on(
    "POST",
    "/api/staff/games",
    async ({ response, admin, body }) => {
      const values = gameValues(body);
      if (!values.kickoff || !values.home || !values.away) throw httpError(400, "Anstoß, Heim- und Gastmannschaft angeben.");
      if (!("lat" in values)) {
        const stadium = values.bvb_home !== false ? findStadium("dortmund") : findStadium(values.home);
        values.lat = stadium?.lat ?? null;
        values.lng = stadium?.lng ?? null;
      }
      const game = must(await admin.from("games").insert(values).select().single(), "Spiel");
      response.auditLabel = gameTitle(game);
      ok(response, game, 201);
    },
    "games"
  );

  on(
    "PUT",
    "/api/staff/games/:gameId",
    async ({ response, admin, params, body }) => {
      const game = must(await admin.from("games").update({ ...gameValues(body), updated_at: new Date().toISOString() }).eq("id", params.gameId).select().single(), "Spiel");
      response.auditLabel = gameTitle(game);
      ok(response, game);
    },
    "games"
  );

  on(
    "DELETE",
    "/api/staff/games/:gameId",
    async ({ response, admin, params }) => {
      const deleted = must(await admin.from("games").delete().eq("id", params.gameId).select("home, away"), "Spiel");
      response.auditLabel = gameTitle(deleted?.[0]);
      ok(response);
    },
    "games"
  );

  on(
    "GET",
    "/api/staff/games/:gameId/checkins",
    async ({ response, admin, params }) => {
      const [rows, profiles] = await Promise.all([
        admin.from("checkins").select("user_id, method, created_at").eq("game_id", params.gameId).order("created_at").then((result) => must(result, "Check-ins")),
        loadProfiles(admin),
      ]);
      ok(response, rows.map((row) => ({ ...row, name: profiles.get(row.user_id)?.name || "Unbekannt" })));
    },
    "games"
  );

  on(
    "POST",
    "/api/staff/games/:gameId/checkins",
    async ({ response, admin, params, body, user }) => {
      if (!UUID.test(String(body.userId))) throw httpError(400, "Bitte ein Mitglied auswählen.");
      notSelf(user, body.userId);
      const game = must(await admin.from("games").select("*").eq("id", params.gameId).single(), "Spiel");
      const { error } = await admin.from("checkins").insert({ game_id: game.id, user_id: body.userId, method: "manual" });
      if (error && error.code !== "23505") throw error;
      const rules = await pointRules(admin);
      await awardPoints(admin, [
        {
          user_id: body.userId,
          season: seasonOf(game.kickoff),
          points: Number(game.bvb_home ? rules.checkin_home : rules.checkin_away) || 0,
          source: "checkin",
          source_ref: game.id,
          reason: `Im Stadion: ${gameTitle(game)} (nachgetragen)`,
          created_by: user.id,
        },
      ]);
      response.auditLabel = `Check-in ${gameTitle(game)}`;
      ok(response, { ok: true }, 201);
    },
    "games"
  );

  on(
    "DELETE",
    "/api/staff/games/:gameId/checkins/:userId",
    async ({ response, admin, params }) => {
      must(await admin.from("checkins").delete().eq("game_id", params.gameId).eq("user_id", params.userId), "Check-in");
      must(await admin.from("points_ledger").delete().eq("user_id", params.userId).eq("source", "checkin").eq("source_ref", params.gameId), "Punkte");
      response.auditLabel = "Check-in entfernt";
      ok(response);
    },
    "games"
  );

  // --- Ticketvergabe ---
  const roundValues = (body, game) => {
    const values = {};
    if ("quota" in body) values.quota = int(body.quota, 1, 500, 1);
    if ("max_per_member" in body) values.max_per_member = game?.is_special ? 1 : int(body.max_per_member, 1, 10, 1);
    if ("deadline" in body) {
      const iso = berlinLocalToIso(body.deadline);
      if (!iso) throw httpError(400, "Bitte einen Antragsschluss angeben.");
      values.deadline = iso;
    }
    if ("notes" in body) values.notes = clean(body.notes, 1000);
    if ("notify_members" in body) values.notify_members = Boolean(body.notify_members);
    return values;
  };

  on(
    "GET",
    "/api/staff/rounds",
    async ({ response, admin, query }) => {
      let request = admin.from("ticket_rounds").select("*, games(*)").order("deadline", { ascending: false }).limit(60);
      if (query.get("all") !== "1") request = request.neq("status", "closed");
      const rounds = must(await request, "Vergaben");
      const requests = rounds.length
        ? must(await admin.from("ticket_requests").select("round_id, quantity, status").in("round_id", rounds.map((round) => round.id)), "Anträge")
        : [];
      ok(
        response,
        rounds.map((round) => {
          const list = requests.filter((item) => item.round_id === round.id && item.status !== "cancelled");
          return {
            ...round,
            deadlineLocal: isoToBerlinLocal(round.deadline),
            applicants: list.length,
            requestedTickets: list.reduce((sum, item) => sum + item.quantity, 0),
            allocatedTickets: list.filter((item) => item.status === "allocated").reduce((sum, item) => sum + item.quantity, 0),
          };
        })
      );
    },
    "tickets"
  );

  on(
    "GET",
    "/api/staff/rounds/:roundId",
    async ({ response, admin, params }) => {
      const round = await loadRound(admin, params.roundId);
      ok(response, { round: { ...round, deadlineLocal: isoToBerlinLocal(round.deadline) }, rows: await ticketRows(admin, round) });
    },
    "tickets"
  );

  on(
    "POST",
    "/api/staff/rounds",
    async ({ response, admin, body }) => {
      if (!UUID.test(String(body.game_id))) throw httpError(400, "Bitte ein Spiel auswählen.");
      const game = must(await admin.from("games").select("*").eq("id", body.game_id).maybeSingle(), "Spiel");
      if (!game) throw httpError(404, "Spiel nicht gefunden.");
      const values = roundValues({ max_per_member: 1, notify_members: true, ...body }, game);
      if (!values.deadline || !values.quota) throw httpError(400, "Kontingent und Antragsschluss angeben.");
      const round = must(await admin.from("ticket_rounds").insert({ ...values, game_id: game.id }).select().single(), "Vergabe");
      response.auditLabel = gameTitle(game);

      await notifyPush(admin, {
        title: `Karten für ${gameTitle(game)}`,
        body: `Jetzt beantragen, Antragsschluss ${when(round.deadline)}`,
        url: "/members.html#tickets",
      });
      ok(response, round, 201);
    },
    "tickets"
  );

  on(
    "PUT",
    "/api/staff/rounds/:roundId",
    async ({ response, admin, params, body, siteUrl }) => {
      const current = await loadRound(admin, params.roundId);
      const values = roundValues(body, current.games);
      if (body.status && ["open", "allocated", "closed"].includes(body.status)) values.status = body.status;
      const round = must(await admin.from("ticket_rounds").update({ ...values, updated_at: new Date().toISOString() }).eq("id", current.id).select("*, games(*)").single(), "Vergabe");

      // Mehr Karten im Kontingent: Warteliste rückt nach.
      if (round.status === "allocated" && round.quota > current.quota) {
        const promoted = must(await admin.rpc("ticket_promote", { p_round: round.id }), "Nachrücken") || [];
        await notifyTicketPromoted(admin, round, idList(promoted), siteUrl);
      }
      response.auditLabel = gameTitle(round.games);
      ok(response, round);
    },
    "tickets"
  );

  on(
    "DELETE",
    "/api/staff/rounds/:roundId",
    async ({ response, admin, params }) => {
      const round = await loadRound(admin, params.roundId);
      must(await admin.from("ticket_rounds").delete().eq("id", round.id), "Vergabe");
      response.auditLabel = gameTitle(round.games);
      ok(response);
    },
    "tickets"
  );

  // Vor dem Antragsschluss von Hand vergeben (sonst macht es die Automatik).
  on(
    "POST",
    "/api/staff/rounds/:roundId/allocate",
    async ({ response, admin, params, siteUrl }) => {
      const result = await allocateRound(admin, params.roundId);
      if (!result) throw httpError(409, "Diese Vergabe ist schon gelaufen.");
      await afterAllocation(admin, result.round, siteUrl);
      response.auditLabel = gameTitle(result.round.games);
      ok(response, { allocated: result.allocated.length, waitlist: result.waitlist.length });
    },
    "tickets"
  );

  on(
    "POST",
    "/api/staff/rounds/:roundId/mail",
    async ({ response, admin, params, siteUrl }) => {
      const round = await loadRound(admin, params.roundId);
      const sent = await sendTicketList(admin, round, siteUrl, "Aktueller Stand");
      if (!sent) throw httpError(502, "Die Mail konnte nicht versendet werden. Details stehen im Server-Log.");
      response.auditLabel = `Liste ${gameTitle(round.games)} verschickt`;
      ok(response);
    },
    "tickets"
  );

  on(
    "GET",
    "/api/staff/rounds/:roundId/list.csv",
    async ({ response, admin, params }) => {
      const round = await loadRound(admin, params.roundId);
      const rows = (await ticketRows(admin, round)).filter((row) => row.statusKey !== "cancelled");
      response.writeHead(200, {
        ...ctx.SECURITY_HEADERS,
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="tickets-${fileSlug(gameTitle(round.games))}.csv"`,
        "Cache-Control": "no-store",
      });
      response.end(toCsv(TICKET_COLUMNS, rows));
    },
    "tickets"
  );

  // Von Hand: Antrag für jemanden eintragen (z. B. ohne Login) …
  on(
    "POST",
    "/api/staff/rounds/:roundId/requests",
    async ({ response, admin, params, body, user }) => {
      if (!UUID.test(String(body.userId))) throw httpError(400, "Bitte ein Mitglied auswählen.");
      notSelf(user, body.userId);
      const round = await loadRound(admin, params.roundId);
      const max = round.games?.is_special ? 1 : round.max_per_member;
      must(
        await admin.from("ticket_requests").upsert(
          {
            round_id: round.id,
            user_id: body.userId,
            quantity: int(body.quantity, 1, max, 1),
            status: round.status === "open" ? "requested" : "waitlist",
            waitlist_position: round.status === "open" ? null : 9999,
            comment: clean(body.comment, 300),
            updated_at: new Date().toISOString(),
          },
          { onConflict: "round_id,user_id" }
        ),
        "Antrag"
      );
      response.auditLabel = `Antrag ${gameTitle(round.games)} eingetragen`;
      ok(response, { ok: true }, 201);
    },
    "tickets"
  );

  // … oder Status, Anzahl und Wartelistenplatz ändern.
  on(
    "PUT",
    "/api/staff/rounds/:roundId/requests/:userId",
    async ({ response, admin, params, body, siteUrl, user }) => {
      notSelf(user, params.userId);
      const round = await loadRound(admin, params.roundId);
      const updates = { updated_at: new Date().toISOString() };
      if (body.status && ["requested", "allocated", "waitlist", "cancelled"].includes(body.status)) updates.status = body.status;
      if ("quantity" in body) updates.quantity = int(body.quantity, 1, 10, 1);
      if ("position" in body) updates.waitlist_position = body.position === null || body.position === "" ? null : int(body.position, 1, 9999, 1);
      if (updates.status && updates.status !== "waitlist") updates.waitlist_position = null;

      must(await admin.from("ticket_requests").update(updates).eq("round_id", round.id).eq("user_id", params.userId), "Antrag");

      if (round.status === "allocated" && updates.status === "cancelled") {
        const promoted = must(await admin.rpc("ticket_promote", { p_round: round.id }), "Nachrücken") || [];
        await notifyTicketPromoted(admin, round, idList(promoted), siteUrl);
      }
      response.auditLabel = `Antrag ${gameTitle(round.games)}: ${STATUS_LABELS[updates.status] || "geändert"}`;
      ok(response);
    },
    "tickets"
  );

  // --- Fahrten ---
  const tripValues = (body) => {
    const values = {};
    if ("title" in body) {
      values.title = clean(body.title, 120);
      if (!values.title) throw httpError(400, "Die Fahrt braucht einen Titel.");
    }
    if ("game_id" in body) values.game_id = UUID.test(String(body.game_id)) ? body.game_id : null;
    for (const [key, label] of [["departure_at", "Abfahrt"], ["deadline", "Anmeldeschluss"]]) {
      if (key in body) {
        const iso = berlinLocalToIso(body[key]);
        if (!iso) throw httpError(400, `Bitte ${label} mit Datum und Uhrzeit angeben.`);
        values[key] = iso;
      }
    }
    if ("seats" in body) values.seats = int(body.seats, 1, 500, 1);
    if ("price" in body) values.price_cents = Math.round(Math.min(Math.max(Number(String(body.price).replace(",", ".")) || 0, 0), 1000) * 100);
    if ("stops" in body) {
      values.stops = String(body.stops)
        .split("\n")
        .map((stop) => clean(stop, 120))
        .filter(Boolean)
        .slice(0, 12);
    }
    if ("notes" in body) values.notes = clean(body.notes, 2000);
    if (body.status && ["open", "closed", "done"].includes(body.status)) values.status = body.status;
    return values;
  };

  on(
    "GET",
    "/api/staff/trips",
    async ({ response, admin, query }) => {
      let request = admin.from("trips").select("*, games(home, away, kickoff)").order("departure_at", { ascending: query.get("all") !== "1" }).limit(60);
      if (query.get("all") !== "1") request = request.neq("status", "done");
      const trips = must(await request, "Fahrten");
      const signups = trips.length ? must(await admin.from("trip_signups").select("trip_id, seats, status").in("trip_id", trips.map((trip) => trip.id)), "Anmeldungen") : [];
      ok(
        response,
        trips.map((trip) => ({
          ...trip,
          departureLocal: isoToBerlinLocal(trip.departure_at),
          deadlineLocal: isoToBerlinLocal(trip.deadline),
          seatsTaken: signups.filter((signup) => signup.trip_id === trip.id && signup.status === "registered").reduce((sum, signup) => sum + signup.seats, 0),
          waiting: signups.filter((signup) => signup.trip_id === trip.id && signup.status === "waitlist").length,
        }))
      );
    },
    "trips"
  );

  on(
    "GET",
    "/api/staff/trips/:tripId",
    async ({ response, admin, params }) => {
      const trip = await loadTrip(admin, params.tripId);
      ok(response, { trip: { ...trip, departureLocal: isoToBerlinLocal(trip.departure_at), deadlineLocal: isoToBerlinLocal(trip.deadline) }, rows: await tripRows(admin, trip) });
    },
    "trips"
  );

  on(
    "POST",
    "/api/staff/trips",
    async ({ response, admin, body }) => {
      const values = tripValues(body);
      if (!values.title || !values.departure_at || !values.deadline || !values.seats) throw httpError(400, "Titel, Abfahrt, Anmeldeschluss und Plätze angeben.");
      if (values.deadline > values.departure_at) throw httpError(400, "Der Anmeldeschluss muss vor der Abfahrt liegen.");
      const trip = must(await admin.from("trips").insert(values).select().single(), "Fahrt");
      response.auditLabel = trip.title;
      await notifyPush(admin, { title: trip.title, body: `Anmeldung offen bis ${when(trip.deadline)}`, url: "/members.html#tickets" });
      ok(response, trip, 201);
    },
    "trips"
  );

  on(
    "PUT",
    "/api/staff/trips/:tripId",
    async ({ response, admin, params, body, siteUrl }) => {
      const current = await loadTrip(admin, params.tripId);
      const trip = must(await admin.from("trips").update({ ...tripValues(body), updated_at: new Date().toISOString() }).eq("id", current.id).select("*, games(*)").single(), "Fahrt");
      if (trip.seats > current.seats) {
        const promoted = must(await admin.rpc("trip_promote", { p_trip: trip.id }), "Nachrücken") || [];
        await notifyTripPromoted(admin, trip, idList(promoted), siteUrl);
      }
      response.auditLabel = trip.title;
      ok(response, trip);
    },
    "trips"
  );

  on(
    "DELETE",
    "/api/staff/trips/:tripId",
    async ({ response, admin, params }) => {
      const deleted = must(await admin.from("trips").delete().eq("id", params.tripId).select("title"), "Fahrt");
      response.auditLabel = deleted?.[0]?.title;
      ok(response);
    },
    "trips"
  );

  on(
    "POST",
    "/api/staff/trips/:tripId/signups",
    async ({ response, admin, params, body, user }) => {
      if (!UUID.test(String(body.userId))) throw httpError(400, "Bitte ein Mitglied auswählen.");
      notSelf(user, body.userId);
      const trip = await loadTrip(admin, params.tripId);
      must(
        await admin.from("trip_signups").upsert(
          { trip_id: trip.id, user_id: body.userId, stop: clean(body.stop, 120), seats: int(body.seats, 1, 4, 1), status: "registered", comment: clean(body.comment, 300), updated_at: new Date().toISOString() },
          { onConflict: "trip_id,user_id" }
        ),
        "Anmeldung"
      );
      response.auditLabel = `Anmeldung ${trip.title} eingetragen`;
      ok(response, { ok: true }, 201);
    },
    "trips"
  );

  on(
    "PUT",
    "/api/staff/trips/:tripId/signups/:userId",
    async ({ response, admin, params, body, siteUrl, user }) => {
      notSelf(user, params.userId);
      const trip = await loadTrip(admin, params.tripId);

      if (body.status === "cancelled") {
        const { data, error } = await admin.rpc("trip_leave", { p_trip: trip.id, p_user: params.userId });
        if (error) throw error;
        await notifyTripPromoted(admin, trip, idList(data), siteUrl);
      } else {
        const updates = { updated_at: new Date().toISOString() };
        if ("paid" in body) updates.paid = Boolean(body.paid);
        if ("attended" in body) updates.attended = body.attended === null ? null : Boolean(body.attended);
        if (body.status === "registered" || body.status === "waitlist") updates.status = body.status;
        must(await admin.from("trip_signups").update(updates).eq("trip_id", trip.id).eq("user_id", params.userId), "Anmeldung");
      }
      response.auditLabel = `Anmeldung ${trip.title} geändert`;
      ok(response);
    },
    "trips"
  );

  on(
    "POST",
    "/api/staff/trips/:tripId/finish",
    async ({ response, admin, params }) => {
      const trip = await loadTrip(admin, params.tripId);
      const riders = await finishTrip(admin, trip);
      response.auditLabel = `${trip.title} abgeschlossen`;
      ok(response, { riders });
    },
    "trips"
  );

  on(
    "POST",
    "/api/staff/trips/:tripId/mail",
    async ({ response, admin, params, siteUrl }) => {
      const trip = await loadTrip(admin, params.tripId);
      const sent = await sendTripList(admin, trip, siteUrl, "Aktueller Stand");
      if (!sent) throw httpError(502, "Die Mail konnte nicht versendet werden. Details stehen im Server-Log.");
      response.auditLabel = `Liste ${trip.title} verschickt`;
      ok(response);
    },
    "trips"
  );

  on(
    "GET",
    "/api/staff/trips/:tripId/list.csv",
    async ({ response, admin, params }) => {
      const trip = await loadTrip(admin, params.tripId);
      const rows = (await tripRows(admin, trip)).filter((row) => row.statusKey !== "cancelled");
      response.writeHead(200, {
        ...ctx.SECURITY_HEADERS,
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="fahrt-${fileSlug(trip.title)}.csv"`,
        "Cache-Control": "no-store",
      });
      response.end(toCsv(TRIP_COLUMNS, rows));
    },
    "trips"
  );

  // --- Punkte ---
  on(
    "GET",
    "/api/staff/points",
    async ({ response, admin }) => {
      const rules = await pointRules(admin);
      const [totals, allTotals, profiles, entries] = await Promise.all([
        pointTotals(admin, rules),
        pointTotals(admin, { window: "all" }),
        loadProfiles(admin),
        admin.from("points_ledger").select("*").order("created_at", { ascending: false }).limit(150).then((result) => must(result, "Punkte")),
      ]);
      ok(response, {
        rules,
        windows: POINT_WINDOWS,
        season: seasonOf(),
        totals: [...profiles.values()]
          .map((profile) => ({ id: profile.id, name: profile.name, points: totals.get(profile.id) || 0, allTime: allTotals.get(profile.id) || 0 }))
          .sort((a, b) => b.points - a.points || a.name.localeCompare(b.name, "de")),
        entries: entries.map((entry) => ({ ...entry, name: profiles.get(entry.user_id)?.name || "Unbekannt" })),
      });
    },
    "points"
  );

  on(
    "PUT",
    "/api/staff/points/rules",
    async ({ response, admin, body }) => {
      const rules = {
        checkin_home: int(body.checkin_home, -20, 20, 0),
        checkin_away: int(body.checkin_away, -20, 20, 0),
        trip: int(body.trip, -20, 20, 0),
        ticket_allocated: int(body.ticket_allocated, -20, 20, 0),
        window: POINT_WINDOWS[body.window] ? body.window : "season",
      };
      await setSetting(admin, "points", rules);
      response.auditLabel = "Punkte-Regeln";
      ok(response, rules);
    },
    "points"
  );

  on(
    "POST",
    "/api/staff/points",
    async ({ response, admin, body, user }) => {
      if (!UUID.test(String(body.userId))) throw httpError(400, "Bitte ein Mitglied auswählen.");
      notSelf(user, body.userId);
      const points = int(body.points, -100, 100, 0);
      if (!points) throw httpError(400, "Bitte eine Punktzahl ungleich 0 angeben.");
      const reason = clean(body.reason, 200);
      if (!reason) throw httpError(400, "Bitte einen Grund angeben.");
      must(await admin.from("points_ledger").insert({ user_id: body.userId, season: seasonOf(), points, source: "manual", reason, created_by: user.id }), "Punkte");
      response.auditLabel = `${points > 0 ? "+" : ""}${points}: ${reason}`;
      ok(response, { ok: true }, 201);
    },
    "points"
  );

  on(
    "DELETE",
    "/api/staff/points/:entryId",
    async ({ response, admin, params, user }) => {
      if (!/^\d+$/.test(params.entryId)) throw httpError(400, "Ungültige ID.");
      const entry = must(await admin.from("points_ledger").select("user_id").eq("id", params.entryId).maybeSingle(), "Punkte");
      if (entry) notSelf(user, entry.user_id);
      const deleted = must(await admin.from("points_ledger").delete().eq("id", params.entryId).select("reason, points"), "Punkte");
      response.auditLabel = deleted?.[0] ? `${deleted[0].points}: ${deleted[0].reason}` : "";
      ok(response);
    },
    "points"
  );

  // --- Beiträge ---
  on(
    "GET",
    "/api/staff/fees",
    async ({ response, admin, query }) => {
      const season = /^\d{4}\/\d{2}$/.test(query.get("season") || "") ? query.get("season") : seasonOf();
      const [settings, profiles, payments] = await Promise.all([
        getSetting(admin, "fees", { amount_cents: 0, due: "" }),
        loadProfiles(admin),
        admin.from("fee_payments").select("*").eq("season", season).then((result) => must(result, "Beiträge")),
      ]);
      const byUser = new Map(payments.map((payment) => [payment.user_id, payment]));
      ok(response, {
        season,
        settings,
        members: [...profiles.values()]
          .sort((a, b) => a.name.localeCompare(b.name, "de"))
          .map((profile) => ({ id: profile.id, name: profile.name, payment: byUser.get(profile.id) || null })),
      });
    },
    "fees"
  );

  on(
    "PUT",
    "/api/staff/fees/settings",
    async ({ response, admin, body }) => {
      const value = {
        amount_cents: Math.round(Math.min(Math.max(Number(String(body.amount ?? 0).replace(",", ".")) || 0, 0), 1000) * 100),
        due: clean(body.due, 60),
      };
      await setSetting(admin, "fees", value);
      response.auditLabel = "Beitragshöhe";
      ok(response, value);
    },
    "fees"
  );

  on(
    "PUT",
    "/api/staff/fees/:userId",
    async ({ response, admin, params, body, user }) => {
      notSelf(user, params.userId);
      const season = /^\d{4}\/\d{2}$/.test(String(body.season)) ? body.season : seasonOf();
      if (body.paid) {
        const settings = await getSetting(admin, "fees", { amount_cents: 0 });
        must(
          await admin.from("fee_payments").upsert(
            {
              user_id: params.userId,
              season,
              amount_cents: body.amount === undefined ? settings.amount_cents : Math.round((Number(String(body.amount).replace(",", ".")) || 0) * 100),
              paid_at: /^\d{4}-\d{2}-\d{2}$/.test(String(body.paid_at)) ? body.paid_at : new Date().toISOString().slice(0, 10),
              note: clean(body.note, 200),
              recorded_by: user.id,
            },
            { onConflict: "user_id,season" }
          ),
          "Beitrag"
        );
      } else {
        must(await admin.from("fee_payments").delete().eq("user_id", params.userId).eq("season", season), "Beitrag");
      }
      response.auditLabel = `Beitrag ${season}: ${body.paid ? "bezahlt" : "offen"}`;
      ok(response);
    },
    "fees"
  );

  on(
    "POST",
    "/api/staff/fees/remind",
    async ({ response, admin, siteUrl }) => {
      const season = seasonOf();
      const [settings, profiles, payments] = await Promise.all([
        getSetting(admin, "fees", { amount_cents: 0, due: "" }),
        loadProfiles(admin),
        admin.from("fee_payments").select("user_id").eq("season", season).then((result) => must(result, "Beiträge")),
      ]);
      const paid = new Set(payments.map((payment) => payment.user_id));
      const open = [...profiles.keys()].filter((id) => !paid.has(id));
      const sent = await mailMembers(admin, open, (profile) =>
        notice({
          siteUrl,
          eyebrow: `Beitrag ${season}`,
          title: "Kleine Erinnerung",
          intro: `Hallo ${profile.name}, laut unserer Liste ist dein Mitgliedsbeitrag für die Saison ${season} noch offen. Falls du schon bezahlt hast: Danke, dann ist diese Mail hinfällig.`,
          details: [
            ...(settings.amount_cents ? [["Betrag", euro(settings.amount_cents)]] : []),
            ...(settings.due ? [["Fällig", settings.due]] : []),
          ],
          buttonUrl: `${siteUrl}/members.html#profil`,
          buttonLabel: "Im Mitgliederbereich ansehen",
        })
      );
      response.auditLabel = `Erinnerung an ${open.length} Mitglieder`;
      ok(response, { open: open.length, sent });
    },
    "fees"
  );

  // --- Abstimmungen ---
  on("GET", "/api/staff/polls", async ({ response, admin, user }) => ok(response, await shapePolls(admin, user.id, { staffView: true })), "polls");

  on(
    "POST",
    "/api/staff/polls",
    async ({ response, admin, body, user }) => {
      const question = clean(body.question, 200);
      const options = String(body.options || "")
        .split("\n")
        .map((option) => clean(option, 120))
        .filter(Boolean)
        .slice(0, 12);
      if (question.length < 3) throw httpError(400, "Bitte eine Frage eingeben.");
      if (options.length < 2) throw httpError(400, "Bitte mindestens zwei Antworten eingeben (eine pro Zeile).");
      const closesAt = body.closes_at ? berlinLocalToIso(body.closes_at) : null;

      const poll = must(
        await admin
          .from("polls")
          .insert({ question, description: clean(body.description, 1000), options, multiple: Boolean(body.multiple), anonymous: Boolean(body.anonymous), closes_at: closesAt, created_by: user.id })
          .select()
          .single(),
        "Abstimmung"
      );
      response.auditLabel = question;
      if (body.notify) await notifyPush(admin, { title: "Neue Abstimmung", body: question, url: "/members.html#spieltag" });
      ok(response, poll, 201);
    },
    "polls"
  );

  on(
    "PUT",
    "/api/staff/polls/:pollId/close",
    async ({ response, admin, params }) => {
      const poll = must(await admin.from("polls").update({ closes_at: new Date().toISOString() }).eq("id", params.pollId).select("question").single(), "Abstimmung");
      response.auditLabel = `${poll.question} beendet`;
      ok(response);
    },
    "polls"
  );

  on(
    "DELETE",
    "/api/staff/polls/:pollId",
    async ({ response, admin, params }) => {
      const deleted = must(await admin.from("polls").delete().eq("id", params.pollId).select("question"), "Abstimmung");
      response.auditLabel = deleted?.[0]?.question;
      ok(response);
    },
    "polls"
  );

  // --- Nachricht an alle ---
  on(
    "POST",
    "/api/staff/notify",
    async ({ response, admin, body, siteUrl }) => {
      const title = clean(body.title, 120);
      const text = clean(body.body, 300);
      const target = String(body.url || "/members.html");
      if (!title) throw httpError(400, "Bitte einen Titel eingeben.");
      const url = /^\/(?!\/)/.test(target) ? target : "/members.html";
      const pushed = await notifyPush(admin, { title, body: text, url });
      let mailed = 0;
      if (body.email) {
        const profiles = await loadProfiles(admin);
        mailed = await mailMembers(admin, [...profiles.keys()], (profile) =>
          notice({ siteUrl, eyebrow: "Nachricht vom Vorstand", title, intro: `Hallo ${profile.name},\n\n${text}`, buttonUrl: `${siteUrl}${url}`, buttonLabel: "Zum Mitgliederbereich" })
        );
      }
      response.auditLabel = title;
      ok(response, { pushed, mailed, pushConfigured: push.isConfigured() });
    },
    "notify"
  );

  // --- Automatik von Hand anstoßen (zum Testen) ---
  on(
    "POST",
    "/api/staff/jobs/run",
    async ({ response, siteUrl }) => {
      const summary = await runScheduledJobs(siteUrl, { forceSync: true });
      response.auditLabel = "Automatik von Hand gestartet";
      ok(response, { summary });
    },
    "admin"
  );

  // Für den Adminbereich „Mitglieder“: Aufgaben setzen.
  const setFunctions = async (admin, userId, functions) => {
    const list = [...new Set((Array.isArray(functions) ? functions : []).filter((fn) => FUNCTIONS.includes(fn)))];
    must(await admin.from("profiles").update({ functions: list, updated_at: new Date().toISOString() }).eq("id", userId), "Aufgaben");
    return list;
  };

  // Für /api/session und die Seite admin.html: Darf jemand in die Verwaltung?
  const getStaffForUser = async (user) => {
    const admin = createSupabaseAdminClient();
    if (!admin || !user) return { isAdmin: isAdminUser(user), functions: [], areas: isAdminUser(user) ? Object.keys(AREAS) : [] };
    try {
      return await getStaff(admin, user);
    } catch (error) {
      return { isAdmin: isAdminUser(user), functions: [], areas: [] };
    }
  };

  return { handle, runScheduledJobs, runMinuteJobs, SCHEDULED_STEPS, setFunctions, getStaffForUser, loadProfiles, FUNCTION_LABELS };
};

module.exports = { createOrg, FUNCTIONS };
