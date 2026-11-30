import { entryKey, type KeyedEntry } from "@/lib/seen";
import { courseTeachers, timetableSlot } from "@/lib/entries";

/** Stable across uploads that move a row to another page. No row text in the URL. */
export function planEntryTarget(entry: KeyedEntry) {
  return hashTarget(entryKey(entry));
}

/** A different row for the same timetable slot can replace the notified row. */
export function planSlotTarget(entry: KeyedEntry) {
  const slot = timetableSlot(entry);
  const key = entry.className ? slot : `${slot}|${[...courseTeachers(entry)].sort().join(",")}`;
  return hashTarget(key);
}

export function notificationEntryUrl(entry: KeyedEntry) {
  return `/?day=${entry.date}&eintrag=${planEntryTarget(entry)}&stunde=${planSlotTarget(entry)}`;
}

function hashTarget(key: string) {
  let first = 0x811c9dc5;
  let second = 0x9e3779b9;
  for (let index = 0; index < key.length; index += 1) {
    const unit = key.charCodeAt(index);
    first = Math.imul(first ^ unit, 0x01000193);
    second = Math.imul(second ^ unit, 0x85ebca77);
  }
  return [first, second].map((part) => (part >>> 0).toString(16).padStart(8, "0")).join("");
}

export const isPlanEntryTarget = (value: string | null): value is string =>
  value !== null && /^[a-f0-9]{16}$/.test(value);
