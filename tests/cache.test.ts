import { afterEach, expect, it, vi } from "vitest";
import { allFixturePages, mockSchoolServer } from "./helpers";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("keeps the last complete plan when an incomplete upload is followed by an outage", async () => {
  vi.stubEnv("SUBSTITUTION_BASE_URL", "http://localhost/subst_");
  vi.stubEnv("SUBSTITUTION_FALLBACK_URL", undefined);
  vi.stubEnv("ALERT_WEBHOOK_URL", undefined);
  vi.resetModules();
  const { getCachedSubstitutionData, fetchFreshSubstitutionData } = await import("@/lib/cache");
  const pages = allFixturePages();
  mockSchoolServer(pages);
  const complete = await getCachedSubstitutionData();
  expect(complete).toMatchObject({ success: true, stale: false, error: null, fetchedPages: 5 });

  delete pages[4];
  mockSchoolServer(pages);
  const partial = await fetchFreshSubstitutionData();
  expect(partial).toMatchObject({ success: true, stale: false, error: expect.any(String) });
  expect(partial.fetchedPages).toBeLessThan(complete.fetchedPages);

  mockSchoolServer({});
  const stale = await fetchFreshSubstitutionData();
  expect(stale).toMatchObject({ success: true, stale: true, fetchedPages: 5, entries: complete.entries });
  expect(await getCachedSubstitutionData()).toEqual(stale);
});
