import {
  displayType,
  entryForStudent,
  formatClassName,
  getEntryKind,
  isCourseClass,
  isOpenRoom,
  isOpenSubstitute,
  lessonStart,
  roomLabel,
  sharesLesson,
} from "@/lib/entries";
import { formatShortDate, relativeDayLabel } from "@/lib/format";
import { entryKey, type KeyedEntry } from "@/lib/seen";
import { notificationEntryUrl } from "@/lib/plan-target";
import { entrySymbol, lessonLabel, teacherLabel } from "@/lib/share";
import {
  EVENING_SUMMARY_TIMES,
  MORNING_SUMMARY_TIMES,
  notifyGroupOf,
  timeToMinutes,
  type NotifyGroup,
} from "@/lib/notify";
import { NEXT_DAY_FROM_HOUR, daysBetween, schoolHour, schoolMinutes, schoolToday } from "@/lib/time";
import { entryForTeacher, teacherDuty } from "@/lib/teachers";
import type { PlanDiff } from "@/lib/push/diff";

export type Change =
  | { kind: "added"; entry: KeyedEntry }
  | { kind: "removed"; entry: KeyedEntry }
  | { kind: "changed"; entry: KeyedEntry; previous: KeyedEntry };

export type PushPayload = {
  title: string;
  body: string;
  /** Opened when the notification is tapped. */
  url: string;
  /** Number shown on the app icon, where supported. */
  badgeCount?: number;
  /**
   * "add" (default): the count adds to changes not seen yet. "set": the
   * icon shows at least this count (summaries repeat known changes).
   */
  badgeMode?: "add" | "set";
  tag?: string;
};

/** Notifications list at most this many changes; the rest is counted. */
const MAX_LINES = 4;

export type Audience = {
  schoolClass: string;
  teachers: readonly string[];
  /** Teacher version: changes for this abbreviation instead of a class. */
  teacher?: string;
  /** Kinds of changes to notify about; all when missing. */
  notifyGroups?: readonly NotifyGroup[];
};

/** Whether an entry is about a subscriber, whatever the day. */
function isFor(entry: KeyedEntry, { schoolClass, teachers, teacher }: Audience) {
  return teacher
    ? entryForTeacher(entry, teacher)
    : entryForStudent(entry, schoolClass, isCourseClass(schoolClass) ? teachers : []);
}

/** What the titles name: "5A", or the teacher's abbreviation. */
export const audienceName = ({ schoolClass, teacher }: Pick<Audience, "schoolClass" | "teacher">) =>
  teacher ?? schoolClass;

/**
 * Whether a change matters to a subscriber: their class (and courses, in the
 * upper school), and a day still ahead. Today only counts until school is out.
 */
export function isRelevant(entry: KeyedEntry, audience: Audience, now: number) {
  const today = schoolToday(now);
  const dayAhead =
    entry.date > today || (entry.date === today && schoolHour(now) < NEXT_DAY_FROM_HOUR);
  return dayAhead && isFor(entry, audience);
}

/**
 * The changes one subscriber is told about. An entry replaced by another one
 * for the same lesson is reported as one change ("jetzt …"), also when the
 * school split or joined lessons ("3 - 4" now "3" and "4"). Replaced entries
 * of the same teacher left over (two single lessons now one block) are part
 * of that change, not "back to normal".
 */
export function changesFor(
  diff: Pick<PlanDiff, "added" | "removed"> & Partial<Pick<PlanDiff, "released">>,
  audience: Audience,
  now: number,
) {
  const added = diff.added.filter((entry) => isRelevant(entry, audience, now));
  // Someone who no longer stands in must hear of it, also when the lesson
  // itself stays in the plan with somebody else.
  const { teacher } = audience;
  const released = teacher ? (diff.released ?? []).filter((entry) => teacherDuty(entry, teacher) === "covers") : [];
  const removed = [...diff.removed, ...released].filter((entry) => isRelevant(entry, audience, now));
  const changes: Change[] = [];
  const left = [...removed];

  added.forEach((entry) => {
    // The same teacher's lesson first: two groups can share a lesson.
    let index = left.findIndex((other) => other.teacher === entry.teacher && sharesLesson(other, entry));
    if (index < 0) {
      index = left.findIndex((other) => sharesLesson(other, entry));
    }
    if (index < 0) {
      changes.push({ kind: "added", entry });
      return;
    }
    const [previous] = left.splice(index, 1);
    changes.push({ kind: "changed", entry, previous });
  });
  const covered = (entry: KeyedEntry) =>
    added.some((other) => other.teacher === entry.teacher && sharesLesson(entry, other));
  left.filter((entry) => !covered(entry)).forEach((entry) => changes.push({ kind: "removed", entry }));

  return changes.filter((change) => matchesGroups(change, audience.notifyGroups)).sort(
    (left, right) =>
      left.entry.date.localeCompare(right.entry.date) ||
      lessonStart(left.entry.lesson) - lessonStart(right.entry.lesson),
  );
}

/**
 * Whether a change is of a kind the subscriber wants. An edited entry counts
 * if either its old or its new kind is wanted: someone who only follows
 * cancellations still learns that one was withdrawn.
 */
function matchesGroups(change: Change, groups: readonly NotifyGroup[] | undefined) {
  if (!groups) {
    return true;
  }
  const types = change.kind === "changed" ? [change.entry.type, change.previous.type] : [change.entry.type];
  return types.some((type) => groups.includes(notifyGroupOf(type)));
}

/** "Heute", "Morgen" or "Mo., 12.10." */
function dayLabel(date: string, now: number) {
  return relativeDayLabel(date, now) ?? formatShortDate(date);
}

/** Texts from the plan are cut here: a notification has room for a few short lines. */
const MAX_TEXT = 40;

function shorten(text: string) {
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 1).trimEnd()}…` : text;
}

/**
 * The details that matter for a kind of change, not everything the plan
 * says: whose lesson is cancelled, who substitutes, the new room, what the
 * event is. Combined classes ("9AB") are left out, they only add noise.
 */
function details(entry: KeyedEntry) {
  const kind = getEntryKind(entry.type);
  const text = entry.text ? shorten(entry.text) : "";
  if (isOpenSubstitute(entry.substitute)) {
    return [entry.teacher, "Vertretung noch offen"];
  }
  switch (kind) {
    case "cancelled":
    case "self-study":
      return [entry.subject || entry.teacher, text];
    case "substitution":
    case "supervision":
      return [teacherLabel(entry)];
    case "room":
      return [roomLabel(entry.room), entry.subject || entry.teacher];
    case "exam":
      return [text || entry.subject || entry.teacher, roomLabel(entry.room)];
    case "moved":
    case "event":
      return [text || entry.subject || entry.teacher];
  }
}

/** "🔄 Vertretung · ROE → JUB"; for a teacher "Du vertrittst SVA · 5A · Raum 004". */
function describeShort(entry: KeyedEntry, type = displayType(entry.type), teacher?: string) {
  if (!teacher) {
    return [type, ...details(entry)].filter(Boolean).join(" · ");
  }
  const className = formatClassName(entry.className);
  const text = entry.text ? shorten(entry.text) : "";
  if (teacherDuty(entry, teacher) === "covers") {
    return [
      entry.teacher ? `Du vertrittst ${entry.teacher}` : "Du bist eingeteilt",
      // Not only a substitution: "Betreuung", "Klausur" …
      ...(type === "Vertretung" ? [] : [type]),
      className,
      roomLabel(entry.room),
      text,
    ].filter(Boolean).join(" · ");
  }
  const substitutes = entry.substitute && entry.substitute !== entry.teacher && entry.substitute !== teacher;
  return [
    type,
    className,
    substitutes ? (isOpenSubstitute(entry.substitute) ? "Vertretung noch offen" : `durch ${entry.substitute}`) : "",
    // Where matters only when the teacher is there themselves.
    substitutes ? "" : roomLabel(entry.room),
    text,
  ].filter(Boolean).join(" · ");
}

/** A change without lesson and day, e.g. ["❌", "Entfall statt Vertretung · RUK"]. */
function describeChange(change: Change, teacher?: string): [symbol: string, text: string] {
  switch (change.kind) {
    case "added":
      return [entrySymbol(change.entry), describeShort(change.entry, undefined, teacher)];
    case "changed":
      // The school has now set the room it had left open ("???"): said so
      // plainly instead of "Raumänderung statt Raumänderung".
      if (
        !teacher &&
        change.entry.type === change.previous.type &&
        isOpenRoom(change.previous.room) &&
        change.entry.room &&
        !isOpenRoom(change.entry.room)
      ) {
        const room = roomLabel(change.entry.room);
        return [
          entrySymbol(change.entry),
          [displayType(change.entry.type), `${room} steht fest`, ...details(change.entry).filter((item) => item !== room)]
            .filter(Boolean)
            .join(" · "),
        ];
      }
      return [
        entrySymbol(change.entry),
        describeShort(
          change.entry,
          displayType(change.entry.type) === displayType(change.previous.type)
            ? `${displayType(change.entry.type)} geändert`
            : `${displayType(change.entry.type)} statt ${displayType(change.previous.type)}`,
          teacher,
        ),
      ];
    case "removed": {
      if (teacher && teacherDuty(change.entry, teacher) === "covers") {
        // Someone else may take over, or the lesson is cancelled: only that
        // this teacher is free again is certain.
        return ["✅", ["Du bist nicht mehr eingeteilt", formatClassName(change.entry.className)].filter(Boolean).join(" · ")];
      }
      // A lesson that was off takes place after all: said so plainly (the old
      // "back to normal (cancellation withdrawn)" was a double negation).
      const kind = getEntryKind(change.entry.type);
      return kind === "cancelled" || kind === "self-study"
        ? ["✅", `Findet doch statt (war: ${displayType(change.entry.type)})`]
        : ["✅", `Wieder nach Plan (war: ${displayType(change.entry.type)})`];
    }
  }
}

/** One notification for all of a subscriber's changes found in one check. */
export function buildNotification(
  audience: string | Pick<Audience, "schoolClass" | "teacher">,
  changes: Change[],
  now: number,
): PushPayload {
  const { teacher } = typeof audience === "string" ? {} : audience;
  const name = typeof audience === "string" ? audience : audienceName(audience);
  const first = changes[0].entry;
  const target = changes.slice(0, MAX_LINES).find((change) => change.kind !== "removed")?.entry;
  const url = target ? notificationEntryUrl(target) : `/?day=${first.date}`;

  if (changes.length === 1) {
    return {
      title: `${name} · ${dayLabel(first.date, now)} ${lessonLabel(first.lesson)}`,
      body: describeChange(changes[0], teacher).join(" "),
      url,
      badgeCount: 1,
    };
  }

  // All on one day: the day goes into the title instead of every line.
  const oneDay = changes.every((change) => change.entry.date === first.date);
  const lines = changes.slice(0, MAX_LINES).map((change) => {
    const [symbol, text] = describeChange(change, teacher);
    const lesson = lessonLabel(change.entry.lesson);
    return `${symbol} ${oneDay ? lesson : `${dayLabel(change.entry.date, now)} ${lesson}`}: ${text}`;
  });
  const rest = changes.length - MAX_LINES;
  return {
    title: oneDay
      ? `${name} · ${dayLabel(first.date, now)}: ${changes.length} Änderungen`
      : `${name}: ${changes.length} Änderungen`,
    body: [...lines, ...(rest > 0 ? [`… und ${rest} weitere`] : [])].join("\n"),
    url,
    badgeCount: changes.length,
  };
}

/** No notifications at night; changes found then are sent in the morning. */
export const QUIET_FROM_HOUR = 21;
export const QUIET_UNTIL_HOUR = 6;

export function isQuietTime(now: number) {
  const hour = schoolHour(now);
  return hour >= QUIET_FROM_HOUR || hour < QUIET_UNTIL_HOUR;
}

/** Evening summaries go out from the earliest time to choose until the quiet time. */
export function isSummaryTime(now: number) {
  return schoolMinutes(now) >= timeToMinutes(EVENING_SUMMARY_TIMES[0]) && schoolHour(now) < QUIET_FROM_HOUR;
}

/** Morning summaries go out from the earliest time to choose until 8 h. */
export const MORNING_SUMMARY_UNTIL_HOUR = 8;

export function isMorningSummaryTime(now: number) {
  return (
    schoolMinutes(now) >= timeToMinutes(MORNING_SUMMARY_TIMES[0]) && schoolHour(now) < MORNING_SUMMARY_UNTIL_HOUR
  );
}

/** The times among `times` that have come already today. */
export function reachedTimes<T extends string>(times: readonly T[], now: number) {
  return times.filter((time) => timeToMinutes(time) <= schoolMinutes(now));
}

/** The plan's day `offset` days from today, if it is a school day (Mon–Fri). */
function schoolDayInPlan(planDates: readonly string[], now: number, offset: number) {
  const today = schoolToday(now);
  const date = planDates.find((planDate) => daysBetween(today, planDate) === offset);
  if (!date) {
    return null;
  }
  const weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
  return weekday === 0 || weekday === 6 ? null : date;
}

/**
 * The day an evening summary is about: tomorrow, if it is a school day
 * (Mon–Fri) and the school has already published its plan. Otherwise null,
 * e.g. on Friday and Saturday evenings or in the holidays.
 */
export function summaryDate(planDates: readonly string[], now: number) {
  return schoolDayInPlan(planDates, now, 1);
}

/** The day a morning summary is about: today, if it is a school day in the plan. */
export function morningSummaryDate(planDates: readonly string[], now: number) {
  return schoolDayInPlan(planDates, now, 0);
}

/** "5A · Morgen: 2 Änderungen" with one line per change, or "keine Änderungen" (also for today). */
export function buildSummary(
  audience: Audience,
  entries: readonly KeyedEntry[],
  date: string,
  now: number,
): PushPayload {
  const name = audienceName(audience);
  // The same row on two pages is one change (as for the notifications).
  const unique = [...new Map(entries.map((entry) => [entryKey(entry), entry])).values()];
  const own = unique
    .filter(
      (entry) =>
        entry.date === date && isFor(entry, audience),
    )
    .sort((left, right) => lessonStart(left.lesson) - lessonStart(right.lesson));
  const day = dayLabel(date, now);
  const url = `/?day=${date}`;
  // Morning and evening apart: the morning one must not silently replace
  // last evening's (a replaced notification makes no sound on Android).
  const tag = `kag-summary-${schoolHour(now) < 12 ? "morning" : "evening"}-${date}`;

  if (own.length === 0) {
    return { title: `${name} · ${day}`, body: "Keine Änderungen eingetragen.", url, tag };
  }

  const lines = own
    .slice(0, MAX_LINES)
    .map((entry) => `${entrySymbol(entry)} ${lessonLabel(entry.lesson)}: ${describeShort(entry, undefined, audience.teacher)}`);
  const rest = own.length - MAX_LINES;
  return {
    title: `${name} · ${day}: ${own.length === 1 ? "1 Änderung" : `${own.length} Änderungen`}`,
    body: [...lines, ...(rest > 0 ? [`… und ${rest} weitere`] : [])].join("\n"),
    url: notificationEntryUrl(own[0]),
    tag,
    badgeCount: own.length,
    badgeMode: "set",
  };
}
