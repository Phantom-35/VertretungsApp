import { normalizeTeacher } from "@/lib/entries";

/**
 * Abbreviations the operator took out of the teacher version, e.g. after an
 * objection: BLOCKED_TEACHERS in Vercel ("ABC, XYZ"), so that they stay out of
 * the code and its history. Server only. The plan itself is not touched.
 */
function parseBlocked(value = process.env.BLOCKED_TEACHERS ?? "") {
  // Typed on a phone or copied: "ö" may arrive as "o" with a separate accent.
  const items = value.normalize("NFC").split(/[\s,;]+/).filter(Boolean);
  const codes = items.map(normalizeTeacher).filter((code): code is string => code !== null);
  return { codes: [...new Set(codes)], unreadable: items.length - codes.length };
}

export const blockedTeachers = () => parseBlocked().codes;

/** For /api/health: only how many, and whether something was mistyped. */
export function blockedTeachersNote() {
  const { codes, unreadable } = parseBlocked();
  if (codes.length + unreadable === 0) {
    return null;
  }
  return `Gesperrte Kürzel: ${codes.length}.${
    unreadable > 0 ? ` Nicht lesbare Angaben in BLOCKED_TEACHERS: ${unreadable} (Beispiel: ABC, XYZ).` : ""
  }`;
}
