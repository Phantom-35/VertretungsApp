import { Fragment, type ReactNode } from "react";
import type { SupervisionState } from "@/hooks/useSupervisions";
import { breakLabel } from "@/lib/breaks";
import { formatTimestamp } from "@/lib/format";
import { SCHOOL_PLAN_FALLBACK_BASE_URL } from "@/lib/school";
import { BLOCKED_TEACHER_TEXT, teacherCodes, teacherDuty } from "@/lib/teachers";
import type { SubstitutionEntry } from "@/lib/types";

/** On the main page, in place of the class: whose plan this is, and changing it. */
export function TeacherCard({ teacher, onChange, children }: {
  teacher: string;
  onChange: () => void;
  children?: ReactNode;
}) {
  return (
    <section
      aria-label="Lehrerversion"
      className="rounded-[1.75rem] border border-line bg-card p-4 shadow-[0_18px_45px_rgba(18,41,39,0.08)]"
    >
      <div className="flex items-center justify-between gap-3">
        <p className="min-w-0">
          <span className="block text-xs font-semibold uppercase leading-4 tracking-[0.18em] text-muted">Lehrerversion</span>
          <span className="mt-1 block text-lg font-semibold text-foreground">Mein Kürzel: {teacher}</span>
        </p>
        <button
          type="button"
          onClick={onChange}
          aria-haspopup="dialog"
          className="tap-target shrink-0 rounded-full border border-line bg-surface px-3 py-1.5 text-xs font-semibold text-accent-strong"
        >
          Ändern
        </button>
      </div>
      {children}
    </section>
  );
}

/** In place of everything about the abbreviation, once the operator blocked it. */
export function BlockedTeacherCard({ onChange, onSwitchRole }: { onChange: () => void; onSwitchRole: () => void }) {
  return (
    <section
      aria-label="Lehrerversion"
      className="rounded-[1.75rem] border border-line bg-card p-5 shadow-[0_18px_45px_rgba(18,41,39,0.08)]"
    >
      <h2 className="text-lg font-semibold tracking-[-0.03em] text-foreground">{BLOCKED_TEACHER_TEXT}</h2>
      <p className="mt-2 text-sm leading-6 text-muted">
        Es wurde für die Lehrerversion gesperrt. Benachrichtigungen dafür kommen keine mehr. Der Plan für die Klassen ist
        weiter in der Schülerversion zu sehen.
      </p>
      <div className="mt-4 flex flex-col gap-2">
        <button
          type="button"
          onClick={onChange}
          aria-haspopup="dialog"
          className="rounded-full bg-accent px-5 py-3 text-sm font-semibold text-white transition active:scale-[0.98]"
        >
          Anderes Kürzel wählen
        </button>
        <button
          type="button"
          onClick={onSwitchRole}
          aria-haspopup="dialog"
          className="rounded-full border border-line bg-surface px-5 py-3 text-sm font-semibold text-accent-strong transition active:scale-[0.98]"
        >
          Zur Schülerversion wechseln
        </button>
      </div>
    </section>
  );
}

/**
 * The entries as cards; in the teacher version in two groups: whom the
 * teacher stands in for, and what changes in their own lessons.
 */
export function EntryGroups({ entries, teacher, heading: Heading, render }: {
  entries: SubstitutionEntry[];
  teacher: string | null;
  /** The level below the day: the phone view has no heading of its own for it. */
  heading: "h2" | "h3";
  render: (entry: SubstitutionEntry, index: number) => ReactNode;
}) {
  if (!teacher) {
    return entries.map(render);
  }
  const all = entries.map((entry, index) => ({ entry, index, duty: teacherDuty(entry, teacher) }));
  const groups = [
    { title: "Du vertrittst", items: all.filter((item) => item.duty === "covers") },
    { title: "Dein Unterricht ändert sich", items: all.filter((item) => item.duty !== "covers") },
  ];
  return groups
    .filter((group) => group.items.length > 0)
    .map((group) => (
      <Fragment key={group.title}>
        <Heading className="px-1 pt-1 text-base font-semibold tracking-[-0.02em] text-foreground">{group.title}</Heading>
        {group.items.map((item) => render(item.entry, item.index))}
      </Fragment>
    ));
}

/**
 * The stand-in website names no absent teacher (see lib/parser.ts): own
 * lessons cannot be found there, which must not look like "no changes".
 */
export function TeacherSourceNote({ sourceUrl }: { sourceUrl: string }) {
  return sourceUrl.startsWith(SCHOOL_PLAN_FALLBACK_BASE_URL) ? (
    <p className="rounded-[1.4rem] border border-warn/15 bg-warn-soft px-4 py-3 text-sm leading-6 text-warn">
      Der Plan kommt gerade von der Ersatzseite der Schule. Dort steht nicht, wessen Unterricht vertreten wird: Änderungen
      deiner eigenen Stunden können hier fehlen.
    </p>
  ) : null;
}

/** Break supervisions the teacher takes over on a day; without guarantee. */
export function SupervisionCard({ state, teacher, date, now, heading: Heading }: {
  heading: "h2" | "h3";
  state: SupervisionState;
  teacher: string;
  date: string;
  now: number | null;
}) {
  let content: ReactNode;
  let updated: string | null = null;
  if (state.status === "loading") {
    content = <p className="text-sm leading-6 text-muted">Wird geladen …</p>;
  } else if (state.status === "failed") {
    content = (
      <p className="text-sm leading-6 text-warn">
        Gerade nicht abrufbar. Bitte schau auf dem Aushang der Schule nach.
      </p>
    );
  } else if (!state.data.days.includes(date)) {
    content = <p className="text-sm leading-6 text-muted">Für diesen Tag gibt es noch keine Angaben.</p>;
  } else {
    updated = state.data.sourceUpdatedAt ? formatTimestamp(state.data.sourceUpdatedAt, now) : null;
    const own = state.data.entries
      .filter((entry) => entry.date === date && teacherCodes(entry.teacher).includes(teacher))
      .sort((left, right) => left.lesson.localeCompare(right.lesson, "de-DE", { numeric: true }));
    content =
      own.length > 0 ? (
        <ul className="space-y-1.5">
          {own.map((entry) => (
            <li key={`${entry.lesson}|${entry.place}`} className="text-sm leading-6 text-foreground">
              <span className="font-semibold">{breakLabel(entry.lesson)}</span>
              {entry.place ? <> · Bereich {entry.place}</> : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm leading-6 text-muted">Keine Vertretung für dich eingetragen.</p>
      );
  }
  return (
    <div role="group" aria-label="Pausenaufsicht" className="rounded-[1.4rem] border border-line bg-card px-4 py-3">
      <Heading className="text-base font-semibold tracking-[-0.02em] text-foreground">Pausenaufsicht</Heading>
      <div className="mt-1">{content}</div>
      <p className="mt-2 text-xs leading-5 text-muted">
        Ohne Gewähr, von der zweiten Seite der Schule{updated ? ` (Stand ${updated})` : ""}. Nur vertretene Aufsichten, ohne
        Benachrichtigung.
      </p>
    </div>
  );
}
