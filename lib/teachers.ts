import { courseTeachers, getEntryKind, normalizeTeacher } from "@/lib/entries";
import type { SubstitutionEntry } from "@/lib/types";

/**
 * The teachers' abbreviations to choose from (school year 2026/27), never
 * names. New ones that show up in the plan join by themselves (see
 * lib/push/teacher-codes.ts). Similar ones are different people: KÖH and KOE
 * are never merged.
 */
const KNOWN_TEACHERS = (
  "AZZ BAB BAU BEC BOE BRA BRD CEL DER DIN DUX EIL FCH FER FIS GOT GRO HAN HAP HÄR HDM HEK HIR HNS HOZ HPT HSR HÜN " +
  "JUB JUL JUN JUP KAS KER KIN KLÜ KOC KOE KÖH KRM KRP KRT KSP LIT MAS MEN MER MOC MRK NEB OST PRI RDM REN RIN " +
  "ROH ROU RTZ RUK SCH SKA SKI SLA SMI SNE SRD STN SUW SVA TRI WAS WIS WOR"
).split(" ");

/** Said by the server and shown in the app for one the operator blocked. */
export const BLOCKED_TEACHER_TEXT = "Dieses Kürzel ist nicht verfügbar.";

/**
 * Never offered: these look like an abbreviation but are no person. Real ones
 * are blocked in Vercel instead (see lib/blocked-teachers.ts).
 */
const NOT_TEACHERS = new Set(["EF", "EVA", "AG", "AGS", "ABI", "FREI", "KAG", "OGS", "TEAM"]);

export const isNoTeacher = (code: string) => NOT_TEACHERS.has(code);
export const isKnownTeacher = (code: string) => KNOWN_TEACHERS.includes(code);

/** All abbreviations to choose from, with those found in the plan, sorted. */
export function teacherChoices(found: readonly string[] = []) {
  const valid = found.filter((code) => normalizeTeacher(code) === code && !isNoTeacher(code));
  return [...new Set([...KNOWN_TEACHERS, ...valid])].sort((left, right) => left.localeCompare(right, "de-DE"));
}

/** "SMI, SUW" -> ["SMI", "SUW"]; words in lower case ("noch offen") are no abbreviations. */
export function teacherCodes(value: string) {
  return value.split(/[^\p{L}]+/u).filter((token) => normalizeTeacher(token) === token);
}

type TeacherEntry = Pick<SubstitutionEntry, "type" | "substitute" | "teacher" | "text">;

/**
 * What an entry means for a teacher: they stand in for someone ("covers"),
 * their own lesson changes ("own"), or nothing (null). An event names the
 * same people in both columns: that is their own.
 */
export function teacherDuty(entry: TeacherEntry, teacher: string): "covers" | "own" | null {
  if (teacherCodes(entry.teacher).includes(teacher)) {
    return "own";
  }
  // Exams name the teacher only in the course ("Q1 S GK RUK").
  if (!entry.teacher && courseTeachers(entry).includes(teacher)) {
    return "own";
  }
  if (!teacherCodes(entry.substitute).includes(teacher)) {
    return null;
  }
  // Without an absent teacher, a new room, time or event is their own lesson.
  return !entry.teacher && ["room", "moved", "event"].includes(getEntryKind(entry.type)) ? "own" : "covers";
}

export const entryForTeacher = (entry: TeacherEntry, teacher: string) => teacherDuty(entry, teacher) !== null;
