// Kontaktformular: schickt die Nachricht an /api/site/contact (geht per Mail an den Fanclub).
const contactForm = document.querySelector("[data-contact-form]");

if (contactForm) {
  const message = contactForm.querySelector("[data-contact-message]");
  const button = contactForm.querySelector("button[type=submit]");
  const done = document.querySelector("[data-contact-done]");
  const fields = contactForm.elements;

  contactForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    message.textContent = "";

    const name = fields.name.value.trim();
    const email = fields.email.value.trim();
    const text = fields.message.value.trim();

    if (name.length < 2) {
      message.textContent = "Bitte gib deinen Namen an.";
      fields.name.focus();
      return;
    }

    if (!email || !fields.email.checkValidity()) {
      message.textContent = "Bitte gib eine gültige E-Mail-Adresse an.";
      fields.email.focus();
      return;
    }

    if (text.length < 10) {
      message.textContent = "Bitte schreib uns ein paar Worte mehr.";
      fields.message.focus();
      return;
    }

    button.disabled = true;
    button.setAttribute("aria-busy", "true");
    button.textContent = "Wird gesendet …";

    try {
      const response = await fetch("/api/site/contact", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, email, message: text, website: fields.website.value }),
      });
      const data = await response.json().catch(() => null);

      if (!response.ok) {
        throw new Error(data?.error || "Senden hat nicht geklappt. Bitte versuch es später noch einmal.");
      }

      contactForm.hidden = true;
      done.hidden = false;
      done.focus();
    } catch (error) {
      message.textContent =
        error instanceof TypeError ? "Keine Verbindung zum Server. Bitte prüfe dein Internet." : error.message;
      button.disabled = false;
      button.removeAttribute("aria-busy");
      button.textContent = "Nachricht senden";
    }
  });
}
