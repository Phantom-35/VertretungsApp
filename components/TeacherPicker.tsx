import { useEffect, useState, type FormEvent } from "react";
import { normalizeTeacher } from "@/lib/entries";
import { teacherChoices } from "@/lib/teachers";

const OTHER = "other";

/** Choosing one's own abbreviation: from the list, or typed in if it is missing. */
export function TeacherPicker({ id, value, onChange }: {
  id: string;
  value: string | null;
  onChange: (teacher: string) => void;
}) {
  // The built-in list at once (also offline); those found in the plan join it.
  const [choices, setChoices] = useState<string[]>(() => teacherChoices());
  const [typing, setTyping] = useState(false);
  const [draft, setDraft] = useState("");
  const [invalid, setInvalid] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/teachers")
      .then(async (response) => (await response.json()) as { teachers?: unknown })
      .then(({ teachers }) => {
        if (!cancelled && Array.isArray(teachers) && teachers.length > 0) {
          setChoices(teacherChoices(teachers.filter((item) => typeof item === "string")));
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const teacher = normalizeTeacher(draft);
    if (!teacher) {
      setInvalid(true);
      return;
    }
    onChange(teacher);
    setTyping(false);
    setDraft("");
  };

  return (
    <div className="space-y-2">
      <div className="relative">
        <label htmlFor={id} className="sr-only">
          Mein Kürzel
        </label>
        <select
          id={id}
          value={typing ? OTHER : (value ?? "")}
          onChange={(event) => {
            const other = event.target.value === OTHER;
            setTyping(other);
            setInvalid(false);
            if (!other) onChange(event.target.value);
          }}
          className="w-full appearance-none rounded-2xl border border-line bg-card px-4 py-3 pr-11 text-base font-semibold text-foreground outline-none focus:border-accent/35 focus:ring-4 focus:ring-accent/10"
        >
          {!value ? (
            <option value="" disabled>
              Kürzel auswählen …
            </option>
          ) : null}
          {/* Typed in and not in the list: still shown as chosen. */}
          {value && !choices.includes(value) ? <option value={value}>{value}</option> : null}
          {choices.map((code) => (
            <option key={code} value={code}>
              {code}
            </option>
          ))}
          <option value={OTHER}>Nicht dabei? Selbst eingeben …</option>
        </select>
        <svg
          aria-hidden
          viewBox="0 0 20 20"
          className="pointer-events-none absolute right-4 top-1/2 size-5 -translate-y-1/2 text-muted"
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="m5 8 5 5 5-5" />
        </svg>
      </div>
      {typing ? (
        <form onSubmit={submit} className="flex gap-2">
          <label htmlFor={`${id}-input`} className="sr-only">
            Kürzel eingeben
          </label>
          <input
            id={`${id}-input`}
            value={draft}
            onChange={(event) => {
              setDraft(event.target.value);
              setInvalid(false);
            }}
            maxLength={4}
            autoCapitalize="characters"
            autoComplete="off"
            placeholder="Dein Kürzel"
            aria-invalid={invalid}
            aria-describedby={invalid ? `${id}-error` : undefined}
            className="min-w-0 flex-1 rounded-xl border border-line bg-surface px-3 py-2 text-sm font-semibold uppercase text-foreground outline-none placeholder:font-normal placeholder:normal-case placeholder:text-muted focus:border-accent/35 focus:ring-4 focus:ring-accent/10"
          />
          <button type="submit" className="shrink-0 rounded-xl bg-accent px-4 py-2 text-sm font-semibold text-white">
            Übernehmen
          </button>
        </form>
      ) : null}
      {invalid ? (
        <p id={`${id}-error`} className="text-xs text-warn">
          Bitte ein Kürzel aus 2–4 Buchstaben eingeben.
        </p>
      ) : null}
    </div>
  );
}
