// Mitgliederbereich, Teil 2: Tickets & Fahrten, BVB-Vorverkauf, Check-in im Stadion, Abstimmungen,
// Treuepunkte, Beitrag, Angaben für Tickets und Push-Benachrichtigungen.
// Nutzt die Helfer aus members.js ($, $$, api, escapeHtml, toast, formMessage, withBusy).

const org = {
  games: [],
  trips: [],
  polls: [],
  session: null,
};

const orgEls = {
  games: $("[data-games]"),
  ticketsBadge: $("[data-tickets-badge]"),
  checkinPanel: $("[data-checkin-panel]"),
  checkin: $("[data-checkin]"),
  teaserPanel: $("[data-org-teaser-panel]"),
  teaser: $("[data-org-teaser]"),
  pollsPanel: $("[data-polls-panel]"),
  polls: $("[data-polls]"),
  points: $("[data-points]"),
  pointsWindow: $("[data-points-window]"),
  fee: $("[data-fee]"),
  detailsForm: $("[data-details-form]"),
  pushPanel: $("[data-push-panel]"),
  pushText: $("[data-push-text]"),
  pushToggle: $("[data-push-toggle]"),
  presales: $("[data-presales]"),
  presaleSource: $("[data-presale-source]"),
  presaleForm: $("[data-presale-form]"),
};

const TZ = "Europe/Berlin";
const fmt = (value, options) => new Intl.DateTimeFormat("de-DE", { timeZone: TZ, ...options }).format(new Date(value));
const dateTime = (value) => `${fmt(value, { weekday: "short", day: "numeric", month: "short" })} · ${fmt(value, { hour: "2-digit", minute: "2-digit" })} Uhr`;
const euro = (cents) => (cents ? `${(cents / 100).toFixed(2).replace(".", ",")} €` : "kostenlos");

const untilText = (value) => {
  const ms = new Date(value).getTime() - Date.now();
  if (ms <= 0) return "vorbei";
  const hours = Math.floor(ms / 3600000);
  if (hours < 1) return `noch ${Math.max(1, Math.round(ms / 60000))} Min.`;
  if (hours < 48) return `noch ${hours} Std.`;
  return `noch ${Math.floor(hours / 24)} Tage`;
};

const nameList = (people, empty = "Noch niemand.") =>
  people.length
    ? `<ul class="people">${people
        .map(
          (person, index) => `
          <li class="person">
            <span class="avatar${person.isMe ? " is-me" : ""}" aria-hidden="true">${escapeHtml(initials(person.name))}</span>
            <span class="person-text">
              <span class="person-name">${person.position || person.ordered ? `${index + 1}. ` : ""}${escapeHtml(person.name)}${person.isMe ? ' <span class="muted">(du)</span>' : ""}</span>
              ${person.note ? `<span class="person-note">${escapeHtml(person.note)}</span>` : ""}
            </span>
          </li>`
        )
        .join("")}</ul>`
    : `<p class="att-empty">${escapeHtml(empty)}</p>`;

const options = (count, selected) =>
  Array.from({ length: count }, (_, index) => index + 1)
    .map((value) => `<option value="${value}"${value === selected ? " selected" : ""}>${value}</option>`)
    .join("");

// --- Tickets ----------------------------------------------------------------------------

const roundBlock = (round, game) => {
  const mine = round.mine;
  const open = round.status === "open" && new Date(round.deadline).getTime() > Date.now();
  const myAllocated = mine?.status === "allocated";
  const myWait = mine?.status === "waitlist";

  let state = "";
  if (open) {
    state = mine
      ? `<p class="org-state is-good">Beantragt: ${mine.quantity === 1 ? "1 Karte" : `${mine.quantity} Karten`}. Vergeben wird nach dem Antragsschluss.</p>`
      : `<p class="org-state">Du hast noch keine Karte beantragt.</p>`;
  } else if (myAllocated) {
    state = `<p class="org-state is-good"><strong>Du bist dabei:</strong> ${mine.quantity === 1 ? "1 Karte" : `${mine.quantity} Karten`}.</p>`;
  } else if (myWait) {
    state = `<p class="org-state is-wait"><strong>Warteliste, Platz ${escapeHtml(mine.position ?? "–")}.</strong> Gibt jemand ab, rückst du automatisch nach.</p>`;
  } else if (mine?.status === "requested") {
    state = `<p class="org-state">Antrag liegt vor, die Vergabe läuft gleich.</p>`;
  } else {
    state = `<p class="org-state">Die Karten sind vergeben.</p>`;
  }

  const form = open
    ? `<form class="org-form" data-ticket-form="${escapeHtml(round.id)}">
        <div class="org-form-row">
          <label>Karten
            <select name="quantity"${round.maxPerMember === 1 ? " disabled" : ""}>${options(round.maxPerMember, mine?.quantity || 1)}</select>
          </label>
          <label class="grow"><span>Hinweis <span class="muted">(optional)</span></span>
            <input name="comment" maxlength="300" autocomplete="off" value="${escapeHtml(mine?.comment || "")}" placeholder="z. B. zweite Karte für Begleitung" />
          </label>
        </div>
        <div class="org-actions">
          <button class="button button-yellow button-small" type="submit">${mine ? "Antrag ändern" : "Karte beantragen"}</button>
          ${mine ? `<button class="button button-ghost-dark button-small" type="button" data-ticket-cancel="${escapeHtml(round.id)}">Zurückziehen</button>` : ""}
        </div>
      </form>`
    : myAllocated || myWait
      ? `<div class="org-actions"><button class="button button-ghost-dark button-small" type="button" data-ticket-cancel="${escapeHtml(round.id)}">${myAllocated ? "Karte zurückgeben" : "Von der Warteliste nehmen"}</button></div>`
      : "";

  const allocatedCount = round.allocated.reduce((sum, person) => sum + person.quantity, 0);
  const people = open
    ? `<details class="more"><summary>${round.applicants} ${round.applicants === 1 ? "Antrag" : "Anträge"} (${round.requestedTickets} Karten)</summary>${nameList(
        round.requested.map((person) => ({ ...person, note: person.quantity > 1 ? `${person.quantity} Karten` : "" }))
      )}</details>`
    : `<details class="more"><summary>Karten: ${allocatedCount} vergeben${round.waitlist.length ? `, ${round.waitlist.length} auf der Warteliste` : ""}</summary>
        ${nameList(round.allocated.map((person) => ({ ...person, note: person.quantity > 1 ? `${person.quantity} Karten` : "" })))}
        ${round.waitlist.length ? `<p class="org-sub">Warteliste</p>${nameList(round.waitlist.map((person) => ({ ...person, ordered: true })))}` : ""}
      </details>`;

  return `
    <div class="org-block">
      <div class="org-block-head">
        <h4>Karten</h4>
        <span class="pill${open && new Date(round.deadline).getTime() - Date.now() < 48 * 3600000 ? " pill-hot" : ""}">${open ? `Antragsschluss ${escapeHtml(untilText(round.deadline))}` : "vergeben"}</span>
      </div>
      <p class="org-meta">
        Kontingent ${round.quota} · ${round.maxPerMember === 1 ? "1 Karte pro Mitglied" : `bis zu ${round.maxPerMember} pro Mitglied`} ·
        Schluss ${escapeHtml(dateTime(round.deadline))}
      </p>
      ${round.notes ? `<p class="org-notes">${escapeHtml(round.notes)}</p>` : ""}
      ${state}
      ${form}
      ${people}
    </div>`;
};

// --- Fahrten ------------------------------------------------------------------------------

const tripBlock = (trip) => {
  const mine = trip.mine;
  const free = Math.max(0, trip.seats - trip.seatsTaken);

  let state = "";
  if (mine?.status === "registered") {
    state = `<p class="org-state is-good"><strong>Du fährst mit</strong>${mine.stop ? ` ab ${escapeHtml(mine.stop)}` : ""}${mine.seats > 1 ? ` (${mine.seats} Plätze)` : ""}.${trip.priceCents ? ` ${mine.paid ? "Bezahlt ✓" : "Noch nicht bezahlt."}` : ""}</p>`;
  } else if (mine?.status === "waitlist") {
    state = `<p class="org-state is-wait"><strong>Warteliste, Platz ${escapeHtml(mine.position)}.</strong> Wird ein Platz frei, rückst du automatisch nach.</p>`;
  } else if (!trip.open) {
    state = `<p class="org-state">Anmeldeschluss ist vorbei.</p>`;
  }

  const canEdit = trip.open || mine?.status === "registered";
  const stopField = trip.stops.length
    ? `<label class="grow">Zustieg
        <select name="stop" required>
          ${mine?.stop ? "" : '<option value="">Bitte wählen</option>'}
          ${trip.stops.map((stop) => `<option${stop === mine?.stop ? " selected" : ""}>${escapeHtml(stop)}</option>`).join("")}
        </select>
      </label>`
    : "";

  const form = canEdit
    ? `<form class="org-form" data-trip-form="${escapeHtml(trip.id)}">
        <div class="org-form-row">
          ${stopField}
          <label>Plätze
            <select name="seats">${options(4, mine?.seats || 1)}</select>
          </label>
        </div>
        <label><span>Hinweis <span class="muted">(optional)</span></span>
          <input name="comment" maxlength="300" autocomplete="off" value="${escapeHtml(mine?.comment || "")}" placeholder="z. B. komme direkt zum Bus" />
        </label>
        <div class="org-actions">
          <button class="button button-yellow button-small" type="submit">${mine ? "Speichern" : free ? "Mitfahren" : "Auf die Warteliste"}</button>
          ${mine ? `<button class="button button-ghost-dark button-small" type="button" data-trip-cancel="${escapeHtml(trip.id)}">Absagen</button>` : ""}
        </div>
      </form>`
    : mine
      ? `<div class="org-actions"><button class="button button-ghost-dark button-small" type="button" data-trip-cancel="${escapeHtml(trip.id)}">Absagen</button></div>`
      : "";

  return `
    <div class="org-block">
      <div class="org-block-head">
        <h4>${escapeHtml(trip.title)}</h4>
        <span class="pill${trip.open && new Date(trip.deadline).getTime() - Date.now() < 48 * 3600000 ? " pill-hot" : ""}">${trip.open ? `Anmeldung ${escapeHtml(untilText(trip.deadline))}` : "Anmeldung zu"}</span>
      </div>
      <p class="org-meta">
        Abfahrt ${escapeHtml(dateTime(trip.departureAt))} · ${trip.seatsTaken} von ${trip.seats} Plätzen belegt · ${escapeHtml(euro(trip.priceCents))}
      </p>
      ${trip.stops.length ? `<p class="org-meta">Zustieg: ${trip.stops.map(escapeHtml).join(" · ")}</p>` : ""}
      ${trip.notes ? `<p class="org-notes">${escapeHtml(trip.notes)}</p>` : ""}
      ${state}
      ${form}
      <details class="more"><summary>Wer fährt mit (${trip.riders.length})${trip.waitlist.length ? `, ${trip.waitlist.length} warten` : ""}</summary>
        ${nameList(trip.riders.map((rider) => ({ ...rider, note: [rider.stop, rider.seats > 1 ? `${rider.seats} Plätze` : "", rider.comment].filter(Boolean).join(" · ") })))}
        ${trip.waitlist.length ? `<p class="org-sub">Warteliste</p>${nameList(trip.waitlist.map((person) => ({ ...person, ordered: true })))}` : ""}
      </details>
    </div>`;
};

// --- Check-in ------------------------------------------------------------------------------

const checkinBlock = (game) => {
  const { checkin } = game;
  if (!checkin.open) return "";

  const people = checkin.people.length
    ? `<p class="org-meta">Schon da: ${checkin.people.map((person) => escapeHtml(person.name) + (person.isMe ? " (du)" : "")).join(", ")}</p>`
    : "";

  if (checkin.mine) {
    return `<div class="checkin is-done"><p class="org-state is-good"><strong>Eingecheckt.</strong> Viel Spaß im Stadion!</p>${people}</div>`;
  }

  if (!checkin.possible) {
    return `<div class="checkin"><p class="org-state">Für dieses Stadion fehlt noch der Standort, Check-in geht noch nicht.</p>${people}</div>`;
  }

  return `
    <div class="checkin">
      <button class="button button-yellow" type="button" data-checkin-game="${escapeHtml(game.id)}">
        <svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-6.75-5.4-6.75-11.25a6.75 6.75 0 0 1 13.5 0C18.75 15.6 12 21 12 21Z" /><circle cx="12" cy="9.75" r="2.25" /></svg>
        Ich bin im Stadion
      </button>
      <p class="hint">Dein Standort wird einmal geprüft und nicht gespeichert.</p>
      ${people}
    </div>`;
};

const gameCard = (game) => `
  <article class="term game${game.isSpecial ? " is-special" : ""}" id="spiel-${escapeHtml(game.id)}">
    <div class="term-date" aria-hidden="true">
      <span class="term-weekday">${escapeHtml(fmt(game.kickoff, { weekday: "short" }))}</span>
      <span class="term-day">${escapeHtml(fmt(game.kickoff, { day: "numeric" }))}</span>
      <span class="term-month">${escapeHtml(fmt(game.kickoff, { month: "short" }))}</span>
    </div>
    <div class="term-body">
      <p class="term-when">
        ${game.isSpecial ? `<span class="pill pill-hot">${escapeHtml(game.specialLabel || "Spezialspiel")}</span>` : ""}
        <span>${escapeHtml(dateTime(game.kickoff))}${game.competition ? ` · ${escapeHtml(game.competition)}` : ""}</span>
      </p>
      <h3>${escapeHtml(game.home)} – ${escapeHtml(game.away)}</h3>
      ${game.venue ? `<p class="term-desc">${escapeHtml(game.venue)}</p>` : ""}
      ${checkinBlock(game)}
      ${game.rounds.map((round) => roundBlock(round, game)).join("")}
      ${game.trips.map(tripBlock).join("")}
    </div>
  </article>`;

const tripCard = (trip) => `
  <article class="term game">
    <div class="term-date" aria-hidden="true">
      <span class="term-weekday">${escapeHtml(fmt(trip.departureAt, { weekday: "short" }))}</span>
      <span class="term-day">${escapeHtml(fmt(trip.departureAt, { day: "numeric" }))}</span>
      <span class="term-month">${escapeHtml(fmt(trip.departureAt, { month: "short" }))}</span>
    </div>
    <div class="term-body">${tripBlock(trip)}</div>
  </article>`;

// Offene Aufgaben: Vergaben ohne meinen Antrag, Fahrten ohne meine Antwort.
const openItems = () => {
  const items = [];
  org.games.forEach((game) => {
    game.rounds.forEach((round) => {
      if (round.status === "open" && !round.mine && new Date(round.deadline).getTime() > Date.now()) {
        items.push({ text: `Karten für ${game.home} – ${game.away}`, sub: `Antragsschluss ${untilText(round.deadline)}`, id: game.id });
      }
    });
    game.trips.forEach((trip) => {
      if (trip.open && !trip.mine) items.push({ text: trip.title, sub: `Anmeldung ${untilText(trip.deadline)}`, id: game.id });
    });
  });
  org.trips.forEach((trip) => {
    if (trip.open && !trip.mine) items.push({ text: trip.title, sub: `Anmeldung ${untilText(trip.deadline)}` });
  });
  return items;
};

const renderGames = () => {
  const withOrg = org.games.filter((game) => game.rounds.length || game.trips.length);
  const cards = [...withOrg.map(gameCard), ...org.trips.map(tripCard)];

  orgEls.games.innerHTML = cards.length
    ? cards.join("")
    : `<div class="empty">
        <svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M3.75 7.5A1.5 1.5 0 0 1 5.25 6h13.5a1.5 1.5 0 0 1 1.5 1.5V9a3 3 0 0 0 0 6v1.5a1.5 1.5 0 0 1-1.5 1.5H5.25a1.5 1.5 0 0 1-1.5-1.5V15a3 3 0 0 0 0-6Z" /></svg>
        <p><strong>Gerade läuft keine Ticketvergabe und keine Fahrt.</strong> Sobald es Karten oder eine Fahrt gibt, erscheint sie hier und du bekommst Bescheid.</p>
      </div>`;

  renderSummary();
};

// Badge, Hinweis auf dem Spieltag und Check-in (ohne die Liste neu zu zeichnen, damit
// halb ausgefüllte Formulare und aufgeklappte Listen bleiben).
const renderSummary = () => {
  const items = openItems();
  orgEls.ticketsBadge.hidden = !items.length;
  orgEls.ticketsBadge.textContent = items.length;
  orgEls.ticketsBadge.setAttribute("aria-label", `${items.length} offen`);

  // Spieltag: Hinweis auf offene Vergaben und Fahrten.
  orgEls.teaserPanel.hidden = !items.length;
  orgEls.teaser.innerHTML = items
    .slice(0, 4)
    .map((item) => `<li><a href="#tickets" data-jump-game="${escapeHtml(item.id || "")}"><strong>${escapeHtml(item.text)}</strong><span class="muted">${escapeHtml(item.sub)}</span></a></li>`)
    .join("");

  // Spieltag: Check-in, wenn heute ein Spiel ist.
  const today = org.games.find((game) => game.checkin.open);
  orgEls.checkinPanel.hidden = !today;
  if (today) {
    orgEls.checkin.innerHTML = `<p class="org-meta"><strong>${escapeHtml(today.home)} – ${escapeHtml(today.away)}</strong> · Anstoß ${escapeHtml(fmt(today.kickoff, { hour: "2-digit", minute: "2-digit" }))} Uhr</p>${checkinBlock(today)}`;
  }
};

const loadGames = async () => {
  try {
    const data = await api("/api/member/games");
    org.games = data.games;
    org.trips = data.trips;
    renderGames();
  } catch (error) {
    orgEls.games.innerHTML = `<p class="error-text">Tickets und Fahrten konnten nicht geladen werden. ${escapeHtml(error.message)}</p>`;
  }
};

document.addEventListener("click", (event) => {
  const jump = event.target.closest("[data-jump-game]");
  if (!jump?.dataset.jumpGame) return;
  window.setTimeout(() => document.getElementById(`spiel-${jump.dataset.jumpGame}`)?.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" }), 50);
});

const busy = async (element, action) => {
  const buttons = $$("button", element.closest(".org-block, .checkin, .poll") || element);
  buttons.forEach((button) => (button.disabled = true));
  try {
    await action();
  } catch (error) {
    toast(error.message);
  } finally {
    buttons.forEach((button) => (button.disabled = false));
  }
};

document.addEventListener("submit", (event) => {
  const ticketForm = event.target.closest("[data-ticket-form]");
  const tripForm = event.target.closest("[data-trip-form]");
  if (!ticketForm && !tripForm) return;
  event.preventDefault();

  if (ticketForm) {
    busy(ticketForm, async () => {
      await api(`/api/member/tickets/${encodeURIComponent(ticketForm.dataset.ticketForm)}`, {
        method: "PUT",
        body: JSON.stringify({ quantity: Number(ticketForm.elements.quantity.value), comment: ticketForm.elements.comment.value }),
      });
      toast("Antrag gespeichert.");
      await loadGames();
    });
    return;
  }

  if (tripForm.elements.stop && !tripForm.elements.stop.value) {
    toast("Bitte wähle deinen Zustieg.");
    tripForm.elements.stop.focus();
    return;
  }

  busy(tripForm, async () => {
    const result = await api(`/api/member/trips/${encodeURIComponent(tripForm.dataset.tripForm)}`, {
      method: "PUT",
      body: JSON.stringify({
        stop: tripForm.elements.stop?.value || "",
        seats: Number(tripForm.elements.seats.value),
        comment: tripForm.elements.comment.value,
      }),
    });
    toast(result.status === "waitlist" ? "Du stehst auf der Warteliste." : "Du fährst mit.");
    await loadGames();
  });
});

document.addEventListener("click", (event) => {
  const ticketCancel = event.target.closest("[data-ticket-cancel]");
  const tripCancel = event.target.closest("[data-trip-cancel]");
  const checkin = event.target.closest("[data-checkin-game]");

  if (ticketCancel) {
    if (!window.confirm("Wirklich zurückgeben? Dein Platz geht an die Warteliste.")) return;
    busy(ticketCancel, async () => {
      await api(`/api/member/tickets/${encodeURIComponent(ticketCancel.dataset.ticketCancel)}`, { method: "DELETE" });
      toast("Erledigt.");
      await loadGames();
    });
  }

  if (tripCancel) {
    if (!window.confirm("Wirklich absagen? Dein Platz geht an die Warteliste.")) return;
    busy(tripCancel, async () => {
      await api(`/api/member/trips/${encodeURIComponent(tripCancel.dataset.tripCancel)}`, { method: "DELETE" });
      toast("Abgesagt.");
      await loadGames();
    });
  }

  if (checkin) {
    if (!("geolocation" in navigator)) {
      toast("Dein Browser kann keinen Standort bestimmen.");
      return;
    }
    busy(checkin, async () => {
      const position = await new Promise((resolve, reject) =>
        navigator.geolocation.getCurrentPosition(resolve, reject, { enableHighAccuracy: true, timeout: 20000, maximumAge: 60000 })
      ).catch((error) => {
        throw new Error(error.code === 1 ? "Ohne Standort geht der Check-in nicht. Erlaube ihn in den Einstellungen deines Browsers." : "Standort konnte nicht bestimmt werden. Versuch es gleich noch mal.");
      });
      const result = await api(`/api/member/checkin/${encodeURIComponent(checkin.dataset.checkinGame)}`, {
        method: "POST",
        body: JSON.stringify({ lat: position.coords.latitude, lng: position.coords.longitude, accuracy: position.coords.accuracy }),
      });
      toast(result.points ? `Eingecheckt! +${result.points} Treuepunkte.` : "Eingecheckt!");
      await Promise.all([loadGames(), loadPoints()]);
    });
  }
});

// --- Abstimmungen ----------------------------------------------------------------------------

const pollCard = (poll) => {
  const voted = poll.mine.length > 0;
  const showResults = voted || poll.closed;
  const total = poll.options.reduce((sum, option) => sum + option.votes, 0);
  const type = poll.multiple ? "checkbox" : "radio";

  const body = showResults && !poll.editing
    ? `<ul class="poll-results">${poll.options
        .map((option, index) => {
          const share = total ? Math.round((option.votes / total) * 100) : 0;
          return `<li class="${poll.mine.includes(index) ? "is-mine" : ""}">
            <span class="poll-label"><span>${escapeHtml(option.label)}${poll.mine.includes(index) ? ' <span class="muted">(du)</span>' : ""}</span><strong>${option.votes}</strong></span>
            <span class="poll-bar" aria-hidden="true" data-share="${share}"><span></span></span>
            ${option.names.length ? `<span class="person-note">${escapeHtml(option.names.join(", "))}</span>` : ""}
          </li>`;
        })
        .join("")}</ul>
      <p class="org-meta">${poll.voters} ${poll.voters === 1 ? "Stimme" : "Stimmen"}${poll.closed ? " · beendet" : poll.closesAt ? ` · bis ${escapeHtml(dateTime(poll.closesAt))}` : ""}${poll.anonymous ? " · geheim" : ""}</p>
      ${!poll.closed ? `<button class="text-link" type="button" data-poll-edit="${escapeHtml(poll.id)}">Stimme ändern</button>` : ""}`
    : `<form class="poll-form" data-poll-form="${escapeHtml(poll.id)}">
        <fieldset>
          <legend class="visually-hidden">${escapeHtml(poll.question)}</legend>
          ${poll.options
            .map(
              (option, index) => `<label class="check-field"><input type="${type}" name="choice" value="${index}"${poll.mine.includes(index) ? " checked" : ""} /> ${escapeHtml(option.label)}</label>`
            )
            .join("")}
        </fieldset>
        <button class="button button-yellow button-small" type="submit">Abstimmen</button>
        <p class="org-meta">${poll.multiple ? "Mehrere Antworten möglich" : "Eine Antwort"}${poll.anonymous ? " · geheim" : " · Namen sind sichtbar"}${poll.closesAt ? ` · bis ${escapeHtml(dateTime(poll.closesAt))}` : ""}</p>
      </form>`;

  return `
    <article class="poll">
      <h3>${escapeHtml(poll.question)}</h3>
      ${poll.description ? `<p class="term-desc">${escapeHtml(poll.description)}</p>` : ""}
      ${body}
    </article>`;
};

const renderPolls = () => {
  orgEls.pollsPanel.hidden = !org.polls.length;
  orgEls.polls.innerHTML = org.polls.map(pollCard).join("");
  // Balkenbreiten per CSSOM (keine Inline-Styles wegen CSP).
  $$("[data-share]", orgEls.polls).forEach((bar) => {
    bar.firstElementChild.style.width = `${bar.dataset.share}%`;
  });
};

const loadPolls = async () => {
  try {
    org.polls = await api("/api/member/polls");
    renderPolls();
  } catch (error) {
    orgEls.pollsPanel.hidden = true;
  }
};

orgEls.polls.addEventListener("click", (event) => {
  const edit = event.target.closest("[data-poll-edit]");
  if (!edit) return;
  const poll = org.polls.find((item) => item.id === edit.dataset.pollEdit);
  poll.editing = true;
  renderPolls();
});

orgEls.polls.addEventListener("submit", (event) => {
  const form = event.target.closest("[data-poll-form]");
  if (!form) return;
  event.preventDefault();
  const choices = $$("input[name=choice]:checked", form).map((input) => Number(input.value));
  if (!choices.length) {
    toast("Bitte wähle eine Antwort.");
    return;
  }
  busy(form, async () => {
    await api(`/api/member/polls/${encodeURIComponent(form.dataset.pollForm)}`, { method: "PUT", body: JSON.stringify({ choices }) });
    toast("Stimme gespeichert.");
    await loadPolls();
  });
});

// --- BVB-Vorverkauf -------------------------------------------------------------------------------

const PRESALE_PREFS = ["enabled", "before15", "before2", "members", "public", "home", "away"];

const presaleItem = (item) => {
  const started = new Date(item.startsAt).getTime() <= Date.now();
  const time = item.hasTime ? `${fmt(item.startsAt, { weekday: "short", day: "numeric", month: "short" })} · ${fmt(item.startsAt, { hour: "2-digit", minute: "2-digit" })} Uhr` : fmt(item.startsAt, { weekday: "short", day: "numeric", month: "short" });
  const venue = item.bvbHome === null ? "" : `<span class="pill">${item.bvbHome ? "Heim" : "Auswärts"}</span>`;
  return `
    <li class="presale${started ? " is-running" : ""}">
      <div class="presale-when">
        <strong>${escapeHtml(time)}</strong>
        ${started ? '<span class="pill pill-hot">Läuft</span>' : `<span class="muted">${escapeHtml(untilText(item.startsAt))}</span>`}
      </div>
      <div class="presale-what">
        <p class="presale-team"><strong>${escapeHtml(item.opponent)}</strong> ${venue}</p>
        <p class="org-meta">${escapeHtml([item.phaseLabel, item.info].filter(Boolean).join(" · "))}</p>
        <p class="org-meta">${escapeHtml([item.competition, item.match ? `Spiel: ${item.match}` : ""].filter(Boolean).join(" · "))}</p>
      </div>
    </li>`;
};

const loadPresales = async () => {
  try {
    const data = await api("/api/member/presales");
    org.presales = data;
    const upcoming = data.presales.filter((item) => new Date(item.startsAt).getTime() > Date.now());
    const running = data.presales.filter((item) => new Date(item.startsAt).getTime() <= Date.now());
    const list = [...running, ...upcoming];

    // Anstehende Starts auch unter „Termine“ zeigen.
    state.presaleTerms = upcoming;
    if (state.termsLoaded) renderTerms();

    orgEls.presales.innerHTML = list.length
      ? `<ul class="presale-list">${list.map(presaleItem).join("")}</ul>`
      : `<p class="muted">Gerade sind keine Vorverkaufstermine angekündigt. Sobald der BVB neue nennt, stehen sie hier, und du bekommst kurz vor dem Start Bescheid.</p>`;

    orgEls.presaleSource.innerHTML = `Quelle: <a class="text-link" href="${escapeHtml(data.source)}" target="_blank" rel="noopener">Vorverkaufstermine auf bvb.de</a>${
      data.syncedAt ? ` · abgeglichen ${escapeHtml(dateTime(data.syncedAt))}` : ""
    }. Auswärtskarten verkauft der gastgebende Verein, Termine dafür stehen nicht immer hier.`;

    const form = orgEls.presaleForm;
    PRESALE_PREFS.forEach((name) => {
      form.elements[name].checked = Boolean(data.prefs[name]);
    });
    syncPresaleForm();
  } catch (error) {
    orgEls.presales.innerHTML = `<p class="muted">Vorverkaufstermine sind noch nicht eingerichtet.</p>`;
    orgEls.presaleSource.textContent = "";
  }
};

// Ohne Haken bei „Erinnerungen bekommen“ sind die Detail-Einstellungen ausgegraut.
const syncPresaleForm = () => {
  const on = orgEls.presaleForm.elements.enabled.checked;
  $$("[data-presale-options]", orgEls.presaleForm).forEach((fieldset) => {
    fieldset.disabled = !on;
  });
};

orgEls.presaleForm.elements.enabled.addEventListener("change", syncPresaleForm);

orgEls.presaleForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const form = orgEls.presaleForm;
  const prefs = Object.fromEntries(PRESALE_PREFS.map((name) => [name, form.elements[name].checked]));
  withBusy(form, async () => {
    try {
      if (prefs.enabled && !prefs.before15 && !prefs.before2) throw new Error("Bitte wähle mindestens einen Zeitpunkt.");
      if (prefs.enabled && !prefs.members && !prefs.public) throw new Error("Bitte wähle mindestens eine Vorverkaufsphase.");
      if (prefs.enabled && !prefs.home && !prefs.away) throw new Error("Bitte wähle Heim- oder Auswärtsspiele.");
      await api("/api/member/presale-push", { method: "PUT", body: JSON.stringify(prefs) });
      formMessage(form, "");
      toast(prefs.enabled ? "Vorverkaufs-Erinnerungen gespeichert." : "Vorverkaufs-Erinnerungen ausgeschaltet.");
    } catch (error) {
      formMessage(form, error.message, true);
    }
  });
});

// --- Profil: Punkte, Beitrag, Angaben, Push -------------------------------------------------------

const SOURCE_LABELS = { checkin: "Stadion", trip: "Fahrt", ticket: "Karte", event: "Termin", manual: "Vorstand" };

const loadPoints = async () => {
  try {
    const data = await api("/api/member/points");
    const rank = data.ranking.findIndex((row) => row.isMe) + 1;
    orgEls.pointsWindow.textContent = data.windowLabel;
    orgEls.points.innerHTML = `
      <p class="points-total"><strong>${data.total}</strong> <span>${data.total === 1 ? "Punkt" : "Punkte"}${rank ? ` · Platz ${rank} von ${data.ranking.length}` : ""}</span></p>
      <p class="org-meta">Pro Spiel im Stadion: ${data.rules.checkin_home} (Heim) bzw. ${data.rules.checkin_away} (auswärts) · pro Fahrt: ${data.rules.trip}${
        data.rules.ticket_allocated ? ` · pro zugeteilter Karte: ${data.rules.ticket_allocated}` : ""
      }. Bei der Ticketvergabe kommt zuerst dran, wer mehr Punkte hat.</p>
      ${
        data.entries.length
          ? `<details class="more"><summary>Deine letzten Buchungen</summary><ul class="points-log">${data.entries
              .slice(0, 15)
              .map(
                (entry) =>
                  `<li><span>${escapeHtml(entry.reason || SOURCE_LABELS[entry.source])}<span class="muted"> · ${escapeHtml(shortDate(entry.created_at))}</span></span><strong>${entry.points > 0 ? "+" : ""}${entry.points}</strong></li>`
              )
              .join("")}</ul></details>`
          : ""
      }
      <details class="more"><summary>Tabelle aller Mitglieder</summary><ol class="points-log">${data.ranking
        .map((row) => `<li class="${row.isMe ? "is-mine" : ""}"><span>${escapeHtml(row.name)}${row.isMe ? ' <span class="muted">(du)</span>' : ""}</span><strong>${row.points}</strong></li>`)
        .join("")}</ol></details>`;
  } catch (error) {
    orgEls.points.innerHTML = `<p class="muted">Punkte sind noch nicht eingerichtet.</p>`;
  }
};

const loadFee = async () => {
  try {
    const fee = await api("/api/member/fees");
    orgEls.fee.innerHTML = fee.paid
      ? `<p class="org-state is-good"><strong>Saison ${escapeHtml(fee.season)}: bezahlt ✓</strong></p><p class="org-meta">Eingegangen am ${escapeHtml(shortDate(fee.paid.paid_at))}.</p>`
      : `<p class="org-state"><strong>Saison ${escapeHtml(fee.season)}: noch offen.</strong></p>${
          fee.amountCents ? `<p class="org-meta">${escapeHtml(euro(fee.amountCents))}${fee.due ? `, fällig ${escapeHtml(fee.due)}` : ""}. Schon überwiesen? Dann trägt die Kasse es bald ein.</p>` : ""
        }`;
  } catch (error) {
    orgEls.fee.innerHTML = `<p class="muted">Beiträge sind noch nicht eingerichtet.</p>`;
  }
};

const loadDetails = async () => {
  try {
    const details = await api("/api/member/details");
    const form = orgEls.detailsForm;
    form.elements.bvbMemberNumber.value = details.bvbMemberNumber;
    form.elements.phone.value = details.phone;
    form.elements.emergencyContact.value = details.emergencyContact;
    form.elements.hasSeasonTicket.checked = details.hasSeasonTicket;
    form.elements.emailNotifications.checked = details.emailNotifications;
  } catch (error) {
    formMessage(orgEls.detailsForm, "Angaben konnten nicht geladen werden.", true);
  }
};

orgEls.detailsForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const form = orgEls.detailsForm;
  withBusy(form, async () => {
    try {
      await api("/api/member/details", {
        method: "PUT",
        body: JSON.stringify({
          bvbMemberNumber: form.elements.bvbMemberNumber.value,
          phone: form.elements.phone.value,
          emergencyContact: form.elements.emergencyContact.value,
          hasSeasonTicket: form.elements.hasSeasonTicket.checked,
          emailNotifications: form.elements.emailNotifications.checked,
        }),
      });
      formMessage(form, "");
      toast("Angaben gespeichert.");
    } catch (error) {
      formMessage(form, error.message, true);
    }
  });
});

// Push: Service Worker registrieren und Abo beim Server hinterlegen.
const pushSupported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
const isStandalone = () => window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent);

const keyBytes = (base64url) => {
  const raw = atob(base64url.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((base64url.length + 3) % 4));
  return Uint8Array.from(raw, (char) => char.charCodeAt(0));
};

const renderPush = async () => {
  const { pushText, pushToggle } = orgEls;
  pushToggle.hidden = true;

  if (!pushSupported()) {
    pushText.textContent = isIos() && !isStandalone()
      ? "Auf dem iPhone: Tippe unten auf „Teilen“ und dann „Zum Home-Bildschirm“. Öffne die Seite danach über das neue Symbol, dann kannst du Benachrichtigungen einschalten."
      : "Dieser Browser unterstützt keine Benachrichtigungen.";
    return;
  }

  let info;
  try {
    info = await api("/api/member/push");
  } catch (error) {
    pushText.textContent = "Benachrichtigungen sind noch nicht eingerichtet.";
    return;
  }

  if (!info.configured) {
    pushText.textContent = "Benachrichtigungen sind auf dem Server noch nicht eingerichtet.";
    return;
  }

  const registration = await navigator.serviceWorker.register("/sw.js");
  const subscription = await registration.pushManager.getSubscription();

  if (Notification.permission === "denied") {
    pushText.textContent = "Benachrichtigungen sind für diese Seite blockiert. Du kannst sie in den Einstellungen deines Browsers erlauben.";
    return;
  }

  pushText.textContent = subscription
    ? "Auf diesem Gerät eingeschaltet: Du bekommst Bescheid bei neuen Ticketvergaben, Fahrten, Deadlines, wenn du nachrückst und kurz vor dem BVB-Vorverkauf."
    : "Bekomm Bescheid bei neuen Ticketvergaben, Fahrten, Deadlines, wenn du von der Warteliste nachrückst und kurz bevor der BVB-Vorverkauf startet.";
  pushToggle.textContent = subscription ? "Auf diesem Gerät ausschalten" : "Benachrichtigungen einschalten";
  pushToggle.dataset.on = subscription ? "1" : "";
  pushToggle.hidden = false;
  org.pushKey = info.publicKey;
};

orgEls.pushToggle.addEventListener("click", async () => {
  const button = orgEls.pushToggle;
  button.disabled = true;
  try {
    const registration = await navigator.serviceWorker.ready;
    const existing = await registration.pushManager.getSubscription();

    if (button.dataset.on) {
      if (existing) {
        await api("/api/member/push/remove", { method: "PUT", body: JSON.stringify({ endpoint: existing.endpoint }) });
        await existing.unsubscribe();
      }
      toast("Benachrichtigungen ausgeschaltet.");
    } else {
      const permission = await Notification.requestPermission();
      if (permission !== "granted") throw new Error("Ohne deine Erlaubnis geht es nicht.");
      const subscription = existing || (await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(org.pushKey) }));
      await api("/api/member/push", { method: "POST", body: JSON.stringify({ endpoint: subscription.endpoint }) });
      toast("Benachrichtigungen eingeschaltet.");
    }
  } catch (error) {
    toast(error.message);
  } finally {
    button.disabled = false;
    renderPush().catch(() => {});
  }
});

// --- Start ----------------------------------------------------------------------------------------

document.addEventListener("member:ready", (event) => {
  org.session = event.detail;
  loadGames();
  loadPresales();
  loadPolls();
  loadPoints();
  loadFee();
  loadDetails();
  renderPush().catch(() => {
    orgEls.pushText.textContent = "Benachrichtigungen konnten nicht geprüft werden.";
  });
});

// Deadlines und Check-in ändern sich mit der Zeit: jede Minute neu zeichnen, alle 5 Minuten neu laden.
window.setInterval(() => {
  if (org.session && !document.hidden) renderSummary();
}, 60 * 1000);
window.setInterval(() => {
  const editing = document.activeElement?.closest?.("[data-games] form");
  if (org.session && !document.hidden && !editing) loadGames();
  if (org.session && !document.hidden && !orgEls.presaleForm.contains(document.activeElement)) loadPresales();
}, 5 * 60 * 1000);
