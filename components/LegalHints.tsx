import { PRIVACY_URL } from "@/lib/legal";

/** A link into the privacy policy, at the section the note is about. */
function PrivacyLink({ section }: { section: string }) {
  return (
    <a href={`${PRIVACY_URL}#${section}`} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">
      Datenschutz
    </a>
  );
}

/** Where notifications are switched on: under 16 the consent is the parents' to give. */
export function MinorConsentHint({ className = "" }: { className?: string }) {
  return (
    <p className={`text-xs leading-5 text-muted ${className}`}>
      Unter 16 nur mit Einverständnis der Eltern. <PrivacyLink section="kinder" />
    </p>
  );
}

/** At the send button: which outside service the message passes through. */
export function FeedbackRouteHint() {
  return (
    <p className="text-xs leading-5 text-muted">
      „Senden“ leitet die Nachricht über ntfy.sh (USA) weiter. <PrivacyLink section="hilfe-kontakt" />
    </p>
  );
}
