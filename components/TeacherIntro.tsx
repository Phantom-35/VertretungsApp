import { useEffect, useRef, useSyncExternalStore } from "react";

/** Set once the note about the teacher version was seen ("Zurücksetzen" removes it). */
const TEACHER_INTRO_KEY = "kag:teacher-intro";

let memorySeen = false;
const listeners = new Set<() => void>();

function seen() {
  try {
    return memorySeen || localStorage.getItem(TEACHER_INTRO_KEY) !== null;
  } catch {
    return memorySeen;
  }
}

/** Also after the introduction, which offers the teacher version itself. */
export function markTeacherIntroSeen() {
  memorySeen = true;
  try {
    localStorage.setItem(TEACHER_INTRO_KEY, "1");
  } catch {
    // Kept in memory for this visit.
  }
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Says once, over everything, that there is a teacher version now. */
export function TeacherIntro({ ready, onSwitch }: { ready: boolean; onSwitch: () => void }) {
  // Only the device knows whether it was seen: never in the server-rendered page.
  const done = useSyncExternalStore(subscribe, seen, () => true);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const open = ready && !done;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (open && dialog && !dialog.open) {
      dialog.showModal();
      dialog.focus({ preventScroll: true });
    } else if (!open && dialog?.open) {
      dialog.close();
    }
  }, [open]);

  return (
    <dialog
      ref={dialogRef}
      tabIndex={-1}
      aria-labelledby="teacher-intro-title"
      // Escape, the back button, or any other way of closing: seen. Not when
      // the app itself closes it for something else on screen.
      onClose={() => {
        if (open) markTeacherIntroSeen();
      }}
      className="room-offer fixed inset-0 m-auto h-fit max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-sm overflow-y-auto overscroll-contain rounded-[1.75rem] border border-line bg-background p-0 text-foreground shadow-[0_24px_60px_rgba(18,41,39,0.3)] outline-none backdrop:bg-black/45"
    >
      {open ? (
        <div className="p-5">
          <p className="text-xs font-semibold uppercase tracking-[0.16em] text-accent-strong">Neu</p>
          <h2 id="teacher-intro-title" className="mt-1 text-2xl font-semibold tracking-[-0.03em]">
            Jetzt auch für Lehrkräfte
          </h2>
          <p className="mt-2 text-sm leading-6 text-muted">
            Lehrkräfte können ihr Kürzel wählen und sehen dann, wen sie vertreten und welche ihrer Stunden sich ändern, auch
            mit Benachrichtigungen.
          </p>
          <p className="mt-3 rounded-2xl border border-line bg-card px-3.5 py-2.5 text-sm leading-6 text-foreground">
            <span className="font-semibold">Du bist Schülerin oder Schüler?</span> Für dich bleibt alles, wie es ist.
          </p>
          <div className="mt-5 flex flex-col gap-2">
            <button
              type="button"
              onClick={markTeacherIntroSeen}
              className="rounded-full bg-accent px-5 py-3 text-sm font-semibold text-white transition active:scale-[0.98]"
            >
              Alles klar
            </button>
            <button
              type="button"
              onClick={() => {
                markTeacherIntroSeen();
                onSwitch();
              }}
              className="rounded-full border border-line bg-surface px-5 py-3 text-sm font-semibold text-accent-strong transition active:scale-[0.98]"
            >
              Ich bin Lehrkraft
            </button>
          </div>
          <p className="mt-3 text-center text-xs leading-5 text-muted">
            Später findest du sie in den Einstellungen. Zum Weitersagen: vertretung-kag.vercel.app/lehrer
          </p>
        </div>
      ) : null}
    </dialog>
  );
}
