# Instagram-Vorgaben: Bottwartal Borussen

Alles, was für den Instagram-Auftritt erstellt wird (Texte, Bilder, Vorlagen), richtet sich nach dieser Datei.
Status: **festgelegt am 2026-12-11**, wird bei Bedarf ergänzt.

## Ordner

- `texte/`: Captions, Bio, Story-Texte
- `bilder/`: fertige Posts und Stories (Exporte)
- `vorlagen/`: wiederverwendbare Layouts (z. B. Spieltag, Termin, Ergebnis)

## Steht schon fest (von der Website übernommen)

- **Name:** Bottwartal Borussen, BVB-Fanclub aus dem Bottwartal
- **Farben:** Gelb `#ffe500`, Schwarz `#000000` / `#0b0b0a`, Weiß `#ffffff`
- **Schriften:** Anton für Überschriften und Zahlen, Inter für Fließtext
- **Logo:** `assets/fanclub-logo.jpeg`
- **Ton:** locker, wie man unter Fußballfans redet, per Du, ohne Werbesprache. Jeder Text wird vor dem Posten mit `/humanizer` geprüft
  - Captions „frei von der Leber weg“: so, wie man es einem Kumpel im Fanclub-Chat schreiben würde. Ansprache wie „Leute“, Ausrufe, kleine Seitenhiebe auf uns selbst, Umgangssprache (Pleite, Dreier, läuft) sind erwünscht. Kein Bericht-Stil wie „Nach 13 Spieltagen stehen wir mit 30 Punkten ganz oben“ (festgelegt am 2026-12-15)
  - Noch lockerer (festgelegt am 2026-12-19): auch die Grafiken dürfen umgangssprachlich sein („Ein Ding noch.“ statt „Heute.“). Sticker-Antworten mit Augenzwinkern, gern eine witzige letzte Option. Ziel: Leute sollen teilen und mitmachen, nicht nur lesen
  - Trotzdem anständig: kein Fluchen, keine Schmähungen, keine erfundenen Fakten
- **Hinweis:** kein offizielles Angebot der Borussia Dortmund GmbH & Co. KGaA
- **Keine erfundenen Fakten:** keine ausgedachten Mitgliederzahlen, Gründungsjahre oder Zitate

## Festgelegt (2026-12-11)

- **Ziel:** neue Mitglieder gewinnen, Fanclub-Alltag zeigen, allgemeine Infos rund um den BVB
- **Post-Arten:**
  - **Ergebnis:** Endstand nach dem Spiel
  - **Termine:** Treffen, Fahrten, Stammtisch
  - **Rückblicke:** Fotos von Treffen und Fahrten
  - (dazu passend zum Ziel: Alltag im Fanclub und BVB-Infos)
- **Fotos:** erkennbare Personen nur mit Einwilligung, Kinder nie erkennbar
- **Emojis & Hashtags:** sparsam, 1–2 Emojis, feste Hashtags (siehe unten)
- **Handle:** @bottwartalborussen09
- **Bildformate:** Feed 4:5 (1080×1350), Stories 9:16 (1080×1920)
- **Häufigkeit:** nach jedem Spiel ein Ergebnis-Post, dazu Termine und Rückblicke, wenn etwas ansteht
- **No-Gos:** keine Schmähungen gegen andere Vereine oder Fans, keine Politik, keine Vereinsinterna
- **Bio:**
  > BVB-Fanclub aus dem Bottwartal 🖤💛
  > Spieltage, Treffen, Auswärtsfahrten.
  > Lust mitzumachen? Schreib uns.
  > Link: bottwartal-borussen.com/kontakt
- **Feste Hashtags:** #bvb #borussiadortmund #bottwartal #bottwartalborussen #echteliebe
- **Freigabe:** Michael gibt jeden Post frei, bevor er online geht
- **Bilder:** nur eigene Fotos und eigene Grafiken. Keine Pressefotos, kein fremdes Material
- **BVB-Infos:** in eigenen Worten, mit Quelle, wenn es keine allgemein bekannten Fakten sind (z. B. Spielplan und Tabelle von OpenLigaDB)

## Logos

- **Fanclub-Logo:** immer, als Wasserzeichen unten links
- **BVB-Logo:** nie (geändert am 2026-12-11)

## Kein Stand, keine Quelle im Bild

Auf Bildern stehen nie Stand-Datum oder Quellenangabe (z. B. „Stand 15.12.2026 · Quelle: OpenLigaDB“). Die Quelle wird nur in der Text-Datei unter `texte/` notiert (festgelegt am 2026-12-15).

## Ergebnis-Post nach jedem Spiel

Nach jedem BVB-Pflichtspiel (Bundesliga, DFB-Pokal, Champions League) wird automatisch ein Ergebnis-Post vorbereitet. Michael gibt ihn frei und stellt ihn selbst auf Instagram. Nichts geht ohne Freigabe online.

- **Daten:** Endstand, Datum, Spieltag und Ort aus OpenLigaDB. Nichts dazuerfinden (keine Torschützen, Zuschauerzahlen oder Zitate, wenn sie nicht aus einer Quelle stammen)
- **Bild:** `vorlagen/ergebnis-feed.html`, Feed 4:5, gerendert mit `vorlagen/render.sh`. Ablage in `bilder/JJJJ-MM-TT_ergebnis_<gegner>.png`
- **Felder:**
  - `titel`: ein Wort oder kurzer Ausruf zum Ausgang, z. B. SIEG. / DERBYSIEG. / REMIS. / BITTER.
  - `untertitel`: kurz, ordnet ein, z. B. „Auf Schalke.“ oder „Heimpleite gegen Leverkusen.“
  - `stempel`: knapper Kommentar, z. B. „3 Punkte“, „Mund abwischen“, „Weiter geht's“
  - Teamnamen kurz: GLADBACH statt BORUSSIA MÖNCHENGLADBACH
- **Caption:** 2–4 Sätze, locker, Ergebnis und ein Gefühl dazu, nächstes Spiel nennen, feste Hashtags. Immer mit `/humanizer` prüfen
- **Ton nach Niederlagen:** ehrlich, nichts schönreden, kein Gemecker über Schiri oder Gegner
- **Ablage Text:** `texte/JJJJ-MM-TT_ergebnis_<gegner>.md` mit Render-Befehl und Status „wartet auf Freigabe“
- **Für unterwegs:** zusätzlich als private Seite auf claude.ai mit Bild zum Herunterladen und Text zum Kopieren
- **Automatik:** geplanter Claude-Cloud-Task (einrichten mit `/schedule`), läuft jeden Abend gegen 23 Uhr und hört sofort auf, wenn der BVB an dem Tag nicht gespielt hat
