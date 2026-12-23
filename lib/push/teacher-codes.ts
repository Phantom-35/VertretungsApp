import type { TellMaintainer } from "@/lib/alert";
import type { PushStore } from "@/lib/push/store";
import { blockedTeachers } from "@/lib/blocked-teachers";
import { isKnownTeacher, isNoTeacher, teacherCodes } from "@/lib/teachers";
import { daysBetween } from "@/lib/time";
import type { SubstitutionEntry } from "@/lib/types";

/** Abbreviations found in the plan (JSON `CodeState`); no names, nothing about users. */
export const TEACHER_CODES_META = "teacher-codes";
const FORGET_AFTER_DAYS = 60;
/** Far more than a school gets; protects the list if the columns ever shift. */
const MAX_ADDED = 40;
const MAX_WAITING = 60;

type CodeState = {
  /** Accepted: offered in the app. */
  added: string[];
  /** Seen on one day so far: code -> plan day. */
  waiting: Record<string, string>;
  /** Accepted, but the maintainer could not be told yet. */
  untold: string[];
};

/** No person, or blocked by the operator: never picked up. */
const isLeftOut = (code: string) => isNoTeacher(code) || blockedTeachers().includes(code);

const isStringList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

function parseState(value: string | null): CodeState {
  try {
    const state = JSON.parse(value ?? "null") as Partial<CodeState> | null;
    return {
      added: isStringList(state?.added) ? state.added : [],
      waiting: state?.waiting && typeof state.waiting === "object" ? state.waiting : {},
      untold: isStringList(state?.untold) ? state.untold : [],
    };
  } catch {
    return { added: [], waiting: {}, untold: [] };
  }
}

/** The abbreviations picked up from the plan so far. */
export async function foundTeachers(store: Pick<PushStore, "getMeta">) {
  return parseState(await store.getMeta(TEACHER_CODES_META)).added.filter((code) => !isLeftOut(code));
}

/**
 * Looks for abbreviations the app does not know yet. One found on two
 * different plan days (a typo is not a new teacher) joins the list, and the maintainer hears about it once.
 */
export async function collectTeacherCodes(
  store: PushStore,
  entries: readonly Pick<SubstitutionEntry, "date" | "teacher" | "substitute">[],
  today: string,
  tell: TellMaintainer,
) {
  const stored = await store.getMeta(TEACHER_CODES_META);
  const state = parseState(stored);
  const waiting = Object.fromEntries(
    Object.entries(state.waiting).filter(
      ([code, day]) =>
        daysBetween(day, today) <= FORGET_AFTER_DAYS && !isKnownTeacher(code) && !isLeftOut(code),
    ),
  );
  const added = state.added.filter((code) => !isKnownTeacher(code) && !isLeftOut(code));
  let untold = state.untold.filter((code) => added.includes(code));

  for (const entry of entries) {
    if (!entry.date) continue;
    for (const code of [...teacherCodes(entry.teacher), ...teacherCodes(entry.substitute)]) {
      if (isKnownTeacher(code) || isLeftOut(code) || added.includes(code)) continue;
      const first = waiting[code];
      if (!first) {
        if (Object.keys(waiting).length < MAX_WAITING) waiting[code] = entry.date;
      } else if (first !== entry.date && added.length < MAX_ADDED) {
        added.push(code);
        untold.push(code);
        delete waiting[code];
      }
    }
  }

  // Saved before telling: the list must not depend on the message.
  const save = async (next: CodeState, before: string | null) => {
    const value = JSON.stringify(next);
    if (value !== before) await store.setMeta(TEACHER_CODES_META, value);
    return value;
  };
  if (stored === null && added.length === 0 && Object.keys(waiting).length === 0) {
    return [];
  }
  const saved = await save({ added, waiting, untold }, stored);
  if (untold.length > 0) {
    const sent = await tell(
      `${untold.length === 1 ? "Neues Kürzel" : "Neue Kürzel"} im Plan: ${untold.join(", ")}. Ab jetzt in der Lehrerversion wählbar. Stimmt eines nicht, in Vercel unter BLOCKED_TEACHERS sperren.`,
      "reminder",
    );
    if (sent) {
      untold = [];
      await save({ added, waiting, untold }, saved);
    }
  }
  return added;
}
