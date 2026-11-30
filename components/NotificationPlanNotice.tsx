import { useEffect, useRef } from "react";
import type { NotificationNotice } from "@/hooks/usePlanJump";

const copy = {
  changed: {
    title: "Vertretung geändert",
    description: "Seit der Benachrichtigung hat sich der Eintrag geändert. Du kannst dir den aktuellen Eintrag ansehen.",
  },
  missing: {
    title: "Eintrag nicht mehr im Plan",
    description: "Der Eintrag aus dieser Benachrichtigung ist im aktuellen Plan nicht mehr zu finden.",
  },
  uncertain: {
    title: "Eintrag nicht sicher gefunden",
    description: "Die App kann gerade nicht sicher sagen, was aus dem Eintrag geworden ist. Schau im Plan nach.",
  },
};

export function NotificationPlanNotice({ notice, onClose, onJump }: {
  notice: NotificationNotice;
  onClose: () => void;
  onJump: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  const { title, description } = copy[notice.kind];

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="notification-plan-title"
      aria-describedby="notification-plan-description"
      onClose={onClose}
      className="fixed inset-0 m-auto h-fit max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-sm overflow-y-auto overscroll-contain rounded-[1.75rem] border border-line bg-background p-5 text-foreground shadow-[0_24px_60px_rgba(18,41,39,0.3)] backdrop:bg-black/45"
    >
      <h2 id="notification-plan-title" className="text-xl font-semibold tracking-[-0.03em]">{title}</h2>
      <p id="notification-plan-description" className="mt-2 text-sm leading-6 text-muted">{description}</p>
      <div className="mt-5 flex flex-col gap-2">
        {notice.kind === "changed" ? (
          <button
            type="button"
            className="rounded-full bg-accent px-5 py-3 text-sm font-semibold text-white"
            onClick={() => {
              dialogRef.current?.close();
              onJump();
              onClose();
            }}
          >
            Zur Änderung
          </button>
        ) : null}
        <button
          type="button"
          className="rounded-full border border-line bg-surface px-5 py-3 text-sm font-semibold text-accent-strong"
          onClick={() => dialogRef.current?.close()}
        >
          Alles klar
        </button>
      </div>
    </dialog>
  );
}
