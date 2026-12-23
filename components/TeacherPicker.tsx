import { useState, type FormEvent } from "react";
import { useTeacherCodes } from "@/hooks/useTeacherCodes";
import { normalizeTeacher } from "@/lib/entries";
import { BLOCKED_TEACHER_TEXT } from "@/lib/teachers";

const OTHER = "other";

/** Choosing one's own abbreviation: from the list, or typed in if it is missing. */
export function TeacherPicker({ id, value, onChange }: {
  id: string;
  value: string | null;
  onChange: (teacher: string) => void;
}) {
  const { choices, blocked } = useTeacherCodes(true);
  const chosen = value && !blocked.includes(value) ? value : null;
  const [typing, setTyping] = useState(false);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const teacher = normalizeTeacher(draft);
    if (!teacher || blocked.includes(teacher)) {
      setError(teacher ? BLOCKED_TEACHER_TEXT : "Bitte ein Kürzel aus 2–4 Buchstaben eingeben.");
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
          value={typing ? OTHER : (chosen ?? "")}
          onChange={(event) => {
            const other = event.target.value === OTHER;
            setTyping(other);
            setError(null);
            if (!other) onChange(event.target.value);
          }}
          className="w-full appearance-none rounded-2xl border border-line bg-card px-4 py-3 pr-11 text-base font-semibold text-foreground outline-none focus:border-accent/35 focus:ring-4 focus:ring-accent/10"
        >
          {!chosen ? (
            <option value="" disabled>
              {choices ? "Kürzel auswählen …" : "Wird geladen …"}
            </option>
          ) : null}
          {/* Typed in and not in the list: still shown as chosen. */}
          {chosen && !choices?.includes(chosen) ? <option value={chosen}>{chosen}</option> : null}
          {choices?.map((code) => (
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
              setError(null);
            }}
            maxLength={4}
            autoCapitalize="characters"
            autoComplete="off"
            placeholder="Dein Kürzel"
            aria-invalid={error !== null}
            aria-describedby={error ? `${id}-error` : undefined}
            className="min-w-0 flex-1 rounded-xl border border-line bg-surface px-3 py-2 text-sm font-semibold uppercase text-foreground outline-none placeholder:font-normal placeholder:normal-case placeholder:text-muted focus:border-accent/35 focus:ring-4 focus:ring-accent/10"
          />
          <button type="submit" className="shrink-0 rounded-xl bg-accent px-4 py-2 text-sm font-semibold text-white">
            Übernehmen
          </button>
        </form>
      ) : null}
      {error ? (
        <p id={`${id}-error`} className="text-xs text-warn">
          {error}
        </p>
      ) : null}
    </div>
  );
}
