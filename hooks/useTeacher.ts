import { useCallback, useSyncExternalStore } from "react";
import { normalizeTeacher } from "@/lib/entries";

/**
 * The teacher version: set to the teacher's own abbreviation while it is in
 * use. The student's class and courses keep their own keys, so that switching
 * back brings everything back as it was.
 */
export const TEACHER_STORAGE_KEY = "kag:teacher";

// Fallback when localStorage is unavailable (e.g. private mode).
let memoryValue: string | null = null;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

function getSnapshot() {
  try {
    const stored = window.localStorage.getItem(TEACHER_STORAGE_KEY);
    return stored ? normalizeTeacher(stored) : memoryValue;
  } catch {
    return memoryValue;
  }
}

// Not known in the server-rendered page: only the device knows.
const getServerSnapshot = () => undefined;

function store(value: string | null) {
  const teacher = value === null ? null : normalizeTeacher(value);
  if (value !== null && !teacher) {
    return;
  }
  memoryValue = teacher;
  try {
    if (teacher) {
      window.localStorage.setItem(TEACHER_STORAGE_KEY, teacher);
    } else {
      window.localStorage.removeItem(TEACHER_STORAGE_KEY);
    }
  } catch {
    // Keep the in-memory value.
  }
  listeners.forEach((listener) => listener());
}

/** The teacher's abbreviation, null in the student version, undefined while not known yet. */
export function useTeacher() {
  const teacher = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  return [teacher, useCallback((value: string | null) => store(value), [])] as const;
}
