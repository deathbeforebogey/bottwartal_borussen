// Einladungs- bzw. Zurücksetzen-Link: Passwort festlegen und direkt einloggen.
// Der Token steht hinter dem # in der Adresse und wird nur an unseren Server geschickt.
const token = window.location.hash.slice(1);
const title = document.querySelector("[data-link-title]");
const intro = document.querySelector("[data-link-intro]");
const form = document.querySelector("[data-link-form]");
const message = document.querySelector("[data-link-message]");
const submitButton = document.querySelector("[data-link-submit]");

// Token aus der Adresszeile entfernen, damit er nicht im Verlauf oder in Screenshots landet.
if (token) {
  history.replaceState(null, "", window.location.pathname);
}

const callLink = async (method, payload) => {
  const response = await fetch("/api/account/link", {
    method,
    headers: { "Content-Type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify({ token, ...payload }),
  });
  const data = await response.json().catch(() => null);

  if (!response.ok) {
    throw new Error(data?.error || "Das hat nicht geklappt. Bitte versuch es später noch einmal.");
  }

  return data;
};

const showProblem = (text) => {
  title.textContent = "Link ungültig";
  intro.textContent = text;
  form.hidden = true;
};

const init = async () => {
  if (!token) {
    showProblem("Dieser Link ist unvollständig. Bitte öffne ihn genau so, wie du ihn bekommen hast.");
    return;
  }

  try {
    const link = await callLink("POST");
    const firstName = (link.displayName || "").split(" ")[0];

    if (link.purpose === "invite") {
      title.textContent = firstName ? `Willkommen, ${firstName}!` : "Willkommen!";
      intro.textContent = "Leg jetzt dein Passwort fest. Danach bist du direkt im Mitgliederbereich.";
      submitButton.textContent = "Konto aktivieren";
    } else {
      title.textContent = "Neues Passwort";
      intro.textContent = "Leg ein neues Passwort fest. Danach bist du direkt eingeloggt.";
    }

    document.querySelector("[data-link-email]").textContent = link.email;
    document.querySelector("[data-link-username]").value = link.email;
    form.hidden = false;
    form.elements.password.focus();
  } catch (error) {
    showProblem(error instanceof TypeError ? "Keine Verbindung zum Server. Bitte prüfe dein Internet." : error.message);
  }
};

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  message.textContent = "";

  const password = form.elements.password.value;

  if (password.length < 10) {
    message.textContent = "Das Passwort braucht mindestens 10 Zeichen.";
    form.elements.password.focus();
    return;
  }

  if (password !== form.elements.passwordRepeat.value) {
    message.textContent = "Die beiden Passwörter stimmen nicht überein.";
    form.elements.passwordRepeat.select();
    return;
  }

  const label = submitButton.textContent;
  submitButton.disabled = true;
  submitButton.setAttribute("aria-busy", "true");
  submitButton.textContent = "Wird gespeichert …";

  try {
    const result = await callLink("PUT", { password });
    window.location.replace(result.authenticated ? "/members.html" : "/login.html");
  } catch (error) {
    message.textContent =
      error instanceof TypeError ? "Keine Verbindung zum Server. Bitte prüfe dein Internet." : error.message;
    submitButton.disabled = false;
    submitButton.removeAttribute("aria-busy");
    submitButton.textContent = label;
  }
});

document.querySelectorAll("[data-reveal]").forEach((button) => {
  button.addEventListener("click", () => {
    const input = document.getElementById(button.dataset.reveal);
    const visible = input.type === "password";
    input.type = visible ? "text" : "password";
    button.setAttribute("aria-pressed", String(visible));
    button.setAttribute("aria-label", visible ? "Passwort verbergen" : "Passwort anzeigen");
  });
});

init();
