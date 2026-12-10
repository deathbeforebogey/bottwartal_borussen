// Ungefähre Mitte der Stadien, für den Check-in. Schlüssel ist ein Teil des Vereinsnamens,
// wie OpenLigaDB ihn liefert (Kurz- oder Langname). Für Spiele, die hier fehlen (z. B.
// Champions League auswärts), trägt man die Koordinaten im Adminbereich unter „Spiele“ ein.
// Werte bitte bei Gelegenheit auf einer Karte nachprüfen; der Check-in erlaubt 1,5 km Abstand.
const STADIUMS = [
  { match: ["dortmund", "bvb"], name: "Signal Iduna Park", lat: 51.4926, lng: 7.4519 },
  { match: ["bayern", "münchen"], name: "Allianz Arena", lat: 48.2188, lng: 11.6247 },
  { match: ["leverkusen"], name: "BayArena", lat: 51.0383, lng: 7.0022 },
  { match: ["leipzig"], name: "Red Bull Arena", lat: 51.3458, lng: 12.3483 },
  { match: ["stuttgart"], name: "MHPArena", lat: 48.7923, lng: 9.232 },
  { match: ["frankfurt"], name: "Deutsche Bank Park", lat: 50.0686, lng: 8.6455 },
  { match: ["wolfsburg"], name: "Volkswagen Arena", lat: 52.4327, lng: 10.8039 },
  { match: ["gladbach", "mönchengladbach"], name: "Borussia-Park", lat: 51.1746, lng: 6.3855 },
  { match: ["bremen", "werder"], name: "Weserstadion", lat: 53.0665, lng: 8.8376 },
  { match: ["freiburg"], name: "Europa-Park Stadion", lat: 48.0216, lng: 7.8297 },
  { match: ["hoffenheim"], name: "PreZero Arena", lat: 49.2381, lng: 8.8875 },
  { match: ["mainz"], name: "Mewa Arena", lat: 49.9839, lng: 8.2244 },
  { match: ["augsburg"], name: "WWK Arena", lat: 48.3233, lng: 10.8861 },
  { match: ["union berlin", "union"], name: "Stadion An der Alten Försterei", lat: 52.4573, lng: 13.5681 },
  { match: ["heidenheim"], name: "Voith-Arena", lat: 48.6686, lng: 10.1393 },
  { match: ["st. pauli", "pauli"], name: "Millerntor-Stadion", lat: 53.5545, lng: 9.9677 },
  { match: ["kiel"], name: "Holstein-Stadion", lat: 54.3493, lng: 10.1239 },
  { match: ["köln", "koeln"], name: "RheinEnergieStadion", lat: 50.9335, lng: 6.875 },
  { match: ["hamburger", "hsv"], name: "Volksparkstadion", lat: 53.5872, lng: 9.8986 },
  { match: ["schalke"], name: "Veltins-Arena", lat: 51.5546, lng: 7.0676 },
  { match: ["bochum"], name: "Vonovia Ruhrstadion", lat: 51.49, lng: 7.2366 },
  { match: ["hertha"], name: "Olympiastadion Berlin", lat: 52.5147, lng: 13.2395 },
  { match: ["düsseldorf", "fortuna"], name: "Merkur Spiel-Arena", lat: 51.2617, lng: 6.7331 },
];

const findStadium = (homeTeam = "") => {
  const name = String(homeTeam).toLowerCase();
  return STADIUMS.find((stadium) => stadium.match.some((part) => name.includes(part))) || null;
};

// Entfernung zweier Punkte in Metern (Haversine).
const distanceMeters = (a, b) => {
  const rad = (deg) => (deg * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(h));
};

module.exports = { findStadium, distanceMeters };
