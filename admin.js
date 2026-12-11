const statusNode = document.querySelector("[data-admin-status]");
const sectionForm = document.querySelector("[data-section-form]");
const contentForm = document.querySelector("[data-content-form]");
const articleForm = document.querySelector("[data-article-form]");
const eventForm = document.querySelector("[data-event-form]");
const userForm = document.querySelector("[data-user-form]");
const articlesList = document.querySelector("[data-articles-list]");
const eventsList = document.querySelector("[data-events-list]");
const usersList = document.querySelector("[data-users-list]");
const sectionsList = document.querySelector("[data-sections-list]");
const auditList = document.querySelector("[data-audit-list]");
const requestsList = document.querySelector("[data-requests-list]");
const requestsCount = document.querySelector("[data-requests-count]");
const userSubmit = document.querySelector("[data-user-submit]");
const applicationForm = document.querySelector("[data-application-form]");
const applicationsList = document.querySelector("[data-applications-list]");
const applicationsCount = document.querySelector("[data-applications-count]");

const escapeHtml = (value = "") =>
  String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");

const api = async (url, options = {}) => {
  const response = await fetch(url, {
    ...options,
    credentials: "same-origin",
    headers: options.body ? { "Content-Type": "application/json" } : undefined,
  });

  const text = await response.text();
  let data = null;

  try {
    data = text ? JSON.parse(text) : null;
  } catch (error) {
    throw new Error(`Unerwartete Serverantwort (${response.status}).`);
  }

  if (!response.ok) {
    throw new Error(data?.error || "Aktion fehlgeschlagen.");
  }

  return data;
};

const toastNode = document.querySelector("[data-toast]");
let toastTimer;

const setStatus = (message, { quiet = false } = {}) => {
  statusNode.textContent = message;
  if (quiet) return;
  toastNode.textContent = message;
  toastNode.classList.add("is-visible");
  toastNode.classList.toggle("is-error", message.startsWith("Fehler"));
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toastNode.classList.remove("is-visible"), 3200);
};

// Führt eine Admin-Aktion aus und zeigt Erfolg oder Fehler im Status an.
const runAction = async (action, successMessage) => {
  try {
    await action();
    setStatus(successMessage);
    loadAudit().catch(() => {});
    return true;
  } catch (error) {
    setStatus(`Fehler: ${error.message}`);
    return false;
  }
};

const confirmDelete = (name) => window.confirm(`„${name}“ wirklich löschen? Das kann nicht rückgängig gemacht werden.`);

const showSetupMessage = (target, message) => {
  target.innerHTML = `
    <div class="admin-help">
      <strong>Setup erforderlich</strong>
      <p>${escapeHtml(message)}</p>
      <p>Führe in Supabase den SQL-Inhalt aus: <code>supabase/setup.sql</code></p>
    </div>
  `;
};

const fillForm = (form, values) => {
  Object.entries(values).forEach(([key, value]) => {
    const field = form.elements[key];
    if (!field) return;

    // Gruppe gleichnamiger Kästchen (z. B. Aufgaben): alle aus der Liste ankreuzen.
    if (field instanceof RadioNodeList && Array.isArray(value)) {
      [...field].forEach((box) => {
        box.checked = value.includes(box.value);
      });
      return;
    }

    if (field.type === "checkbox") {
      field.checked = Boolean(value);
    } else {
      field.value = value ?? "";
    }
  });
};

const formDataId = (form) => form.elements.id?.value || "";

const resetForm = (form) => {
  form.reset();
  if (form.elements.id) form.elements.id.value = "";
};

const loadContent = async () => {
  const items = await api("/api/admin/content");
  contentForm.innerHTML = items
    .map(
      (item) => `
        <label>
          ${escapeHtml(item.label)}
          <textarea name="${escapeHtml(item.key)}" data-label="${escapeHtml(item.label)}" rows="3">${escapeHtml(item.value)}</textarea>
        </label>
      `
    )
    .join("");
  contentForm.insertAdjacentHTML("beforeend", '<button class="button button-yellow" type="submit">Texte speichern</button>');
};

const loadSections = async () => {
  const sections = await api("/api/admin/sections");
  sectionsList.innerHTML = sections
    .map(
      (section) => `
        <article class="admin-row">
          <div>
            <strong>${escapeHtml(section.sort_order)}. ${escapeHtml(section.title)}</strong>
            <span>${escapeHtml(section.type)} · ${section.visible ? "sichtbar" : "ausgeblendet"}</span>
          </div>
          <button type="button" data-edit-section="${escapeHtml(section.id)}">Bearbeiten</button>
          <button type="button" data-delete-section="${escapeHtml(section.id)}">Löschen</button>
        </article>
      `
    )
    .join("");

  sectionsList.querySelectorAll("[data-edit-section]").forEach((button) => {
    button.addEventListener("click", () => {
      const section = sections.find((item) => item.id === button.dataset.editSection);
      fillForm(sectionForm, section);
    });
  });

  sectionsList.querySelectorAll("[data-delete-section]").forEach((button) => {
    button.addEventListener("click", () => {
      const section = sections.find((item) => item.id === button.dataset.deleteSection);
      if (!confirmDelete(section.title)) return;
      runAction(async () => {
        await api(`/api/admin/sections/${section.id}`, { method: "DELETE" });
        await loadSections();
      }, "Block gelöscht.");
    });
  });
};

const loadArticles = async () => {
  const articles = await api("/api/admin/articles");
  articlesList.innerHTML = articles
    .map(
      (article) => `
        <article class="admin-row">
          <div>
            <strong>${escapeHtml(article.title)}</strong>
            <span>${article.published ? "veröffentlicht" : "Entwurf"}</span>
          </div>
          <button type="button" data-edit-article="${escapeHtml(article.id)}">Bearbeiten</button>
          <button type="button" data-delete-article="${escapeHtml(article.id)}">Löschen</button>
        </article>
      `
    )
    .join("");

  articlesList.querySelectorAll("[data-edit-article]").forEach((button) => {
    button.addEventListener("click", () => {
      const article = articles.find((item) => item.id === button.dataset.editArticle);
      fillForm(articleForm, article);
    });
  });

  articlesList.querySelectorAll("[data-delete-article]").forEach((button) => {
    button.addEventListener("click", () => {
      const article = articles.find((item) => item.id === button.dataset.deleteArticle);
      if (!confirmDelete(article.title)) return;
      runAction(async () => {
        await api(`/api/admin/articles/${article.id}`, { method: "DELETE" });
        await loadArticles();
      }, "Artikel gelöscht.");
    });
  });
};

const loadEvents = async () => {
  const events = await api("/api/admin/events");
  eventsList.innerHTML = events
    .map(
      (event) => `
        <article class="admin-row">
          <div>
            <strong>${escapeHtml(event.title)}</strong>
            <span>${escapeHtml(formatDateTime(event.starts_at))}${event.location ? ` · ${escapeHtml(event.location)}` : ""}</span>
          </div>
          <button type="button" data-edit-event="${escapeHtml(event.id)}">Bearbeiten</button>
          <button type="button" data-delete-event="${escapeHtml(event.id)}">Löschen</button>
        </article>
      `
    )
    .join("");

  eventsList.querySelectorAll("[data-edit-event]").forEach((button) => {
    button.addEventListener("click", () => {
      const event = events.find((item) => item.id === button.dataset.editEvent);
      fillForm(eventForm, { ...event, starts_at: event.starts_at_local });
    });
  });

  eventsList.querySelectorAll("[data-delete-event]").forEach((button) => {
    button.addEventListener("click", () => {
      const event = events.find((item) => item.id === button.dataset.deleteEvent);
      if (!confirmDelete(event.title)) return;
      runAction(async () => {
        await api(`/api/admin/events/${event.id}`, { method: "DELETE" });
        await loadEvents();
      }, "Termin gelöscht.");
    });
  });
};

// --- Einladungslink anzeigen und weitergeben -------------------------------------
const inviteDialog = document.querySelector("[data-invite-dialog]");
const inviteMessage = document.querySelector("[data-invite-message]");

const formatDate = (value) => new Intl.DateTimeFormat("de-DE", { dateStyle: "long" }).format(new Date(value));

const showInviteLink = (link) => {
  const url = `${window.location.origin}${link.path}`;
  const firstName = (link.name || "").split(" ")[0];
  const greeting = firstName && !firstName.includes("@") ? `Hallo ${firstName},` : "Hallo,";
  const isInvite = link.purpose === "invite";

  if (link.purpose === "application") {
    const text =
      `${greeting}\n\nschön, dass du bei den Bottwartal Borussen mitmachen willst! Über diesen Link füllst du den Aufnahmeantrag aus und unterschreibst direkt auf dem Handy:\n${url}\n\n` +
      `Der Link ist nur für dich, funktioniert einmal und gilt bis ${formatDate(link.expiresAt)}. Danach unterschreibt der Vorstand und der Antrag geht an den BVB.`;
    inviteDialog.querySelector("[data-invite-title]").textContent = "Link zum Aufnahmeantrag";
    inviteDialog.querySelector("[data-invite-text]").textContent =
      `Schick diese Nachricht an ${link.name}${link.email ? ` (${link.email})` : ""}. Ein neuer Link macht den alten ungültig.`;
    inviteMessage.value = text;
    inviteDialog.querySelector("[data-invite-whatsapp]").href = `https://wa.me/?text=${encodeURIComponent(text)}`;
    inviteDialog.querySelector("[data-invite-mail]").href =
      `mailto:${encodeURIComponent(link.email || "")}?subject=${encodeURIComponent("Dein Aufnahmeantrag bei den Bottwartal Borussen")}&body=${encodeURIComponent(text)}`;
    inviteDialog.showModal();
    return;
  }

  const text = isInvite
    ? `${greeting}\n\nÜber diesen Link legst du dein Passwort fest und kommst direkt in den Mitgliederbereich:\n${url}\nDer Link gilt bis ${formatDate(link.expiresAt)}.\n\n` +
      `📱 Als App aufs Handy:\n` +
      `🍏 iPhone: Link in Safari öffnen → Teilen-Symbol (Quadrat mit Pfeil) → „Zum Home-Bildschirm“\n` +
      `🤖 Android: Link öffnen → Menü (⋮) → „App installieren“ oder „Zum Startbildschirm hinzufügen“\n\n` +
      `Danach findest du die Seite wie eine normale App auf dem Startbildschirm. Push-Nachrichten (z. B. zum Vorverkauf) gehen auf dem iPhone nur, wenn die Seite so installiert ist.`
    : `${greeting}\n\nüber diesen Link legst du ein neues Passwort für den Mitgliederbereich der Bottwartal Borussen fest:\n\n${url}\n\nDer Link gilt bis ${formatDate(link.expiresAt)}.`;

  inviteDialog.querySelector("[data-invite-title]").textContent = isInvite ? "Einladungslink" : "Link zum Zurücksetzen";
  inviteDialog.querySelector("[data-invite-text]").textContent =
    `Schick diese Nachricht an ${link.email}. Der Link funktioniert nur einmal; ein neuer Link macht den alten ungültig.`;
  inviteMessage.value = text;
  inviteDialog.querySelector("[data-invite-whatsapp]").href = `https://wa.me/?text=${encodeURIComponent(text)}`;
  inviteDialog.querySelector("[data-invite-mail]").href =
    `mailto:${encodeURIComponent(link.email)}?subject=${encodeURIComponent(isInvite ? "Dein Zugang zu den Bottwartal Borussen" : "Neues Passwort für die Bottwartal Borussen")}&body=${encodeURIComponent(text)}`;
  inviteDialog.showModal();
};

const inviteCopy = document.querySelector("[data-invite-copy]");

inviteCopy.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(inviteMessage.value);
  } catch (error) {
    inviteMessage.select();
    document.execCommand("copy");
  }
  inviteCopy.textContent = "Kopiert ✓";
  window.setTimeout(() => {
    inviteCopy.textContent = "Nachricht kopieren";
  }, 2000);
});

document.querySelector("[data-invite-close]").addEventListener("click", () => inviteDialog.close());

// --- Mitgliedsanträge -----------------------------------------------------------
const loadRequests = async () => {
  const requests = await api("/api/admin/requests");
  requestsCount.textContent = requests.length;
  requestsCount.hidden = !requests.length;

  if (!requests.length) {
    requestsList.innerHTML = '<p class="admin-empty">Keine offenen Anfragen.</p>';
    return;
  }

  requestsList.innerHTML = requests
    .map(
      (request) => `
        <article class="admin-row">
          <div>
            <strong>${escapeHtml(request.name)}</strong>
            <span>${escapeHtml(request.email)} · ${escapeHtml(formatDateTime(request.created_at))}</span>
            ${request.message ? `<p class="admin-row-note">${escapeHtml(request.message)}</p>` : ""}
          </div>
          <button type="button" data-apply-request="${escapeHtml(request.id)}">Antrag schicken</button>
          <button type="button" data-approve-request="${escapeHtml(request.id)}">Freischalten</button>
          <button type="button" data-reject-request="${escapeHtml(request.id)}">Ablehnen</button>
        </article>
      `
    )
    .join("");

  requestsList.querySelectorAll("[data-apply-request]").forEach((button) => {
    button.addEventListener("click", () => {
      button.disabled = true;
      runAction(async () => {
        const link = await api("/api/admin/applications", {
          method: "POST",
          body: JSON.stringify({ requestId: button.dataset.applyRequest }),
        });
        await Promise.all([loadRequests(), loadApplications()]);
        showInviteLink({ ...link, purpose: "application" });
      }, "Antrag angelegt. Jetzt den Link weitergeben.").finally(() => {
        button.disabled = false;
      });
    });
  });

  requestsList.querySelectorAll("[data-approve-request]").forEach((button) => {
    button.addEventListener("click", () => {
      button.disabled = true;
      runAction(async () => {
        const link = await api(`/api/admin/requests/${button.dataset.approveRequest}/approve`, { method: "POST", body: "{}" });
        await Promise.all([loadRequests(), loadUsers()]);
        showInviteLink(link);
      }, "Freigeschaltet. Jetzt den Link weitergeben.").finally(() => {
        button.disabled = false;
      });
    });
  });

  requestsList.querySelectorAll("[data-reject-request]").forEach((button) => {
    button.addEventListener("click", () => {
      const request = requests.find((item) => item.id === button.dataset.rejectRequest);
      if (!window.confirm(`Antrag von „${request.name}“ ablehnen und löschen?`)) return;
      runAction(async () => {
        await api(`/api/admin/requests/${request.id}`, { method: "DELETE" });
        await loadRequests();
      }, "Antrag abgelehnt.");
    });
  });
};

// --- Aufnahmeanträge --------------------------------------------------------------
const signDialog = document.querySelector("[data-sign-dialog]");
const signMessage = document.querySelector("[data-sign-message]");
const signSubmit = document.querySelector("[data-sign-submit]");
const boardClear = document.querySelector("[data-board-signature-clear]");
let boardPad = null;
let signingId = null;
let signingItem = null;

// Das PDF entsteht hier im Browser (application-pdf.js mit pdf-lib), nicht auf dem Server.
// Bibliothek und Vorlage werden erst beim ersten PDF geladen.
const loadScript = (src) =>
  new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = src;
    script.onload = resolve;
    script.onerror = () => reject(new Error("PDF-Werkzeug konnte nicht geladen werden."));
    document.head.append(script);
  });

let pdfToolsPromise = null;

const loadPdfTools = () => {
  pdfToolsPromise ||= (async () => {
    await loadScript("/vendor/pdf-lib.min.js");
    await loadScript("/application-pdf.js");
    const response = await fetch("/api/admin/applications/template", { credentials: "same-origin" });
    if (!response.ok) throw new Error("Die Vorlage für den Antrag konnte nicht geladen werden.");
    return { template: await response.arrayBuffer(), pdf: window.ApplicationPdf };
  })().catch((error) => {
    pdfToolsPromise = null;
    throw error;
  });
  return pdfToolsPromise;
};

const downloadApplicationPdf = async (item) => {
  const { template, pdf } = await loadPdfTools();
  const bytes = await pdf.render(template, item);
  const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = pdf.fileName(item);
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10000);
};

const applicationName = (item) =>
  item.first_name ? `${item.first_name} ${item.last_name}` : item.invited_name;

const applicationState = (item) => {
  if (item.status === "completed") {
    return `Fertig · Vorstand hat am ${formatDate(item.board_signed_on)} unterschrieben${item.account_created_at ? " · Konto angelegt" : ""}`;
  }
  if (item.status === "submitted") {
    return `Ausgefüllt am ${formatDateTime(item.submitted_at)} · wartet auf Unterschrift des Vorstands`;
  }
  return new Date(item.expires_at) < new Date()
    ? `Link abgelaufen am ${formatDate(item.expires_at)}`
    : `Link verschickt · gültig bis ${formatDate(item.expires_at)}`;
};

const applicationButtons = (item) => {
  const id = escapeHtml(item.id);
  const buttons = [];
  if (item.status === "invited") buttons.push(`<button type="button" data-app-link="${id}">Neuer Link</button>`);
  if (item.status === "submitted") buttons.push(`<button type="button" data-app-sign="${id}">Prüfen &amp; unterschreiben</button>`);
  if (item.status === "completed") {
    buttons.push(`<button type="button" data-app-pdf="${id}">PDF</button>`);
    if (!item.account_created_at) buttons.push(`<button type="button" data-app-account="${id}">Konto anlegen</button>`);
  }
  buttons.push(`<button type="button" data-app-delete="${id}">Löschen</button>`);
  return buttons.join("");
};

const loadApplications = async () => {
  const items = await api("/api/admin/applications");
  const waiting = items.filter((item) => item.status === "submitted").length;
  applicationsCount.textContent = waiting;
  applicationsCount.hidden = !waiting;

  if (!items.length) {
    applicationsList.innerHTML = '<p class="admin-empty">Noch keine Aufnahmeanträge.</p>';
    return;
  }

  applicationsList.innerHTML = items
    .map(
      (item) => `
        <article class="admin-row">
          <div>
            <strong>${escapeHtml(applicationName(item))}</strong>
            <span>${escapeHtml(applicationState(item))}</span>
            ${item.city ? `<span>${escapeHtml(item.city)} · ${escapeHtml(item.applicant_email || "")}</span>` : item.invited_email ? `<span>${escapeHtml(item.invited_email)}</span>` : ""}
          </div>
          ${applicationButtons(item)}
        </article>
      `
    )
    .join("");

  const byId = (id) => items.find((item) => item.id === id);

  applicationsList.querySelectorAll("[data-app-link]").forEach((button) => {
    button.addEventListener("click", () => {
      button.disabled = true;
      runAction(async () => {
        const link = await api(`/api/admin/applications/${button.dataset.appLink}/link`, { method: "POST", body: "{}" });
        await loadApplications();
        showInviteLink({ ...link, purpose: "application" });
      }, "Neuer Link erstellt, der alte gilt nicht mehr.").finally(() => {
        button.disabled = false;
      });
    });
  });

  applicationsList.querySelectorAll("[data-app-sign]").forEach((button) => {
    button.addEventListener("click", () => openSignDialog(button.dataset.appSign));
  });

  applicationsList.querySelectorAll("[data-app-pdf]").forEach((button) => {
    button.addEventListener("click", () => {
      button.disabled = true;
      runAction(async () => {
        await downloadApplicationPdf(await api(`/api/admin/applications/${button.dataset.appPdf}`));
      }, "PDF heruntergeladen.").finally(() => {
        button.disabled = false;
      });
    });
  });

  applicationsList.querySelectorAll("[data-app-account]").forEach((button) => {
    button.addEventListener("click", () => {
      button.disabled = true;
      runAction(async () => {
        const link = await api(`/api/admin/applications/${button.dataset.appAccount}/account`, { method: "POST", body: "{}" });
        await Promise.all([loadApplications(), loadUsers()]);
        showInviteLink({ ...link, purpose: "invite" });
      }, "Konto angelegt. Jetzt den Einladungslink weitergeben.").finally(() => {
        button.disabled = false;
      });
    });
  });

  applicationsList.querySelectorAll("[data-app-delete]").forEach((button) => {
    button.addEventListener("click", () => {
      const item = byId(button.dataset.appDelete);
      const hint = item.status === "completed" ? " Hast du das PDF gespeichert?" : "";
      if (!window.confirm(`Antrag von „${applicationName(item)}“ löschen?${hint} Das kann nicht rückgängig gemacht werden.`)) return;
      runAction(async () => {
        await api(`/api/admin/applications/${item.id}`, { method: "DELETE" });
        await loadApplications();
      }, "Antrag gelöscht.");
    });
  });
};

applicationForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const button = applicationForm.querySelector('[type="submit"]');
  button.disabled = true;
  runAction(async () => {
    const link = await api("/api/admin/applications", {
      method: "POST",
      body: JSON.stringify({ name: applicationForm.elements.name.value, email: applicationForm.elements.email.value }),
    });
    applicationForm.reset();
    await loadApplications();
    showInviteLink({ ...link, purpose: "application" });
  }, "Antrag angelegt. Jetzt den Link weitergeben.").finally(() => {
    button.disabled = false;
  });
});

const openSignDialog = async (id) => {
  let item;
  try {
    item = await api(`/api/admin/applications/${id}`);
  } catch (error) {
    setStatus(`Fehler: ${error.message}`);
    return;
  }

  signingId = id;
  signingItem = item;
  loadPdfTools().catch(() => {});
  const rows = [
    ["Name", item.last_name],
    ["Vorname", item.first_name],
    ["Straße", item.street],
    ["PLZ / Stadt", `${item.postal_code} ${item.city}`],
    ["E-Mail", item.applicant_email],
    ["Telefon", item.phone],
    ["Unterschrieben am", formatDate(item.applicant_signed_on)],
  ];
  signDialog.querySelector("[data-sign-details]").innerHTML = rows
    .map(([label, value]) => `<div><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd></div>`)
    .join("");
  signDialog.querySelector("[data-sign-applicant]").src = item.applicant_signature;
  signMessage.textContent = "";
  signDialog.showModal();

  // Erst wenn der Dialog sichtbar ist, hat das Unterschriftfeld eine Größe.
  boardPad ||= new window.SignaturePad(signDialog.querySelector("[data-board-signature]"), {
    onChange: (empty) => {
      boardClear.hidden = empty;
    },
  });
  boardPad.resize();
  boardPad.clear();
};

boardClear.addEventListener("click", () => boardPad?.clear());

// Vorschau mit dem, was gerade im Feld steht (oder ohne Vorstandsunterschrift).
document.querySelector("[data-sign-preview]").addEventListener("click", () => {
  signMessage.textContent = "";
  const boardSignature = boardPad?.toDataUrl() || null;
  downloadApplicationPdf({
    ...signingItem,
    board_signature: boardSignature,
    board_signed_on: boardSignature ? new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Berlin" }) : null,
  }).catch((error) => {
    signMessage.textContent = error.message;
  });
});
document.querySelector("[data-sign-close]").addEventListener("click", () => signDialog.close());

signSubmit.addEventListener("click", () => {
  const signature = boardPad?.toDataUrl();
  signMessage.textContent = "";

  if (!signature) {
    signMessage.textContent = "Bitte im weißen Feld unterschreiben.";
    return;
  }

  signSubmit.disabled = true;
  // Fehler im Dialog zeigen: Die Meldung unten am Rand läge hinter dem Dialog.
  api(`/api/admin/applications/${signingId}/sign`, { method: "POST", body: JSON.stringify({ signature }) })
    .then(async () => {
      signDialog.close();
      setStatus("Unterschrieben. Das PDF für den BVB ist fertig.");
      loadAudit().catch(() => {});
      await loadApplications();
    })
    .catch((error) => {
      signMessage.textContent = error.message;
    })
    .finally(() => {
      signSubmit.disabled = false;
    });
});

const FUNCTION_NAMES = { vorstand: "Vorstand", ticketwart: "Ticketwart", fahrtenwart: "Fahrtenwart", kassenwart: "Kassenwart" };

// Mitglieder: Unterseiten „Mitgliederliste“ und „Neues Mitglied“, Liste kompakt mit Suche.
const usersSearch = document.querySelector("[data-users-search]");
const usersCount = document.querySelector("[data-users-count]");
const userFormTitle = document.querySelector("[data-user-form-title]");
const memberFormTab = document.querySelector("[data-member-form-tab]");
let allUsers = [];

const showMemberView = (view) => {
  document.querySelectorAll("[data-member-view]").forEach((tab) => {
    tab.setAttribute("aria-selected", String(tab.dataset.memberView === view));
  });
  document.querySelectorAll("[data-member-panel]").forEach((panel) => {
    panel.hidden = panel.dataset.memberPanel !== view;
  });
};

const setUserFormMode = (user) => {
  userFormTitle.textContent = user ? `${user.displayName || user.email} bearbeiten` : "Neues Mitglied einladen";
  memberFormTab.textContent = user ? "Bearbeiten" : "Neues Mitglied";
  userSubmit.textContent = user ? "Speichern" : "Einladen";
};

document.querySelectorAll("[data-member-view]").forEach((tab) => {
  tab.addEventListener("click", () => {
    if (tab.dataset.memberView === "form" && formDataId(userForm)) {
      resetForm(userForm);
      setUserFormMode(null);
    }
    showMemberView(tab.dataset.memberView);
  });
});

const renderUsers = () => {
  const query = usersSearch.value.trim().toLowerCase();
  const users = query
    ? allUsers.filter((user) => `${user.displayName || ""} ${user.email}`.toLowerCase().includes(query))
    : allUsers;
  usersCount.textContent = allUsers.length ? String(allUsers.length) : "";

  if (!users.length) {
    usersList.innerHTML = `<p class="admin-empty">${query ? "Niemand gefunden." : "Noch keine Mitglieder."}</p>`;
    return;
  }

  usersList.innerHTML = users
    .map((user) => {
      const tags = [
        user.role === "admin" ? "Admin" : "",
        ...(user.functions || []).map((fn) => FUNCTION_NAMES[fn] || fn),
      ].filter(Boolean);
      const active = Boolean(user.last_sign_in_at);
      return `
        <div class="member-row">
          <div class="member-name">
            <strong>${escapeHtml(user.displayName || user.email)}</strong>
            ${user.displayName ? `<span>${escapeHtml(user.email)}</span>` : ""}
          </div>
          <div class="member-tags">${tags.map((tag) => `<b>${escapeHtml(tag)}</b>`).join("")}</div>
          <div class="member-seen${active ? "" : " is-pending"}">${
            active ? `zuletzt ${escapeHtml(formatDateTime(user.last_sign_in_at))}` : "nicht aktiviert"
          }</div>
          <div class="member-actions">
            <button type="button" data-edit-user="${escapeHtml(user.id)}">Bearbeiten</button>
            <button type="button" data-link-user="${escapeHtml(user.id)}" title="${active ? "Link zum Zurücksetzen des Passworts" : "Einladungslink erneut erzeugen"}">Link</button>
            <button type="button" class="is-danger" data-delete-user="${escapeHtml(user.id)}">Löschen</button>
          </div>
        </div>
      `;
    })
    .join("");
};

usersSearch.addEventListener("input", renderUsers);

usersList.addEventListener("click", (event) => {
  const button = event.target.closest("button");
  if (!button) return;

  if (button.dataset.editUser) {
    const user = allUsers.find((item) => item.id === button.dataset.editUser);
    fillForm(userForm, {
      id: user.id,
      email: user.email,
      displayName: user.displayName || "",
      role: user.role,
      functions: user.functions || [],
    });
    setUserFormMode(user);
    showMemberView("form");
    window.scrollTo({ top: 0, behavior: "instant" });
  } else if (button.dataset.linkUser) {
    button.disabled = true;
    runAction(async () => {
      showInviteLink(await api(`/api/admin/users/${button.dataset.linkUser}/link`, { method: "POST", body: "{}" }));
    }, "Link erstellt.").finally(() => {
      button.disabled = false;
    });
  } else if (button.dataset.deleteUser) {
    const user = allUsers.find((item) => item.id === button.dataset.deleteUser);
    if (!confirmDelete(user.email)) return;
    runAction(async () => {
      await api(`/api/admin/users/${user.id}`, { method: "DELETE" });
      await loadUsers();
    }, "Mitglied gelöscht.");
  }
});

const loadUsers = async () => {
  allUsers = await api("/api/admin/users");
  allUsers.sort((a, b) =>
    (a.displayName || a.email).localeCompare(b.displayName || b.email, "de", { sensitivity: "base" })
  );
  renderUsers();
};

contentForm.addEventListener("submit", (event) => {
  event.preventDefault();
  runAction(async () => {
    const items = [...contentForm.querySelectorAll("textarea")].map((field) => ({
      key: field.name,
      label: field.dataset.label,
      value: field.value,
    }));
    await api("/api/admin/content", { method: "PUT", body: JSON.stringify({ items }) });
  }, "Texte gespeichert.");
});

sectionForm.addEventListener("submit", (event) => {
  event.preventDefault();
  runAction(async () => {
    const formData = new FormData(sectionForm);
    const id = formData.get("id");
    const payload = Object.fromEntries(formData.entries());
    delete payload.id;
    payload.visible = formData.get("visible") === "on";
    await api(id ? `/api/admin/sections/${id}` : "/api/admin/sections", {
      method: id ? "PUT" : "POST",
      body: JSON.stringify(payload),
    });
    resetForm(sectionForm);
    sectionForm.elements.sort_order.value = "100";
    sectionForm.elements.visible.checked = true;
    await loadSections();
  }, "Startseiten-Block gespeichert.");
});


articleForm.addEventListener("submit", (event) => {
  event.preventDefault();
  runAction(async () => {
    const formData = new FormData(articleForm);
    const id = formData.get("id");
    const payload = {
      title: formData.get("title"),
      excerpt: formData.get("excerpt"),
      body: formData.get("body"),
      published: formData.get("published") === "on",
    };
    await api(id ? `/api/admin/articles/${id}` : "/api/admin/articles", {
      method: id ? "PUT" : "POST",
      body: JSON.stringify(payload),
    });
    resetForm(articleForm);
    await loadArticles();
  }, "Artikel gespeichert.");
});

eventForm.addEventListener("submit", (event) => {
  event.preventDefault();
  runAction(async () => {
    const formData = new FormData(eventForm);
    const id = formData.get("id");
    const payload = Object.fromEntries(formData.entries());
    delete payload.id;
    await api(id ? `/api/admin/events/${id}` : "/api/admin/events", {
      method: id ? "PUT" : "POST",
      body: JSON.stringify(payload),
    });
    resetForm(eventForm);
    await loadEvents();
  }, "Termin gespeichert.");
});

userForm.addEventListener("submit", (event) => {
  event.preventDefault();
  runAction(async () => {
    const formData = new FormData(userForm);
    const id = formData.get("id");
    const payload = Object.fromEntries(formData.entries());
    delete payload.id;
    payload.functions = formData.getAll("functions");
    const result = await api(id ? `/api/admin/users/${id}` : "/api/admin/users", {
      method: id ? "PUT" : "POST",
      body: JSON.stringify(payload),
    });
    resetForm(userForm);
    setUserFormMode(null);
    showMemberView("list");
    await loadUsers();
    if (!id) showInviteLink(result);
  }, formDataId(userForm) ? "Mitglied gespeichert." : "Konto angelegt. Jetzt den Link weitergeben.");
});

document.querySelector("[data-article-reset]").addEventListener("click", () => resetForm(articleForm));
document.querySelector("[data-event-reset]").addEventListener("click", () => resetForm(eventForm));
document.querySelector("[data-user-reset]").addEventListener("click", () => {
  resetForm(userForm);
  setUserFormMode(null);
  showMemberView("list");
});
document.querySelector("[data-section-reset]").addEventListener("click", () => {
  resetForm(sectionForm);
  sectionForm.elements.sort_order.value = "100";
  sectionForm.elements.visible.checked = true;
});
document.querySelector("[data-admin-logout]").addEventListener("click", async () => {
  await api("/api/logout", { method: "POST", body: "{}" });
  window.location.href = "/";
});

const formatDateTime = (value) =>
  new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));

const loadAudit = async () => {
  const entries = await api("/api/admin/audit");

  if (!entries.length) {
    auditList.innerHTML = '<p class="admin-empty">Noch keine Änderungen protokolliert.</p>';
    return;
  }

  auditList.innerHTML = entries
    .map((entry) => {
      const extras = [
        entry.details?.role ? `Rolle: ${entry.details.role}` : "",
        entry.details?.passwordChanged ? "Passwort geändert" : "",
      ]
        .filter(Boolean)
        .join(", ");

      return `
        <article class="admin-row">
          <div>
            <strong>${escapeHtml(entry.target_type)} ${escapeHtml(entry.action)}${entry.target_label ? `: ${escapeHtml(entry.target_label)}` : ""}</strong>
            <span>${escapeHtml(formatDateTime(entry.created_at))} · ${escapeHtml(entry.actor_email)}${extras ? ` · ${escapeHtml(extras)}` : ""}</span>
          </div>
        </article>
      `;
    })
    .join("");
};

// Wer was sehen darf: Admins alles, Vorstand/Ticketwart/… nur ihre Bereiche (siehe features/org.js).
let adminSession = null;

const applyAreas = (session) => {
  const allowed = new Set([...(session.areas || []), ...(session.isAdmin ? ["admin"] : [])]);
  document.querySelectorAll(".admin-tabs a[data-area]").forEach((link) => {
    link.hidden = !allowed.has(link.dataset.area);
  });
  adminSections.forEach((section) => {
    section.dataset.allowed = allowed.has(section.dataset.area) ? "1" : "";
  });
};

const initAdmin = async () => {
  try {
    const session = await api("/api/session");
    adminSession = session.user;
  } catch (error) {
    setStatus(`Fehler: ${error.message}`);
    return;
  }

  applyAreas(adminSession);
  showAdminSection();
  document.dispatchEvent(new CustomEvent("admin:ready", { detail: adminSession }));

  if (!adminSession?.isAdmin) {
    setStatus("Verwaltung bereit.", { quiet: true });
    return;
  }

  const results = await Promise.allSettled([
    loadSections(),
    loadContent(),
    loadArticles(),
    loadEvents(),
    loadUsers(),
    loadAudit(),
    loadRequests(),
    loadApplications(),
  ]);

  if (results[7].status === "rejected") {
    showSetupMessage(applicationsList, results[7].reason.message);
  }

  if (results[6].status === "rejected") {
    showSetupMessage(requestsList, results[6].reason.message);
  }

  if (results[5].status === "rejected") {
    showSetupMessage(auditList, results[5].reason.message);
  }

  if (results[0].status === "rejected") {
    showSetupMessage(sectionsList, results[0].reason.message);
  }

  if (results[1].status === "rejected") {
    showSetupMessage(contentForm, results[1].reason.message);
  }

  if (results[2].status === "rejected") {
    showSetupMessage(articlesList, results[2].reason.message);
  }

  if (results[3].status === "rejected") {
    showSetupMessage(eventsList, results[3].reason.message);
  }

  if (results[4].status === "rejected") {
    showSetupMessage(usersList, results[4].reason.message);
  }

  const failed = results.filter((result) => result.status === "rejected").length;
  setStatus(failed ? `${failed} Bereich(e) brauchen noch Supabase-Setup.` : "Adminbereich bereit.", { quiet: !failed });
};

// Immer nur einen Bereich zeigen statt alle untereinander; der #Anker wählt ihn aus.
const adminSections = [...document.querySelectorAll(".admin-section")];

const showAdminSection = () => {
  const requested = window.location.hash.slice(1);
  const allowed = adminSections.filter((section) => section.dataset.allowed === "1");
  const active = allowed.find((section) => section.id === requested) || allowed[0];

  if (!active) {
    adminSections.forEach((section) => {
      section.hidden = true;
    });
    return;
  }

  adminSections.forEach((section) => {
    section.hidden = section !== active;
  });
  document.querySelectorAll(".admin-tabs a").forEach((link) => {
    if (link.getAttribute("href") === `#${active.id}`) {
      link.setAttribute("aria-current", "page");
    } else {
      link.removeAttribute("aria-current");
    }
  });
};

window.addEventListener("hashchange", () => {
  showAdminSection();
  window.scrollTo({ top: 0, behavior: "instant" });
});

document.querySelector("[data-run-jobs]").addEventListener("click", (event) => {
  const button = event.currentTarget;
  button.disabled = true;
  runAction(async () => {
    const result = await api("/api/staff/jobs/run", { method: "POST", body: "{}" });
    window.alert(result.summary.length ? result.summary.join("\n") : "Nichts zu tun.");
  }, "Automatik ausgeführt.").finally(() => {
    button.disabled = false;
  });
});

initAdmin();
