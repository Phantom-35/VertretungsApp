import { afterEach, describe, expect, it, vi } from "vitest";
import { runPushCheck } from "@/lib/push/check";
import type { PushPayload } from "@/lib/push/message";
import { subscriberId } from "@/lib/push/sender";
import { getPushStore, type Subscriber } from "@/lib/push/store";
import type { SubstitutionEntry, SubstitutionPayload } from "@/lib/types";
import { startFakeUpstash } from "./fake-upstash";

afterEach(() => {
  vi.unstubAllEnvs();
});

const subscriber = (name: string, schoolClass: string): Subscriber => {
  const endpoint = `https://web.push.apple.com/${name}`;
  return {
    id: subscriberId(endpoint),
    subscription: { endpoint, keys: { p256dh: "B".repeat(87), auth: "A".repeat(22) } },
    schoolClass,
    teachers: ["RUK"],
    createdAt: "2026-10-08T08:00:00.000Z",
    updatedAt: "2026-10-08T08:00:00.000Z",
  };
};

describe("Redis push store (Upstash REST)", () => {
  it("keeps the old subscription if renewal fails and moves its settings on retry", async () => {
    const upstash = await startFakeUpstash();
    vi.stubEnv("KV_REST_API_URL", upstash.url);
    vi.stubEnv("KV_REST_API_TOKEN", "token");
    try {
      const store = getPushStore()!;
      const old = subscriber("old", "Q1");
      const renewed = subscriber("new", "Q1");
      const { resubscribe } = await import("@/lib/push/service");
      const service = { store, send: vi.fn(), publicKey: "" };
      await store.saveSubscriber(old);

      upstash.failNextEval();
      await expect(resubscribe(service, old.subscription.endpoint, renewed)).rejects.toThrow("Redis script unavailable");
      expect(await store.getSubscriber(old.id)).toEqual(old);
      expect(await store.getSubscriber(renewed.id)).toBeNull();

      await expect(resubscribe(service, old.subscription.endpoint, renewed)).resolves.toEqual({ ok: true });
      expect(await store.getSubscriber(old.id)).toBeNull();
      expect(await store.getSubscriber(renewed.id)).toMatchObject({
        subscription: renewed.subscription, schoolClass: old.schoolClass, teachers: old.teachers, createdAt: old.createdAt,
      });
      expect(await store.countSubscribers()).toBe(1);
    } finally {
      await upstash.close();
    }
  });

  it("sets the feedback counter expiry with the first increment and resets after expiry", async () => {
    const upstash = await startFakeUpstash();
    vi.stubEnv("KV_REST_API_URL", upstash.url);
    vi.stubEnv("KV_REST_API_TOKEN", "token");
    vi.useFakeTimers({ toFake: ["Date"] });
    const now = Date.now();
    try {
      const store = getPushStore()!;
      expect(await store.countUp("feedback", 10)).toBe(1);
      vi.setSystemTime(now + 9_000);
      expect(await store.countUp("feedback", 10)).toBe(2);
      vi.setSystemTime(now + 11_000);
      expect(await store.countUp("feedback", 10)).toBe(1);
      expect(upstash.commands.map(([name]) => name.toUpperCase())).toEqual(["EVAL", "EVAL", "EVAL"]);
    } finally {
      vi.useRealTimers();
      await upstash.close();
    }
  });

  it.each([
    ["Vercel KV variables", "KV_REST_API_URL", "KV_REST_API_TOKEN"],
    ["Upstash variables", "UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN"],
  ])("stores subscribers, plan state and locks (%s)", async (_, urlVariable, tokenVariable) => {
    const upstash = await startFakeUpstash();
    vi.stubEnv("KV_REST_API_URL", "");
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "");
    vi.stubEnv(urlVariable, upstash.url);
    vi.stubEnv(tokenVariable, "token");
    try {
      const store = getPushStore()!;
      expect(store).not.toBeNull();

      const five = subscriber("five", "5A");
      const q1 = subscriber("q1", "Q1");
      await store.saveSubscriber(five);
      await store.saveSubscriber(q1);
      expect(await store.countSubscribers()).toBe(2);
      expect(await store.getSubscriber(five.id)).toEqual(five);
      expect((await store.listSubscribers()).map((item) => item.id).sort()).toEqual([five.id, q1.id].sort());
      await store.saveSubscriber({ ...five, schoolClass: "6B" });
      expect((await store.getSubscriber(five.id))?.schoolClass).toBe("6B");
      await store.deleteSubscriber(q1.id);
      expect(await store.getSubscriber(q1.id)).toBeNull();
      expect(await store.countSubscribers()).toBe(1);

      expect(await store.getPlanState()).toBeNull();
      const state = { keys: ["2026-10-09|05A|3|Entfall|||||Text mit | Strich"], missing: [], updatedAt: "x" };
      await store.savePlanState(state);
      expect(await store.getPlanState()).toEqual(state);

      expect(await store.getMeta("summary-day")).toBeNull();
      await store.setMeta("summary-day", "2026-10-09");
      expect(await store.getMeta("summary-day")).toBe("2026-10-09");

      expect(await store.acquireLock("check", 60)).toBe(true);
      expect(await store.acquireLock("check", 60)).toBe(false);
      await store.releaseLock("check");
      expect(await store.acquireLock("check", 60)).toBe(true);
    } finally {
      await upstash.close();
    }
  });

  it("reads stored JSON back as the same text, so a weekly report goes out once", async () => {
    const upstash = await startFakeUpstash();
    vi.stubEnv("KV_REST_API_URL", upstash.url);
    vi.stubEnv("KV_REST_API_TOKEN", "token");
    try {
      const store = getPushStore()!;
      const value = JSON.stringify({ day: "2026-11-09", count: 247 });
      await store.setMeta("device-report", value);
      expect(await store.getMeta("device-report")).toBe(value);
      await store.setMeta("summary-day", "2026-11-09");
      expect(await store.getMeta("summary-day")).toBe("2026-11-09");

      const { sendDeviceReport } = await import("@/lib/push/watch");
      const tell = vi.fn(async () => true);
      // Monday 16.11.2026, two checks ten minutes apart: one report.
      const monday = Date.parse("2026-11-16T10:00:00+01:00");
      expect(await sendDeviceReport(store, monday, tell)).toBe(true);
      expect(await sendDeviceReport(store, monday + 600_000, tell)).toBe(false);
      expect(tell).toHaveBeenCalledTimes(1);
    } finally {
      await upstash.close();
    }
  });

  it("runs a whole check against Redis", async () => {
    const upstash = await startFakeUpstash();
    vi.stubEnv("KV_REST_API_URL", upstash.url);
    vi.stubEnv("KV_REST_API_TOKEN", "token");
    try {
      const store = getPushStore()!;
      await store.saveSubscriber(subscriber("five", "5A"));
      const sent: PushPayload[] = [];
      const send = async (_: unknown, payload: PushPayload) => {
        sent.push(payload);
        return "sent" as const;
      };
      const entry = (type: string) =>
        ({ className: "05A", lesson: "2", type, substitute: "", teacher: "ABC", room: "", subject: "", text: "", date: "2026-10-09", id: "", page: 1 }) as SubstitutionEntry;
      const plan = (entries: SubstitutionEntry[]) =>
        ({ success: true, stale: false, error: null, entries }) as SubstitutionPayload;
      const now = Date.parse("2026-10-08T10:00:00+02:00");

      expect(await runPushCheck({ store, send, loadPlan: async () => plan([entry("Vertretung")]), now })).toMatchObject({ status: "initialized" });
      expect(await runPushCheck({ store, send, loadPlan: async () => plan([entry("Entfall")]), now })).toMatchObject({ status: "checked", notified: 1 });
      expect(sent.map((item) => item.body)).toEqual(["❌ Entfall statt Vertretung · ABC"]);
      // The lock was released after each run.
      expect(await store.acquireLock("check", 1)).toBe(true);
      expect(upstash.commands.some(([name]) => name.toUpperCase() === "SET")).toBe(true);
    } finally {
      await upstash.close();
    }
  });

  it("writes the plan only when it changed, and reports every change against Redis", async () => {
    const upstash = await startFakeUpstash();
    vi.stubEnv("KV_REST_API_URL", upstash.url);
    vi.stubEnv("KV_REST_API_TOKEN", "token");
    try {
      const store = getPushStore()!;
      await store.saveSubscriber(subscriber("five", "5A"));
      const sent: PushPayload[] = [];
      const send = async (_: unknown, payload: PushPayload) => {
        sent.push(payload);
        return "sent" as const;
      };
      const entry = (lesson: string, type = "Vertretung") =>
        ({ className: "05A", lesson, type, substitute: "DEF", teacher: "ABC", room: "", subject: "", text: "", date: "2026-10-09", id: "", page: 1 }) as SubstitutionEntry;
      const plan = (entries: SubstitutionEntry[]) =>
        ({ success: true, stale: false, error: null, entries }) as SubstitutionPayload;
      const planWrites = () =>
        upstash.commands.filter(([name, key]) => name.toUpperCase() === "SET" && key === "push:plan").length;
      let now = Date.parse("2026-10-08T10:00:00+02:00");
      const check = (entries: SubstitutionEntry[]) => {
        now += 10 * 60_000;
        return runPushCheck({ store, send, loadPlan: async () => plan(entries), now });
      };

      await check([entry("1")]);
      expect(planWrites()).toBe(1);
      // Two hours without changes: not written again.
      for (let index = 0; index < 12; index += 1) {
        await check([entry("1")]);
      }
      expect(planWrites()).toBe(1);
      expect(sent).toHaveLength(0);
      // A check without changes records the call and the successful processing.
      // Apart from the lock, plan-size watch and plan state, the devices are
      // neither listed nor counted.
      const before = upstash.commands.length;
      const idle = await check([entry("1")]);
      expect(upstash.commands.slice(before).map(([name]) => name.toUpperCase())).toEqual(["SET", "SET", "GET", "GET", "SET", "DEL"]);
      expect(idle).toMatchObject({ status: "checked", subscribers: 0 });
      expect(idle).not.toHaveProperty("devices");

      // A new substitution: reported at once.
      expect(await check([entry("1"), entry("4")])).toMatchObject({ added: 1, notified: 1, devices: 1 });
      expect(sent.map((item) => item.body)).toEqual(["🔄 Vertretung · ABC → DEF"]);
      expect(planWrites()).toBe(2);
      await check([entry("1"), entry("4")]);
      expect(sent).toHaveLength(1);

      // Withdrawn: missing once (maybe an upload) is remembered, twice is reported.
      await check([entry("1")]);
      expect(sent).toHaveLength(1);
      expect(await check([entry("1")])).toMatchObject({ removed: 1, notified: 1 });
      expect(sent.at(-1)!.body).toBe("✅ Wieder nach Plan (war: Vertretung)");
      // Back to unchanged: no more writes.
      const writes = planWrites();
      await check([entry("1")]);
      await check([entry("1")]);
      expect(planWrites()).toBe(writes);
    } finally {
      await upstash.close();
    }
  });
});
