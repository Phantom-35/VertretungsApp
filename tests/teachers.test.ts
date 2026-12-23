import { afterEach, describe, expect, it, vi } from "vitest";
import { GET as getTeachers } from "@/app/api/teachers/route";
import { blockedTeachers, blockedTeachersNote } from "@/lib/blocked-teachers";
import { breakLabel } from "@/lib/breaks";
import { buildNotification, buildSummary, changesFor } from "@/lib/push/message";
import { runPushCheck } from "@/lib/push/check";
import { prepareTest, subscribe, type PushService } from "@/lib/push/service";
import { MemoryStore } from "@/lib/push/store";
import { collectTeacherCodes, foundTeachers } from "@/lib/push/teacher-codes";
import { parseSubscribeRequest } from "@/lib/push/validate";
import type { KeyedEntry } from "@/lib/seen";
import { entryForTeacher, teacherChoices, teacherCodes, teacherDuty } from "@/lib/teachers";
import type { SubstitutionEntry, SubstitutionPayload } from "@/lib/types";

const entry = (overrides: Partial<SubstitutionEntry>): SubstitutionEntry => ({
  id: "x",
  className: "05A",
  lesson: "3",
  type: "Vertretung",
  substitute: "SMI",
  teacher: "SVA",
  room: "004",
  subject: "",
  text: "",
  date: "2026-10-09",
  page: 1,
  ...overrides,
});
// Thursday 08.10.2026, 10:00 in Germany.
const NOW = Date.parse("2026-10-08T10:00:00+02:00");

describe("the abbreviations", () => {
  it("keeps KÖH and KOE apart, sorted, without duplicates or blocked ones", () => {
    const choices = teacherChoices(["EBT", "EVA", "KRM", "x1"]);
    expect(choices).toEqual(expect.arrayContaining(["KÖH", "KOE", "EBT", "WIS"]));
    expect(choices).toHaveLength(teacherChoices().length + 1);
    expect(new Set(choices).size).toBe(choices.length);
    expect(entryForTeacher(entry({ substitute: "KÖH" }), "KOE")).toBe(false);
    expect(entryForTeacher(entry({ substitute: "KOE" }), "KÖH")).toBe(false);
  });

  it("reads several from one cell, but no words", () => {
    expect(teacherCodes("SMI, SUW")).toEqual(["SMI", "SUW"]);
    expect(teacherCodes("???")).toEqual([]);
    expect(teacherCodes("noch offen")).toEqual([]);
  });

  it("knows whom an entry concerns, and how", () => {
    expect(teacherDuty(entry({}), "SMI")).toBe("covers");
    expect(teacherDuty(entry({}), "SVA")).toBe("own");
    expect(teacherDuty(entry({}), "KRM")).toBeNull();
    // A part of another abbreviation is nobody.
    expect(teacherDuty(entry({}), "SM")).toBeNull();
    // An event with several people is their own, for each of them.
    const event = entry({ type: "Veranst.", substitute: "SMI, SUW", teacher: "SMI, SUW" });
    expect([teacherDuty(event, "SMI"), teacherDuty(event, "SUW")]).toEqual(["own", "own"]);
    // Exams: the course's teacher, and who is on duty there.
    const exam = entry({ type: "Klausur", teacher: "", substitute: "LIT", text: "Q1 S GK RUK" });
    expect([teacherDuty(exam, "RUK"), teacherDuty(exam, "LIT")]).toEqual(["own", "covers"]);
    // The second website names no absent teacher.
    expect(teacherDuty(entry({ type: "Raum-Vtr.", teacher: "", substitute: "MOC" }), "MOC")).toBe("own");
  });

  it("names the breaks", () => {
    expect(breakLabel("2/3")).toBe("Pause nach der 2. Std.");
    expect(breakLabel("0/1")).toBe("Vor der 1. Std.");
  });
});

describe("new abbreviations in the plan", () => {
  const collect = (store: MemoryStore, entries: SubstitutionEntry[], tell = vi.fn(async () => true)) =>
    collectTeacherCodes(store, entries, "2026-10-08", tell).then(() => tell);

  it("join on the second day, are reported once, and one day alone is not enough", async () => {
    const store = new MemoryStore();
    const first = await collect(store, [entry({ teacher: "EBT" }), entry({ teacher: "EBT", lesson: "4" })]);
    expect(await foundTeachers(store)).toEqual([]);
    expect(first).not.toHaveBeenCalled();
    const second = await collect(store, [entry({ teacher: "EBT", date: "2026-10-12" })]);
    expect(await foundTeachers(store)).toEqual(["EBT"]);
    expect(second).toHaveBeenCalledWith(expect.stringContaining("Neues Kürzel im Plan: EBT"), "reminder");
    expect(await collect(store, [entry({ teacher: "EBT", date: "2026-10-13" })])).not.toHaveBeenCalled();
  });

  it("ignore blocked ones, words and open substitutes", async () => {
    const store = new MemoryStore();
    for (const date of ["2026-10-08", "2026-10-09"]) {
      await collect(store, [entry({ teacher: "EVA", substitute: "???", date }), entry({ teacher: "Aula", date })]);
    }
    expect(await foundTeachers(store)).toEqual([]);
  });

  it("are offered even if the message fails, which is tried again", async () => {
    const store = new MemoryStore();
    const failing = vi.fn(async () => false);
    await collect(store, [entry({ teacher: "EBT" }), entry({ teacher: "EBT", date: "2026-10-12" })], failing);
    expect(failing).toHaveBeenCalledTimes(1);
    expect(await foundTeachers(store)).toEqual(["EBT"]);
    expect(await collect(store, [])).toHaveBeenCalledTimes(1);
  });
});

describe("notifications of a teacher", () => {
  const audience = (teacher: string) => ({ schoolClass: "", teachers: [], teacher });
  const text = (teacher: string, added: KeyedEntry[], removed: KeyedEntry[] = []) => {
    const changes = changesFor({ added, removed }, audience(teacher), NOW);
    return changes.length === 0 ? null : buildNotification(audience(teacher), changes, NOW);
  };

  it("say whom they stand in for, or what happens to their lesson", () => {
    expect(text("SMI", [entry({})])).toMatchObject({
      title: "SMI · Morgen 3. Std.",
      body: "🔄 Du vertrittst SVA · 5A · Raum 004",
    });
    expect(text("SVA", [entry({})])?.body).toBe("🔄 Vertretung · 5A · durch SMI");
    expect(text("SVA", [entry({ type: "Entfall", substitute: "", room: "" })])?.body).toBe("❌ Entfall · 5A");
    expect(text("SVA", [entry({ substitute: "???" })])?.body).toBe("❓ Vertretung · 5A · Vertretung noch offen");
    expect(text("SMI", [entry({ type: "Betreuung" })])?.body).toBe("🧑‍🏫 Du vertrittst SVA · Betreuung · 5A · Raum 004");
    expect(text("KRM", [entry({})])).toBeNull();
  });

  it("tell the one who is free again, and the one who takes over", () => {
    const [before, after] = [entry({}), entry({ substitute: "JUP" })];
    expect(text("SMI", [after], [before])?.body).toBe("✅ Du bist nicht mehr eingeteilt · 5A");
    expect(text("JUP", [after], [before])?.body).toBe("🔄 Du vertrittst SVA · 5A · Raum 004");
    expect(text("SVA", [after], [before])?.body).toBe("🔄 Vertretung geändert · 5A · durch JUP");
  });

  it("also in the summary", () => {
    expect(buildSummary(audience("SMI"), [entry({}), entry({ substitute: "KRM" })], "2026-10-09", NOW)).toMatchObject({
      title: "SMI · Morgen: 1 Änderung",
      body: "🔄 3. Std.: Du vertrittst SVA · 5A · Raum 004",
    });
    expect(buildSummary(audience("WIS"), [entry({})], "2026-10-09", NOW).body).toBe("Keine Änderungen eingetragen.");
  });
});

describe("a stand-in replaced in two steps", () => {
  const run = async (teacher: string, ...plans: SubstitutionEntry[][]) => {
    const store = new MemoryStore();
    const sent: string[] = [];
    const send = async (_: unknown, payload: { body: string }) => {
      sent.push(payload.body);
      return "sent" as const;
    };
    await store.saveSubscriber({
      id: "x",
      subscription: { endpoint: "https://web.push.apple.com/x", keys: { p256dh: "", auth: "" } },
      ...(/^\d/.test(teacher) ? { schoolClass: teacher } : { schoolClass: "", teacher }),
      teachers: [],
      createdAt: "",
      updatedAt: "",
    });
    for (const entries of plans) {
      await runPushCheck({
        store,
        send,
        now: NOW,
        tell: async () => true,
        loadPlan: async () =>
          ({ success: true, stale: false, error: null, entries, days: [{ date: "2026-10-09" }] }) as unknown as SubstitutionPayload,
      });
    }
    return sent;
  };
  const [before, after] = [entry({}), entry({ substitute: "JUP" })];

  it("tells the one who is free again when the old row goes later", async () => {
    // The school adds the new row first and takes the old one out later.
    expect(await run("SMI", [before], [before, after], [after], [after], [after])).toEqual(["✅ Du bist nicht mehr eingeteilt · 5A"]);
    // The class and the absent teacher heard about it with the new row.
    expect(await run("5A", [before], [before, after], [after], [after])).toHaveLength(1);
    expect(await run("SVA", [before], [before, after], [after], [after])).toHaveLength(1);
  });

  it("says nothing to someone who still stands in", async () => {
    const both = entry({ substitute: "SMI, JUP" });
    expect(await run("SMI", [before, both], [both], [both])).toEqual([]);
    expect(await run("JUP", [before, both], [before], [before])).toEqual(["✅ Du bist nicht mehr eingeteilt · 5A"]);
    expect(await run("SMI", [before, both], [before], [before])).toEqual([]);
  });

  it("waits for a second check, as a row can be missing during an upload", async () => {
    expect(await run("SMI", [before, after], [after])).toEqual([]);
    // Back again: neither free nor something new, for nobody.
    for (const who of ["SMI", "JUP", "SVA", "5A"]) {
      expect(await run(who, [before, after], [after], [before, after], [before, after])).toEqual([]);
    }
  });

  it("knows a combined class for the same lesson", async () => {
    const combined = entry({ className: "05A, 05B" });
    // The combined row itself is new; "no longer needed" would be wrong.
    const told = await run("SMI", [before, after], [before, after, combined], [after, combined], [after, combined]);
    expect(told).toHaveLength(1);
    expect(told[0]).toContain("Du vertrittst SVA");
  });

  it("still tells them when they stand in for somebody else in that lesson", async () => {
    const elsewhere = entry({ className: "06B", teacher: "BEC" });
    expect(await run("SMI", [before, after, elsewhere], [after, elsewhere], [after, elsewhere])).toEqual([
      "✅ Du bist nicht mehr eingeteilt · 5A",
    ]);
  });
});

describe("switching the version of a device", () => {
  const subscription = {
    endpoint: "https://web.push.apple.com/phone",
    keys: { p256dh: "B".repeat(87), auth: "A".repeat(22) },
  };
  const request = (audience: object) => {
    const parsed = parseSubscribeRequest({ subscription, ...audience });
    if (typeof parsed === "string") throw new Error(parsed);
    return parsed;
  };

  it("keeps nothing about a class with an abbreviation, and refuses a wrong one", () => {
    expect(request({ teacher: " krm ", schoolClass: "5A", teachers: ["RUK"] })).toMatchObject({
      teacher: "KRM",
      schoolClass: "",
      teachers: [],
    });
    // Never silently a student's subscription.
    expect(parseSubscribeRequest({ subscription, teacher: "K1", schoolClass: "5A" })).toBe("Ungültiges Kürzel.");
    expect(request({ schoolClass: "5A" })).not.toHaveProperty("teacher");
  });

  it("ends the notifications of the other version, in both directions", async () => {
    const store = new MemoryStore();
    const sent: string[] = [];
    const send = vi.fn(async (_: unknown, payload: { title: string; body: string }) => {
      sent.push(`${payload.title}: ${payload.body}`);
      return "sent" as const;
    });
    const service = { store, send, publicKey: "" } as unknown as PushService;
    const plan = (...entries: SubstitutionEntry[]) =>
      ({ success: true, stale: false, error: null, entries, days: [{ date: "2026-10-09" }] }) as unknown as SubstitutionPayload;
    const check = async (...entries: SubstitutionEntry[]) => {
      sent.length = 0;
      await runPushCheck({ store, send, now: NOW, loadPlan: async () => plan(...entries), tell: async () => true });
      return sent.map((line) => line.split(" · ")[0]);
    };
    const mine = entry({ className: "05A", substitute: "HAN", teacher: "ROU" });
    const duty = entry({ className: "09C", substitute: "KRM", teacher: "BRA" });

    await subscribe(service, request({ schoolClass: "5A" }), NOW);
    await check();
    expect(await check(mine, duty)).toEqual(["5A"]);

    await subscribe(service, request({ teacher: "KRM" }), NOW);
    expect(await store.listSubscribers()).toHaveLength(1);
    expect(await check({ ...mine, room: "1" }, { ...duty, room: "2" })).toEqual(["KRM"]);
    const test = await prepareTest(service, subscription.endpoint, NOW);
    if (test.result === "scheduled") await test.deliver();
    expect(sent.at(-1)).toContain("für dein Kürzel KRM");

    await subscribe(service, request({ schoolClass: "5A" }), NOW);
    expect((await store.listSubscribers())[0].teacher).toBeUndefined();
    expect(await check({ ...mine, room: "3" }, { ...duty, room: "4" })).toEqual(["5A"]);
  });
});

describe("abbreviations blocked by the operator", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });
  const [known, other] = teacherChoices();
  const subscription = {
    endpoint: "https://web.push.apple.com/blocked",
    keys: { p256dh: "B".repeat(87), auth: "A".repeat(22) },
  };
  const request = (teacher: string) => {
    const parsed = parseSubscribeRequest({ subscription, teacher });
    if (typeof parsed === "string") throw new Error(parsed);
    return parsed;
  };

  it("are read however they are typed, and mistakes are reported", () => {
    expect(blockedTeachers()).toEqual([]);
    expect(blockedTeachersNote()).toBeNull();
    // "o" with a separate accent, as some keyboards and copies have it.
    vi.stubEnv("BLOCKED_TEACHERS", " abc,Xo\u0308Z ;ABC\nX1");
    expect(blockedTeachers()).toEqual(["ABC", "XÖZ"]);
    expect(blockedTeachersNote()).toBe(
      "Gesperrte Kürzel: 2. Nicht lesbare Angaben in BLOCKED_TEACHERS: 1 (Beispiel: ABC, XYZ).",
    );
  });

  it("are not offered, also not from the fixed list", async () => {
    vi.stubEnv("PUSH_STORE", "memory");
    vi.stubEnv("BLOCKED_TEACHERS", known);
    const data = (await (await getTeachers()).json()) as { teachers: string[]; blocked: string[] };
    expect(data.blocked).toEqual([known]);
    expect(data.teachers).not.toContain(known);
    expect(data.teachers).toContain(other);
  });

  it("are not picked up from the plan again", async () => {
    const store = new MemoryStore();
    const tell = vi.fn(async () => true);
    const collect = () =>
      collectTeacherCodes(store, [entry({ teacher: "EBT" }), entry({ teacher: "EBT", date: "2026-10-12" })], "2026-10-08", tell);
    await collect();
    expect(await foundTeachers(store)).toEqual(["EBT"]);
    vi.stubEnv("BLOCKED_TEACHERS", "EBT");
    expect(await foundTeachers(store)).toEqual([]);
    await collect();
    expect(await store.getMeta("teacher-codes")).not.toContain("EBT");
    expect(tell).toHaveBeenCalledTimes(1);
  });

  it("get no notifications any more, and their registration is removed", async () => {
    const store = new MemoryStore();
    const send = vi.fn(async () => "sent" as const);
    const service = { store, send, publicKey: "" } as unknown as PushService;
    const check = (...entries: SubstitutionEntry[]) =>
      runPushCheck({
        store,
        send,
        now: NOW,
        tell: async () => true,
        loadPlan: async () =>
          ({ success: true, stale: false, error: null, entries, days: [{ date: "2026-10-09" }] }) as unknown as SubstitutionPayload,
      });
    await subscribe(service, request("SMI"), NOW);
    await check();
    send.mockClear();
    vi.stubEnv("BLOCKED_TEACHERS", "SMI");
    await check(entry({}));
    expect(send).not.toHaveBeenCalled();
    expect(await store.listSubscribers()).toEqual([]);
  });

  it("cannot register, and an existing registration ends at once", async () => {
    const store = new MemoryStore();
    const send = vi.fn(async () => "sent" as const);
    const service = { store, send, publicKey: "" } as unknown as PushService;
    await subscribe(service, request("SMI"), NOW);
    vi.stubEnv("BLOCKED_TEACHERS", "SMI");
    expect(await subscribe(service, request("SMI"), NOW)).toEqual({
      ok: false,
      status: 410,
      error: "Dieses Kürzel ist nicht verfügbar.",
    });
    expect(await store.listSubscribers()).toEqual([]);
    expect((await subscribe(service, request("SVA"), NOW)).ok).toBe(true);
  });
});
