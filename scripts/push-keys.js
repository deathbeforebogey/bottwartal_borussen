// Erzeugt ein Schlüsselpaar für Push-Benachrichtigungen: npm run push:keys
// Beide Werte als Secrets eintragen (npx wrangler secret put VAPID_PUBLIC_KEY usw.)
// bzw. lokal in .env.local. Den privaten Schlüssel nie weitergeben.
const run = async () => {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const publicRaw = Buffer.from(await crypto.subtle.exportKey("raw", pair.publicKey)).toString("base64url");
  const privateJwk = await crypto.subtle.exportKey("jwk", pair.privateKey);

  console.log(`VAPID_PUBLIC_KEY=${publicRaw}`);
  console.log(`VAPID_PRIVATE_KEY=${privateJwk.d}`);
  console.log("VAPID_SUBJECT=mailto:<Kontaktadresse des Fanclubs>");
};

run();
