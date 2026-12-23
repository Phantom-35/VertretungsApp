import { useCallback, useEffect, useRef, useState } from "react";
import { isIos, isStandalone } from "@/lib/device";
import type { NotifyGroup } from "@/lib/notify";
import { BLOCKED_TEACHER_TEXT } from "@/lib/teachers";

export type PushStatus =
  /** Still finding out. */
  | "checking"
  /** Server has no notifications set up: the feature stays hidden. */
  | "unavailable"
  /** This browser cannot receive web push. */
  | "unsupported"
  /** The browser supports push but the current check could not finish. */
  | "retry"
  /** iPhone/iPad: only works from the home-screen app. */
  | "install"
  | "denied"
  | "off"
  | "on";

const SERVICE_WORKER_TIMEOUT_MS = 8_000;

function supportsPush() {
  return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}

/** The app's service worker; it is registered only in production builds. */
async function serviceWorker() {
  return Promise.race([
    navigator.serviceWorker.ready,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error("Service Worker nicht bereit")), SERVICE_WORKER_TIMEOUT_MS),
    ),
  ]);
}

function urlBase64ToBytes(value: string) {
  const base64 = (value + "=".repeat((4 - (value.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
}

async function post(path: string, body: unknown) {
  const response = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = (await response.json().catch(() => ({}))) as {
    error?: string;
    result?: string;
    delaySeconds?: number;
  };
  return { status: response.status, ok: response.ok, data };
}

type Audience = {
  schoolClass: string | null;
  teachers: readonly string[];
  /** Teacher version: their abbreviation; then nothing about a class is sent. */
  teacher: string | null;
  notifyGroups: readonly NotifyGroup[];
  eveningSummary: boolean;
  morningSummary: boolean;
  eveningSummaryTime: string;
  morningSummaryTime: string;
};

/** Checks that failed (offline, slow service worker) are repeated after this. */
const RETRY_MS = 15_000;
const MAX_ATTEMPTS = 3;

/**
 * Web push for the selected class (and courses). Keeps the server's copy of
 * class and teachers in sync while notifications are on.
 */
export function usePushNotifications({
  schoolClass,
  teachers,
  teacher,
  notifyGroups,
  eveningSummary,
  morningSummary,
  eveningSummaryTime,
  morningSummaryTime,
}: Audience) {
  const [status, setStatus] = useState<PushStatus>("checking");
  const [publicKey, setPublicKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  // Looked up in advance: on iOS the subscription must start right on the tap.
  const registrationRef = useRef<ServiceWorkerRegistration | null>(null);
  // Updates are sent one after another, so the last class chosen wins.
  const syncChainRef = useRef<Promise<unknown>>(Promise.resolve());
  const teachersKey = teachers.join(",");
  const groupsKey = notifyGroups.join(",");
  // A failed check (offline, slow start) is repeated instead of hiding
  // notifications for the whole visit.
  const [attempt, setAttempt] = useState(0);
  // A failed update of class or teachers (e.g. offline) is sent again.
  const [syncRetry, setSyncRetry] = useState(0);

  // Back in the app: notifications may have been switched off (or allowed)
  // in the phone's settings meanwhile. Checked without asking the server.
  useEffect(() => {
    const recheck = async () => {
      if (document.visibilityState !== "visible" || !supportsPush()) {
        return;
      }
      const registration = registrationRef.current;
      if (!registration) {
        return;
      }
      const subscription = await registration.pushManager.getSubscription().catch(() => null);
      const permission = Notification.permission;
      setStatus((current) => {
        if (current !== "on" && current !== "off" && current !== "denied") {
          return current;
        }
        if (permission === "denied") {
          return "denied";
        }
        return subscription && permission === "granted" ? "on" : "off";
      });
    };
    document.addEventListener("visibilitychange", recheck);
    return () => document.removeEventListener("visibilitychange", recheck);
  }, []);

  useEffect(() => {
    let cancelled = false;
    let retryTimer: number | undefined;
    const update = (value: PushStatus) => {
      if (!cancelled) {
        setStatus(value);
      }
    };
    const retry = () => {
      if (!cancelled) {
        setAttempt((value) => value + 1);
      }
    };
    const retryLater = () => {
      if (cancelled) return;
      if (attempt >= MAX_ATTEMPTS) {
        update("retry");
        return;
      }
      window.addEventListener("online", retry, { once: true });
      retryTimer = window.setTimeout(retry, RETRY_MS);
    };

    (async () => {
      const config = (await fetch("/api/push/config")
        .then((response) => response.ok ? response.json() : null)
        .catch(() => null)) as { enabled: boolean; publicKey?: string } | null;
      if (!config) {
        // Not reachable right now: stays "checking" and tries again.
        return retryLater();
      }
      if (!config.enabled || !config.publicKey) {
        return update("unavailable");
      }
      if (!cancelled) {
        setPublicKey(config.publicKey);
      }
      if (isIos() && !isStandalone()) {
        return update("install");
      }
      if (!supportsPush()) {
        return update("unsupported");
      }
      if (Notification.permission === "denied") {
        update("denied");
        // Allowed again in the phone's settings, the app notices when it
        // comes back (see recheck above), which needs the registration.
        registrationRef.current = await serviceWorker().catch(() => null);
        return;
      }
      try {
        const registration = await serviceWorker();
        registrationRef.current = registration;
        const subscription = await registration.pushManager.getSubscription();
        update(subscription && Notification.permission === "granted" ? "on" : "off");
      } catch {
        retryLater();
      }
    })();

    return () => {
      cancelled = true;
      window.clearTimeout(retryTimer);
      window.removeEventListener("online", retry);
    };
  }, [attempt]);

  // While on: tell the server about the current class and teachers (also
  // re-registers the device if the server lost it).
  useEffect(() => {
    if (status !== "on" || (!schoolClass && !teacher)) {
      return;
    }
    let cancelled = false;
    const sync = async () => {
      const subscription = await (await serviceWorker()).pushManager.getSubscription();
      if (!subscription || cancelled) {
        return;
      }
      const result = await post("/api/push/subscribe", {
        subscription: subscription.toJSON(),
        ...(teacher ? { teacher } : { schoolClass, teachers: teachersKey ? teachersKey.split(",") : [] }),
        notifyGroups: groupsKey ? groupsKey.split(",") : [],
        eveningSummary,
        morningSummary,
        eveningSummaryTime,
        morningSummaryTime,
      });
      if (result.status === 410 && !cancelled) {
        await subscription.unsubscribe().catch(() => undefined);
        setStatus("off");
        setMessage(
          result.data.error === BLOCKED_TEACHER_TEXT
            ? BLOCKED_TEACHER_TEXT
            : "Die Anmeldung war abgelaufen. Bitte Benachrichtigungen neu einschalten.",
        );
      } else if (!result.ok) {
        throw new Error("Push-Einstellungen konnten nicht gespeichert werden.");
      }
    };
    let retryTimer: number | undefined;
    const retry = () => {
      if (!cancelled) {
        setSyncRetry((value) => value + 1);
      }
    };
    syncChainRef.current = syncChainRef.current.then(sync).catch(() => {
      // Not sent (offline, server away): otherwise the server would keep
      // notifying about the old class until the next start.
      if (!cancelled) {
        window.addEventListener("online", retry, { once: true });
        retryTimer = window.setTimeout(retry, RETRY_MS);
      }
    });
    return () => {
      cancelled = true;
      window.clearTimeout(retryTimer);
      window.removeEventListener("online", retry);
    };
  }, [status, schoolClass, teacher, teachersKey, groupsKey, eveningSummary, morningSummary, eveningSummaryTime, morningSummaryTime, syncRetry]);

  const enable = useCallback(async () => {
    const registration = registrationRef.current;
    if (!publicKey || (!schoolClass && !teacher) || !registration) {
      return;
    }
    setBusy(true);
    setMessage(null);
    let subscription: PushSubscription;
    try {
      // First thing after the tap: Safari asks for permission only in direct
      // response to it. subscribe() shows the permission prompt itself and
      // returns the existing subscription if there is one.
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToBytes(publicKey),
      });
    } catch {
      setBusy(false);
      if (Notification.permission === "denied") {
        setStatus("denied");
      } else {
        setMessage(Notification.permission === "default"
          ? "Die Erlaubnis fehlt noch. Tippe erneut auf Einschalten und bestätige die Frage des Browsers."
          : "Die Anmeldung hat nicht geklappt. Prüfe deine Verbindung und versuche es erneut.");
      }
      return;
    }
    try {
      const result = await post("/api/push/subscribe", {
        subscription: subscription.toJSON(),
        ...(teacher ? { teacher } : { schoolClass, teachers }),
        notifyGroups,
        eveningSummary,
        morningSummary,
        eveningSummaryTime,
        morningSummaryTime,
      });
      if (!result.ok) {
        await subscription.unsubscribe().catch(() => undefined);
        setMessage(result.data.error ?? "Einschalten hat nicht geklappt. Bitte später erneut versuchen.");
        return;
      }
      setStatus("on");
      setMessage("Eingeschaltet. Eine Bestätigung ist unterwegs.");
    } catch {
      // The answer was lost: do not stay subscribed while the app says "off".
      await post("/api/push/unsubscribe", { endpoint: subscription.endpoint }).catch(() => undefined);
      await subscription.unsubscribe().catch(() => undefined);
      setMessage("Einschalten hat nicht geklappt. Bitte später erneut versuchen.");
    } finally {
      setBusy(false);
    }
  }, [
    publicKey,
    schoolClass,
    teachers,
    teacher,
    notifyGroups,
    eveningSummary,
    morningSummary,
    eveningSummaryTime,
    morningSummaryTime,
  ]);

  const disable = useCallback(async () => {
    setBusy(true);
    setMessage(null);
    try {
      const subscription = await (await serviceWorker()).pushManager.getSubscription();
      if (subscription) {
        await post("/api/push/unsubscribe", { endpoint: subscription.endpoint }).catch(() => undefined);
        await subscription.unsubscribe();
      }
      setStatus("off");
      setMessage("Ausgeschaltet.");
    } catch {
      setMessage("Ausschalten hat nicht geklappt.");
    } finally {
      setBusy(false);
    }
  }, []);

  const sendTest = useCallback(async () => {
    setBusy(true);
    setMessage(null);
    try {
      const subscription = await (await serviceWorker()).pushManager.getSubscription();
      if (!subscription) {
        setStatus("off");
        setMessage("Für dieses Gerät fehlt die Anmeldung. Tippe erneut auf Einschalten.");
        return;
      }
      const { data, status } = await post("/api/push/test", { endpoint: subscription.endpoint });
      if (status === 404 || data.result === "unknown") {
        await subscription.unsubscribe().catch(() => undefined);
        setStatus("off");
        setMessage("Die Anmeldung ist abgelaufen. Tippe erneut auf Einschalten.");
        return;
      }
      setMessage(
        data.result === "scheduled"
          ? `Testnachricht eingeplant (in etwa ${data.delaySeconds ?? 10} Sekunden). Du kannst die App jetzt schließen.`
          : data.result === "sent"
            ? "Testnachricht gesendet."
            : data.result === "too-soon"
              ? "Bitte eine Minute bis zur nächsten Testnachricht warten."
              : "Testnachricht konnte nicht gesendet werden. Bitte Benachrichtigungen aus- und wieder einschalten.",
      );
    } catch {
      setMessage("Testnachricht konnte nicht gesendet werden.");
    } finally {
      setBusy(false);
    }
  }, []);

  const retry = () => {
    setStatus("checking");
    setAttempt(0);
  };
  return { status, busy, message, enable, disable, sendTest, retry };
}

export type PushControls = ReturnType<typeof usePushNotifications>;
