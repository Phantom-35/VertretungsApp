import { useEffect, useState } from "react";
import { teacherChoices } from "@/lib/teachers";

type TeacherCodes = {
  /** Null while loading: the built-in list could offer a blocked one. */
  choices: string[] | null;
  /** Taken out by the operator; also not to be typed in. */
  blocked: string[];
};

const REQUEST_TIMEOUT_MS = 8_000;
const strings = (value: unknown) =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

/**
 * The abbreviations to choose from, and the blocked ones. The device compares
 * them itself: the own abbreviation is not sent to the server for this.
 * Offline the built-in list stands in, and what was known stays known.
 */
export function useTeacherCodes(active: boolean, version: string | null = null): TeacherCodes {
  const [codes, setCodes] = useState<TeacherCodes>({ choices: null, blocked: [] });

  useEffect(() => {
    if (!active) {
      return;
    }
    let cancelled = false;
    const keepOrBuiltIn = () =>
      setCodes((current) => (current.choices ? current : { ...current, choices: teacherChoices() }));
    fetch("/api/teachers", { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
      .then(async (response) => (await response.json()) as { teachers?: unknown; blocked?: unknown })
      .then((data) => {
        if (cancelled) return;
        const choices = strings(data.teachers);
        if (choices.length === 0) {
          keepOrBuiltIn();
        } else {
          setCodes({ choices, blocked: strings(data.blocked) });
        }
      })
      .catch(() => {
        if (!cancelled) keepOrBuiltIn();
      });
    return () => {
      cancelled = true;
    };
  }, [active, version]);

  return codes;
}
