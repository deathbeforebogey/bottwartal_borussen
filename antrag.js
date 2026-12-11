// Aufnahmeantrag über den persönlichen Link: ausfüllen, unterschreiben, absenden.
// Der Token steht hinter dem # in der Adresse und wird nur an unseren Server geschickt.
// In der Adresszeile bleibt er nicht stehen; für ein Neuladen merkt sich der Tab ihn kurz.
const STORAGE_KEY = "bwb-application-token";
const token = window.location.hash.slice(1) || sessionStorage.getItem(STORAGE_KEY) || "";

if (window.location.hash) {
  sessionStorage.setItem(STORAGE_KEY, token);
  history.replaceState(null, "", window.location.pathname);
}

const title = document.querySelector("[data-application-title]");
const intro = document.querySelector("[data-application-intro]");
const form = document.querySelector("[data-application-form]");
const message = document.querySelector("[data-application-message]");
const submitButton = document.querySelector("[data-application-submit]");
const fullNameNode = document.querySelector("[data-application-fullname]");
const clearButton = document.querySelector("[data-signature-clear]");

const pad = new window.SignaturePad(document.querySelector("[data-signature]"), {
  onChange: (empty) => {
    clearButton.hidden = empty;
  },
});

clearButton.addEventListener("click", () => pad.clear());

const NO_CONNECTION = "Keine Verbindung zum Server. Bitte prüfe dein Internet.";

const callApplication = async (method, payload = {}) => {
  const response = await fetch("/api/application", {
    method,
    headers: { "Content-Type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify({ token, ...payload }),
  });
  const data = await response.json().catch(() => null);

  if (!response.ok) {
    const error = new Error(data?.error || "Das hat nicht geklappt. Bitte versuch es später noch einmal.");
    error.status = response.status;
    throw error;
  }

  return data;
};

const showProblem = (text) => {
  title.textContent = "Link ungültig";
  intro.textContent = text;
  form.hidden = true;
};

const updateFullName = () => {
  const name = `${form.elements.firstName.value.trim()} ${form.elements.lastName.value.trim()}`.trim();
  fullNameNode.textContent = name || "…";
};

form.elements.firstName.addEventListener("input", updateFullName);
form.elements.lastName.addEventListener("input", updateFullName);

const init = async () => {
  if (!token) {
    showProblem("Dieser Link ist unvollständig. Bitte öffne ihn genau so, wie du ihn vom Fanclub bekommen hast.");
    return;
  }

  try {
    const link = await callApplication("POST");
    // Vorausfüllen, was der Fanclub schon weiß: letztes Wort Nachname, der Rest Vorname.
    const parts = (link.name || "").trim().split(/\s+/).filter(Boolean);
    if (parts.length > 1) {
      form.elements.lastName.value = parts.pop();
      form.elements.firstName.value = parts.join(" ");
    } else if (parts.length === 1) {
      form.elements.firstName.value = parts[0];
    }
    form.elements.email.value = link.email || "";
    updateFullName();

    const firstName = form.elements.firstName.value.split(" ")[0];
    title.textContent = "Aufnahmeantrag";
    intro.textContent = `${firstName ? `Hallo ${firstName}, s` : "S"}chön, dass du zu uns willst. Prüf deine Angaben, unterschreib unten und schick den Antrag ab. Danach unterschreibt der Vorstand und wir melden uns bei dir.`;
    form.hidden = false;
  } catch (error) {
    showProblem(error instanceof TypeError ? NO_CONNECTION : error.message);
  }
};

const LABELS = {
  lastName: "Name",
  firstName: "Vorname",
  street: "Straße",
  postalCode: "PLZ",
  city: "Stadt",
  email: "E-Mail",
  phone: "Telefonnummer",
};

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  message.textContent = "";

  const missing = Object.keys(LABELS).filter((name) => !form.elements[name].value.trim());

  if (missing.length) {
    message.textContent = `Bitte noch ausfüllen: ${missing.map((name) => LABELS[name]).join(", ")}.`;
    form.elements[missing[0]].focus();
    return;
  }

  if (!/^\d{4,5}$/.test(form.elements.postalCode.value.trim())) {
    message.textContent = "Die Postleitzahl sieht nicht richtig aus.";
    form.elements.postalCode.focus();
    return;
  }

  if (!form.elements.email.checkValidity()) {
    message.textContent = "Die E-Mail-Adresse sieht nicht richtig aus.";
    form.elements.email.focus();
    return;
  }

  if (!form.elements.consent.checked) {
    message.textContent = "Bitte bestätige den Antragstext mit dem Häkchen.";
    form.elements.consent.focus();
    return;
  }

  const signature = pad.toDataUrl();

  if (!signature) {
    message.textContent = "Bitte unterschreib im weißen Feld.";
    return;
  }

  const payload = Object.fromEntries(Object.keys(LABELS).map((name) => [name, form.elements[name].value.trim()]));
  const label = submitButton.textContent;
  submitButton.disabled = true;
  submitButton.setAttribute("aria-busy", "true");
  submitButton.textContent = "Wird gesendet …";

  try {
    await callApplication("PUT", { ...payload, consent: true, signature });
    sessionStorage.removeItem(STORAGE_KEY);
    form.hidden = true;
    title.textContent = "Danke!";
    intro.textContent = "Dein Antrag ist beim Vorstand. Sobald er unterschrieben ist, geht er an den BVB und wir melden uns bei dir.";
  } catch (error) {
    if (error.status === 410) {
      sessionStorage.removeItem(STORAGE_KEY);
      showProblem(error.message);
      return;
    }
    message.textContent = error instanceof TypeError ? NO_CONNECTION : error.message;
    submitButton.disabled = false;
    submitButton.removeAttribute("aria-busy");
    submitButton.textContent = label;
  }
});

init();
