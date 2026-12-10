// Service Worker: nur für Push-Benachrichtigungen. Er speichert keine Seiten zwischen.
// Der Push vom Server ist leer; der Text kommt frisch von /api/member/notifications/latest
// (mit dem Login-Cookie, Inhalte bleiben also hinter dem Login).

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  event.waitUntil(
    (async () => {
      let note = { title: "Bottwartal Borussen", body: "Es gibt Neuigkeiten im Mitgliederbereich.", url: "/members.html" };

      try {
        const response = await fetch("/api/member/notifications/latest", { credentials: "same-origin", cache: "no-store" });
        if (response.ok) note = { ...note, ...(await response.json()) };
      } catch (error) {
        // Ohne Netz die allgemeine Meldung zeigen.
      }

      await self.registration.showNotification(note.title, {
        body: note.body,
        icon: "/assets/icon-192.png",
        badge: "/assets/icon-192.png",
        data: { url: note.url && note.url.startsWith("/") ? note.url : "/members.html" },
      });
    })()
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || "/members.html", self.location.origin).href;

  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const open = windows.find((client) => client.url.startsWith(self.location.origin));
      if (open) {
        await open.navigate(url).catch(() => {});
        return open.focus();
      }
      return self.clients.openWindow(url);
    })()
  );
});
