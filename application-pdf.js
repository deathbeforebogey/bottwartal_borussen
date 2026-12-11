// Füllt den Aufnahmeantrag (vorlagen/aufnahmeantrag.pdf) mit den Angaben aus dem
// Online-Antrag. Die Vorlage bleibt unverändert, Text und Unterschriften kommen nur
// obendrauf. So sieht das Ergebnis genau aus wie der Papierantrag, den der BVB kennt.
//
// Läuft im Browser des Vorstands (admin.js lädt dazu /vendor/pdf-lib.min.js), nicht auf dem
// Server: Ein PDF zu bauen kostet mehr Rechenzeit, als der Cloudflare-Gratisplan pro Aufruf
// erlaubt. Die Vorlage liefert nur /api/admin/applications/template, also nur an Admins.
// Unter Node (Tests) geht es genauso: require("./application-pdf").
//
// Koordinaten in PDF-Punkten (A4 = 595 × 842, Nullpunkt unten links). y ist die
// Grundlinie der jeweiligen Unterstrich-Linie in der Vorlage. Ändert sich die Vorlage,
// müssen diese Werte neu ausgemessen werden.
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("pdf-lib"));
  } else {
    root.ApplicationPdf = factory(root.PDFLib);
  }
})(typeof self !== "undefined" ? self : this, (PDFLib) => {
  const { PDFDocument, StandardFonts, rgb } = PDFLib;

  const FIELDS = {
    fullName: { x: 188, y: 545.9, width: 105, size: 11 }, // „Hiermit beantrage ich, ____“
    lastName: { x: 224, y: 423.4, width: 250 },
    firstName: { x: 224, y: 399.6, width: 250 },
    street: { x: 224, y: 332.9, width: 250 },
    postalCode: { x: 224, y: 309.1, width: 250 },
    city: { x: 224, y: 285.3, width: 250 },
    email: { x: 224, y: 261.8, width: 250 },
    phone: { x: 224, y: 238.1, width: 250 },
    applicantDate: { x: 98, y: 179.8, width: 80 },
    boardDate: { x: 98, y: 116.6, width: 80 },
  };

  // Platz für die Unterschriften: links auf der Linie, darf etwas über die Linie hinausragen.
  const SIGNATURES = {
    applicant: { x: 130, y: 152, width: 150, height: 30 },
    board: { x: 192, y: 89, width: 150, height: 30 },
  };

  const TEXT_SIZE = 12;
  const MIN_SIZE = 6.5;
  const INK = rgb(0.05, 0.05, 0.05);

  // Helvetica kennt nur westeuropäische Zeichen. Alles andere (ł, ş, …) ohne Akzent schreiben
  // statt den ganzen Antrag scheitern zu lassen.
  const makeSafe = (font) => {
    const supported = new Set(font.getCharacterSet());
    return (value) =>
      [...String(value || "")]
        .map((char) => {
          if (supported.has(char.codePointAt(0))) return char;
          const plain = char.normalize("NFD").replace(/[̀-ͯ]/g, "");
          return [...plain].every((part) => supported.has(part.codePointAt(0))) ? plain : "?";
        })
        .join("");
  };

  // Schrift so weit verkleinern, bis der Text auf die Linie passt.
  const fitSize = (font, text, width, size) => {
    let current = size;
    while (current > MIN_SIZE && font.widthOfTextAtSize(text, current) > width) current -= 0.25;
    return current;
  };

  const formatDate = (isoDate) => {
    if (!isoDate) return "";
    const [year, month, day] = String(isoDate).slice(0, 10).split("-");
    return `${day}.${month}.${year}`;
  };

  const pngBytes = (dataUrl) => {
    const match = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ""));
    if (!match) return null;
    const binary = atob(match[1]);
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
  };

  const drawSignature = async (pdf, page, dataUrl, box) => {
    const bytes = pngBytes(dataUrl);
    if (!bytes) return;
    const image = await pdf.embedPng(bytes);
    const scale = Math.min(box.width / image.width, box.height / image.height);
    // Unten auf der Linie aufsetzen, wie mit dem Stift unterschrieben.
    page.drawImage(image, { x: box.x, y: box.y, width: image.width * scale, height: image.height * scale });
  };

  // template: Bytes der Vorlage. application: Datensatz aus membership_applications.
  // Ohne board_signature bleibt das Feld des Vorstands leer (Vorschau). Gibt Uint8Array zurück.
  const render = async (template, application) => {
    const pdf = await PDFDocument.load(template);
    const page = pdf.getPages()[0];
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const safe = makeSafe(font);

    const values = {
      fullName: `${application.first_name} ${application.last_name}`,
      lastName: application.last_name,
      firstName: application.first_name,
      street: application.street,
      postalCode: application.postal_code,
      city: application.city,
      email: application.applicant_email,
      phone: application.phone,
      applicantDate: formatDate(application.applicant_signed_on),
      boardDate: formatDate(application.board_signed_on),
    };

    Object.entries(FIELDS).forEach(([key, field]) => {
      const text = safe(values[key]).trim();
      if (!text) return;
      const size = fitSize(font, text, field.width, field.size || TEXT_SIZE);
      page.drawText(text, { x: field.x, y: field.y + 2, size, font, color: INK });
    });

    await drawSignature(pdf, page, application.applicant_signature, SIGNATURES.applicant);
    await drawSignature(pdf, page, application.board_signature, SIGNATURES.board);

    pdf.setTitle(`Aufnahmeantrag ${values.fullName.trim()}`);
    pdf.setAuthor("BwB Bottwartal Borussen");
    pdf.setCreator("bottwartal-borussen.com");
    pdf.setProducer("bottwartal-borussen.com");
    return pdf.save();
  };

  // Dateiname ohne Sonderzeichen: Aufnahmeantrag_Mustermann_Max.pdf
  const fileName = (application) => {
    const part = (value) =>
      String(value || "")
        .replace(/ß/g, "ss")
        .normalize("NFD")
        .replace(/[̀-ͯ]/g, "")
        .replace(/[^A-Za-z0-9-]+/g, "_")
        .replace(/^_+|_+$/g, "");
    return `Aufnahmeantrag_${[part(application.last_name) || "Antrag", part(application.first_name)].filter(Boolean).join("_")}.pdf`;
  };

  return { render, fileName };
});
