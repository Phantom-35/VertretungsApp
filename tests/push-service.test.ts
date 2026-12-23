import { createECDH, randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { generateVAPIDKeys } from "web-push";
import { LAST_SUCCESSFUL_CHECK_META, runPushCheck } from "@/lib/push/check";
import type { PushPayload } from "@/lib/push/message";
import { createSender, isAllowedEndpoint, subscriberId, type SendResult } from "@/lib/push/sender";
import { prepareTest, sendTest, subscribe, type PushService } from "@/lib/push/service";
import { MemoryStore, type PushSubscriptionData, type Subscriber } from "@/lib/push/store";
import { parseSubscribeRequest, parseSubscription } from "@/lib/push/validate";
import { NOTIFY_GROUPS } from "@/lib/notify";
import type { SubstitutionEntry, SubstitutionPayload } from "@/lib/types";
import { startFakePushService } from "./fake-push-service";

// http_ece has no types; it is web-push's own encryption library.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const ece = require("http_ece") as {
  decrypt(buffer: Buffer, params: Record<string, unknown>): Buffer;
};

const P256DH = "B".repeat(87);
const AUTH = "A".repeat(22);
const subscription = (name: string): PushSubscriptionData => ({
  endpoint: `https://web.push.apple.com/${name}`,
  keys: { p256dh: P256DH, auth: AUTH },
});

const entry = (overrides: Partial<SubstitutionEntry>): SubstitutionEntry => ({
  id: "x",
  className: "05A",
  lesson: "3",
  type: "Entfall",
  substitute: "",
  teacher: "ABC",
  room: "101",
  subject: "",
  text: "",
  date: "2026-10-09",
  page: 1,
  ...overrides,
});

const plan = (entries: SubstitutionEntry[], overrides: Partial<SubstitutionPayload> = {}) =>
  ({ success: true, stale: false, error: null, entries, ...overrides }) as SubstitutionPayload;

// Thursday 08.10.2026, 10:00 in Germany.
const NOW = Date.parse("2026-10-08T10:00:00+02:00");

function fakeSender(results: Record<string, SendResult> = {}) {
  const sent: { endpoint: string; payload: PushPayload }[] = [];
  const send = vi.fn(async (sub: PushSubscriptionData, payload: PushPayload) => {
    sent.push({ endpoint: sub.endpoint, payload });
    return results[sub.endpoint] ?? "sent";
  });
  return { sent, send };
}

async function addSubscriber(store: MemoryStore, name: string, schoolClass: string, teachers: string[] = []) {
  const sub = subscription(name);
  await store.saveSubscriber({
    id: subscriberId(sub.endpoint),
    subscription: sub,
    schoolClass,
    teachers,
    createdAt: "",
    updatedAt: "",
  });
  return sub;
}

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("runPushCheck", () => {
  it("takes over a switch to the school's second website silently", async () => {
    const store = new MemoryStore();
    await addSubscriber(store, "five", "5A");
    const { sent, send } = fakeSender();
    const primary = { sourceUrl: "https://monitor2020.meckenheim-kag.com/schueler/subst_001.htm" };
    const fallback = { sourceUrl: "https://vertretung.meckenheim-kag.com/subst_001.htm" };
    const check = (entries: SubstitutionEntry[], source: Partial<SubstitutionPayload>, minutes: number) =>
      runPushCheck({ store, send, loadPlan: async () => plan(entries, source), now: NOW + minutes * 60_000 });

    await check([entry({})], primary, 0);
    // The same lesson, written without the teacher but with the subject: no "changes".
    const onFallback = entry({ teacher: "", subject: "M" });
    expect(await check([onFallback], fallback, 10)).toMatchObject({ status: "initialized" });
    expect(sent).toHaveLength(0);
    expect((await store.getPlanState())?.source).toBe("fallback");
    // A real change while on the second website is reported as usual.
    expect(await check([onFallback, entry({ lesson: "5", teacher: "", subject: "D" })], fallback, 20)).toMatchObject({
      status: "checked",
      added: 1,
      notified: 1,
    });
    // monitor2020 back: taken over silently again.
    expect(await check([entry({}), entry({ lesson: "5" })], primary, 30)).toMatchObject({ status: "initialized" });
    expect(sent).toHaveLength(1);
    expect((await store.getPlanState())?.source).toBeUndefined();
  });

  it("does nothing at night and leaves the changes for the morning", async () => {
    const store = new MemoryStore();
    const loadPlan = vi.fn();
    const { send } = fakeSender();
    const result = await runPushCheck({ store, send, loadPlan, now: Date.parse("2026-10-08T23:00:00+02:00") });
    expect(result).toEqual({ status: "quiet" });
    expect(loadPlan).not.toHaveBeenCalled();
  });

  it("notifies exactly the subscribers a change concerns, once", async () => {
    const store = new MemoryStore();
    const fiveA = await addSubscriber(store, "five-a", "5A");
    await addSubscriber(store, "seven-b", "7B");
    const q1Own = await addSubscriber(store, "q1-ruk", "Q1", ["RUK"]);
    await addSubscriber(store, "q1-ker", "Q1", ["KER"]);
    const { sent, send } = fakeSender();

    const morning = [entry({ lesson: "1" })];
    expect(await runPushCheck({ store, send, loadPlan: async () => plan(morning), now: NOW })).toMatchObject({
      status: "initialized",
    });
    expect(sent).toHaveLength(0);

    // At noon the school uploads again with two more changes.
    const noon = [
      ...morning,
      entry({ lesson: "5", type: "Vertretung", substitute: "DEF" }),
      entry({ className: "Q1", lesson: "2", type: "EVA", teacher: "RUK", room: "" }),
    ];
    const result = await runPushCheck({ store, send, loadPlan: async () => plan(noon), now: NOW + 3 * 3600_000 });
    expect(result).toMatchObject({ status: "checked", added: 2, removed: 0, notified: 2, failed: 0, devices: 4 });
    expect(sent.map((item) => item.endpoint).sort()).toEqual([fiveA.endpoint, q1Own.endpoint].sort());
    expect(sent.find((item) => item.endpoint === fiveA.endpoint)!.payload).toMatchObject({
      title: "5A · Morgen 5. Std.",
      body: "🔄 Vertretung · ABC → DEF",
    });

    // The same plan again: nothing new.
    sent.length = 0;
    await runPushCheck({ store, send, loadPlan: async () => plan(noon), now: NOW + 4 * 3600_000 });
    expect(sent).toHaveLength(0);
  });

  it("writes the plan state only when it changed, and still reports a new change at once", async () => {
    const store = new MemoryStore();
    const writes = vi.spyOn(store, "savePlanState");
    const fiveA = await addSubscriber(store, "five-a", "5A");
    const { sent, send } = fakeSender();
    const before = [entry({ lesson: "1" })];

    await runPushCheck({ store, send, loadPlan: async () => plan(before), now: NOW });
    expect(writes).toHaveBeenCalledTimes(1);
    // Unchanged for a while: nothing written, nothing sent.
    for (let check = 1; check <= 3; check += 1) {
      await runPushCheck({ store, send, loadPlan: async () => plan(before), now: NOW + check * 10 * 60_000 });
    }
    expect(writes).toHaveBeenCalledTimes(1);
    expect(sent).toHaveLength(0);

    // A new substitution: reported in the very next check, and recorded.
    const after = [...before, entry({ lesson: "4", type: "Vertretung", substitute: "DEF" })];
    expect(await runPushCheck({ store, send, loadPlan: async () => plan(after), now: NOW + 40 * 60_000 })).toMatchObject({
      status: "checked",
      added: 1,
      notified: 1,
    });
    expect(sent.map((item) => item.endpoint)).toEqual([fiveA.endpoint]);
    expect(writes).toHaveBeenCalledTimes(2);
    // Not twice.
    await runPushCheck({ store, send, loadPlan: async () => plan(after), now: NOW + 50 * 60_000 });
    expect(sent).toHaveLength(1);
    // Uploaded again in another order: nothing to write or send.
    await runPushCheck({ store, send, loadPlan: async () => plan([...after].reverse()), now: NOW + 60 * 60_000 });
    expect(writes).toHaveBeenCalledTimes(2);
    expect(sent).toHaveLength(1);
  });

  it("reports a withdrawn change after it is missing twice", async () => {
    const store = new MemoryStore();
    await addSubscriber(store, "five-a", "5A");
    const { sent, send } = fakeSender();
    const cancelled = entry({ lesson: "4" });
    await runPushCheck({ store, send, loadPlan: async () => plan([cancelled]), now: NOW });
    await runPushCheck({ store, send, loadPlan: async () => plan([]), now: NOW + 600_000 });
    expect(sent).toHaveLength(0);
    await runPushCheck({ store, send, loadPlan: async () => plan([]), now: NOW + 1_200_000 });
    expect(sent).toHaveLength(1);
    expect(sent[0].payload.body).toBe("✅ Findet doch statt (war: Entfall)");
  });

  it("does not compare an incomplete plan", async () => {
    const store = new MemoryStore();
    await addSubscriber(store, "five-a", "5A");
    const { sent, send } = fakeSender();
    await runPushCheck({ store, send, loadPlan: async () => plan([entry({})]), now: NOW });
    const before = await store.getPlanState();

    for (const broken of [
      plan([], { stale: true, error: "Schulseite nicht erreichbar" }),
      plan([], { error: "Ein Teil der Seiten konnte nicht geladen werden." }),
      plan([], { success: false, error: "down" }),
    ]) {
      expect(await runPushCheck({ store, send, loadPlan: async () => broken, now: NOW })).toMatchObject({
        status: "incomplete",
      });
    }
    expect(await store.getPlanState()).toEqual(before);
    expect(sent).toHaveLength(0);
  });

  it("keeps changes pending when the recipient list cannot be read", async () => {
    const store = new MemoryStore();
    await addSubscriber(store, "five", "5A");
    const { send } = fakeSender();
    await runPushCheck({ store, send, loadPlan: async () => plan([]), now: NOW });
    const loadPlan = async () => plan([entry({})]);
    const now = NOW + 10 * 60_000;
    vi.spyOn(store, "listSubscribers").mockRejectedValueOnce(new Error("Redis unavailable"));

    await expect(runPushCheck({ store, send, loadPlan, now })).rejects.toThrow("Redis unavailable");
    expect(await store.getMeta(LAST_SUCCESSFUL_CHECK_META)).toBe(new Date(NOW).toISOString());
    expect(await runPushCheck({ store, send, loadPlan, now: now + 600_000 })).toMatchObject({
      status: "checked", added: 1, notified: 1,
    });
    expect(await store.getMeta(LAST_SUCCESSFUL_CHECK_META)).toBe(new Date(now + 600_000).toISOString());
  });

  it("forgets devices whose subscription has expired", async () => {
    const store = new MemoryStore();
    const gone = await addSubscriber(store, "gone", "5A");
    await addSubscriber(store, "ok", "5A");
    const { send } = fakeSender({ [gone.endpoint]: "gone" });
    await runPushCheck({ store, send, loadPlan: async () => plan([]), now: NOW });
    const result = await runPushCheck({ store, send, loadPlan: async () => plan([entry({})]), now: NOW });
    expect(result).toMatchObject({ notified: 1, expired: 1 });
    expect(await store.countSubscribers()).toBe(1);
  });

  it("keeps notifying the others when forgetting an expired device fails", async () => {
    const store = new MemoryStore();
    const gone = await addSubscriber(store, "gone", "5A");
    for (let index = 0; index < 30; index += 1) {
      await addSubscriber(store, `ok-${index}`, "5A");
    }
    const { sent, send } = fakeSender({ [gone.endpoint]: "gone" });
    await runPushCheck({ store, send, loadPlan: async () => plan([]), now: NOW });
    store.deleteSubscriber = async () => {
      throw new Error("Redis nicht erreichbar");
    };
    const result = await runPushCheck({ store, send, loadPlan: async () => plan([entry({})]), now: NOW });
    expect(result).toMatchObject({ status: "checked", notified: 30, expired: 1 });
    expect(sent).toHaveLength(31);
  });

  it("records every call and warns when nothing could be delivered", async () => {
    const webhook: string[] = [];
    vi.stubEnv("ALERT_WEBHOOK_URL", "https://ntfy.sh/kag-test");
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      webhook.push(String(init.body));
      return new Response(null, { status: 200 });
    });
    try {
      const store = new MemoryStore();
      const broken = await addSubscriber(store, "broken", "5A");
      const { send } = fakeSender({ [broken.endpoint]: "failed" });
      await runPushCheck({ store, send, loadPlan: async () => plan([]), now: NOW });
      expect(await store.getMeta("last-check")).toBe(new Date(NOW).toISOString());

      const result = await runPushCheck({ store, send, loadPlan: async () => plan([entry({})]), now: NOW + 600_000 });
      expect(result).toMatchObject({ notified: 0, failed: 1 });
      expect(webhook).toHaveLength(1);
      expect(webhook[0]).toMatch(/an kein Gerät zugestellt/);
      expect(await store.getMeta("last-check")).toBe(new Date(NOW + 600_000).toISOString());
    } finally {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
  });

  it("skips a run while another one is busy", async () => {
    const store = new MemoryStore();
    await store.acquireLock("check", 60);
    const { send } = fakeSender();
    expect(await runPushCheck({ store, send, loadPlan: async () => plan([]), now: NOW })).toEqual({
      status: "busy",
    });
  });

  it("releases the lock when loading the plan fails", async () => {
    const store = new MemoryStore();
    const { send } = fakeSender();
    await expect(
      runPushCheck({ store, send, loadPlan: async () => Promise.reject(new Error("boom")), now: NOW }),
    ).rejects.toThrow("boom");
    expect(await store.acquireLock("check", 60)).toBe(true);
  });
});

describe("evening summary in the check", () => {
  const EVENING = Date.parse("2026-10-08T19:05:00+02:00"); // Thursday
  const withDays = (entries: SubstitutionEntry[], days: string[]) =>
    ({ ...plan(entries), days: days.map((date) => ({ date, dayLabel: null, weekLabel: null })) }) as SubstitutionPayload;

  it("sends one summary per evening to those who want it", async () => {
    const store = new MemoryStore();
    const wants = await addSubscriber(store, "wants", "5A");
    await store.saveSubscriber({ ...(await store.getSubscriber(subscriberId(wants.endpoint)))!, eveningSummary: true });
    await addSubscriber(store, "not", "5A");
    const { sent, send } = fakeSender();
    const loadPlan = async () => withDays([entry({ lesson: "1" })], ["2026-10-08", "2026-10-09"]);

    // Too early: no summary.
    await runPushCheck({ store, send, loadPlan, now: Date.parse("2026-10-08T18:50:00+02:00") });
    expect(sent).toHaveLength(0);

    expect(await runPushCheck({ store, send, loadPlan, now: EVENING })).toMatchObject({ summaries: 1, notified: 0 });
    expect(sent.map((item) => item.endpoint)).toEqual([wants.endpoint]);
    expect(sent[0].payload.title).toBe("5A · Morgen: 1 Änderung");

    // Later the same evening: not again.
    await runPushCheck({ store, send, loadPlan, now: EVENING + 30 * 60_000 });
    expect(sent).toHaveLength(1);
  });

  it("waits while entries of tomorrow are missing, as during an upload", async () => {
    const store = new MemoryStore();
    const sub = await addSubscriber(store, "wants", "5A");
    await store.saveSubscriber({ ...(await store.getSubscriber(subscriberId(sub.endpoint)))!, eveningSummary: true });
    const { sent, send } = fakeSender();
    const days = ["2026-10-08", "2026-10-09"];
    const first = entry({ lesson: "3" });
    const second = entry({ lesson: "5", type: "Vertretung", substitute: "DEF" });
    await runPushCheck({ store, send, loadPlan: async () => withDays([first, second], days), now: Date.parse("2026-10-08T18:50:00+02:00") });
    // 19:00: half uploaded, the 5th lesson is missing for the moment.
    await runPushCheck({ store, send, loadPlan: async () => withDays([first], days), now: Date.parse("2026-10-08T19:00:00+02:00") });
    expect(sent).toHaveLength(0);
    // 19:10: complete again; the summary names both.
    await runPushCheck({ store, send, loadPlan: async () => withDays([first, second], days), now: Date.parse("2026-10-08T19:10:00+02:00") });
    expect(sent.map((item) => item.payload.title)).toEqual(["5A · Morgen: 2 Änderungen"]);
  });

  it("waits while nearly the whole day has vanished, instead of saying there are no changes", async () => {
    const store = new MemoryStore();
    const sub = await addSubscriber(store, "wants", "5A");
    await store.saveSubscriber({ ...(await store.getSubscriber(subscriberId(sub.endpoint)))!, eveningSummary: true });
    const { sent, send } = fakeSender();
    const days = ["2026-10-08", "2026-10-09"];
    const all = ["1", "2", "3", "4"].map((lesson) => entry({ lesson }));
    const at = (time: string, entries: SubstitutionEntry[]) =>
      runPushCheck({ store, send, loadPlan: async () => withDays(entries, days), now: Date.parse(`2026-10-08T${time}:00+02:00`) });
    await at("18:50", all);
    // The page of tomorrow was uploaded empty: not believed for a while.
    await at("19:00", []);
    await at("19:10", []);
    expect(sent).toHaveLength(0);
    await at("19:20", all);
    expect(sent.map((item) => item.payload.title)).toEqual(["5A · Morgen: 4 Änderungen"]);
  });

  it("still sends the summary when a change could not be delivered", async () => {
    const store = new MemoryStore();
    const sub = await addSubscriber(store, "wants", "5A");
    await store.saveSubscriber({ ...(await store.getSubscriber(subscriberId(sub.endpoint)))!, eveningSummary: true });
    const sent: PushPayload[] = [];
    const send = vi.fn(async (_sub: PushSubscriptionData, payload: PushPayload) => {
      sent.push(payload);
      // The change (for Monday) fails, the summary for tomorrow arrives.
      return payload.tag?.startsWith("kag-summary") ? ("sent" as const) : ("failed" as const);
    });
    const days = ["2026-10-08", "2026-10-09", "2026-10-12"];
    await runPushCheck({ store, send, loadPlan: async () => withDays([entry({})], days), now: Date.parse("2026-10-08T18:50:00+02:00") });
    const result = await runPushCheck({
      store,
      send,
      loadPlan: async () => withDays([entry({}), entry({ date: "2026-10-12" })], days),
      now: EVENING,
    });
    expect(result).toMatchObject({ failed: 1, summaries: 1 });
    expect(sent.map((payload) => payload.title)).toContain("5A · Morgen: 1 Änderung");
  });

  it("waits while tomorrow's plan is not published", async () => {
    const store = new MemoryStore();
    const sub = await addSubscriber(store, "wants", "5A");
    await store.saveSubscriber({ ...(await store.getSubscriber(subscriberId(sub.endpoint)))!, eveningSummary: true });
    const { sent, send } = fakeSender();
    await runPushCheck({ store, send, loadPlan: async () => withDays([], ["2026-10-08"]), now: EVENING });
    expect(sent).toHaveLength(0);
    // Uploaded at 19:40: the summary still comes.
    await runPushCheck({ store, send, loadPlan: async () => withDays([], ["2026-10-08", "2026-10-09"]), now: EVENING + 35 * 60_000 });
    expect(sent.map((item) => item.payload.body)).toEqual(["Keine Änderungen eingetragen."]);
  });

  it("does not send summaries at night", async () => {
    const store = new MemoryStore();
    const { sent, send } = fakeSender();
    const result = await runPushCheck({
      store,
      send,
      loadPlan: async () => withDays([], ["2026-10-08", "2026-10-09"]),
      now: Date.parse("2026-10-08T21:30:00+02:00"),
    });
    expect(result).toEqual({ status: "quiet" });
    expect(sent).toHaveLength(0);
  });
});

describe("summary times to choose", () => {
  const withDays = (entries: SubstitutionEntry[], days: string[]) =>
    ({ ...plan(entries), days: days.map((date) => ({ date, dayLabel: null, weekLabel: null })) }) as SubstitutionPayload;
  const wants = async (store: MemoryStore, name: string, settings: Partial<Subscriber>) => {
    const sub = await addSubscriber(store, name, "5A");
    await store.saveSubscriber({ ...(await store.getSubscriber(subscriberId(sub.endpoint)))!, ...settings });
    return sub.endpoint;
  };
  const at = (time: string) => Date.parse(`2026-10-08T${time}:00+02:00`); // Thursday

  it("sends each evening summary at the time chosen, once", async () => {
    const store = new MemoryStore();
    const early = await wants(store, "early", { eveningSummary: true, eveningSummaryTime: "17:00" });
    const usual = await wants(store, "usual", { eveningSummary: true }); // no time: 19 h
    const late = await wants(store, "late", { eveningSummary: true, eveningSummaryTime: "20:00" });
    const { sent, send } = fakeSender();
    const loadPlan = async () => withDays([], ["2026-10-08", "2026-10-09"]);
    const receivers = () => sent.map((item) => item.endpoint);

    await runPushCheck({ store, send, loadPlan, now: at("16:55") });
    expect(receivers()).toEqual([]);
    await runPushCheck({ store, send, loadPlan, now: at("17:05") });
    expect(receivers()).toEqual([early]);
    await runPushCheck({ store, send, loadPlan, now: at("18:55") });
    expect(receivers()).toEqual([early]);
    await runPushCheck({ store, send, loadPlan, now: at("19:05") });
    expect(receivers()).toEqual([early, usual]);
    await runPushCheck({ store, send, loadPlan, now: at("20:05") });
    await runPushCheck({ store, send, loadPlan, now: at("20:45") });
    expect(receivers()).toEqual([early, usual, late]);
  });

  it("sends every time already past at once when the plan comes late", async () => {
    const store = new MemoryStore();
    const early = await wants(store, "early", { eveningSummary: true, eveningSummaryTime: "17:00" });
    const usual = await wants(store, "usual", { eveningSummary: true, eveningSummaryTime: "19:00" });
    const { sent, send } = fakeSender();
    await runPushCheck({ store, send, loadPlan: async () => withDays([], ["2026-10-08"]), now: at("18:00") });
    expect(sent).toHaveLength(0);
    // Tomorrow's plan uploaded at 19:30: both, once each.
    await runPushCheck({ store, send, loadPlan: async () => withDays([], ["2026-10-08", "2026-10-09"]), now: at("19:30") });
    expect(sent.map((item) => item.endpoint).sort()).toEqual([early, usual].sort());
  });

  it("sends each morning summary at the time chosen", async () => {
    const store = new MemoryStore();
    const first = await wants(store, "first", { morningSummary: true, morningSummaryTime: "06:00" });
    const usual = await wants(store, "usual", { morningSummary: true }); // no time: 6:30
    const last = await wants(store, "last", { morningSummary: true, morningSummaryTime: "07:00" });
    const { sent, send } = fakeSender();
    const loadPlan = async () => withDays([], ["2026-10-09"]);
    const friday = (time: string) => Date.parse(`2026-10-09T${time}:00+02:00`);
    const receivers = () => sent.map((item) => item.endpoint);

    await runPushCheck({ store, send, loadPlan, now: friday("06:05") });
    expect(receivers()).toEqual([first]);
    await runPushCheck({ store, send, loadPlan, now: friday("06:35") });
    expect(receivers()).toEqual([first, usual]);
    await runPushCheck({ store, send, loadPlan, now: friday("07:05") });
    await runPushCheck({ store, send, loadPlan, now: friday("07:55") });
    expect(receivers()).toEqual([first, usual, last]);
  });

  it("does not repeat a summary sent before the update that added the times", async () => {
    const store = new MemoryStore();
    await wants(store, "usual", { eveningSummary: true });
    // Recorded by the earlier version, which only knew 19 h.
    await store.setMeta("summary-day", "2026-10-09");
    const { sent, send } = fakeSender();
    await runPushCheck({ store, send, loadPlan: async () => withDays([], ["2026-10-08", "2026-10-09"]), now: at("19:40") });
    expect(sent).toHaveLength(0);
  });
});

describe("morning summary in the check", () => {
  // Friday 09.10.2026, after the default time (6:30).
  const MORNING = Date.parse("2026-10-09T06:35:00+02:00");
  const withDays = (entries: SubstitutionEntry[], days: string[]) =>
    ({ ...plan(entries), days: days.map((date) => ({ date, dayLabel: null, weekLabel: null })) }) as SubstitutionPayload;
  const wantsMorning = async (store: MemoryStore, name: string) => {
    const sub = await addSubscriber(store, name, "5A");
    await store.saveSubscriber({ ...(await store.getSubscriber(subscriberId(sub.endpoint)))!, morningSummary: true });
    return sub;
  };

  it("sends one summary of the day per morning to those who want it", async () => {
    const store = new MemoryStore();
    const wants = await wantsMorning(store, "wants");
    await addSubscriber(store, "not", "5A");
    const { sent, send } = fakeSender();
    const loadPlan = async () => withDays([entry({ lesson: "1" })], ["2026-10-09", "2026-10-12"]);

    expect(await runPushCheck({ store, send, loadPlan, now: MORNING })).toMatchObject({ summaries: 1 });
    expect(sent.map((item) => item.endpoint)).toEqual([wants.endpoint]);
    expect(sent[0].payload).toMatchObject({
      title: "5A · Heute: 1 Änderung", url: expect.stringMatching(/^\/\?day=2026-10-09&eintrag=[a-f0-9]{16}&stunde=[a-f0-9]{16}$/),
    });

    // Later the same morning: not again.
    await runPushCheck({ store, send, loadPlan, now: MORNING + 60 * 60_000 });
    expect(sent).toHaveLength(1);
  });

  it("only comes on school days in the morning", async () => {
    const store = new MemoryStore();
    await wantsMorning(store, "wants");
    const { sent, send } = fakeSender();
    // After 8 h: too late.
    await runPushCheck({ store, send, loadPlan: async () => withDays([], ["2026-10-09"]), now: Date.parse("2026-10-09T08:05:00+02:00") });
    // Saturday, or a day without a plan (holidays).
    await runPushCheck({ store, send, loadPlan: async () => withDays([], ["2026-10-10"]), now: Date.parse("2026-10-10T06:35:00+02:00") });
    await runPushCheck({ store, send, loadPlan: async () => withDays([], ["2026-10-16"]), now: Date.parse("2026-10-13T06:35:00+02:00") });
    expect(sent).toHaveLength(0);
  });

  it("covers the day's changes found in the same check", async () => {
    const store = new MemoryStore();
    const wants = await wantsMorning(store, "wants");
    const other = await addSubscriber(store, "other", "5A");
    const { sent, send } = fakeSender();
    const days = ["2026-10-09", "2026-10-12"];
    // Known since the evening before.
    await runPushCheck({ store, send, loadPlan: async () => withDays([], days), now: Date.parse("2026-10-08T20:30:00+02:00") });

    const changed = [entry({ lesson: "1" }), entry({ lesson: "2", date: "2026-10-12" })];
    await runPushCheck({ store, send, loadPlan: async () => withDays(changed, days), now: MORNING });
    const titles = (endpoint: string) => sent.filter((item) => item.endpoint === endpoint).map((item) => item.payload.title);
    // Today's change is in the summary; Monday's comes as a notification.
    expect(titles(wants.endpoint)).toEqual(["5A · Mo., 12.10. 2. Std.", "5A · Heute: 1 Änderung"]);
    expect(titles(other.endpoint)).toEqual(["5A: 2 Änderungen"]);
  });
});

describe("withdrawn changes on a summary day", () => {
  it("are still sent to those who get the summary", async () => {
    const store = new MemoryStore();
    const sub = await addSubscriber(store, "wants", "5A");
    await store.saveSubscriber({ ...(await store.getSubscriber(subscriberId(sub.endpoint)))!, eveningSummary: true });
    const { sent, send } = fakeSender();
    const days = ["2026-10-08", "2026-10-09"];
    const withDays = (entries: SubstitutionEntry[]) =>
      ({ ...plan(entries), days: days.map((date) => ({ date, dayLabel: null, weekLabel: null })) }) as SubstitutionPayload;
    const cancelled = entry({ lesson: "2" });
    await runPushCheck({ store, send, loadPlan: async () => withDays([cancelled]), now: Date.parse("2026-10-08T18:30:00+02:00") });
    await runPushCheck({ store, send, loadPlan: async () => withDays([]), now: Date.parse("2026-10-08T18:40:00+02:00") });
    await runPushCheck({ store, send, loadPlan: async () => withDays([]), now: Date.parse("2026-10-08T19:05:00+02:00") });
    expect(sent.map((item) => item.payload.body)).toEqual([
      "✅ Findet doch statt (war: Entfall)",
      "Keine Änderungen eingetragen.",
    ]);
  });
});

describe("subscriptions", () => {
  const service = (send: PushService["send"]) => ({ store: new MemoryStore(), send, publicKey: "k" });

  it("confirms a new device once and keeps its settings up to date", async () => {
    const { sent, send } = fakeSender();
    const push = service(send);
    const request = { subscription: subscription("phone"), schoolClass: "5A", teachers: [], notifyGroups: [...NOTIFY_GROUPS], eveningSummary: false, morningSummary: false, eveningSummaryTime: "19:00" as const, morningSummaryTime: "06:30" as const };
    expect(await subscribe(push, request)).toEqual({ ok: true, created: true });
    expect(sent).toHaveLength(1);
    expect(sent[0].payload.title).toBe("Benachrichtigungen sind an");

    expect(await subscribe(push, { ...request, schoolClass: "Q1", teachers: ["RUK"] })).toEqual({
      ok: true,
      created: false,
    });
    expect(sent).toHaveLength(1);
    const stored = await push.store.getSubscriber(subscriberId(request.subscription.endpoint));
    expect(stored).toMatchObject({ schoolClass: "Q1", teachers: ["RUK"] });
  });

  it("refuses a device whose push subscription does not work", async () => {
    const { send } = fakeSender({ [subscription("dead").endpoint]: "gone" });
    const push = service(send);
    const result = await subscribe(push, { subscription: subscription("dead"), schoolClass: "5A", teachers: [], notifyGroups: [...NOTIFY_GROUPS], eveningSummary: false, morningSummary: false, eveningSummaryTime: "19:00" as const, morningSummaryTime: "06:30" as const });
    expect(result).toMatchObject({ ok: false, status: 410 });
    expect(await push.store.countSubscribers()).toBe(0);
  });

  it("does not store a device the confirmation could not reach", async () => {
    const { send } = fakeSender({ [subscription("flaky").endpoint]: "failed" });
    const push = service(send);
    const result = await subscribe(push, { subscription: subscription("flaky"), schoolClass: "5A", teachers: [], notifyGroups: [...NOTIFY_GROUPS], eveningSummary: false, morningSummary: false, eveningSummaryTime: "19:00" as const, morningSummaryTime: "06:30" as const });
    expect(result).toMatchObject({ ok: false, status: 502 });
    expect(await push.store.countSubscribers()).toBe(0);
  });

  it("limits test notifications to one per minute", async () => {
    const { sent, send } = fakeSender();
    const push = service(send);
    const sub = subscription("phone");
    await subscribe(push, { subscription: sub, schoolClass: "5A", teachers: [], notifyGroups: [...NOTIFY_GROUPS], eveningSummary: false, morningSummary: false, eveningSummaryTime: "19:00" as const, morningSummaryTime: "06:30" as const });
    expect(await sendTest(push, sub.endpoint, NOW)).toBe("sent");
    expect(await sendTest(push, sub.endpoint, NOW + 30_000)).toBe("too-soon");
    expect(await sendTest(push, sub.endpoint, NOW + 61_000)).toBe("sent");
    expect(await sendTest(push, subscription("other").endpoint, NOW)).toBe("unknown");
    expect(sent.at(-1)!.payload.title).toBe("Testnachricht");
  });

  it("can send the test notification later, e.g. after the app was closed", async () => {
    const { sent, send } = fakeSender();
    const push = service(send);
    const sub = subscription("phone");
    await subscribe(push, { subscription: sub, schoolClass: "5A", teachers: [], notifyGroups: [...NOTIFY_GROUPS], eveningSummary: false, morningSummary: false, eveningSummaryTime: "19:00" as const, morningSummaryTime: "06:30" as const });
    const before = sent.length;
    const prepared = await prepareTest(push, sub.endpoint, NOW);
    expect(prepared.result).toBe("scheduled");
    // Counted at once, sent only when asked.
    expect((await prepareTest(push, sub.endpoint, NOW + 1_000)).result).toBe("too-soon");
    expect(sent).toHaveLength(before);
    expect(prepared.result === "scheduled" && (await prepared.deliver())).toBe("sent");
    expect(sent).toHaveLength(before + 1);
  });
});

describe("request validation", () => {
  it("only accepts endpoints of real push services", () => {
    expect(isAllowedEndpoint("https://web.push.apple.com/abc")).toBe(true);
    expect(isAllowedEndpoint("https://fcm.googleapis.com/fcm/send/abc")).toBe(true);
    expect(isAllowedEndpoint("https://updates.push.services.mozilla.com/wpush/v2/abc")).toBe(true);
    expect(isAllowedEndpoint("https://wns2-par02p.notify.windows.com/w/?token=abc")).toBe(true);
    expect(isAllowedEndpoint("http://web.push.apple.com/abc")).toBe(false);
    expect(isAllowedEndpoint("https://169.254.169.254/latest/meta-data")).toBe(false);
    expect(isAllowedEndpoint("https://evil.example/push.apple.com")).toBe(false);
    expect(isAllowedEndpoint("https://push.apple.com.evil.example/x")).toBe(false);
  });

  it("checks the keys and normalises class and teachers", () => {
    expect(parseSubscription({ endpoint: "https://web.push.apple.com/x", keys: { p256dh: "x", auth: AUTH } })).toBeNull();
    expect(
      parseSubscribeRequest({
        subscription: subscription("phone"),
        schoolClass: "q1",
        teachers: ["ruk", "RUK", "k1", 5, "ker"],
      }),
    ).toEqual({
      subscription: subscription("phone"),
      schoolClass: "Q1",
      teachers: ["RUK", "KER"],
      notifyGroups: [...NOTIFY_GROUPS],
      eveningSummary: false,
      morningSummary: false,
      // Older app versions send no times: the defaults.
      eveningSummaryTime: "19:00",
      morningSummaryTime: "06:30",
    });
    expect(
      parseSubscribeRequest({
        subscription: subscription("phone"),
        schoolClass: "5A",
        notifyGroups: ["room", "cancelled", "bogus", "room"],
        eveningSummary: true,
        morningSummary: true,
        eveningSummaryTime: "17:00",
        morningSummaryTime: "07:00",
      }),
    ).toMatchObject({
      notifyGroups: ["cancelled", "room"],
      eveningSummary: true,
      morningSummary: true,
      eveningSummaryTime: "17:00",
      morningSummaryTime: "07:00",
    });
    // Times nobody can choose fall back to the defaults.
    expect(
      parseSubscribeRequest({
        subscription: subscription("phone"),
        schoolClass: "5A",
        eveningSummaryTime: "23:00",
        morningSummaryTime: 6,
      }),
    ).toMatchObject({ eveningSummaryTime: "19:00", morningSummaryTime: "06:30" });
    expect(parseSubscribeRequest({ subscription: subscription("phone"), schoolClass: "11Z" })).toBe(
      "Unbekannte Klasse.",
    );
    expect(parseSubscribeRequest(null)).toBe("Ungültige Anfrage.");
  });
});

describe("web push delivery", () => {
  beforeEach(() => {
    vi.stubEnv("PUSH_ALLOW_ANY_ENDPOINT", "1");
    // The fake push service uses a self-signed certificate.
    vi.stubEnv("NODE_TLS_REJECT_UNAUTHORIZED", "0");
  });

  function deviceSubscription(endpoint: string) {
    // What a browser generates when subscribing.
    const device = createECDH("prime256v1");
    device.generateKeys();
    const authSecret = randomBytes(16);
    return {
      device,
      authSecret,
      subscription: {
        endpoint,
        keys: { p256dh: device.getPublicKey().toString("base64url"), auth: authSecret.toString("base64url") },
      },
    };
  }

  it("sends an encrypted notification the device can decrypt", async () => {
    const service = await startFakePushService(201);
    const { device, authSecret, subscription: sub } = deviceSubscription(`${service.url}/push/abc`);
    const vapid = { ...generateVAPIDKeys(), subject: "https://kag.example" };
    const payload = { title: "5A · Morgen 3. Std.", body: "Entfall · ABC", url: "/?day=2026-10-09" };

    try {
      expect(await createSender(vapid)(sub, payload)).toBe("sent");
    } finally {
      await service.close();
    }

    const [{ path, headers, body }] = service.received;
    expect(path).toBe("/push/abc");
    expect(headers["content-encoding"]).toBe("aes128gcm");
    expect(headers.ttl).toBe(String(12 * 60 * 60));
    expect(headers.urgency).toBe("high");
    expect(headers.authorization).toMatch(/^vapid t=.+, k=.+$/);
    const decrypted = ece.decrypt(body, { version: "aes128gcm", privateKey: device, authSecret });
    expect(JSON.parse(decrypted.toString("utf8"))).toEqual(payload);
  });

  it("reports expired subscriptions", async () => {
    const service = await startFakePushService(410);
    const { subscription: sub } = deviceSubscription(`${service.url}/push/old`);
    try {
      const send = createSender({ ...generateVAPIDKeys(), subject: "https://kag.example" });
      expect(await send(sub, { title: "t", body: "b", url: "/" })).toBe("gone");
    } finally {
      await service.close();
    }
  });

  it("explains why a notification was refused", async () => {
    const service = await startFakePushService(403, JSON.stringify({ reason: "BadJwtToken" }));
    const { subscription: sub } = deviceSubscription(`${service.url}/push/x`);
    const reasons: string[] = [];
    try {
      const send = createSender({ ...generateVAPIDKeys(), subject: "https://kag.example" });
      expect(await send(sub, { title: "t", body: "b", url: "/" }, (reason) => reasons.push(reason))).toBe("failed");
    } finally {
      await service.close();
    }
    expect(reasons[0]).toMatch(/BadJwtToken \(403\)$/);
  });

  it("forgets devices Apple does not know", async () => {
    const service = await startFakePushService(400, JSON.stringify({ reason: "BadDeviceToken" }));
    const { subscription: sub } = deviceSubscription(`${service.url}/push/x`);
    try {
      const send = createSender({ ...generateVAPIDKeys(), subject: "https://kag.example" });
      expect(await send(sub, { title: "t", body: "b", url: "/" })).toBe("gone");
    } finally {
      await service.close();
    }
  });

  it("reports an unusable private key instead of failing silently", async () => {
    const service = await startFakePushService(201);
    const { subscription: sub } = deviceSubscription(`${service.url}/push/x`);
    const reasons: string[] = [];
    try {
      const keys = generateVAPIDKeys();
      const send = createSender({ ...keys, privateKey: keys.privateKey.slice(0, 20), subject: "https://kag.example" });
      expect(await send(sub, { title: "t", body: "b", url: "/" }, (reason) => reasons.push(reason))).toBe("failed");
    } finally {
      await service.close();
    }
    expect(reasons[0]).toMatch(/private key/i);
    expect(service.received).toHaveLength(0);
  });

  it("refuses to send anywhere but a push service", async () => {
    vi.stubEnv("PUSH_ALLOW_ANY_ENDPOINT", "");
    const send = createSender({ ...generateVAPIDKeys(), subject: "https://kag.example" });
    const { subscription: sub } = deviceSubscription("https://127.0.0.1:1/internal");
    expect(await send(sub, { title: "t", body: "b", url: "/" })).toBe("gone");
  });
});
