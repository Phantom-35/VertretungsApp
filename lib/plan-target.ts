import { entryKey, type KeyedEntry } from "@/lib/seen";

/** Stable across uploads that move a row to another page. No row text in the URL. */
export function planEntryTarget(entry: KeyedEntry) {
  const key = entryKey(entry);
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
