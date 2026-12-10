// Verwaltung, Teil 2: Spiele, Ticketvergabe, Fahrten, Punkte, Beiträge, Abstimmungen, Nachricht.
// Nutzt die Helfer aus admin.js (api, escapeHtml, runAction, fillForm, resetForm, formatDateTime).

const staff = {
  areas: new Set(),
  games: [],
  members: [],
  openRound: null,
  openTrip: null,
};

const q = (selector) => document.querySelector(selector);
const fmtGame = (game) => (game ? `${game.home} – ${game.away}` : "");
const euroText = (cents) => (cents ? `${(cents / 100).toFixed(2).replace(".", ",")} €` : "kostenlos");
const STATUS_TEXT = {
  open: "offen",
  allocated: "vergeben",
  closed: "abgeschlossen",
  done: "abgeschlossen",
  requested: "beantragt",
  waitlist: "Warteliste",
  cancelled: "zurückgegeben",
  registered: "angemeldet",
};

const memberOptions = (placeholder = "Mitglied wählen") =>
  `<option value="">${escapeHtml(placeholder)}</option>${staff.members.map((member) => `<option value="${escapeHtml(member.id)}">${escapeHtml(member.name)}</option>`).join("")}`;

const fillMemberSelects = () => {
  document.querySelectorAll("[data-member-select]").forEach((select) => {
    const value = select.value;
    select.innerHTML = memberOptions();
    select.value = value;
  });
};

const fillGameSelects = () => {
  const upcoming = staff.games.filter((game) => new Date(game.kickoff).getTime() > Date.now() - 6 * 3600000);
  document.querySelectorAll("[data-game-select]").forEach((select) => {
    const value = select.value;
    select.innerHTML = `<option value="">${select.dataset.optional !== undefined ? "Ohne Spiel" : "Spiel wählen"}</option>${upcoming
      .map((game) => `<option value="${escapeHtml(game.id)}">${escapeHtml(formatDateTime(game.kickoff))} · ${escapeHtml(fmtGame(game))}${game.is_special ? " ★" : ""}</option>`)
      .join("")}`;
    select.value = value;
  });
};

const loadMembers = async () => {
  staff.members = await api("/api/staff/members");
  fillMemberSelects();
};

// --- Spiele -----------------------------------------------------------------------------

const gameForm = q("[data-game-form]");
const gamesList = q("[data-games-list]");
const checkinsDetail = q("[data-checkins-detail]");

const loadGames = async () => {
  const past = q("[data-games-past]").checked;
  staff.games = await api(`/api/staff/games${past ? "?past=1" : ""}`);
  fillGameSelects();

  if (!staff.areas.has("games")) return;

  gamesList.innerHTML = staff.games.length
    ? staff.games
        .map((game) => {
          const facts = [
            game.competition,
            game.is_special ? `★ ${game.special_label || "Spezialspiel"}` : "",
            game.rounds.length ? `${game.rounds.length} Vergabe${game.rounds.length > 1 ? "n" : ""}` : "",
            game.trips.length ? `${game.trips.length} Fahrt${game.trips.length > 1 ? "en" : ""}` : "",
            game.checkins ? `${game.checkins} Check-ins` : "",
            game.lat === null ? "Standort fehlt" : "",
          ].filter(Boolean);
          return `
            <article class="admin-row">
              <div>
                <strong>${escapeHtml(formatDateTime(game.kickoff))} · ${escapeHtml(fmtGame(game))}</strong>
                <span>${escapeHtml(facts.join(" · "))}</span>
              </div>
              <button type="button" data-game-edit="${escapeHtml(game.id)}">Bearbeiten</button>
              ${staff.areas.has("tickets") ? `<button type="button" data-game-round="${escapeHtml(game.id)}">Karten</button>` : ""}
              ${staff.areas.has("trips") ? `<button type="button" data-game-trip="${escapeHtml(game.id)}">Fahrt</button>` : ""}
              <button type="button" data-game-checkins="${escapeHtml(game.id)}">Check-ins</button>
              <button type="button" data-game-delete="${escapeHtml(game.id)}">Löschen</button>
            </article>`;
        })
        .join("")
    : '<p class="admin-empty">Noch keine Spiele. „Spielplan jetzt übernehmen“ holt sie aus OpenLigaDB.</p>';
};

gamesList?.addEventListener("click", async (event) => {
  const button = event.target.closest("button");
  if (!button) return;
  const id = Object.values(button.dataset)[0];
  const game = staff.games.find((item) => item.id === id);
  if (!game) return;

  if (button.dataset.gameEdit) {
    fillForm(gameForm, { ...game, kickoff: game.kickoffLocal, lat: game.lat ?? "", lng: game.lng ?? "" });
    gameForm.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  if (button.dataset.gameRound) {
    window.location.hash = "#tickets";
    resetForm(roundForm);
    roundForm.elements.game_id.value = game.id;
    roundForm.elements.max_per_member.value = game.is_special ? 1 : 2;
    roundForm.elements.notify_members.checked = true;
  }

  if (button.dataset.gameTrip) {
    window.location.hash = "#fahrten";
    resetForm(tripForm);
    tripForm.elements.game_id.value = game.id;
    tripForm.elements.title.value = `Fahrt ${fmtGame(game)}`;
  }

  if (button.dataset.gameCheckins) await showCheckins(game);

  if (button.dataset.gameDelete) {
    if (!window.confirm(`„${fmtGame(game)}“ löschen? Ticketvergaben und Check-ins zu diesem Spiel werden mitgelöscht.`)) return;
    runAction(async () => {
      await api(`/api/staff/games/${game.id}`, { method: "DELETE" });
      await loadGames();
    }, "Spiel gelöscht.");
  }
});

const showCheckins = async (game) => {
  const rows = await api(`/api/staff/games/${game.id}/checkins`);
  checkinsDetail.hidden = false;
  checkinsDetail.innerHTML = `
    <div class="org-detail-head">
      <h3>Check-ins: ${escapeHtml(fmtGame(game))}</h3>
      <button class="button button-ghost-dark button-small" type="button" data-detail-close>Schließen</button>
    </div>
    <div class="admin-list">
      ${
        rows.length
          ? rows
              .map(
                (row) => `<article class="admin-row"><div><strong>${escapeHtml(row.name)}</strong><span>${escapeHtml(formatDateTime(row.created_at))} · ${row.method === "gps" ? "Standort geprüft" : "nachgetragen"}</span></div>
                <button type="button" data-checkin-remove="${escapeHtml(row.user_id)}">Entfernen</button></article>`
              )
              .join("")
          : '<p class="admin-empty">Noch niemand eingecheckt.</p>'
      }
    </div>
    <form class="admin-inline-form" data-checkin-add>
      <select name="userId" required>${memberOptions()}</select>
      <button class="button button-yellow button-small" type="submit">Nachtragen</button>
    </form>`;

  checkinsDetail.querySelector("[data-detail-close]").addEventListener("click", () => {
    checkinsDetail.hidden = true;
  });
  checkinsDetail.querySelectorAll("[data-checkin-remove]").forEach((button) =>
    button.addEventListener("click", () =>
      runAction(async () => {
        await api(`/api/staff/games/${game.id}/checkins/${button.dataset.checkinRemove}`, { method: "DELETE" });
        await showCheckins(game);
        await loadGames();
      }, "Check-in entfernt.")
    )
  );
  checkinsDetail.querySelector("[data-checkin-add]").addEventListener("submit", (event) => {
    event.preventDefault();
    runAction(async () => {
      await api(`/api/staff/games/${game.id}/checkins`, { method: "POST", body: JSON.stringify({ userId: event.target.elements.userId.value }) });
      await showCheckins(game);
      await loadGames();
    }, "Check-in nachgetragen.");
  });
  checkinsDetail.scrollIntoView({ behavior: "smooth", block: "start" });
};

gameForm?.addEventListener("submit", (event) => {
  event.preventDefault();
  runAction(async () => {
    const data = new FormData(gameForm);
    const id = data.get("id");
    const payload = {
      kickoff: data.get("kickoff"),
      home: data.get("home"),
      away: data.get("away"),
      bvb_home: data.get("bvb_home") === "on",
      competition: data.get("competition"),
      venue: data.get("venue"),
      is_special: data.get("is_special") === "on",
      special_label: data.get("special_label"),
    };
    if (data.get("lat") || data.get("lng") || id) {
      payload.lat = data.get("lat");
      payload.lng = data.get("lng");
    }
    await api(id ? `/api/staff/games/${id}` : "/api/staff/games", { method: id ? "PUT" : "POST", body: JSON.stringify(payload) });
    resetForm(gameForm);
    gameForm.elements.bvb_home.checked = true;
    await loadGames();
  }, "Spiel gespeichert.");
});

q("[data-game-reset]")?.addEventListener("click", () => {
  resetForm(gameForm);
  gameForm.elements.bvb_home.checked = true;
});
q("[data-games-past]")?.addEventListener("change", () => loadGames().catch((error) => setStatus(`Fehler: ${error.message}`)));
q("[data-games-sync]")?.addEventListener("click", (event) => {
  const button = event.currentTarget;
  button.disabled = true;
  runAction(async () => {
    const result = await api("/api/staff/games/sync", { method: "POST", body: "{}" });
    await loadGames();
    setStatus(`Spielplan übernommen: ${result.added} neu, ${result.changed} geändert.`);
  }, "Spielplan übernommen.").finally(() => {
    button.disabled = false;
  });
});

// --- Ticketvergabe ----------------------------------------------------------------------

const roundForm = q("[data-round-form]");
const roundsList = q("[data-rounds-list]");
const roundDetail = q("[data-round-detail]");

const loadRounds = async () => {
  const rounds = await api("/api/staff/rounds");
  roundsList.innerHTML = rounds.length
    ? rounds
        .map(
          (round) => `
          <article class="admin-row">
            <div>
              <strong>${escapeHtml(fmtGame(round.games))}${round.games?.is_special ? " ★" : ""}</strong>
              <span>${escapeHtml(STATUS_TEXT[round.status])} · Schluss ${escapeHtml(formatDateTime(round.deadline))} · ${round.requestedTickets} beantragt (${round.applicants} Mitgl.) · ${
                round.status === "open" ? `Kontingent ${round.quota}` : `${round.allocatedTickets} von ${round.quota} vergeben`
              }</span>
            </div>
            <button type="button" data-round-open="${escapeHtml(round.id)}">Liste</button>
            <button type="button" data-round-edit="${escapeHtml(round.id)}">Bearbeiten</button>
            <button type="button" data-round-delete="${escapeHtml(round.id)}">Löschen</button>
          </article>`
        )
        .join("")
    : '<p class="admin-empty">Keine laufende Vergabe. Lege links eine an oder unter „Spiele“ über „Karten“.</p>';

  roundsList.querySelectorAll("button").forEach((button) => {
    const round = rounds.find((item) => item.id === Object.values(button.dataset)[0]);
    button.addEventListener("click", () => {
      if (button.dataset.roundOpen) showRound(round.id);
      if (button.dataset.roundEdit) {
        fillForm(roundForm, { ...round, deadline: round.deadlineLocal });
        roundForm.scrollIntoView({ behavior: "smooth", block: "start" });
      }
      if (button.dataset.roundDelete) {
        if (!window.confirm(`Vergabe für „${fmtGame(round.games)}“ mit allen Anträgen löschen?`)) return;
        runAction(async () => {
          await api(`/api/staff/rounds/${round.id}`, { method: "DELETE" });
          roundDetail.hidden = true;
          await loadRounds();
        }, "Vergabe gelöscht.");
      }
    });
  });

  if (staff.openRound) showRound(staff.openRound).catch(() => {});
};

const statusSelect = (current, choices) =>
  `<select data-field="status">${choices.map((choice) => `<option value="${choice}"${choice === current ? " selected" : ""}>${STATUS_TEXT[choice]}</option>`).join("")}</select>`;

const showRound = async (roundId) => {
  const { round, rows } = await api(`/api/staff/rounds/${roundId}`);
  staff.openRound = roundId;
  roundDetail.hidden = false;
  const allocated = rows.filter((row) => row.statusKey === "allocated").reduce((sum, row) => sum + row.quantity, 0);

  roundDetail.innerHTML = `
    <div class="org-detail-head">
      <div>
        <h3>${escapeHtml(fmtGame(round.games))}</h3>
        <p class="muted">${escapeHtml(STATUS_TEXT[round.status])} · ${allocated} von ${round.quota} Karten vergeben · Schluss ${escapeHtml(formatDateTime(round.deadline))}</p>
      </div>
      <div class="admin-toolbar">
        ${round.status === "open" ? '<button class="button button-yellow button-small" type="button" data-round-allocate>Jetzt vergeben</button>' : ""}
        <button class="button button-ghost-dark button-small" type="button" data-round-mail>Liste mailen</button>
        <a class="button button-ghost-dark button-small" href="/api/staff/rounds/${escapeHtml(round.id)}/list.csv" download>Excel (CSV)</a>
        ${round.status === "allocated" ? '<button class="button button-ghost-dark button-small" type="button" data-round-close>Abschließen</button>' : ""}
        <button class="button button-ghost-dark button-small" type="button" data-detail-close>Schließen</button>
      </div>
    </div>
    <div class="org-table-wrap">
      <table class="org-table">
        <thead><tr><th>Nr.</th><th>Name</th><th>BVB-Nr.</th><th>Karten</th><th>Punkte</th><th>Status</th><th>Warteplatz</th><th>Hinweis</th></tr></thead>
        <tbody>
          ${
            rows.length
              ? rows
                  .map(
                    (row) => `
              <tr data-user="${escapeHtml(row.userId)}" class="is-${escapeHtml(row.statusKey)}">
                <td>${row.nr}</td>
                <td>${escapeHtml(row.name)}</td>
                <td>${escapeHtml(row.bvb || "–")}</td>
                <td><input data-field="quantity" type="number" min="1" max="10" value="${row.quantity}" /></td>
                <td>${row.points}${row.currentPoints !== row.points ? ` <span class="muted">(jetzt ${row.currentPoints})</span>` : ""}</td>
                <td>${statusSelect(row.statusKey, ["requested", "allocated", "waitlist", "cancelled"])}</td>
                <td><input data-field="position" type="number" min="1" value="${row.position ?? ""}" ${row.statusKey === "waitlist" ? "" : "disabled"} /></td>
                <td>${escapeHtml(row.comment || "")}</td>
              </tr>`
                  )
                  .join("")
              : '<tr><td colspan="8" class="muted">Noch keine Anträge.</td></tr>'
          }
        </tbody>
      </table>
    </div>
    <p class="hint">Änderungen in der Tabelle werden sofort gespeichert. Wer auf „zurückgegeben“ gesetzt wird, macht Platz für die Warteliste (mit Mail an die Nachrückenden).</p>
    <form class="admin-inline-form" data-round-add>
      <select name="userId" required>${memberOptions("Antrag für Mitglied eintragen")}</select>
      <input name="quantity" type="number" min="1" max="${round.games?.is_special ? 1 : round.max_per_member}" value="1" aria-label="Karten" />
      <button class="button button-yellow button-small" type="submit">Eintragen</button>
    </form>`;

  const reload = () => Promise.all([showRound(roundId), loadRounds()]);

  roundDetail.querySelector("[data-detail-close]").addEventListener("click", () => {
    roundDetail.hidden = true;
    staff.openRound = null;
  });
  roundDetail.querySelector("[data-round-allocate]")?.addEventListener("click", () => {
    if (!window.confirm("Jetzt vergeben, auch wenn der Antragsschluss noch nicht erreicht ist? Danach sind keine neuen Anträge mehr möglich.")) return;
    runAction(async () => {
      const result = await api(`/api/staff/rounds/${roundId}/allocate`, { method: "POST", body: "{}" });
      await reload();
      setStatus(`Vergeben: ${result.allocated} Mitglieder mit Karte, ${result.waitlist} auf der Warteliste.`);
    }, "Vergeben.");
  });
  roundDetail.querySelector("[data-round-mail]").addEventListener("click", () =>
    runAction(() => api(`/api/staff/rounds/${roundId}/mail`, { method: "POST", body: "{}" }), "Liste verschickt.")
  );
  roundDetail.querySelector("[data-round-close]")?.addEventListener("click", () =>
    runAction(async () => {
      await api(`/api/staff/rounds/${roundId}`, { method: "PUT", body: JSON.stringify({ status: "closed" }) });
      roundDetail.hidden = true;
      staff.openRound = null;
      await loadRounds();
    }, "Vergabe abgeschlossen.")
  );
  roundDetail.querySelectorAll("tbody [data-field]").forEach((field) =>
    field.addEventListener("change", () => {
      const row = field.closest("tr");
      const value = field.dataset.field === "quantity" || field.dataset.field === "position" ? field.value : field.value;
      runAction(async () => {
        await api(`/api/staff/rounds/${roundId}/requests/${row.dataset.user}`, { method: "PUT", body: JSON.stringify({ [field.dataset.field]: value }) });
        await reload();
      }, "Gespeichert.");
    })
  );
  roundDetail.querySelector("[data-round-add]").addEventListener("submit", (event) => {
    event.preventDefault();
    const form = event.target;
    runAction(async () => {
      await api(`/api/staff/rounds/${roundId}/requests`, {
        method: "POST",
        body: JSON.stringify({ userId: form.elements.userId.value, quantity: form.elements.quantity.value }),
      });
      await reload();
    }, "Antrag eingetragen.");
  });
};

roundForm?.addEventListener("submit", (event) => {
  event.preventDefault();
  runAction(async () => {
    const data = new FormData(roundForm);
    const id = data.get("id");
    const payload = {
      game_id: data.get("game_id"),
      quota: data.get("quota"),
      max_per_member: data.get("max_per_member"),
      deadline: data.get("deadline"),
      notes: data.get("notes"),
      notify_members: data.get("notify_members") === "on",
    };
    await api(id ? `/api/staff/rounds/${id}` : "/api/staff/rounds", { method: id ? "PUT" : "POST", body: JSON.stringify(payload) });
    resetForm(roundForm);
    roundForm.elements.notify_members.checked = true;
    roundForm.elements.max_per_member.value = 2;
    await loadRounds();
  }, "Vergabe gespeichert.");
});

roundForm?.elements.game_id.addEventListener("change", () => {
  const game = staff.games.find((item) => item.id === roundForm.elements.game_id.value);
  if (game?.is_special) roundForm.elements.max_per_member.value = 1;
});

q("[data-round-reset]")?.addEventListener("click", () => {
  resetForm(roundForm);
  roundForm.elements.notify_members.checked = true;
  roundForm.elements.max_per_member.value = 2;
});

// --- Fahrten ------------------------------------------------------------------------------

const tripForm = q("[data-trip-form]");
const tripsList = q("[data-trips-list]");
const tripDetail = q("[data-trip-detail]");

const loadTrips = async () => {
  const trips = await api("/api/staff/trips");
  tripsList.innerHTML = trips.length
    ? trips
        .map(
          (trip) => `
          <article class="admin-row">
            <div>
              <strong>${escapeHtml(trip.title)}</strong>
              <span>${escapeHtml(STATUS_TEXT[trip.status])} · Abfahrt ${escapeHtml(formatDateTime(trip.departure_at))} · ${trip.seatsTaken} von ${trip.seats} Plätzen${
                trip.waiting ? ` · ${trip.waiting} warten` : ""
              } · ${escapeHtml(euroText(trip.price_cents))}</span>
            </div>
            <button type="button" data-trip-open="${escapeHtml(trip.id)}">Liste</button>
            <button type="button" data-trip-edit="${escapeHtml(trip.id)}">Bearbeiten</button>
            <button type="button" data-trip-delete="${escapeHtml(trip.id)}">Löschen</button>
          </article>`
        )
        .join("")
    : '<p class="admin-empty">Keine geplante Fahrt.</p>';

  tripsList.querySelectorAll("button").forEach((button) => {
    const trip = trips.find((item) => item.id === Object.values(button.dataset)[0]);
    button.addEventListener("click", () => {
      if (button.dataset.tripOpen) showTrip(trip.id);
      if (button.dataset.tripEdit) {
        fillForm(tripForm, {
          ...trip,
          game_id: trip.game_id || "",
          departure_at: trip.departureLocal,
          deadline: trip.deadlineLocal,
          price: trip.price_cents ? (trip.price_cents / 100).toFixed(2).replace(".", ",") : "",
          stops: trip.stops.join("\n"),
        });
        tripForm.scrollIntoView({ behavior: "smooth", block: "start" });
      }
      if (button.dataset.tripDelete) {
        if (!window.confirm(`Fahrt „${trip.title}“ mit allen Anmeldungen löschen?`)) return;
        runAction(async () => {
          await api(`/api/staff/trips/${trip.id}`, { method: "DELETE" });
          tripDetail.hidden = true;
          await loadTrips();
        }, "Fahrt gelöscht.");
      }
    });
  });

  if (staff.openTrip) showTrip(staff.openTrip).catch(() => {});
};

const showTrip = async (tripId) => {
  const { trip, rows } = await api(`/api/staff/trips/${tripId}`);
  staff.openTrip = tripId;
  tripDetail.hidden = false;
  const active = rows.filter((row) => row.statusKey !== "cancelled");

  tripDetail.innerHTML = `
    <div class="org-detail-head">
      <div>
        <h3>${escapeHtml(trip.title)}</h3>
        <p class="muted">${escapeHtml(STATUS_TEXT[trip.status])} · Abfahrt ${escapeHtml(formatDateTime(trip.departure_at))} · ${active
          .filter((row) => row.statusKey === "registered")
          .reduce((sum, row) => sum + row.seats, 0)} von ${trip.seats} Plätzen</p>
      </div>
      <div class="admin-toolbar">
        <button class="button button-ghost-dark button-small" type="button" data-trip-mail>Liste mailen</button>
        <a class="button button-ghost-dark button-small" href="/api/staff/trips/${escapeHtml(trip.id)}/list.csv" download>Excel (CSV)</a>
        ${trip.status !== "done" ? '<button class="button button-yellow button-small" type="button" data-trip-finish>Fahrt abschließen</button>' : ""}
        <button class="button button-ghost-dark button-small" type="button" data-detail-close>Schließen</button>
      </div>
    </div>
    <div class="org-table-wrap">
      <table class="org-table">
        <thead><tr><th>Name</th><th>Zustieg</th><th>Plätze</th><th>Status</th><th>Telefon</th><th>Notfall</th><th>Bezahlt</th><th>Dabei</th><th>Hinweis</th></tr></thead>
        <tbody>
          ${
            rows.length
              ? rows
                  .map(
                    (row) => `
              <tr data-user="${escapeHtml(row.userId)}" class="is-${escapeHtml(row.statusKey)}">
                <td>${escapeHtml(row.name)}</td>
                <td>${escapeHtml(row.stop || "–")}</td>
                <td>${row.seats}</td>
                <td>${statusSelect(row.statusKey, ["registered", "waitlist", "cancelled"])}${row.position ? ` <span class="muted">${row.position}.</span>` : ""}</td>
                <td>${row.phone ? `<a href="tel:${escapeHtml(row.phone.replace(/[^\d+]/g, ""))}">${escapeHtml(row.phone)}</a>` : "–"}</td>
                <td>${escapeHtml(row.emergency || "–")}</td>
                <td><input type="checkbox" data-field="paid" aria-label="Bezahlt" ${row.paidKey ? "checked" : ""} /></td>
                <td><input type="checkbox" data-field="attended" aria-label="War dabei" ${row.attended !== false && row.statusKey === "registered" ? "checked" : ""} ${row.statusKey === "registered" ? "" : "disabled"} /></td>
                <td>${escapeHtml(row.comment || "")}</td>
              </tr>`
                  )
                  .join("")
              : '<tr><td colspan="9" class="muted">Noch keine Anmeldungen.</td></tr>'
          }
        </tbody>
      </table>
    </div>
    <p class="hint">„Dabei“ abhaken, wer nicht erschienen ist. „Fahrt abschließen“ vergibt dann die Punkte (passiert sonst drei Tage nach der Abfahrt automatisch).</p>
    <form class="admin-inline-form" data-trip-add>
      <select name="userId" required>${memberOptions("Mitglied anmelden")}</select>
      ${trip.stops.length ? `<select name="stop">${trip.stops.map((stop) => `<option>${escapeHtml(stop)}</option>`).join("")}</select>` : ""}
      <input name="seats" type="number" min="1" max="4" value="1" aria-label="Plätze" />
      <button class="button button-yellow button-small" type="submit">Anmelden</button>
    </form>`;

  const reload = () => Promise.all([showTrip(tripId), loadTrips()]);

  tripDetail.querySelector("[data-detail-close]").addEventListener("click", () => {
    tripDetail.hidden = true;
    staff.openTrip = null;
  });
  tripDetail.querySelector("[data-trip-mail]").addEventListener("click", () =>
    runAction(() => api(`/api/staff/trips/${tripId}/mail`, { method: "POST", body: "{}" }), "Liste verschickt.")
  );
  tripDetail.querySelector("[data-trip-finish]")?.addEventListener("click", () => {
    if (!window.confirm("Fahrt abschließen und allen, die dabei waren, Punkte gutschreiben?")) return;
    runAction(async () => {
      const result = await api(`/api/staff/trips/${tripId}/finish`, { method: "POST", body: "{}" });
      await reload();
      setStatus(`Fahrt abgeschlossen, Punkte für ${result.riders} Mitfahrer.`);
    }, "Fahrt abgeschlossen.");
  });
  tripDetail.querySelectorAll("tbody [data-field]").forEach((field) =>
    field.addEventListener("change", () => {
      const row = field.closest("tr");
      const value = field.type === "checkbox" ? field.checked : field.value;
      if (field.dataset.field === "status" && value === "cancelled" && !window.confirm("Anmeldung absagen? Der Platz geht an die Warteliste.")) {
        field.value = row.className.replace("is-", "");
        return;
      }
      runAction(async () => {
        await api(`/api/staff/trips/${tripId}/signups/${row.dataset.user}`, { method: "PUT", body: JSON.stringify({ [field.dataset.field]: value }) });
        await reload();
      }, "Gespeichert.");
    })
  );
  tripDetail.querySelector("[data-trip-add]").addEventListener("submit", (event) => {
    event.preventDefault();
    const form = event.target;
    runAction(async () => {
      await api(`/api/staff/trips/${tripId}/signups`, {
        method: "POST",
        body: JSON.stringify({ userId: form.elements.userId.value, stop: form.elements.stop?.value || "", seats: form.elements.seats.value }),
      });
      await reload();
    }, "Angemeldet.");
  });
};

tripForm?.addEventListener("submit", (event) => {
  event.preventDefault();
  runAction(async () => {
    const data = new FormData(tripForm);
    const id = data.get("id");
    const payload = Object.fromEntries(data.entries());
    delete payload.id;
    await api(id ? `/api/staff/trips/${id}` : "/api/staff/trips", { method: id ? "PUT" : "POST", body: JSON.stringify(payload) });
    resetForm(tripForm);
    await loadTrips();
  }, "Fahrt gespeichert.");
});

q("[data-trip-reset]")?.addEventListener("click", () => resetForm(tripForm));

// --- Punkte ---------------------------------------------------------------------------------

const rulesForm = q("[data-rules-form]");
const pointsForm = q("[data-points-form]");

const loadPoints = async () => {
  const data = await api("/api/staff/points");
  const windowSelect = q("[data-window-select]");
  windowSelect.innerHTML = Object.entries(data.windows)
    .map(([key, label]) => `<option value="${key}">${escapeHtml(label)}</option>`)
    .join("");
  fillForm(rulesForm, data.rules);

  q("[data-points-totals]").innerHTML = `
    <div class="org-table-wrap">
      <table class="org-table">
        <thead><tr><th>Platz</th><th>Name</th><th>Punkte (${escapeHtml(data.windows[data.rules.window] || "")})</th><th>Gesamt</th></tr></thead>
        <tbody>${data.totals.map((row, index) => `<tr><td>${index + 1}</td><td>${escapeHtml(row.name)}</td><td><strong>${row.points}</strong></td><td>${row.allTime}</td></tr>`).join("")}</tbody>
      </table>
    </div>`;

  const entries = q("[data-points-entries]");
  entries.innerHTML = data.entries.length
    ? data.entries
        .map(
          (entry) => `
          <article class="admin-row">
            <div><strong>${entry.points > 0 ? "+" : ""}${entry.points} · ${escapeHtml(entry.name)}</strong><span>${escapeHtml(entry.reason)} · ${escapeHtml(formatDateTime(entry.created_at))} · Saison ${escapeHtml(entry.season)}</span></div>
            <button type="button" data-entry-delete="${escapeHtml(entry.id)}">Löschen</button>
          </article>`
        )
        .join("")
    : '<p class="admin-empty">Noch keine Buchungen.</p>';

  entries.querySelectorAll("[data-entry-delete]").forEach((button) =>
    button.addEventListener("click", () => {
      if (!window.confirm("Buchung löschen?")) return;
      runAction(async () => {
        await api(`/api/staff/points/${button.dataset.entryDelete}`, { method: "DELETE" });
        await loadPoints();
      }, "Buchung gelöscht.");
    })
  );
};

rulesForm?.addEventListener("submit", (event) => {
  event.preventDefault();
  runAction(async () => {
    await api("/api/staff/points/rules", { method: "PUT", body: JSON.stringify(Object.fromEntries(new FormData(rulesForm).entries())) });
    await loadPoints();
  }, "Regeln gespeichert.");
});

pointsForm?.addEventListener("submit", (event) => {
  event.preventDefault();
  runAction(async () => {
    await api("/api/staff/points", { method: "POST", body: JSON.stringify(Object.fromEntries(new FormData(pointsForm).entries())) });
    pointsForm.reset();
    await loadPoints();
  }, "Punkte gebucht.");
});

// --- Beiträge -------------------------------------------------------------------------------

const feeSettings = q("[data-fee-settings]");
const feeSeason = q("[data-fee-season]");

const currentSeasonLabel = (offset = 0) => {
  const now = new Date();
  const start = (now.getMonth() >= 6 ? now.getFullYear() : now.getFullYear() - 1) - offset;
  return `${start}/${String(start + 1).slice(2)}`;
};

if (feeSeason) {
  feeSeason.innerHTML = [0, 1, 2].map((offset) => `<option>${currentSeasonLabel(offset)}</option>`).join("");
}

const loadFees = async () => {
  const data = await api(`/api/staff/fees?season=${encodeURIComponent(feeSeason.value)}`);
  feeSettings.elements.amount.value = data.settings.amount_cents ? (data.settings.amount_cents / 100).toFixed(2).replace(".", ",") : "";
  feeSettings.elements.due.value = data.settings.due || "";
  const paid = data.members.filter((member) => member.payment).length;
  q("[data-fee-summary]").textContent = `${paid} von ${data.members.length} haben für ${data.season} bezahlt.`;

  const list = q("[data-fee-list]");
  list.innerHTML = data.members
    .map(
      (member) => `
      <label class="admin-row fee-row">
        <div>
          <strong>${escapeHtml(member.name)}</strong>
          <span>${member.payment ? `bezahlt am ${escapeHtml(new Date(member.payment.paid_at).toLocaleDateString("de-DE"))} · ${escapeHtml(euroText(member.payment.amount_cents))}` : "offen"}</span>
        </div>
        <input type="checkbox" data-fee-user="${escapeHtml(member.id)}" ${member.payment ? "checked" : ""} aria-label="${escapeHtml(member.name)} hat bezahlt" />
      </label>`
    )
    .join("");

  list.querySelectorAll("[data-fee-user]").forEach((box) =>
    box.addEventListener("change", () =>
      runAction(async () => {
        await api(`/api/staff/fees/${box.dataset.feeUser}`, { method: "PUT", body: JSON.stringify({ season: data.season, paid: box.checked }) });
        await loadFees();
      }, box.checked ? "Als bezahlt eingetragen." : "Wieder auf offen gesetzt.")
    )
  );
};

feeSeason?.addEventListener("change", () => loadFees().catch((error) => setStatus(`Fehler: ${error.message}`)));

feeSettings?.addEventListener("submit", (event) => {
  event.preventDefault();
  runAction(async () => {
    await api("/api/staff/fees/settings", { method: "PUT", body: JSON.stringify(Object.fromEntries(new FormData(feeSettings).entries())) });
    await loadFees();
  }, "Beitrag gespeichert.");
});

q("[data-fee-remind]")?.addEventListener("click", () => {
  if (!window.confirm("Allen, die für die aktuelle Saison noch nicht bezahlt haben, eine Erinnerung mailen?")) return;
  runAction(async () => {
    const result = await api("/api/staff/fees/remind", { method: "POST", body: "{}" });
    setStatus(`Erinnerung: ${result.open} offen, ${result.sent} Mails verschickt.`);
  }, "Erinnerung verschickt.");
});

// --- Abstimmungen ---------------------------------------------------------------------------

const pollForm = q("[data-poll-form]");

const loadPolls = async () => {
  const polls = await api("/api/staff/polls");
  const list = q("[data-polls-list]");
  list.innerHTML = polls.length
    ? polls
        .map(
          (poll) => `
          <article class="admin-row">
            <div>
              <strong>${escapeHtml(poll.question)}</strong>
              <span>${poll.closed ? "beendet" : poll.closesAt ? `läuft bis ${escapeHtml(formatDateTime(poll.closesAt))}` : "läuft"} · ${poll.voters} Stimmen${poll.anonymous ? " · geheim" : ""}</span>
              <p class="admin-row-note">${poll.options
                .map((option) => `${escapeHtml(option.label)}: ${option.votes}${option.names.length ? ` (${escapeHtml(option.names.join(", "))})` : ""}`)
                .join("\n")}</p>
            </div>
            ${poll.closed ? "" : `<button type="button" data-poll-close="${escapeHtml(poll.id)}">Beenden</button>`}
            <button type="button" data-poll-delete="${escapeHtml(poll.id)}">Löschen</button>
          </article>`
        )
        .join("")
    : '<p class="admin-empty">Noch keine Abstimmung.</p>';

  list.querySelectorAll("[data-poll-close]").forEach((button) =>
    button.addEventListener("click", () =>
      runAction(async () => {
        await api(`/api/staff/polls/${button.dataset.pollClose}/close`, { method: "PUT", body: "{}" });
        await loadPolls();
      }, "Abstimmung beendet.")
    )
  );
  list.querySelectorAll("[data-poll-delete]").forEach((button) =>
    button.addEventListener("click", () => {
      if (!window.confirm("Abstimmung mit allen Stimmen löschen?")) return;
      runAction(async () => {
        await api(`/api/staff/polls/${button.dataset.pollDelete}`, { method: "DELETE" });
        await loadPolls();
      }, "Abstimmung gelöscht.");
    })
  );
};

pollForm?.addEventListener("submit", (event) => {
  event.preventDefault();
  runAction(async () => {
    const data = new FormData(pollForm);
    await api("/api/staff/polls", {
      method: "POST",
      body: JSON.stringify({
        question: data.get("question"),
        description: data.get("description"),
        options: data.get("options"),
        multiple: data.get("multiple") === "on",
        anonymous: data.get("anonymous") === "on",
        closes_at: data.get("closes_at"),
        notify: data.get("notify") === "on",
      }),
    });
    pollForm.reset();
    pollForm.elements.notify.checked = true;
    await loadPolls();
  }, "Abstimmung gestartet.");
});

// --- Nachricht -----------------------------------------------------------------------------------

const notifyForm = q("[data-notify-form]");

notifyForm?.addEventListener("submit", (event) => {
  event.preventDefault();
  const data = new FormData(notifyForm);
  const withMail = data.get("email") === "on";
  if (!window.confirm(`Nachricht an alle Mitglieder senden${withMail ? " (auch per Mail)" : ""}?`)) return;
  runAction(async () => {
    const result = await api("/api/staff/notify", {
      method: "POST",
      body: JSON.stringify({ title: data.get("title"), body: data.get("body"), url: data.get("url"), email: withMail }),
    });
    notifyForm.reset();
    setStatus(`Gesendet: ${result.pushed} Push${withMail ? `, ${result.mailed} Mails` : ""}.${result.pushConfigured ? "" : " (Push ist auf dem Server noch nicht eingerichtet.)"}`);
  }, "Nachricht gesendet.");
});

// --- Start ------------------------------------------------------------------------------------------

document.addEventListener("admin:ready", async (event) => {
  staff.areas = new Set(event.detail?.areas || []);
  if (!staff.areas.size) return;

  const loaders = [];
  if (staff.areas.has("games") || staff.areas.has("tickets") || staff.areas.has("trips")) loaders.push(loadGames(), loadMembers());
  if (staff.areas.has("tickets")) loaders.push(loadRounds());
  if (staff.areas.has("trips")) loaders.push(loadTrips());
  if (staff.areas.has("points")) loaders.push(loadPoints(), loadMembers());
  if (staff.areas.has("fees")) loaders.push(loadFees());
  if (staff.areas.has("polls")) loaders.push(loadPolls());
  if (staff.areas.has("notify")) {
    const status = q("[data-notify-status]");
    status.textContent = "Push geht an alle, die es im Profil eingeschaltet haben. Ohne Push-Schlüssel auf dem Server (npm run push:keys) kommt nur die Mail an.";
  }

  const results = await Promise.allSettled(loaders);
  const failed = results.filter((result) => result.status === "rejected");
  if (failed.length) {
    const missing = failed.some((result) => /Tabelle fehlt/.test(result.reason?.message || ""));
    setStatus(missing ? "Fehler: Datenbank noch nicht aktualisiert. Bitte supabase/setup.sql in Supabase ausführen." : `Fehler: ${failed[0].reason.message}`);
  }
});
