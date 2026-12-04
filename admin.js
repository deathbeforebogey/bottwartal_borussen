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

    if (field.type === "checkbox") {
      field.checked = Boolean(value);
    } else {
      field.value = value ?? "";
    }
  });
};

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
            <span>${escapeHtml(event.event_date)} · ${escapeHtml(event.event_time)}</span>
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
      fillForm(eventForm, event);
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

const loadUsers = async () => {
  const users = await api("/api/admin/users");
  usersList.innerHTML = users
    .map(
      (user) => `
        <article class="admin-row">
          <div>
            <strong>${escapeHtml(user.email)}</strong>
            <span>${escapeHtml(user.displayName || "kein Anzeigename")} · ${escapeHtml(user.role)} · ${escapeHtml(user.last_sign_in_at || "noch kein Login")}</span>
          </div>
          <button type="button" data-edit-user="${escapeHtml(user.id)}">Bearbeiten</button>
          <button type="button" data-delete-user="${escapeHtml(user.id)}">Löschen</button>
        </article>
      `
    )
    .join("");

  usersList.querySelectorAll("[data-edit-user]").forEach((button) => {
    button.addEventListener("click", () => {
      const user = users.find((item) => item.id === button.dataset.editUser);
      fillForm(userForm, {
        id: user.id,
        email: user.email,
        displayName: user.displayName || "",
        role: user.role,
      });
      userForm.elements.password.value = "";
    });
  });

  usersList.querySelectorAll("[data-delete-user]").forEach((button) => {
    button.addEventListener("click", () => {
      const user = users.find((item) => item.id === button.dataset.deleteUser);
      if (!confirmDelete(user.email)) return;
      runAction(async () => {
        await api(`/api/admin/users/${user.id}`, { method: "DELETE" });
        await loadUsers();
      }, "Mitglied gelöscht.");
    });
  });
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
    if (!payload.password) delete payload.password;
    await api(id ? `/api/admin/users/${id}` : "/api/admin/users", {
      method: id ? "PUT" : "POST",
      body: JSON.stringify(payload),
    });
    resetForm(userForm);
    await loadUsers();
  }, "Mitglied gespeichert.");
});

document.querySelector("[data-article-reset]").addEventListener("click", () => resetForm(articleForm));
document.querySelector("[data-event-reset]").addEventListener("click", () => resetForm(eventForm));
document.querySelector("[data-user-reset]").addEventListener("click", () => resetForm(userForm));
document.querySelector("[data-section-reset]").addEventListener("click", () => {
  resetForm(sectionForm);
  sectionForm.elements.sort_order.value = "100";
  sectionForm.elements.visible.checked = true;
});
document.querySelector("[data-admin-logout]").addEventListener("click", async () => {
  await api("/api/logout", { method: "POST" });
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

const initAdmin = async () => {
  const results = await Promise.allSettled([
    loadSections(),
    loadContent(),
    loadArticles(),
    loadEvents(),
    loadUsers(),
    loadAudit(),
  ]);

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
  const active = adminSections.find((section) => section.id === requested) || adminSections[0];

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
showAdminSection();

initAdmin();
