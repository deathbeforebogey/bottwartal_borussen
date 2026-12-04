// Legt ein Admin-Konto an (oder macht ein bestehendes zum Admin) und gibt einen Link aus,
// über den das Passwort selbst festgelegt wird. Gedacht für den ersten Admin oder als Notfall,
// wenn niemand mehr in den Adminbereich kommt.
//
//   npm run invite-admin -- name@beispiel.de "Vorname Nachname"
//
// Die Adresse der Website lässt sich mit SITE_URL ändern (Standard: Cloudflare-Adresse).

const { loadEnvFile } = require("../utils/env");

loadEnvFile();

const { createSupabaseAdminClient } = require("../utils/supabase-node");
const { createAccountLink, randomPassword } = require("../server-core");

const SITE_URL = (process.env.SITE_URL || "https://bottwartal-borussen.michaelnuernberg.workers.dev").replace(/\/$/, "");

const run = async () => {
  const email = String(process.argv[2] || "").trim().toLowerCase();
  const displayName = String(process.argv[3] || "").trim() || email;

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('Aufruf: npm run invite-admin -- name@beispiel.de "Vorname Nachname"');
  }

  const admin = createSupabaseAdminClient();

  if (!admin) {
    throw new Error("SUPABASE_SERVICE_ROLE_KEY fehlt in .env.local.");
  }

  const { data: list, error: listError } = await admin.auth.admin.listUsers({ perPage: 1000 });
  if (listError) throw listError;

  let user = list.users.find((item) => item.email?.toLowerCase() === email);

  if (user) {
    const { data, error } = await admin.auth.admin.updateUserById(user.id, {
      app_metadata: { ...(user.app_metadata || {}), role: "admin" },
    });
    if (error) throw error;
    user = data.user;
    console.log(`Bestehendes Konto ist jetzt Admin: ${email}`);
  } else {
    const { data, error } = await admin.auth.admin.createUser({
      email,
      password: randomPassword(),
      email_confirm: true,
      user_metadata: { display_name: displayName },
      app_metadata: { role: "admin" },
    });
    if (error) throw error;
    user = data.user;
    console.log(`Admin-Konto angelegt: ${email}`);
  }

  const link = await createAccountLink(admin, user.id, user.last_sign_in_at ? "reset" : "invite");
  console.log(`\nÜber diesen Link das Passwort festlegen (gültig bis ${new Date(link.expiresAt).toLocaleString("de-DE")}):\n\n  ${SITE_URL}${link.path}\n`);
};

run().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
