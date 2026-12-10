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
          <button type="button" data-approve-request="${escapeHtml(request.id)}">Freischalten</button>
          <button type="button" data-reject-request="${escapeHtml(request.id)}">Ablehnen</button>
        </article>
      `
    )
    .join("");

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
  ]);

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
