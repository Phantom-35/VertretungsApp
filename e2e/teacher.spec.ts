import { expect, test, type Page } from "@playwright/test";
import { entryForTeacher } from "@/lib/teachers";
import type { SubstitutionPayload } from "@/lib/types";

// The saved plan's Thursday, before school.
const TODAY = new Date("2026-10-08T07:00:00+02:00");

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(TODAY);
});

const roleDialog = (page: Page) => page.getByRole("dialog", { name: /^Zur (Lehrer|Schüler)version wechseln\?$/ });

async function becomeTeacher(page: Page, code: string) {
  await page.goto("/lehrer");
  await roleDialog(page).getByLabel("Mein Kürzel").selectOption(code);
  await roleDialog(page).getByRole("button", { name: `Ja, Lehrerversion für ${code}` }).click();
  await expect(page.locator("h1")).toHaveText(code);
}

test("switches to the teacher version only after asking, and back to the class as before", async ({ page }) => {
  await page.goto("/");
  await page.locator("#class-selector").selectOption("5B");
  await page.getByRole("button", { name: "Einstellungen", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "Einstellungen" });
  await settings.getByRole("button", { name: /Ich bin Lehrkraft/ }).click();

  const dialog = roleDialog(page);
  await expect(dialog.getByRole("heading", { name: "Zur Lehrerversion wechseln?" })).toBeVisible();
  await expect(dialog).toContainText("Die 5B siehst du dann nicht mehr.");
  // Nothing without an abbreviation, and "no" changes nothing.
  await expect(dialog.getByRole("button", { name: "Erst Kürzel auswählen" })).toBeDisabled();
  await dialog.getByRole("button", { name: "Nein, Schülerversion behalten" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator("h1")).toHaveText("5B");

  await settings.getByRole("button", { name: /Ich bin Lehrkraft/ }).click();
  await dialog.getByLabel("Mein Kürzel").selectOption("KOC");
  await dialog.getByRole("button", { name: "Ja, Lehrerversion für KOC" }).click();
  await expect(settings).toBeHidden();
  await expect(page.locator("h1")).toHaveText("KOC");
  await expect(page.locator("#class-selector")).toHaveCount(0);

  // Both groups, with class and break supervision.
  await expect(page.getByRole("heading", { name: "Du vertrittst" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Dein Unterricht ändert sich" })).toBeVisible();
  await expect(page.locator("article")).toHaveCount(2);
  await expect(page.locator("article").first()).toContainText("Klasse 5B");
  const supervision = page.getByRole("group", { name: "Pausenaufsicht" });
  await expect(supervision).toContainText("Pause nach der 2. Std. · Bereich 03 C-1OG");
  await expect(supervision).toContainText("Ohne Gewähr");
  await page.getByRole("tab").nth(1).click();
  await expect(supervision).toContainText("Für diesen Tag gibt es noch keine Angaben.");

  // Kept when opened again.
  await page.reload();
  await expect(page.locator("h1")).toHaveText("KOC");

  await page.getByRole("region", { name: "Lehrerversion" }).getByRole("button", { name: "Ändern" }).click();
  await settings.getByRole("button", { name: /Zur Schülerversion wechseln/ }).click();
  await dialog.getByRole("button", { name: "Ja, Schülerversion (5B)" }).click();
  await expect(page.locator("h1")).toHaveText("5B");
  await expect(page.locator("#class-selector")).toHaveValue("5B");
  await expect(supervision).toHaveCount(0);
});

test("shows every teacher exactly their entries", async ({ page, request }) => {
  const plan = (await (await request.get("/api/substitution")).json()) as SubstitutionPayload;
  await becomeTeacher(page, "KRM");
  await page.getByRole("button", { name: "Einstellungen", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "Einstellungen" });
  for (const code of ["SVA", "SMI", "RUK", "KOE", "KÖH", "LIT", "HAN"]) {
    await settings.getByLabel("Mein Kürzel").selectOption(code);
    await expect(page.locator("h1")).toHaveText(code);
    const expected = plan.entries.filter((entry) => entry.date === "2026-10-08" && entryForTeacher(entry, code)).length;
    await expect(page.locator("article"), code).toHaveCount(expected);
  }
  // Missing in the list: typed in.
  await settings.getByLabel("Mein Kürzel").selectOption({ label: "Nicht dabei? Selbst eingeben …" });
  await settings.getByLabel("Kürzel eingeben").fill("x1");
  await settings.getByRole("button", { name: "Übernehmen" }).click();
  await expect(settings.getByText("Bitte ein Kürzel aus 2–4 Buchstaben")).toBeVisible();
  await settings.getByLabel("Kürzel eingeben").fill("ebt");
  await settings.getByRole("button", { name: "Übernehmen" }).click();
  await expect(page.locator("h1")).toHaveText("EBT");
  await settings.getByRole("button", { name: "Fertig" }).click();
  await expect(page.getByText("Am Donnerstag sind für dich (EBT) keine Änderungen eingetragen.")).toBeVisible();
});

test("says so when the break supervisions cannot be read, without touching the plan", async ({ page }) => {
  await page.route("**/api/supervision", (route) => route.fulfill({ status: 503, json: { success: false } }));
  await becomeTeacher(page, "KOC");
  await expect(page.getByRole("group", { name: "Pausenaufsicht" })).toContainText("Gerade nicht abrufbar.");
  await expect(page.locator("article")).toHaveCount(2);
  await expect(page.locator("header")).toContainText("Aktuell");
});

test("students are never asked for break supervisions, and /lehrer changes nothing by itself", async ({ page }) => {
  const asked: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/supervision")) asked.push(request.url());
  });
  await page.goto("/lehrer");
  await expect(roleDialog(page)).toBeVisible();
  await expect(page).toHaveURL("/");
  await page.keyboard.press("Escape");
  await expect(roleDialog(page)).toBeHidden();
  await page.locator("#class-selector").selectOption("5A");
  await page.reload();
  await expect(page.locator("h1")).toHaveText("5A");
  await expect(roleDialog(page)).toHaveCount(0);
  expect(asked).toEqual([]);
});

test("without a class yet, switching back asks for one", async ({ page }) => {
  await becomeTeacher(page, "KOC");
  await page.getByRole("button", { name: "Einstellungen", exact: true }).click();
  await page.getByRole("button", { name: /Zur Schülerversion wechseln/ }).click();
  await expect(roleDialog(page).getByRole("button", { name: "Erst Klasse auswählen" })).toBeDisabled();
  await roleDialog(page).getByLabel("Klasse", { exact: true }).selectOption("7A");
  await roleDialog(page).getByRole("button", { name: "Ja, Schülerversion (7A)" }).click();
  await expect(page.locator("h1")).toHaveText("7A");
});

for (const width of [390, 1280]) {
  test(`a blocked abbreviation shows nothing and leads on (${width} px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/");
    await page.evaluate(() => localStorage.setItem("kag:teacher", "ZZZ"));
    await page.reload();
    await expect(page.getByRole("heading", { name: "Dieses Kürzel ist nicht verfügbar." })).toBeVisible();
    await expect(page.locator("h1")).toHaveText("Kürzel wählen");
    await expect(page.locator("article")).toHaveCount(0);
    await expect(page.getByText("Keine Änderungen")).toHaveCount(0);
    await expect(page.getByRole("group", { name: "Pausenaufsicht" })).toHaveCount(0);
    if (width === 1280) {
      // No empty line in the bar, where the notifications would be.
      await expect(page.locator("header .border-t")).toHaveCount(0);
    }

    await page.getByRole("button", { name: "Anderes Kürzel wählen" }).click();
    const settings = page.getByRole("dialog", { name: "Einstellungen" });
    await expect(settings.getByRole("button", { name: /^Benachrichtigungen (Aus|Blockiert)/ })).toBeVisible();
    // Not in the list, and not to be typed in either.
    await expect(settings.getByLabel("Mein Kürzel")).toHaveValue("");
    await settings.getByLabel("Mein Kürzel").selectOption("other");
    await settings.getByLabel("Kürzel eingeben").fill("zzz");
    await settings.getByRole("button", { name: "Übernehmen" }).click();
    await expect(settings.getByText("Dieses Kürzel ist nicht verfügbar.")).toBeVisible();
    await settings.getByLabel("Mein Kürzel").selectOption("KOC");
    await settings.getByRole("button", { name: "Fertig" }).click();
    await expect(page.locator("h1")).toHaveText("KOC");
    await expect(page.locator("article")).toHaveCount(2);
  });
}

test("tells once that there is a teacher version now", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => localStorage.removeItem("kag:teacher-intro"));
  await page.reload();
  const intro = page.getByRole("dialog", { name: "Jetzt auch für Lehrkräfte" });
  await expect(intro).toContainText("Für dich bleibt alles, wie es ist.");
  await intro.getByRole("button", { name: "Alles klar" }).click();
  await expect(intro).toBeHidden();
  await page.reload();
  await expect(page.locator("h1")).not.toHaveText("");
  await expect(intro).toBeHidden();

  // One note per opening: after the one about the room plan it waits.
  await page.evaluate(() => {
    localStorage.removeItem("kag:teacher-intro");
    localStorage.removeItem("kag:room-plan-intro");
  });
  await page.reload();
  await page.getByRole("dialog", { name: "Raumplan", exact: true }).getByRole("button", { name: "Alles klar" }).click();
  await expect(intro).toBeHidden();
  await page.reload();
  await intro.getByRole("button", { name: "Ich bin Lehrkraft" }).click();
  await expect(roleDialog(page)).toBeVisible();
});

test("the large view has the teacher version too", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await becomeTeacher(page, "KOC");
  await expect(page.getByRole("heading", { name: "Du vertrittst" })).toBeVisible();
  await expect(page.getByRole("group", { name: "Pausenaufsicht" })).toHaveCount(2);
  await expect(page.locator("#desktop-class-selector")).toHaveCount(0);
});

test.describe("first start", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("a teacher gets there from the introduction", async ({ page }) => {
    await page.goto("/");
    const intro = page.locator("dialog.onboarding");
    await intro.getByRole("button", { name: "Los geht’s" }).click();
    await intro.getByRole("button", { name: /Ich bin Lehrkraft/ }).click();
    await roleDialog(page).getByLabel("Mein Kürzel").selectOption("KOC");
    await roleDialog(page).getByRole("button", { name: "Ja, Lehrerversion für KOC" }).click();
    await expect(intro.getByRole("heading", { name: "Lehrerversion für KOC" })).toBeVisible();
    await intro.getByRole("button", { name: "Weiter" }).click();
    await intro.getByRole("button", { name: "Erst mal ohne Installieren weiter" }).click();
    await expect(intro).toContainText("dein Kürzel KOC");
    await intro.getByRole("button", { name: "Später" }).click();
    await intro.getByRole("button", { name: "Fertig" }).click();
    await expect(page.locator("h1")).toHaveText("KOC");
  });

  test("/lehrer asks on top of the introduction", async ({ page }) => {
    await page.goto("/lehrer");
    await roleDialog(page).getByLabel("Mein Kürzel").selectOption("SVA");
    await roleDialog(page).getByRole("button", { name: "Ja, Lehrerversion für SVA" }).click();
    await expect(page.getByRole("heading", { name: "Willkommen!" })).toBeVisible();
    await expect(page.locator("h1")).toHaveText("SVA");
  });
});
