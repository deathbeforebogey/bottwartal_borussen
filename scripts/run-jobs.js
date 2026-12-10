// Führt die Automatik einmal von Hand aus (Erinnerungen, Vergabe, Listen): npm run jobs
// Achtung: verschickt Mails. Solange MAIL_MODE nicht "live" ist, nur an NOTIFY_EMAIL.
const { loadEnvFile } = require("../utils/env");

loadEnvFile();

const { runScheduledJobs, runMinuteJobs } = require("../server-core");

// Danach einmal die Minuten-Automatik, damit eingereihte Pushs auch rausgehen.
runScheduledJobs()
  .then(async (summary) => [...summary, ...(await runMinuteJobs())])
  .then((summary) => {
    console.log(summary.length ? summary.join("\n") : "Nichts zu tun.");
  })
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
