import { useEffect, useRef, useState } from "react";
import { FindRoomButton, useRoomsOnPlan } from "@/components/RoomText";
import {
  displayType,
  entryKindHints,
  formatClassName,
  formatLesson,
  getEntryKind,
  isOpenRoom,
  isOpenSubstitute,
  spokenLesson,
  type EntryKind,
} from "@/lib/entries";
import type { SubstitutionEntry } from "@/lib/types";
import { planEntryTarget, planSlotTarget } from "@/lib/plan-target";

type SubstitutionCardProps = {
  entry: SubstitutionEntry;
  /** Shown when the entry targets a group like "6ABCD" instead of just the class. */
  showClassName: boolean;
  /** Teacher version: the class matters most, on a line of its own. */
  classLine?: boolean;
  /** Added or changed since the user last opened the app. */
  isNew?: boolean;
  /** Smaller, for days with many changes. */
  compact?: boolean;
  /** The "Neu" badge was on screen long enough and has faded out. */
  onNewSeen?: () => void;
  /** Today's lesson is already over: paler, without its colours. */
  over?: boolean;
};

/** How long a "Neu" badge stays once it is fully on screen. */
const NEW_VISIBLE_MS = 8_000;

/**
 * "Neu", fading out once it has been fully on screen for a few seconds while
 * the app is in front. Scrolled partly away, the app in the background or
 * covered by the settings, the time starts anew.
 */
function NewBadge({ onSeen }: { onSeen?: () => void }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [fading, setFading] = useState(false);
  // The latest callback, without restarting the timer on every render.
  const onSeenRef = useRef(onSeen);
  useEffect(() => {
    onSeenRef.current = onSeen;
  }, [onSeen]);

  useEffect(() => {
    const badge = ref.current;
    if (!badge || typeof IntersectionObserver === "undefined") {
      return;
    }
    let timer: number | undefined;
    let fullyOnScreen = false;
    const done = () => {
      // Without animations it simply goes away.
      if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        onSeenRef.current?.();
      } else {
        setFading(true);
      }
    };
    // The settings or the introduction cover the cards: not seen then.
    const covered = () => document.querySelector("dialog[open]") !== null;
    const update = () => {
      if (fullyOnScreen && document.visibilityState === "visible" && !covered()) {
        timer ??= window.setTimeout(done, NEW_VISIBLE_MS);
      } else {
        window.clearTimeout(timer);
        timer = undefined;
      }
    };
    const observer = new IntersectionObserver(
      ([entry]) => {
        fullyOnScreen = entry.intersectionRatio >= 0.99;
        update();
      },
      // Also told when it goes from fully to partly visible.
      { threshold: [0, 1] },
    );
    observer.observe(badge);
    document.addEventListener("visibilitychange", update);
    // A dialog opening or closing pauses or resumes the time.
    const dialogs = new MutationObserver(update);
    dialogs.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["open"] });
    return () => {
      observer.disconnect();
      dialogs.disconnect();
      document.removeEventListener("visibilitychange", update);
      window.clearTimeout(timer);
    };
  }, []);

  return (
    <span
      ref={ref}
      onTransitionEnd={(event) => {
        if (fading && event.propertyName === "opacity") {
          onSeenRef.current?.();
        }
      }}
      className={`rounded-full bg-accent px-2 py-0.5 text-[0.68rem] font-bold uppercase tracking-[0.08em] text-white motion-safe:transition-opacity motion-safe:duration-700 ${
        fading ? "opacity-0" : ""
      }`}
    >
      Neu
    </span>
  );
}

export const kindStyles: Record<EntryKind, string> = {
  cancelled: "bg-warn-soft text-warn border-warn/15",
  "self-study": "bg-warn-soft text-warn border-warn/15",
  exam: "bg-[#ece6f7] text-[#5b3f8f] border-[#5b3f8f]/15 dark:bg-[#2b2540] dark:text-[#cdb9f2] dark:border-[#cdb9f2]/20",
  event: "bg-[#e3eef9] text-[#2c5a86] border-[#2c5a86]/15 dark:bg-[#1d2c3d] dark:text-[#a9cdf2] dark:border-[#a9cdf2]/20",
  moved: "bg-[#e8e7f8] text-[#3f3d8f] border-[#3f3d8f]/15 dark:bg-[#26264a] dark:text-[#c3c1f5] dark:border-[#c3c1f5]/20",
  supervision: "bg-[#eef0e0] text-[#58602a] border-[#58602a]/15 dark:bg-[#2b2f1c] dark:text-[#d3db9c] dark:border-[#d3db9c]/20",
  room: "bg-surface-muted text-foreground/80 border-line",
  substitution: "bg-accent-soft text-accent-strong border-accent/10",
};

function TeacherLine({ teacher, substitute }: { teacher: string; substitute: string }) {
  if (!teacher && !substitute) {
    return null;
  }

  // "???" in the plan: the lesson takes place, but nobody has been found yet.
  if (isOpenSubstitute(substitute)) {
    return (
      <p className="text-sm text-foreground">
        <span className="text-muted">Lehrkraft </span>
        {teacher ? (
          <>
            <span className="text-muted line-through">{teacher}</span>
            <span aria-hidden className="px-1 text-muted">
              →
            </span>
            <span className="sr-only"> wird vertreten durch </span>
          </>
        ) : null}
        <span className="font-semibold text-warn">noch offen</span>
      </p>
    );
  }

  if (!substitute || substitute === teacher) {
    return (
      <p className="text-sm text-foreground">
        <span className="text-muted">Lehrkraft </span>
        {substitute ? (
          <span className="font-semibold">{substitute}</span>
        ) : (
          <>
            <span className="font-semibold text-muted line-through">{teacher}</span>
            {/* Screen readers do not announce the strike-through. */}
            <span className="sr-only"> (abwesend)</span>
          </>
        )}
      </p>
    );
  }

  return (
    <p className="text-sm text-foreground">
      <span className="text-muted">Lehrkraft </span>
      {teacher ? (
        <>
          <span className="text-muted line-through">{teacher}</span>
          <span aria-hidden className="px-1 text-muted">
            →
          </span>
          <span className="sr-only"> wird vertreten durch </span>
        </>
      ) : null}
      <span className="font-semibold">{substitute}</span>
    </p>
  );
}

export function SubstitutionCard({
  entry,
  showClassName,
  classLine = false,
  isNew = false,
  compact = false,
  onNewSeen,
  over = false,
}: SubstitutionCardProps) {
  const kind = getEntryKind(entry.type);
  const hint = entryKindHints[kind];
  const roomsOnPlan = useRoomsOnPlan(entry.room);
  // A cancelled lesson is what students look for first: make it stand out.
  const cancelled = kind === "cancelled";

  return (
    <article
      tabIndex={-1}
      data-plan-entry={planEntryTarget(entry)}
      data-plan-date={entry.date}
      data-plan-slot={planSlotTarget(entry)}
      data-new-entry={isNew || undefined}
      // Over: grey and flat instead of faded, so the text keeps its contrast.
      className={`flex border bg-[linear-gradient(180deg,var(--entry-from),var(--entry-to))] transition-[filter,box-shadow,border-color] duration-700 ${
        compact ? "gap-3 rounded-[1.3rem] p-3" : "gap-4 rounded-[1.6rem] p-4"
      } ${
        over
          ? "border-line shadow-none grayscale"
          : `${compact ? "shadow-[0_10px_24px_rgba(18,41,39,0.07)]" : "shadow-[0_18px_40px_rgba(18,41,39,0.08)]"} ${
              cancelled ? "border-warn/40" : "border-edge"
            }`
      }`}
    >
      <div
        className={`flex shrink-0 flex-col items-center justify-center ${
          compact ? "w-13 rounded-[0.95rem] py-2" : "w-16 rounded-[1.15rem] py-3"
        } ${cancelled ? "bg-warn-soft text-warn" : "bg-accent-soft/70 text-accent-strong"}`}
      >
        <span className="sr-only">{spokenLesson(entry.lesson)}</span>
        <span aria-hidden className="text-[0.62rem] font-semibold uppercase tracking-[0.18em]">
          Std.
        </span>
        <span
          aria-hidden
          className={`mt-0.5 font-semibold tracking-[-0.04em] ${compact ? "text-xl" : "text-2xl"} ${
            cancelled ? "line-through decoration-2" : ""
          }`}
        >
          {entry.lesson ? formatLesson(entry.lesson) : "?"}
        </span>
      </div>

      <div className={`min-w-0 flex-1 ${compact ? "space-y-1" : "space-y-2"}`}>
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${kindStyles[kind]}`}
          >
            {displayType(entry.type)}
          </span>
          {isNew ? <NewBadge onSeen={onNewSeen} /> : null}
          {over ? <span className="text-xs font-medium text-muted">vorbei</span> : null}
          {showClassName && !classLine ? (
            <span className="text-xs font-medium text-muted">
              {entry.className ? formatClassName(entry.className) : "ohne Klasse im Plan"}
            </span>
          ) : null}
        </div>

        {hint ? (
          <p
            className={`text-sm ${cancelled ? "font-semibold text-warn" : "font-medium text-foreground"}`}
          >
            {hint}
          </p>
        ) : null}

        {classLine && entry.className ? (
          <p className="text-sm text-foreground">
            <span className="text-muted">Klasse </span>
            <span className="font-semibold">{formatClassName(entry.className)}</span>
          </p>
        ) : null}

        {entry.subject ? (
          <p className="text-sm text-foreground">
            <span className="text-muted">Fach </span>
            <span className="font-semibold">{entry.subject}</span>
          </p>
        ) : null}

        <TeacherLine teacher={entry.teacher} substitute={entry.substitute} />

        {entry.room ? (
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <p className="text-sm text-foreground">
              <span className="text-muted">Raum </span>
              {/* "???" in the plan: where the lesson takes place is not decided yet. */}
              {isOpenRoom(entry.room) ? (
                <span className="font-semibold text-warn">noch offen</span>
              ) : (
                <span className="font-semibold">{entry.room}</span>
              )}
            </p>
            {roomsOnPlan.length > 0 ? <FindRoomButton rooms={roomsOnPlan} /> : null}
          </div>
        ) : null}

        {entry.text ? (
          <p className="rounded-xl bg-background-soft px-3 py-2 text-sm leading-5 text-foreground">
            {entry.text}
          </p>
        ) : null}
      </div>
    </article>
  );
}
