import { blockedTeachersNote } from "@/lib/blocked-teachers";
import { NextResponse } from "next/server";
import { getCachedSubstitutionData } from "@/lib/cache";
import { holidayDataProblem, schoolDaysOffNote } from "@/lib/holidays";
import { SCHOOL_PLAN_FALLBACK_BASE_URL } from "@/lib/school";
import { LAST_CHECK_META, LAST_SUCCESSFUL_CHECK_META } from "@/lib/push/check";
import { isQuietTime, QUIET_UNTIL_HOUR } from "@/lib/push/message";
import { getPushService } from "@/lib/push/service";
import { WATCH_META, parseSparseState, roomPlanNote, sparseProblem } from "@/lib/push/watch";
import { schoolMinutes, schoolToday } from "@/lib/time";
import { isSupportedNodeVersion, minimumNodeVersion } from "@/lib/node-runtime.mjs";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** The scheduler calls the push check every 10 minutes. */
const CHECK_OVERDUE_MS = 30 * 60_000;

/**
 * With notifications set up: whether the scheduler still calls the check,
 * and whether the check found the plan too empty for a while.
 */
async function pushCheckProblems(now: number): Promise<string[]> {
  // The in-memory store is for tests, which have no scheduler.
  if (process.env.PUSH_STORE === "memory") return [];
  const cronConfigured = Boolean(process.env.CRON_SECRET?.trim());
  const vapidConfigured = Boolean(process.env.VAPID_PUBLIC_KEY?.trim() || process.env.VAPID_PRIVATE_KEY?.trim());
  if (!cronConfigured && !vapidConfigured) return [];
  if (!cronConfigured) return ["Push-Zeitplan ist nicht eingerichtet."];

  try {
    const service = getPushService();
    if (!service) return ["Push-Benachrichtigungen sind nicht vollständig eingerichtet."];
    const problems: string[] = [];
    const last = await service.store.getMeta(LAST_CHECK_META);
    const lastTime = Date.parse(last ?? "");
    const age = Number.isFinite(lastTime) ? now - lastTime : Number.POSITIVE_INFINITY;
    if (age > CHECK_OVERDUE_MS) {
      problems.push(
        Number.isFinite(lastTime)
          ? `Push-Check lief zuletzt vor ${Math.round(age / 60_000)} Minuten (cron-job.org prüfen).`
          : "Push-Check lief noch nie (cron-job.org prüfen).",
      );
    } else if (!isQuietTime(now) && schoolMinutes(now) >= QUIET_UNTIL_HOUR * 60 + CHECK_OVERDUE_MS / 60_000) {
      const lastSuccess = Date.parse(await service.store.getMeta(LAST_SUCCESSFUL_CHECK_META) ?? "");
      if (!Number.isFinite(lastSuccess) || now - lastSuccess > CHECK_OVERDUE_MS) {
        problems.push("Push-Check wird aufgerufen, hat den Plan in den letzten 30 Minuten aber nicht erfolgreich verarbeitet.");
      }
    }
    const sparse = sparseProblem(parseSparseState(await service.store.getMeta(WATCH_META)), now);
    if (sparse) {
      problems.push(sparse);
    }
    return problems;
  } catch {
    return ["Push-Speicher (Redis) nicht erreichbar."];
  }
}

/**
 * For an uptime monitor (e.g. UptimeRobot): 200 while the plan is read
 * completely (and, with notifications, the push check runs), 503 with the
 * reasons otherwise.
 */
export async function GET() {
  const nodeVersion = process.versions.node;
  const payload = await getCachedSubstitutionData();
  const problems: string[] = [];
  if (!isSupportedNodeVersion(nodeVersion)) {
    problems.push(`Node.js ${nodeVersion} erfüllt die Vorgabe 26.x ab ${minimumNodeVersion} nicht.`);
  }

  if (!payload.success) {
    problems.push(payload.error ?? "Vertretungsplan nicht erreichbar.");
  } else {
    if (payload.stale) {
      problems.push(`Schulseite nicht erreichbar: ${payload.error ?? "unbekannter Fehler"}`);
    }
    // Only real findings of the self-check (they are also warnings); notes such
    // as a single all-day row do not make the plan incomplete.
    problems.push(...payload.diagnostics.filter((item) => payload.warnings.includes(item)));
    if (!payload.stale && payload.error) {
      problems.push(...(payload.warnings.length ? payload.warnings : [payload.error]));
    }
  }

  problems.push(...(await pushCheckProblems(Date.now())));
  const holidayProblem = holidayDataProblem(schoolToday(Date.now()));
  if (holidayProblem) {
    problems.push(holidayProblem);
  }

  const unique = Array.from(new Set(problems));
  return NextResponse.json(
    {
      ok: unique.length === 0,
      nodeVersion,
      problems: unique,
      // For information only, they do not change the status.
      notes: [
        ...payload.diagnostics.filter((item) => !payload.warnings.includes(item)),
        ...[schoolDaysOffNote(schoolToday(Date.now())), roomPlanNote(schoolToday(Date.now())), blockedTeachersNote()].filter(
          (note): note is string => note !== null,
        ),
        ...(payload.success && payload.sourceUrl.startsWith(SCHOOL_PLAN_FALLBACK_BASE_URL)
          ? ["Notlösung aktiv: monitor2020 liefert nicht, der Plan kommt von vertretung.meckenheim-kag.com."]
          : []),
      ],
      sourceUpdatedAt: payload.sourceUpdatedAt,
      lastSuccessfulUpdate: payload.lastSuccessfulUpdate,
      fetchedPages: payload.fetchedPages,
      entries: payload.entries.length,
    },
    {
      status: unique.length === 0 ? 200 : 503,
      headers: { "Cache-Control": "no-store" },
    },
  );
}
