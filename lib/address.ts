/**
 * What the address asks the app for when it opens: a day ("?day=…", from a
 * notification), a class ("?klasse=7B", from a shared plan) and the code in
 * the settings ("?einstellungen=teilen", back from the notice to print) or
 * the teacher version ("?ansicht=lehrer", from /lehrer). Read once per opening and then removed from the
 * address, so that a later reload (e.g. for a new version) does not ask again.
 */
import { isPlanEntryTarget } from "@/lib/plan-target";

type AddressRequest = {
  day: string | null;
  target: string | null;
  slot: string | null;
  schoolClass: string | null;
  settings: string | null;
  view: string | null;
};

const KEYS = ["day", "eintrag", "stunde", "klasse", "einstellungen", "ansicht"] as const;

let taken: AddressRequest | null = null;

/** "?day=2026-10-09" in a URL, e.g. one opened from a notification. */
export function dayFromUrl(url: string) {
  const day = new URL(url, "http://localhost").searchParams.get("day");
  return day && /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null;
}

export function targetFromUrl(url: string) {
  const target = new URL(url, "http://localhost").searchParams.get("eintrag");
  return isPlanEntryTarget(target) ? target : null;
}

export function slotFromUrl(url: string) {
  const slot = new URL(url, "http://localhost").searchParams.get("stunde");
  return isPlanEntryTarget(slot) ? slot : null;
}

const NONE: AddressRequest = { day: null, target: null, slot: null, schoolClass: null, settings: null, view: null };

/**
 * The request of this opening: read anew whenever the address carries one
 * (also when the app is reached again from another page), otherwise the one
 * taken before. The same object while nothing changes, as React expects of
 * a snapshot.
 */
export function addressRequest(): AddressRequest {
  const params = new URLSearchParams(window.location.search);
  if (KEYS.some((key) => params.has(key))) {
    const day = dayFromUrl(window.location.href);
    const target = targetFromUrl(window.location.href);
    const slot = slotFromUrl(window.location.href);
    const schoolClass = params.get("klasse");
    const settings = params.get("einstellungen");
    const view = params.get("ansicht");
    if (!taken || taken.day !== day || taken.target !== target || taken.slot !== slot
      || taken.schoolClass !== schoolClass || taken.settings !== settings || taken.view !== view) {
      taken = { day, target, slot, schoolClass, settings, view };
    }
  }
  return taken ?? NONE;
}

/** Takes the request out of the address (it stays readable via addressRequest). */
export function clearAddressRequest() {
  const url = new URL(window.location.href);
  if (!KEYS.some((key) => url.searchParams.has(key))) {
    return;
  }
  KEYS.forEach((key) => url.searchParams.delete(key));
  window.history.replaceState(window.history.state, "", url);
}

