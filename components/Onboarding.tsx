import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { FadingStatus } from "@/components/FadingStatus";
import { InstallGuide } from "@/components/InstallGuide";
import { MinorConsentHint } from "@/components/LegalHints";
import { SummarySwitches } from "@/components/SummarySwitches";
import { TeacherChooser } from "@/components/TeacherFilter";
import type { PushControls } from "@/hooks/usePushNotifications";
import { cachedBrowser, freshStartAfterInstall, isStandalone } from "@/lib/device";
import { SCHOOL_CLASSES, isCourseClass } from "@/lib/entries";
import { UNOFFICIAL_NOTE } from "@/lib/legal";

type OnboardingProps = {
  myClass: string | null;
  /** Teacher version: the abbreviation takes the place of the class. */
  teacher: string | null;
  /** Asks whether to switch between the student and the teacher version. */
  onSwitchRole: () => void;
  onChooseClass: (value: string) => void;
  /** Upper school: the teachers of the student's courses. */
  courseTeachers: readonly string[];
  /** Teachers of the own class in the current plan, to tap instead of typing. */
  courseSuggestions: string[];
  onChangeCourseTeachers: (teachers: string[]) => void;
  push: PushControls;
  onFinish: () => void;
};

type Step = "welcome" | "class" | "courses" | "install" | "notifications" | "tips";

const noSubscribe = () => () => undefined;

/** One row per grade ("5A" … "5D"), then the upper school. */
const CLASS_ROWS = [
  ...[5, 6, 7, 8, 9, 10].map((grade) =>
    SCHOOL_CLASSES.filter((schoolClass) => schoolClass.slice(0, -1) === String(grade)),
  ),
  SCHOOL_CLASSES.filter(isCourseClass),
];

const primaryButton =
  "w-full rounded-full bg-accent px-5 py-3 text-base font-semibold text-white transition active:scale-[0.98] disabled:opacity-50";
const secondaryButton = "w-full rounded-full px-5 py-2.5 text-sm font-semibold text-muted";

function Feature({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <li className="flex gap-3">
      <span
        aria-hidden
        className="flex size-10 shrink-0 items-center justify-center rounded-2xl bg-accent-soft text-accent-strong"
      >
        {icon}
      </span>
      <span className="min-w-0">
        <span className="block text-sm font-semibold text-foreground">{title}</span>
        <span className="mt-0.5 block text-sm leading-5 text-muted">{children}</span>
      </span>
    </li>
  );
}

const iconProps = {
  viewBox: "0 0 24 24",
  className: "size-5",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
};

function NotificationStep({ push, myClass, teacherVersion }: {
  push: PushControls;
  myClass: string | null;
  teacherVersion: boolean;
}) {
  const { status, busy, message, enable, retry } = push;

  let content: ReactNode;
  switch (status) {
    case "on":
      // Right after switching on, where it is seen: the daily overviews
      // (otherwise only in the settings, where few would find them).
      content = (
        <>
          <p className="rounded-2xl border border-accent/15 bg-accent-soft px-4 py-3 text-sm font-semibold text-accent-strong">
            ✓ Eingeschaltet für {myClass}
          </p>
          <p className="pt-2 text-sm font-semibold text-foreground">Auch eine tägliche Übersicht?</p>
          <SummarySwitches name="onboarding" />
        </>
      );
      break;
    case "off":
      content = (
        <>
          <button
            type="button"
            onClick={() => void enable()}
            disabled={busy || !myClass}
            className={primaryButton}
          >
            {busy ? "Wird eingeschaltet …" : "Benachrichtigungen einschalten"}
          </button>
          {teacherVersion ? null : <MinorConsentHint className="text-center" />}
        </>
      );
      break;
    case "install":
      content = (
        <p className="rounded-2xl border border-line bg-card px-4 py-3 text-sm leading-6 text-foreground">
          Auf dem iPhone gehen Benachrichtigungen nur in der App auf dem Home-Bildschirm: in Safari
          unten auf „Teilen“ tippen, „Zum Home-Bildschirm“ wählen und die App von dort öffnen. Dort
          beginnt die Einführung neu und du kannst sie einschalten.
        </p>
      );
      break;
    case "denied":
      content = (
        <p className="rounded-2xl border border-warn/15 bg-warn-soft px-4 py-3 text-sm leading-6 text-warn">
          Benachrichtigungen sind auf diesem Gerät blockiert. Du kannst sie in den Einstellungen des
          Geräts erlauben.
        </p>
      );
      break;
    case "unsupported":
      content = (
        <p className="rounded-2xl border border-line bg-card px-4 py-3 text-sm leading-6 text-muted">
          Dieser Browser kann leider keine Benachrichtigungen empfangen.
        </p>
      );
      break;
    case "retry":
      content = (
        <>
          <p className="rounded-2xl border border-line bg-card px-4 py-3 text-sm leading-6 text-foreground">
            Das konnte gerade nicht geprüft werden. Du kannst es erneut versuchen oder Benachrichtigungen später in den
            Einstellungen einschalten.
          </p>
          <button type="button" onClick={retry} className={primaryButton}>
            Erneut prüfen
          </button>
        </>
      );
      break;
    default:
      content = <p className="text-sm text-muted">Einen Moment …</p>;
  }

  return (
    <div className="space-y-3">
      {content}
      <FadingStatus message={message} className="text-center" />
    </div>
  );
}

/**
 * Introduction on the first start: what the app does, the student's own
 * class and notifications. Shown once per device.
 */
export function Onboarding({
  myClass: ownClass,
  teacher,
  onSwitchRole,
  onChooseClass,
  courseTeachers,
  courseSuggestions,
  onChangeCourseTeachers,
  push,
  onFinish,
}: OnboardingProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  /** Whom it is about: the class, or the teacher's abbreviation. */
  const myClass = teacher ?? ownClass;
  const installed = useSyncExternalStore(noSubscribe, isStandalone, () => false);
  const browser = useSyncExternalStore(noSubscribe, cachedBrowser, () => null);
  // Where installing leads to a fresh start (own storage), it comes before the
  // class: whoever installs right away chooses the class only once.
  const freshStart = browser ? freshStartAfterInstall(browser) : null;
  const upperSchool = Boolean(!teacher && myClass && isCourseClass(myClass));
  // Only the steps that apply: installing in the browser, courses in the
  // upper school, notifications where they can be switched on right here (on
  // an iPhone only in the installed app, which starts with this introduction).
  const install: Step[] = installed ? [] : ["install"];
  const [step, setStep] = useState<Step>("welcome");
  // The notifications step stays while it is shown, even if the status turns
  // out to rule it out meanwhile (a delayed check): no jump back.
  const showNotifications =
    step === "notifications" || !(push.status === "unavailable" || push.status === "install");
  const steps: Step[] = [
    "welcome",
    ...(freshStart ? install : []),
    "class",
    ...(upperSchool ? (["courses"] as const) : []),
    ...(freshStart ? [] : install),
    ...(showNotifications ? (["notifications"] as const) : []),
    "tips",
  ];
  const index = Math.max(0, steps.indexOf(step));
  const next = () => setStep(steps[Math.min(index + 1, steps.length - 1)]);

  // Only rendered while needed: open right away.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) {
      dialog.showModal();
    }
  }, []);

  // Each step starts at the top, with the focus on the page itself (not a
  // ring around the first button).
  useEffect(() => {
    dialogRef.current?.focus({ preventScroll: true });
    dialogRef.current?.scrollTo({ top: 0 });
  }, [step]);

  return (
    <dialog
      ref={dialogRef}
      tabIndex={-1}
      aria-labelledby="onboarding-title"
      // Escape (or Android's back button) skips the introduction for good; but
      // not before the class step, so nobody ends up without a class unasked.
      onCancel={(event) => {
        // Only where the browser lets the dialog stay open (it may not, e.g.
        // after repeated back presses): otherwise it closes, so finish.
        if (event.cancelable && !myClass && index < steps.indexOf("class")) {
          event.preventDefault();
          setStep("class");
          return;
        }
        onFinish();
      }}
      className="onboarding fixed inset-0 m-0 h-dvh max-h-none w-full max-w-none overflow-y-auto border-0 outline-none overscroll-contain bg-background p-0 text-foreground backdrop:bg-background wide:open:flex wide:open:flex-col wide:px-8 wide:py-8"
    >
      {/* Large screens: a card in the middle instead of a strip over the whole height. */}
      <div className="mx-auto flex min-h-full w-full max-w-md flex-col px-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-[max(1.5rem,env(safe-area-inset-top))] wide:my-auto wide:min-h-[min(44rem,100%)] wide:max-w-lg wide:shrink-0 wide:rounded-[2rem] wide:border wide:border-line wide:bg-card wide:px-8 wide:py-8 wide:shadow-[0_18px_45px_rgba(18,41,39,0.1)]">
        <div className="flex items-center justify-between gap-3">
          <p className="text-[0.72rem] font-semibold uppercase tracking-[0.28em] text-accent-strong/85">
            KAG Vertretungsplan
          </p>
          <div className="flex gap-1.5" aria-label={`Schritt ${index + 1} von ${steps.length}`} role="img">
            {steps.map((item, itemIndex) => (
              <span
                key={item}
                className={`h-1.5 rounded-full transition-all ${
                  itemIndex === index ? "w-5 bg-accent" : "w-1.5 bg-line"
                }`}
              />
            ))}
          </div>
        </div>

        {step === "welcome" ? (
          <>
            <div className="mt-10 flex-1">
              {/* eslint-disable-next-line @next/next/no-img-element -- the app's own generated icon */}
              <img src="/icon/192" alt="" width={72} height={72} className="size-18 rounded-[1.4rem] shadow-[0_18px_40px_rgba(18,41,39,0.18)]" />
              <h2 id="onboarding-title" className="mt-6 text-3xl font-semibold tracking-[-0.04em]">
                Willkommen!
              </h2>
              <p className="mt-2 text-base leading-7 text-muted">
                Der Vertretungsplan des KAG – übersichtlich auf dem Handy, nur mit dem, was dich
                betrifft.
              </p>
              <p className="mt-2 text-xs leading-5 text-muted">{UNOFFICIAL_NOTE}</p>
              <ul className="mt-8 space-y-5">
                <Feature
                  title="Immer aktuell"
                  icon={
                    <svg {...iconProps}>
                      <path d="M21 12a9 9 0 1 1-2.6-6.4M21 4v5h-5" />
                    </svg>
                  }
                >
                  Der Plan kommt direkt von der Schule und lädt sich von selbst neu.
                </Feature>
                <Feature
                  title="Neues auf einen Blick"
                  icon={
                    <svg {...iconProps}>
                      <path d="M12 3l2.6 5.6 6.1.7-4.5 4.2 1.2 6L12 16.6 6.6 19.5l1.2-6-4.5-4.2 6.1-.7z" />
                    </svg>
                  }
                >
                  Was seit deinem letzten Besuch dazugekommen ist, ist mit „Neu“ markiert.
                </Feature>
                <Feature
                  title="Teilen"
                  icon={
                    <svg {...iconProps}>
                      <path d="M12 3v12M7 8l5-5 5 5M5 14v5a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-5" />
                    </svg>
                  }
                >
                  Die Änderungen eines Tages mit einem Tipp an Freunde oder Eltern schicken.
                </Feature>
                {!installed ? (
                  <Feature
                    title="Kein App Store nötig"
                    icon={
                      <svg {...iconProps}>
                        <rect x="6" y="2" width="12" height="20" rx="3" />
                        <path d="M12 7v7M9 11l3 3 3-3" />
                      </svg>
                    }
                  >
                    Eine Web-App: Du legst sie direkt aus dem Browser auf deinen Home-Bildschirm. Wie
                    das geht, zeigen wir dir gleich.
                  </Feature>
                ) : null}
              </ul>
            </div>
            <div className="mt-10">
              <button type="button" onClick={next} className={primaryButton}>
                Los geht’s
              </button>
            </div>
          </>
        ) : null}

        {step === "class" && teacher ? (
          <>
            <div className="mt-10 flex-1">
              <h2 id="onboarding-title" className="text-3xl font-semibold tracking-[-0.04em]">
                Lehrerversion für {teacher}
              </h2>
              <p className="mt-2 text-base leading-7 text-muted">
                Die App zeigt dir, wen du vertrittst und welche deiner Stunden sich ändern. Benachrichtigungen kommen nur für
                dein Kürzel. Ändern kannst du es in den Einstellungen.
              </p>
            </div>
            <div className="mt-8 space-y-1">
              <button type="button" onClick={next} className={primaryButton}>
                Weiter
              </button>
              <button type="button" onClick={onSwitchRole} className={secondaryButton}>
                Doch zur Schülerversion …
              </button>
            </div>
          </>
        ) : null}

        {step === "class" && !teacher ? (
          <>
            <div className="mt-10 flex-1">
              <h2 id="onboarding-title" className="text-3xl font-semibold tracking-[-0.04em]">
                Deine Klasse
              </h2>
              <p className="mt-2 text-base leading-7 text-muted">
                Die App öffnet immer mit deiner Klasse, und Benachrichtigungen kommen für sie. Andere
                Klassen kannst du jederzeit ansehen, das ändert daran nichts.
              </p>
              <div role="radiogroup" aria-label="Deine Klasse" className="mt-6 space-y-2">
                {CLASS_ROWS.map((row) => (
                    <div key={row.join()} className="grid grid-cols-4 gap-2">
                      {row.map((schoolClass) => {
                        const active = schoolClass === myClass;
                        return (
                          <button
                            key={schoolClass}
                            type="button"
                            role="radio"
                            aria-checked={active}
                            onClick={() => onChooseClass(schoolClass)}
                            className={`rounded-2xl border py-3 text-base font-semibold transition active:scale-95 ${
                              active
                                ? "border-accent bg-accent text-white"
                                : "border-line bg-card text-foreground"
                            }`}
                          >
                            {schoolClass}
                          </button>
                        );
                      })}
                    </div>
                ))}
              </div>
            </div>
            <div className="mt-8 space-y-1">
              <button type="button" onClick={next} disabled={!myClass} className={primaryButton}>
                Weiter
              </button>
              {!myClass ? (
                <button type="button" onClick={next} className={secondaryButton}>
                  Später festlegen
                </button>
              ) : null}
              <button type="button" onClick={onSwitchRole} aria-haspopup="dialog" className={secondaryButton}>
                Ich bin Lehrkraft …
              </button>
            </div>
          </>
        ) : null}

        {step === "courses" ? (
          <>
            <div className="mt-10 flex-1">
              <h2 id="onboarding-title" className="text-3xl font-semibold tracking-[-0.04em]">
                Deine Kurse
              </h2>
              <p className="mt-2 text-base leading-7 text-muted">
                In der Oberstufe hast du Kurse statt einer Klasse. Tippe die Lehrkräfte deiner Kurse
                an: Dann siehst du nur deren Änderungen und bekommst nur dafür Benachrichtigungen.
              </p>
              <div className="mt-6 rounded-[1.4rem] border border-line bg-card p-4">
                <TeacherChooser
                  schoolClass={myClass ?? ""}
                  selected={courseTeachers}
                  suggestions={courseSuggestions}
                  onChange={onChangeCourseTeachers}
                  inputId="onboarding-teacher-input"
                />
              </div>
              <p className="mt-3 text-xs leading-5 text-muted">
                Fehlt eine Lehrkraft, weil sie gerade nicht im Plan steht? Einfach das Kürzel
                eingeben. Ändern kannst du das jederzeit in den Einstellungen.
              </p>
            </div>
            <div className="mt-8 space-y-1">
              <button type="button" onClick={next} className={primaryButton}>
                {courseTeachers.length > 0 ? "Weiter" : "Alle Kurse zeigen"}
              </button>
            </div>
          </>
        ) : null}

        {step === "install" ? (
          <>
            <div className="mt-10 flex-1">
              <span
                aria-hidden
                className="flex size-16 items-center justify-center rounded-[1.4rem] bg-accent-soft text-accent-strong"
              >
                <svg {...iconProps} className="size-8">
                  <rect x="6" y="2" width="12" height="20" rx="3" />
                  <path d="M12 7v7M9 11l3 3 3-3M10.5 18h3" />
                </svg>
              </span>
              <h2 id="onboarding-title" className="mt-6 text-3xl font-semibold tracking-[-0.04em]">
                Als App installieren
              </h2>
              <p className="mt-2 text-base leading-7 text-foreground">
                Diese App gibt es nicht im App Store oder bei Google Play. Du legst sie direkt aus
                dem Browser auf deinen Home-Bildschirm: kostenlos, ohne Anmeldung, in einer Minute.
              </p>
              <p className="mt-2 text-sm leading-6 text-muted">
                Danach öffnest du sie über das Symbol wie jede andere App. Sie startet schneller,
                geht auch ohne Internet und kann dir Benachrichtigungen schicken.
              </p>
              <div className="mt-6 rounded-[1.4rem] border border-line bg-card p-4">
                <InstallGuide />
              </div>
              <p className="mt-3 text-xs leading-5 text-muted">
                {freshStart === "app"
                  ? `Die installierte App startet mit dieser Einführung: Dort wählst du deine Klasse${
                      push.status === "install" ? " und kannst Benachrichtigungen einschalten" : ""
                    }.`
                  : freshStart === "browser"
                    ? "Im Browser startet diese Einführung von vorn: Dort wählst du deine Klasse."
                    : "Danach geht es in der installierten App mit dieser Einführung weiter."}
              </p>
            </div>
            {/* Always in sight: the steps above fill the screen. */}
            <div className="sticky bottom-0 -mx-5 mt-6 border-t border-line bg-background/95 px-5 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 backdrop-blur">
              <button type="button" onClick={next} className={secondaryButton}>
                Erst mal ohne Installieren weiter
              </button>
            </div>
          </>
        ) : null}

        {step === "notifications" ? (
          <>
            <div className="mt-10 flex-1">
              <span
                aria-hidden
                className="flex size-16 items-center justify-center rounded-[1.4rem] bg-accent-soft text-accent-strong"
              >
                <svg {...iconProps} className="size-8">
                  <path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.94 1.94 0 0 0 3.4 0" />
                </svg>
              </span>
              <h2 id="onboarding-title" className="mt-6 text-3xl font-semibold tracking-[-0.04em]">
                Nichts mehr verpassen
              </h2>
              <p className="mt-2 text-base leading-7 text-muted">
                {myClass
                  ? `Eine Nachricht aufs Handy, sobald sich der Plan für ${teacher ? "dein Kürzel" : "die"} ${myClass} ändert – auch wenn die App geschlossen ist. Nachts bleibt es ruhig.`
                  : "Lege zuerst deine Klasse fest, dann kannst du Benachrichtigungen einschalten."}
              </p>
              <div className="mt-8">
                <NotificationStep push={push} myClass={myClass} teacherVersion={Boolean(teacher)} />
              </div>
            </div>
            <div className="mt-8">
              {push.status === "on" ? (
                <button type="button" onClick={next} className={primaryButton}>
                  Weiter
                </button>
              ) : (
                <button type="button" onClick={next} className={secondaryButton}>
                  {push.status === "off" && myClass ? "Später" : "Weiter"}
                </button>
              )}
            </div>
          </>
        ) : null}

        {step === "tips" ? (
          <>
            <div className="mt-10 flex-1">
              <h2 id="onboarding-title" className="text-3xl font-semibold tracking-[-0.04em]">
                Gut zu wissen
              </h2>
              <ul className="mt-8 space-y-5">
                <Feature
                  title="Aktualisieren"
                  icon={
                    <svg {...iconProps}>
                      <path d="M12 4v13M6 11l6 6 6-6M5 21h14" />
                    </svg>
                  }
                >
                  Auf der Startseite einfach von oben nach unten wischen. Der Plan lädt sich
                  außerdem von selbst neu.
                </Feature>
                <Feature
                  title="Einstellungen"
                  icon={
                    <svg {...iconProps}>
                      <circle cx="12" cy="12" r="3" />
                      <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
                    </svg>
                  }
                >
                  Über das Zahnrad oben änderst du {teacher ? "dein Kürzel" : "deine Klasse"}, Benachrichtigungen, Darstellung und
                  mehr.
                </Feature>
                {!teacher ? (
                <Feature
                  title="Andere Klasse ansehen"
                  icon={
                    <svg {...iconProps}>
                      <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" />
                      <circle cx="12" cy="12" r="3" />
                    </svg>
                  }
                >
                  Über die Klassenauswahl, z. B. für Geschwister. Beim nächsten Öffnen ist wieder
                  deine Klasse da.
                </Feature>
                ) : null}
                <Feature
                  title="Noch offene Vertretungen"
                  icon={
                    <svg {...iconProps}>
                      <circle cx="12" cy="12" r="9" />
                      <path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3M12 17h.01" />
                    </svg>
                  }
                >
                  Steht noch keine Vertretung fest, zeigt die App „noch offen“. Schau dann später
                  nochmal rein.
                </Feature>
              </ul>
            </div>
            <div className="mt-10">
              <button type="button" onClick={onFinish} className={primaryButton}>
                Fertig
              </button>
            </div>
          </>
        ) : null}
      </div>
    </dialog>
  );
}
