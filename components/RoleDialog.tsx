import { useEffect, useRef, useState, type ReactNode } from "react";
import { TeacherPicker } from "@/components/TeacherPicker";
import { SCHOOL_CLASSES } from "@/lib/entries";

type RoleDialogProps = {
  open: boolean;
  /** The abbreviation in the teacher version; null: the student version is in use. */
  teacher: string | null;
  myClass: string | null;
  /** Notifications are on: the dialog says what happens to them. */
  notificationsOn: boolean;
  onSwitchToTeacher: (teacher: string) => void;
  onSwitchToStudent: (schoolClass: string) => void;
  onClose: () => void;
};

function Point({ children, warn = false }: { children: ReactNode; warn?: boolean }) {
  return (
    <li className="flex gap-2.5 text-base leading-6">
      <span aria-hidden className={`w-4 shrink-0 text-center font-bold ${warn ? "text-warn" : "text-accent-strong"}`}>
        {warn ? "!" : "✓"}
      </span>
      <span>{children}</span>
    </li>
  );
}

/**
 * Asks before switching between the student and the teacher version, big and
 * clear: what is shown and whom the notifications are about changes. Nothing
 * happens without the button that names the version.
 */
export function RoleDialog(props: RoleDialogProps) {
  const { open, onClose } = props;
  const dialogRef = useRef<HTMLDialogElement>(null);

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
      aria-labelledby="role-dialog-title"
      onClose={onClose}
      className="room-offer fixed inset-0 m-auto h-fit max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-md overflow-y-auto overscroll-contain rounded-[1.75rem] border border-line bg-background p-0 text-foreground shadow-[0_24px_60px_rgba(18,41,39,0.3)] outline-none backdrop:bg-black/60"
    >
      {/* Mounted per opening, so that a choice left open is not kept. */}
      {open ? props.teacher ? <ToStudent {...props} teacher={props.teacher} /> : <ToTeacher {...props} /> : null}
    </dialog>
  );
}

const primaryClass =
  "w-full rounded-full bg-accent px-5 py-3.5 text-base font-semibold text-white transition active:scale-[0.98] disabled:opacity-50";
const secondaryClass =
  "w-full rounded-full border border-line bg-surface px-5 py-3 text-base font-semibold text-accent-strong transition active:scale-[0.98]";

function ToTeacher({ myClass, notificationsOn, onSwitchToTeacher, onClose }: RoleDialogProps) {
  const [choice, setChoice] = useState<string | null>(null);
  return (
    <div className="p-6">
      <h2 id="role-dialog-title" className="text-3xl font-semibold leading-tight tracking-[-0.03em]">
        Zur Lehrerversion wechseln?
      </h2>
      <p className="mt-2 text-base leading-6 text-muted">Nur für Lehrkräfte. Schülerinnen und Schüler brauchen sie nicht.</p>
      <ul className="mt-5 space-y-2.5">
        <Point>Du siehst, wen du vertrittst und welche deiner Stunden sich ändern.</Point>
        <Point warn>
          {myClass ? `Die ${myClass} siehst du dann nicht mehr. ` : ""}
          {notificationsOn
            ? "Benachrichtigungen der Schülerversion kommen keine mehr, nur noch die für dein Kürzel."
            : "Benachrichtigungen gibt es dann nur für dein Kürzel."}
        </Point>
        <Point>Zurück geht es jederzeit in den Einstellungen.</Point>
      </ul>
      <p className="mb-2 mt-6 text-base font-semibold">Dein Kürzel</p>
      <TeacherPicker id="role-teacher" value={choice} onChange={setChoice} />
      <div className="mt-6 flex flex-col gap-2.5">
        <button type="button" disabled={!choice} onClick={() => choice && onSwitchToTeacher(choice)} className={primaryClass}>
          {choice ? `Ja, Lehrerversion für ${choice}` : "Erst Kürzel auswählen"}
        </button>
        <button type="button" onClick={onClose} className={secondaryClass}>
          Nein, Schülerversion behalten
        </button>
      </div>
    </div>
  );
}

function ToStudent({ teacher, myClass, notificationsOn, onSwitchToStudent, onClose }: RoleDialogProps & { teacher: string }) {
  // Without an own class yet it is chosen here: otherwise the notifications
  // would have nobody to be about and stay with the abbreviation.
  const [chosen, setChosen] = useState<string | null>(null);
  const schoolClass = chosen ?? myClass;
  return (
    <div className="p-6">
      <h2 id="role-dialog-title" className="text-3xl font-semibold leading-tight tracking-[-0.03em]">
        Zur Schülerversion wechseln?
      </h2>
      <ul className="mt-5 space-y-2.5">
        <Point>
          {myClass ? `Die App zeigt wieder den Plan der ${myClass}, mit allem wie vorher.` : "Die App zeigt dann den Plan einer Klasse."}
        </Point>
        <Point warn>
          {notificationsOn
            ? `Für ${teacher} kommen keine Benachrichtigungen mehr – nur noch für die Klasse.`
            : `Vertretungen für ${teacher} siehst du dann nicht mehr.`}
        </Point>
      </ul>
      {!myClass ? (
        <>
          <label htmlFor="role-class" className="mb-2 mt-6 block text-base font-semibold">
            Klasse
          </label>
          <select
            id="role-class"
            value={chosen ?? ""}
            onChange={(event) => setChosen(event.target.value)}
            className="w-full rounded-2xl border border-line bg-card px-4 py-3 text-base font-semibold text-foreground outline-none focus:border-accent/35 focus:ring-4 focus:ring-accent/10"
          >
            <option value="" disabled>
              Klasse auswählen …
            </option>
            {SCHOOL_CLASSES.map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </select>
        </>
      ) : null}
      <div className="mt-6 flex flex-col gap-2.5">
        <button
          type="button"
          disabled={!schoolClass}
          onClick={() => schoolClass && onSwitchToStudent(schoolClass)}
          className={primaryClass}
        >
          {schoolClass ? `Ja, Schülerversion (${schoolClass})` : "Erst Klasse auswählen"}
        </button>
        <button type="button" onClick={onClose} className={secondaryClass}>
          Nein, Lehrerversion behalten
        </button>
      </div>
    </div>
  );
}
