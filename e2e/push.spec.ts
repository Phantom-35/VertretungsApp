import { createECDH, randomBytes, type ECDH } from "node:crypto";
import { expect, test, type APIRequestContext, type BrowserContext, type Page } from "@playwright/test";
import { entryAppliesToClass } from "../lib/entries";
import { notificationEntryUrl, planEntryTarget } from "../lib/plan-target";
import type { SubstitutionPayload } from "../lib/types";
import { startFakePushService, type ReceivedPush } from "../tests/fake-push-service";
import { APP_PORT, CRON_SECRET, FIXTURE_URL } from "./constants";

// web-push's own encryption library, used here to read pushes like a phone.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const ece = require("http_ece") as {
  decrypt(buffer: Buffer, params: Record<string, unknown>): Buffer;
};

type Device = {
  ecdh: ECDH;
  authSecret: Buffer;
  subscription: { endpoint: string; expirationTime: null; keys: { p256dh: string; auth: string } };
};

/** Keys and endpoint like a browser's push subscription. */
function createDevice(endpoint: string): Device {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const authSecret = randomBytes(16);
  return {
    ecdh,
    authSecret,
    subscription: {
      endpoint,
      expirationTime: null,
      keys: { p256dh: ecdh.getPublicKey().toString("base64url"), auth: authSecret.toString("base64url") },
    },
  };
}

function read(device: Device, push: ReceivedPush) {
  const text = ece.decrypt(push.body, {
    version: "aes128gcm",
    privateKey: device.ecdh,
    authSecret: device.authSecret,
  });
  return JSON.parse(text.toString("utf8")) as { title: string; body: string; url: string };
}

/**
 * Headless Chromium cannot reach a real push service, so the browser's
 * PushManager hands out the test device's subscription instead. Everything
 * else (app, server, encryption, delivery) is real.
 */
async function useDevice(context: BrowserContext, device: Device) {
  await context.grantPermissions(["notifications"]);
  await context.addInitScript((subscription) => {
    const KEY = "e2e:push-subscribed";
    const make = () => ({
      endpoint: subscription.endpoint,
      expirationTime: null,
      options: {},
      toJSON: () => subscription,
      getKey: () => null,
      unsubscribe: async () => {
        localStorage.removeItem(KEY);
        return true;
      },
    });
    PushManager.prototype.subscribe = async function () {
      localStorage.setItem(KEY, "1");
      return make() as unknown as PushSubscription;
    };
    PushManager.prototype.getSubscription = async function () {
      return (localStorage.getItem(KEY) ? make() : null) as unknown as PushSubscription;
    };
  }, device.subscription);
}

async function check(request: APIRequestContext, now?: string) {
  const query = now ? `?now=${encodeURIComponent(now)}` : "";
  const response = await request.get(`/api/push/check${query}`, {
    headers: { authorization: `Bearer ${CRON_SECRET}` },
  });
  expect(response.status()).toBe(200);
  return response.json();
}

/** Makes the fixture server serve a changed plan, as after a new upload. */
async function changePlan(request: APIRequestContext, page: number, find: string, replace: string) {
  const response = await request.post(`${FIXTURE_URL}/__override`, { data: { page, find, replace } });
  expect(response.status()).toBe(204);
}

const row = (className: string, lesson: string, type: string, substitute: string) =>
  `<td class="list" align="center">${className}</td><td class="list" align="center">${lesson}</td>` +
  `<td class="list" align="center">${type}</td><td class="list" align="center">${substitute}</td>`;

async function waitForPushes(received: ReceivedPush[], path: string, count: number) {
  await expect.poll(() => received.filter((push) => push.path === path).length).toBe(count);
  return received.filter((push) => push.path === path);
}

async function chooseClass(page: Page, schoolClass: string) {
  await page.locator("#class-selector").selectOption(schoolClass);
  await expect(page.locator("h1")).toHaveText(schoolClass);
}

test.afterEach(async ({ request }) => {
  await request.post(`${FIXTURE_URL}/__reset`);
});

test("notifies the right devices about changes, also a second upload", async ({ page, context, request }) => {
  const service = await startFakePushService();
  try {
    const phone = createDevice(`${service.url}/phone`);
    const other = createDevice(`${service.url}/other-7b`);
    await useDevice(context, phone);

    await page.goto("/");
    await chooseClass(page, "5A");
    const settings = page.getByRole("group", { name: "Benachrichtigungen" });
    await settings.getByRole("button", { name: "Einschalten" }).click();
    await expect(settings).toContainText("Benachrichtigungen an für 5A");

    // A confirmation reaches the device right away.
    const [welcome] = await waitForPushes(service.received, "/phone", 1);
    expect(read(phone, welcome).title).toBe("Benachrichtigungen sind an");

    // A second device, for 7B.
    const response = await request.post("/api/push/subscribe", {
      data: { subscription: other.subscription, schoolClass: "7B", teachers: [] },
    });
    expect(response.status()).toBe(200);
    await waitForPushes(service.received, "/other-7b", 1);

    // The first check only records the plan.
    expect(await check(request)).toMatchObject({ status: "initialized" });

    // The school changes a lesson of 5A/5B for tomorrow.
    await changePlan(
      request,
      4,
      row("05AB", "3 - 4", "Statt-Vertretung", "SKA"),
      row("05AB", "3 - 4", "Entfall", "---"),
    );
    expect(await check(request)).toMatchObject({ status: "checked", added: 1, removed: 1, notified: 1 });
    const [, change] = await waitForPushes(service.received, "/phone", 2);
    expect(read(phone, change)).toEqual({
      title: "5A · Morgen 3.–4. Std.",
      body: "❌ Entfall statt Vertretung · SVA",
      url: expect.stringMatching(/^\/\?day=2026-10-09&eintrag=[a-f0-9]{16}&stunde=[a-f0-9]{16}$/),
      badgeCount: 1,
    });
    // Nothing for 7B, and nothing twice.
    expect(await check(request)).toMatchObject({ status: "checked", added: 0, notified: 0 });
    expect(service.received.filter((push) => push.path === "/other-7b")).toHaveLength(1);

    // Only looking at another class does not move the notifications.
    await chooseClass(page, "7B");
    await expect(page.getByText(/Nur angesehen · deine Klasse: 5A/)).toBeVisible();
    // The line about them is not repeated while another class is looked at.
    await expect(settings).toHaveCount(0);
    await changePlan(
      request,
      4,
      row("07B", "5 - 6", "Statt-Vertretung", "HSR"),
      row("07B", "5 - 6", "Vertretung", "KER"),
    );
    expect(await check(request)).toMatchObject({ status: "checked", notified: 1 });
    await waitForPushes(service.received, "/other-7b", 2);
    expect(service.received.filter((push) => push.path === "/phone")).toHaveLength(2);

    // Changing the own class in the settings does.
    const synced = page.waitForResponse(
      (response) => response.url().endsWith("/api/push/subscribe") && response.status() === 200,
    );
    await page.getByRole("button", { name: "Einstellungen" }).click();
    const sheet = page.getByRole("dialog", { name: "Einstellungen" });
    await sheet.getByLabel("Meine Klasse").selectOption("7B");
    await sheet.getByRole("button", { name: "Fertig" }).click();
    await synced;
    await expect(settings).toContainText("Benachrichtigungen an für 7B");
    await expect(page.getByText("Nur angesehen", { exact: true })).toHaveCount(0);
    await changePlan(
      request,
      4,
      row("07B", "5 - 6", "Vertretung", "KER"),
      row("07B", "5 - 6", "Vertretung", "BEC"),
    );
    expect(await check(request)).toMatchObject({ status: "checked", notified: 2 });
    const [, , moved] = await waitForPushes(service.received, "/phone", 3);
    expect(read(phone, moved).title).toBe("7B · Morgen 5.–6. Std.");

    // On the main page only a short line; it opens the settings at the
    // notifications, with the test and switching off.
    await expect(settings.getByRole("button", { name: "Testnachricht" })).toHaveCount(0);
    await settings.getByRole("button", { name: /Benachrichtigungen an für 7B/ }).click();
    const controls = page.getByRole("dialog", { name: "Einstellungen" }).getByRole("group", { name: "Benachrichtigungen ein und aus" });
    await expect(controls).toContainText("An für 7B.");
    await expect(controls).toBeInViewport();
    // Not hidden under the sheet's sticky title bar.
    await expect
      .poll(() =>
        controls.evaluate((element) => {
          const box = element.getBoundingClientRect();
          return element.contains(document.elementFromPoint(box.left + 8, box.top + 8));
        }),
      )
      .toBe(true);

    // Test button.
    await controls.getByRole("button", { name: "Testnachricht" }).click();
    await expect(controls.getByText(/^Testnachricht eingeplant/)).toBeVisible();
    const [, , , testPush] = await waitForPushes(service.received, "/phone", 4);
    expect(read(phone, testPush).title).toBe("Testnachricht");
    // The hint fades out by itself after a few seconds and gives its space back.
    const hint = controls.getByRole("status");
    await expect
      .poll(() => hint.evaluate((element) => element.getBoundingClientRect().height), { timeout: 10_000 })
      .toBe(0);
    expect(await hint.evaluate((element) => getComputedStyle(element.parentElement!).opacity)).toBe("0");

    // Switched off: no more notifications.
    await controls.getByRole("button", { name: "Ausschalten" }).click();
    await expect(controls.getByRole("button", { name: "Einschalten" })).toBeVisible();
    await page.getByRole("dialog", { name: "Einstellungen" }).getByRole("button", { name: "Fertig" }).click();
    await expect(settings.getByRole("button", { name: "Einschalten" })).toBeVisible();
    await changePlan(
      request,
      4,
      row("07B", "5 - 6", "Vertretung", "BEC"),
      row("07B", "5 - 6", "Entfall", "---"),
    );
    expect(await check(request)).toMatchObject({ status: "checked", notified: 1 });
    await page.waitForTimeout(500);
    expect(service.received.filter((push) => push.path === "/phone")).toHaveLength(4);
  } finally {
    await service.close();
  }
});

test("notifies only about the chosen kinds, and sends the evening summary", async ({ page, context, request }) => {
  const service = await startFakePushService();
  try {
    const phone = createDevice(`${service.url}/choices`);
    await useDevice(context, phone);
    // Take over whatever earlier tests left in the plan state.
    await check(request);

    await page.goto("/");
    await chooseClass(page, "5A");
    const settings = page.getByRole("group", { name: "Benachrichtigungen" });
    await settings.getByRole("button", { name: "Einschalten" }).click();
    await waitForPushes(service.received, "/choices", 1);

    // Just switched on: the daily overviews are offered, and lead straight
    // to them in the settings.
    const offer = settings.getByText("Auch eine tägliche Übersicht, morgens oder abends?");
    await expect(offer).toBeVisible();
    await settings.getByRole("button", { name: "Einstellen" }).click();
    const dialog = page.getByRole("dialog", { name: "Einstellungen" });
    const evening = dialog.getByText("Abends Überblick für morgen", { exact: true });
    await expect(evening).toBeInViewport();
    // Not hidden under the sheet's sticky title bar.
    await expect
      .poll(() =>
        evening.evaluate((element) => {
          const box = element.getBoundingClientRect();
          return element.contains(document.elementFromPoint(box.left + 4, box.top + box.height / 2));
        }),
      )
      .toBe(true);

    // No substitutions, but the evening summary.
    let synced = page.waitForRequest(
      (req) => req.url().endsWith("/api/push/subscribe") && !(req.postDataJSON().notifyGroups as string[]).includes("substitution"),
    );
    await dialog.getByText("Vertretungen & Betreuung", { exact: true }).click();
    await synced;
    synced = page.waitForRequest(
      (req) => req.url().endsWith("/api/push/subscribe") && req.postDataJSON().eveningSummary === true,
    );
    await dialog.getByText("Abends Überblick für morgen", { exact: true }).click();
    const body = (await synced).postDataJSON();
    expect(body.notifyGroups).toEqual(["cancelled", "room", "exam"]);
    expect(body.eveningSummaryTime).toBe("19:00");
    // The time appears once the overview is on: 18 h instead of 19 h.
    synced = page.waitForRequest(
      (req) => req.url().endsWith("/api/push/subscribe") && req.postDataJSON().eveningSummaryTime === "18:00",
    );
    await dialog.getByRole("group", { name: "Uhrzeit des Überblicks am Abend" }).getByText("18 Uhr").click();
    await synced;
    await expect(dialog.getByText(/^Um 18 Uhr vor jedem Schultag/)).toBeVisible();
    // Chosen: no longer offered.
    await expect(offer).toHaveCount(0);
    await page.waitForTimeout(300);

    // A new substitution: not wanted.
    await changePlan(request, 4, row("05AB", "3 - 4", "Statt-Vertretung", "SKA"), row("05AB", "3 - 4", "Vertretung", "KER"));
    expect(await check(request)).toMatchObject({ status: "checked", notified: 0 });
    // Now cancelled: wanted.
    await changePlan(request, 4, row("05AB", "3 - 4", "Vertretung", "KER"), row("05AB", "3 - 4", "Entfall", "---"));
    expect(await check(request)).toMatchObject({ status: "checked", notified: 1 });
    const [, cancelled] = await waitForPushes(service.received, "/choices", 2);
    expect(read(phone, cancelled).body).toBe("❌ Entfall statt Vertretung · SVA");

    // Not before the time chosen; at 18:05 the summary of Friday, once.
    expect(await check(request, "2026-10-08T17:55:00+02:00")).toMatchObject({ summaries: 0 });
    expect(await check(request, "2026-10-08T18:05:00+02:00")).toMatchObject({ summaries: 1 });
    const [, , summary] = await waitForPushes(service.received, "/choices", 3);
    const fiveA = read(phone, summary);
    expect(fiveA.title).toMatch(/^5A · Morgen: \d+ Änderung/);
    expect(fiveA.url).toMatch(/^\/\?day=2026-10-09&eintrag=[a-f0-9]{16}&stunde=[a-f0-9]{16}$/);
    expect(fiveA.body).toContain("❌ 3.–4. Std.: Entfall · SVA");
    expect(await check(request, "2026-10-08T19:35:00+02:00")).toMatchObject({ summaries: 0 });
  } finally {
    await service.close();
  }
});

test("shows a pushed message as a notification", async ({ page, context }) => {
  await context.grantPermissions(["notifications"]);
  const cdp = await context.newCDPSession(page);
  const registrationId = new Promise<string>((resolve) => {
    cdp.on("ServiceWorker.workerRegistrationUpdated", ({ registrations }) => {
      const active = registrations.find((registration) => !registration.isDeleted);
      if (active) {
        resolve(active.registrationId);
      }
    });
  });
  await page.goto("/");
  // Fully activated, not just installing: otherwise the push can get lost.
  await expect
    .poll(() => page.evaluate(async () => (await navigator.serviceWorker.ready).active?.state))
    .toBe("activated");
  await cdp.send("ServiceWorker.enable");

  const origin = new URL(page.url()).origin;
  const id = await registrationId;
  const deliver = () =>
    cdp.send("ServiceWorker.deliverPushMessage", {
      origin,
      registrationId: id,
      data: JSON.stringify({
        title: "5A · Morgen 3.–4. Std.",
        body: "Entfall · SVA · Raum 004",
        url: "/?day=2026-10-09",
        // With a tag, a repeated push replaces the notification instead of
        // adding a second one.
        tag: "e2e",
        badgeCount: 1,
      }),
    });
  const shown = () =>
    page.evaluate(async () =>
      (await (await navigator.serviceWorker.ready).getNotifications()).map((notification) => ({
        title: notification.title,
        body: notification.body,
        url: (notification.data as { url: string }).url,
        tag: notification.tag,
      })),
    );

  await expect
    .poll(
      async () => {
        const notifications = await shown();
        // DevTools sometimes drops a push sent right after the worker started
        // (seen since Playwright 1.63). Send it again.
        if (notifications.length === 0) {
          await deliver();
        }
        return notifications;
      },
      { timeout: 15_000, intervals: [1_000, 2_000] },
    )
    .toEqual([
      { title: "5A · Morgen 3.–4. Std.", body: "Entfall · SVA · Raum 004", url: "/?day=2026-10-09", tag: "e2e" },
    ]);
});

test("opens the day a notification is about", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-10-08T08:00:00+02:00"));
  await page.goto("/?day=2026-10-09");
  await expect(page.getByRole("tab", { selected: true })).toContainText("Morgen");
});

test("targets the exact push card on launch and in an open app", async ({ page, request }) => {
  const plan = (await (await request.get("/api/substitution")).json()) as SubstitutionPayload;
  const entry = plan.entries.find((row) => row.date === "2026-10-09" && entryAppliesToClass(row.className, "5A"))!;
  const target = planEntryTarget(entry);
  const url = `/?day=${entry.date}&eintrag=${target}`;
  await page.clock.setFixedTime(new Date("2026-10-08T08:00:00+02:00"));
  await page.addInitScript(() => localStorage.setItem("kag:selected-class", "5A"));
  await page.goto(url);
  await expect(page.locator(`article[data-plan-entry="${target}"]`)).toBeFocused();
  await expect(page).not.toHaveURL(/eintrag=/);
  await page.getByRole("tab", { name: /Heute/ }).click();
  const open = (url: string) => page.evaluate((url) => {
    navigator.serviceWorker.dispatchEvent(new MessageEvent("message", { data: { type: "open-url", url } }));
  }, url);
  const missing = page.waitForResponse((r) => r.url().includes("/api/substitution?force=1"));
  await open(`/?day=${entry.date}&eintrag=0000000000000000`);
  await missing;
  const missingNotice = page.getByRole("dialog", { name: "Eintrag nicht mehr im Plan" });
  await expect(missingNotice).toBeVisible();
  await expect(missingNotice.getByRole("button", { name: "Zur Änderung" })).toHaveCount(0);
  await missingNotice.getByRole("button", { name: "Alles klar" }).click();
  await expect(missingNotice).toBeHidden();
  await expect(page.getByRole("tab", { selected: true })).toContainText("Morgen");
  await expect(page.locator(`article[data-plan-entry="${target}"]`)).not.toBeFocused();
  await open(url);
  await expect(page.locator(`article[data-plan-entry="${target}"]`)).toBeFocused();
});

test("asks before jumping to the new version of an old push entry", async ({ page, request }) => {
  const plan = (await (await request.get("/api/substitution")).json()) as SubstitutionPayload;
  const current = plan.entries.find((row) => row.date === "2026-10-09" && entryAppliesToClass(row.className, "5A"))!;
  const old = { ...current, room: "alter Raum" };
  await page.clock.setFixedTime(new Date("2026-10-08T08:00:00+02:00"));
  await page.addInitScript(() => localStorage.setItem("kag:selected-class", "5A"));
  await page.goto(notificationEntryUrl(old));
  const dialog = page.getByRole("dialog", { name: "Vertretung geändert" });
  await expect(dialog).toBeVisible();
  const card = page.locator(`article[data-plan-entry="${planEntryTarget(current)}"]`);
  await expect(card).not.toBeFocused();
  await dialog.getByRole("button", { name: "Zur Änderung" }).click();
  await expect(dialog).toBeHidden();
  await expect(card).toBeFocused();
  await expect(page).not.toHaveURL(/[?&](eintrag|stunde)=/);
});

for (const situation of ["an outdated copy", "two possible replacements"] as const) {
  test(`does not offer a push jump with ${situation}`, async ({ page, request }) => {
    const plan = (await (await request.get("/api/substitution")).json()) as SubstitutionPayload;
    const current = plan.entries.find((row) => row.date === "2026-10-09" && entryAppliesToClass(row.className, "5A"))!;
    const old = { ...current, room: "alter Raum" };
    const uncertain = situation === "an outdated copy"
      ? { ...plan, stale: true }
      : { ...plan, entries: [...plan.entries, { ...current, room: "zweiter Raum" }] };
    await page.clock.setFixedTime(new Date("2026-10-08T08:00:00+02:00"));
    await page.addInitScript(() => localStorage.setItem("kag:selected-class", "5A"));
    await page.route((url) => url.pathname === "/api/substitution", (route) => route.fulfill({ json: uncertain }));
    await page.goto(notificationEntryUrl(old));
    const dialog = page.getByRole("dialog", { name: "Eintrag nicht sicher gefunden" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Zur Änderung" })).toHaveCount(0);
    await dialog.getByRole("button", { name: "Alles klar" }).click();
    await expect(dialog).toBeHidden();
  });
}

test("does not jump after the user takes over while a push target is loading", async ({ page, request }) => {
  const plan = (await (await request.get("/api/substitution")).json()) as SubstitutionPayload;
  const entry = plan.entries.find((row) => row.date === "2026-10-09" && entryAppliesToClass(row.className, "5A"))!;
  const url = `/?day=${entry.date}&eintrag=${planEntryTarget(entry)}`;
  await page.clock.setFixedTime(new Date("2026-10-08T08:00:00+02:00"));
  await page.addInitScript(() => localStorage.setItem("kag:selected-class", "5A"));
  let release!: () => void;
  const refresh = new Promise<void>((resolve) => { release = resolve; });
  await page.route((url) => url.pathname === "/api/substitution" && url.searchParams.has("force"), async (route) => {
    await refresh;
    await route.continue();
  });
  const pending = page.waitForRequest((request) => request.url().includes("/api/substitution?force=1"));
  await page.goto(url);
  await pending;
  const card = page.locator(`article[data-plan-entry="${planEntryTarget(entry)}"]`);
  await expect(card).toBeVisible();
  const tab = page.getByRole("tab", { selected: true });
  await tab.click();
  release();
  await expect(page.getByText("Aktuell", { exact: true })).toBeVisible();
  await expect(tab).toBeFocused();
  await expect(card).not.toBeFocused();
});

test("explains on an iPhone that the app must be on the home screen", async ({ browser }) => {
  const iphone = await browser.newContext({
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
    viewport: { width: 390, height: 844 },
  });
  const page = await iphone.newPage();
  await page.goto("/");
  await page.locator("#class-selector").selectOption("5A");
  // Short on the page; the steps with Safari's symbols on request.
  const main = page.locator("main");
  await expect(main.getByText("Gibt es in der App auf dem Home-Bildschirm.")).toBeVisible();
  await expect(main.getByText("Zum Home-Bildschirm")).toHaveCount(0);
  await main.getByRole("button", { name: "Wie?" }).click();
  const guide = main.locator("#install-guide");
  await expect(guide.getByText("Zum Home-Bildschirm")).toBeVisible();
  await expect(guide.getByText("Teilen", { exact: true })).toBeVisible();
  await main.getByRole("button", { name: "Schließen" }).click();
  await expect(main.getByText("Zum Home-Bildschirm")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Einschalten" })).toHaveCount(0);
  await iphone.close();
});

test("explains how to allow blocked notifications", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(Notification, "permission", { get: () => "denied" });
  });
  await page.goto("/");
  await page.locator("#class-selector").selectOption("5A");
  const group = page.getByRole("group", { name: "Benachrichtigungen" });
  // Short on the page; the way back on request, for the device at hand (here a computer browser).
  await expect(group).toContainText("Auf diesem Gerät blockiert.");
  await expect(group.getByText(/Schloss-Symbol neben der Adresse/)).toHaveCount(0);
  await group.getByRole("button", { name: "Wie erlauben?" }).click();
  await expect(group.getByText(/Erlaube sie in den Einstellungen des Geräts/)).toContainText("Schloss-Symbol neben der Adresse");
  await group.getByRole("button", { name: "Schließen" }).click();
  await expect(group.getByText(/Schloss-Symbol/)).toHaveCount(0);
});

test("notices when blocked notifications are allowed again in the phone's settings", async ({ page }) => {
  await page.addInitScript(() => {
    const state = window as unknown as { permission: string };
    state.permission = "denied";
    Object.defineProperty(Notification, "permission", { get: () => state.permission });
  });
  await page.goto("/");
  await page.locator("#class-selector").selectOption("5A");
  const group = page.getByRole("group", { name: "Benachrichtigungen" });
  await expect(group).toContainText("Auf diesem Gerät blockiert.");
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    (window as unknown as { permission: string }).permission = "default";
  });
  // Back from the phone's settings, without starting the app again.
  await expect(async () => {
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await expect(group.getByRole("button", { name: "Einschalten" })).toBeEnabled({ timeout: 500 });
  }).toPass();
});

test.describe("when notifications cannot be checked", () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      const original = window.fetch;
      window.fetch = (input, init) =>
        String(input).includes("/api/push/config") && !(window as unknown as { reachable?: boolean }).reachable
          ? Promise.reject(new TypeError("Failed to fetch"))
          : original(input, init);
    });
  });
  /** Each "online" repeats the check at once instead of after 15 seconds. */
  const giveUp = (page: Page, text: string) =>
    expect(async () => {
      await page.evaluate(() => window.dispatchEvent(new Event("online")));
      await expect(page.getByText(text)).toBeVisible({ timeout: 300 });
    }).toPass();

  test("the large view says so", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.addInitScript(() => localStorage.setItem("kag:selected-class", "5A"));
    await page.goto("/");
    await giveUp(page, "Benachrichtigungen konnten gerade nicht geprüft werden");
    await page.getByRole("group", { name: "Benachrichtigungen" }).getByRole("button", { name: "Hilfe" }).click();
    await expect(page.getByRole("dialog", { name: "Einstellungen" }).getByRole("button", { name: "Erneut prüfen" })).toBeVisible();
  });

  test("the introduction offers to try again instead of waiting forever", async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem("kag:selected-class", "5A");
      localStorage.removeItem("kag:onboarded");
    });
    await page.goto("/");
    const intro = page.getByRole("dialog").filter({ has: page.locator("#onboarding-title") });
    await intro.getByRole("button", { name: "Los geht’s" }).click();
    await intro.getByRole("button", { name: "Weiter", exact: true }).click();
    await intro.getByRole("button", { name: "Erst mal ohne Installieren weiter" }).click();
    await giveUp(page, "Das konnte gerade nicht geprüft werden.");
    await page.evaluate(() => {
      (window as unknown as { reachable: boolean }).reachable = true;
    });
    await intro.getByRole("button", { name: "Erneut prüfen" }).click();
    await expect(intro.getByText("Das konnte gerade nicht geprüft werden.")).toHaveCount(0);
    await expect(intro.getByText("Einen Moment …")).toHaveCount(0);
  });
});

test("Android Chrome can enable push, schedule a test and recover an expired registration", async ({ browser }) => {
  const android = await browser.newContext({
    baseURL: `http://localhost:${APP_PORT}`,
    userAgent: "Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Mobile Safari/537.36",
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  const fake = await startFakePushService();
  try {
    const device = createDevice(`${fake.url}/android`);
    await useDevice(android, device);
    await android.addInitScript(() => {
      localStorage.setItem("kag:onboarded", "1");
      localStorage.setItem("kag:room-plan-intro", "1");
      localStorage.setItem("kag:teacher-intro", "1");
      localStorage.setItem("kag:selected-class", "5A");
    });
    const page = await android.newPage();
    await page.goto("/");
    await page.getByRole("group", { name: "Benachrichtigungen", exact: true }).getByRole("button", { name: "Einschalten" }).click();
    await waitForPushes(fake.received, "/android", 1);
    await page.getByRole("button", { name: "Einstellungen", exact: true }).click();
    await page.getByRole("dialog", { name: "Einstellungen" }).getByRole("button", { name: /^Benachrichtigungen/ }).click();
    const controls = page.getByRole("group", { name: "Benachrichtigungen ein und aus" });
    await controls.getByRole("button", { name: "Testnachricht" }).click();
    await expect(controls.getByText(/^Testnachricht eingeplant/)).toBeVisible();
    const [, testPush] = await waitForPushes(fake.received, "/android", 2);
    expect(read(device, testPush).title).toBe("Testnachricht");
    const removed = await android.request.post("/api/push/unsubscribe", { data: { endpoint: device.subscription.endpoint } });
    expect(removed.ok()).toBe(true);
    await controls.getByRole("button", { name: "Testnachricht" }).click();
    await expect(controls.getByText(/Anmeldung ist abgelaufen/)).toBeVisible();
    await expect(controls.getByRole("button", { name: "Einschalten" })).toBeVisible();
  } finally {
    await android.close();
    await fake.close();
  }
});

test("switching to the teacher version and back moves the notifications", async ({ page, context }) => {
  const service = await startFakePushService();
  try {
    const phone = createDevice(`${service.url}/role`);
    await useDevice(context, phone);
    await page.goto("/");
    await chooseClass(page, "5A");
    const group = page.getByRole("group", { name: "Benachrichtigungen", exact: true });
    await group.getByRole("button", { name: "Einschalten" }).click();
    await expect(group).toContainText("Benachrichtigungen an für 5A");

    const dialog = page.getByRole("dialog", { name: /version wechseln\?$/ });
    const sent = () =>
      page.waitForRequest((request) => request.url().endsWith("/api/push/subscribe")).then((request) => request.postDataJSON());
    await page.goto("/lehrer");
    await expect(dialog).toContainText("Benachrichtigungen der Schülerversion kommen keine mehr");
    await dialog.getByLabel("Mein Kürzel").selectOption("KRM");
    const [asTeacher] = await Promise.all([sent(), dialog.getByRole("button", { name: /^Ja, Lehrerversion/ }).click()]);
    expect(asTeacher).toMatchObject({ teacher: "KRM" });
    expect(asTeacher).not.toHaveProperty("schoolClass");
    await expect(group).toContainText("Benachrichtigungen an für KRM");

    await page.getByRole("button", { name: "Einstellungen", exact: true }).click();
    await page.getByRole("button", { name: /Zur Schülerversion wechseln/ }).click();
    await expect(dialog).toContainText("Für KRM kommen keine Benachrichtigungen mehr");
    const [asStudent] = await Promise.all([sent(), dialog.getByRole("button", { name: "Ja, Schülerversion (5A)" }).click()]);
    expect(asStudent).toMatchObject({ schoolClass: "5A" });
    expect(asStudent).not.toHaveProperty("teacher");
    await expect(group).toContainText("Benachrichtigungen an für 5A");
  } finally {
    await service.close();
  }
});

test("a blocked abbreviation ends the notifications of the device", async ({ page, context }) => {
  const service = await startFakePushService();
  try {
    const phone = createDevice(`${service.url}/blocked`);
    await useDevice(context, phone);
    await page.goto("/");
    await chooseClass(page, "5A");
    const group = page.getByRole("group", { name: "Benachrichtigungen", exact: true });
    await group.getByRole("button", { name: "Einschalten" }).click();
    await expect(group).toContainText("Benachrichtigungen an für 5A");

    await page.evaluate(() => localStorage.setItem("kag:teacher", "ZZZ"));
    // Not the answer for the class, which can still be on its way.
    const answer = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/push/subscribe") && Boolean(response.request().postData()?.includes('"teacher":"ZZZ"')),
    );
    await page.reload();
    expect((await answer).status()).toBe(410);
    await expect(group).toHaveCount(0);
    await page.getByRole("button", { name: /Zur Schülerversion wechseln/ }).click();
    await page.getByRole("button", { name: "Ja, Schülerversion (5A)" }).click();
    // Off, and to be switched on again for the class.
    await expect(group.getByRole("button", { name: "Einschalten" })).toBeVisible();
  } finally {
    await service.close();
  }
});
