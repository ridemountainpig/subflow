// Subflow service worker: shows push notifications for payment reminders.

self.addEventListener("install", () => {
    self.skipWaiting();
});

self.addEventListener("activate", (event) => {
    event.waitUntil(self.clients.claim());
});

self.addEventListener("push", (event) => {
    let data = {};
    try {
        data = event.data ? event.data.json() : {};
    } catch {
        data = { body: event.data ? event.data.text() : "" };
    }

    const title = data.title || "Subflow";
    event.waitUntil(
        self.registration.showNotification(title, {
            body: data.body || "",
            icon: "/manifest-images/subflow-icon-192x192.png",
            badge: "/manifest-images/subflow-icon-192x192.png",
            tag: data.tag,
            data: { url: data.url || "/subscription" },
        }),
    );
});

self.addEventListener("notificationclick", (event) => {
    event.notification.close();
    const target = new URL(
        (event.notification.data && event.notification.data.url) ||
            "/subscription",
        self.location.origin,
    ).href;

    event.waitUntil(
        self.clients
            .matchAll({ type: "window", includeUncontrolled: true })
            .then((windows) => {
                for (const client of windows) {
                    if (client.url === target && "focus" in client) {
                        return client.focus();
                    }
                }
                return self.clients.openWindow(target);
            }),
    );
});
