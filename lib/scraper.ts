import { reportPlanProblems } from "@/lib/alert";
import { courseTeachers, lessonStart } from "@/lib/entries";
import { normalizeWhitespace, parseSubstitutionPage } from "@/lib/parser";
import { SCHOOL_PLAN_BASE_URL, SCHOOL_PLAN_FALLBACK_BASE_URL } from "@/lib/school";
import { reportPlanSource } from "@/lib/source-switch";
import { teacherCodes } from "@/lib/teachers";
import type {
  DayNotice,
  ParsedPage,
  PlanDay,
  FetchedPage,
  SubstitutionEntry,
  SubstitutionPayload,
  SupervisionPayload,
} from "@/lib/types";

const BASE_URL = process.env.SUBSTITUTION_BASE_URL ?? SCHOOL_PLAN_BASE_URL;
/**
 * Only when monitor2020 fails. Tests with their own source (SUBSTITUTION_BASE_URL)
 * never reach the real school website, unless they name a stand-in themselves.
 */
const FALLBACK_BASE_URL =
  process.env.SUBSTITUTION_FALLBACK_URL ?? (process.env.SUBSTITUTION_BASE_URL ? null : SCHOOL_PLAN_FALLBACK_BASE_URL);
/** Break supervisions are only on the second website (tests name their own). */
const SUPERVISION_BASE_URL = process.env.SUBSTITUTION_SUPERVISION_URL ?? FALLBACK_BASE_URL;
const REQUEST_TIMEOUT_MS = 6_000;
const RETRY_DELAY_MS = 400;
const MAX_ATTEMPTS = 2;
const PARALLEL_PAGE_LIMIT = 3;
const MAX_PAGES = 30;
/**
 * The server keeps old subst_XXX.htm files from earlier uploads around. Pages
 * whose "Stand" is much older than page 1 are such leftovers.
 */
const LEFTOVER_PAGE_AGE_MS = 12 * 60 * 60_000;

function buildPageUrl(base: string, pageNumber: number) {
  return `${base}${pageNumber.toString().padStart(3, "0")}.htm`;
}

function wait(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function resolveCharset(contentType: string | null) {
  const match = contentType?.match(/charset=([^;]+)/i);
  const charset = match?.[1]?.trim().toLowerCase();

  if (!charset || charset === "iso-8859-1" || charset === "latin1") {
    return "windows-1252";
  }

  return charset;
}

function decodeHtml(buffer: ArrayBuffer, contentType: string | null) {
  try {
    return new TextDecoder(resolveCharset(contentType)).decode(buffer);
  } catch {
    return new TextDecoder("utf-8").decode(buffer);
  }
}

function pageLooksValid(html: string) {
  const content = normalizeWhitespace(html);
  return (
    /Untis/i.test(content) &&
    // "Klasse(n) Stunde …" on monitor2020, "Klasse Stunde …" on the second website.
    (/Klasse(?:\(n\))?\s+Stunde/i.test(content.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ")) ||
      /Seite\s+\d+\s*\/\s*\d+/i.test(content))
  );
}

async function fetchPage(base: string, pageNumber: number, attempt = 1): Promise<FetchedPage> {
  const url = buildPageUrl(base, pageNumber);

  try {
    const response = await fetch(url, {
      cache: "no-store",
      headers: {
        accept: "text/html,application/xhtml+xml",
        "accept-language": "de-DE,de;q=0.9",
        "user-agent": "KAG-Vertretungsplan/1.0",
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (response.status === 404) {
      return { kind: "missing", pageNumber, url, reason: "HTTP 404" };
    }

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const html = decodeHtml(
      await response.arrayBuffer(),
      response.headers.get("content-type"),
    );

    if (!pageLooksValid(html)) {
      return {
        kind: "missing",
        pageNumber,
        url,
        reason: "Seite enthält keinen gültigen Vertretungsplan",
      };
    }

    return { kind: "ok", pageNumber, url, html };
  } catch (error) {
    // Network errors, timeouts and 5xx responses are retried once.
    if (attempt < MAX_ATTEMPTS) {
      await wait(RETRY_DELAY_MS);
      return fetchPage(base, pageNumber, attempt + 1);
    }

    return {
      kind: "error",
      pageNumber,
      url,
      reason: error instanceof Error ? error.message : "Unbekannter Fehler",
    };
  }
}

async function mapWithConcurrency<T, R>(
  values: T[],
  concurrency: number,
  mapper: (value: T) => Promise<R>,
) {
  const results: R[] = new Array(values.length);
  let currentIndex = 0;

  async function worker() {
    while (currentIndex < values.length) {
      const index = currentIndex;
      currentIndex += 1;
      results[index] = await mapper(values[index]);
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(concurrency, values.length) }, () => worker()),
  );

  return results;
}

function sortEntries(entries: SubstitutionEntry[]) {
  return [...entries].sort((left, right) => {
    if (left.date !== right.date) {
      return left.date.localeCompare(right.date);
    }

    if (left.className !== right.className) {
      return left.className.localeCompare(right.className, "de-DE", {
        numeric: true,
      });
    }

    const leftLesson = lessonStart(left.lesson);
    const rightLesson = lessonStart(right.lesson);

    if (leftLesson !== rightLesson) {
      return leftLesson - rightLesson;
    }

    return left.id.localeCompare(right.id);
  });
}

function toFailurePayload(base: string, error: string): SubstitutionPayload {
  return {
    success: false,
    stale: false,
    days: [],
    diagnostics: [],
    sourceUrl: buildPageUrl(base, 1),
    pageCount: 0,
    fetchedPages: 0,
    lastUpdated: null,
    lastSuccessfulUpdate: null,
    sourceUpdatedAt: null,
    classes: [],
    entries: [],
    notices: [],
    warnings: [],
    error,
  };
}

function range(from: number, to: number) {
  return Array.from({ length: Math.max(0, to - from + 1) }, (_, index) => from + index);
}

function isLeftoverPage(page: ParsedPage, referenceStand: string | null) {
  const stand = page.meta.sourceUpdatedAt;
  return Boolean(
    referenceStand &&
      stand &&
      Date.parse(referenceStand) - Date.parse(stand) > LEFTOVER_PAGE_AGE_MS,
  );
}

/**
 * Pages without a readable date belong to the day of the page before. Break
 * supervisions only when the page was announced as part of that day
 * (`sameDay`): nobody checks their date otherwise, and on the wrong day they
 * would be worse than missing.
 */
function withInheritedDate(page: ParsedPage, previous: ParsedPage, sameDay: boolean): ParsedPage {
  if (page.meta.date || !previous.meta.date) {
    return page;
  }

  const date = previous.meta.date;
  return {
    ...page,
    meta: { ...page.meta, date, dayLabel: previous.meta.dayLabel, weekLabel: previous.meta.weekLabel },
    entries: page.entries.map((entry) => ({ ...entry, date })),
    supervisions: sameDay ? page.supervisions.map((entry) => ({ ...entry, date })) : page.supervisions,
  };
}

/**
 * Follows the Untis monitor chain starting at page 1:
 * - "Seite x / y" tells how many more pages the current day has; those are
 *   fetched in parallel.
 * - After the last page of a day, the meta refresh link points to the first
 *   page of the next day, or back to page 1 at the end of the plan.
 * Simply counting up until a 404 is wrong, because outdated pages from
 * earlier uploads stay on the server.
 */
async function collectPages(base: string, firstPage: ParsedPage, warnings: string[]) {
  const pages = [firstPage];
  const referenceStand = firstPage.meta.sourceUpdatedAt;
  let failedPages = 0;
  let highestPage = 1;
  let current: ParsedPage["meta"] | null = firstPage.meta;
  let cutOff = false;

  while (current) {
    const remainingOfDay =
      current.pageOfDay !== null && current.pagesOfDay !== null
        ? current.pagesOfDay - current.pageOfDay
        : 0;
    const isProbe = remainingOfDay === 0 && current.nextPage === null;
    let candidates: number[];

    if (remainingOfDay > 0) {
      candidates = range(current.pageNumber + 1, current.pageNumber + remainingOfDay);
    } else if (current.nextPage !== null) {
      // Pointing back (usually to page 1) marks the end of the plan.
      candidates = current.nextPage > current.pageNumber ? [current.nextPage] : [];
    } else if (current.pageOfDay === null) {
      // No hints at all: probe the next page.
      candidates = [current.pageNumber + 1];
    } else {
      candidates = [];
    }

    const allowed = candidates.filter((pageNumber) => pageNumber <= MAX_PAGES);
    // More pages announced than the limit allows (a mere probe does not count).
    cutOff ||= !isProbe && allowed.length < candidates.length;
    candidates = allowed;
    if (candidates.length === 0) {
      break;
    }

    // Pages announced as the rest of a day ("Seite 1/2") must be of that day:
    // during an upload the next file may still be an old one.
    const expectedDate = remainingOfDay > 0 ? current.date : null;
    const results = await mapWithConcurrency(candidates, PARALLEL_PAGE_LIMIT, (pageNumber) =>
      fetchPage(base, pageNumber),
    );
    current = null;

    for (const result of results) {
      highestPage = Math.max(highestPage, result.pageNumber);

      if (result.kind === "ok") {
        const parsed = withInheritedDate(
          parseSubstitutionPage(result.html, result.pageNumber),
          pages[pages.length - 1],
          remainingOfDay > 0,
        );

        if (expectedDate && parsed.meta.date && parsed.meta.date !== expectedDate) {
          // The plan is incomplete for now (the next check sees the finished upload).
          failedPages += 1;
          warnings.push(`Seite ${result.pageNumber} gehört zu einem anderen Tag (Upload läuft?).`);
          current = null;
          break;
        }

        if (isLeftoverPage(parsed, referenceStand)) {
          if (!isProbe) {
            // Announced but left over from an earlier upload: pages are missing.
            failedPages += 1;
            warnings.push(`Seite ${result.pageNumber} ist veraltet und wurde ignoriert.`);
          }
          current = null;
          break;
        }

        pages.push(parsed);
        current = parsed.meta;
        continue;
      }

      if (isProbe && result.kind === "missing") {
        break;
      }

      failedPages += 1;
      warnings.push(
        result.kind === "missing"
          ? `Seite ${result.pageNumber} war beim Abruf leer oder nicht vorhanden.`
          : `Seite ${result.pageNumber} konnte nicht geladen werden.`,
      );
      // Without this page's refresh link, try the page after it.
      current = {
        pageNumber: result.pageNumber,
        pageOfDay: null,
        pagesOfDay: null,
        nextPage: null,
        date: null,
        dayLabel: null,
        weekLabel: null,
        sourceUpdatedAt: null,
        notices: [],
      };
    }
  }

  if (cutOff) {
    // The plan goes on beyond the limit: it is incomplete.
    failedPages += 1;
    warnings.push(`Der Plan hat mehr als ${MAX_PAGES} Seiten; der Rest wurde nicht gelesen.`);
  }

  return { pages, failedPages, pageCount: highestPage };
}

/**
 * Self-check: compares the parse result with an independent row count and
 * looks for missing basics. Problems mean the plan may be shown incompletely,
 * typically because the school's Untis export changed its format.
 */
export function checkParsedPages(pages: ParsedPage[]) {
  const problems: string[] = [];
  const notes: string[] = [];

  pages.forEach(({ meta, entries, stats }) => {
    const label = `Seite ${meta.pageNumber}`;

    if (!meta.date) {
      problems.push(`${label}: Datum nicht erkannt.`);
    }

    if (!stats.headerFound) {
      if (stats.tableRows > 0) {
        problems.push(`${label}: Tabellenformat nicht erkannt.`);
      }
    } else if (stats.readRows < stats.tableRows) {
      // Rows the parser did not read mean a wrongly read table. More read
      // than counted (e.g. a note spanning the table) is no harm.
      problems.push(
        `${label}: ${stats.tableRows} Zeilen auf der Seite, aber ${stats.readRows} gelesen.`,
      );
    }

    // A lesson without a number means the columns were mapped wrongly.
    // A few such rows (e.g. an all-day event, also on a short last page) are
    // normal; many of them, making up most of the page, are not. A row with
    // a teacher but no class is fine (see classlessEntryFor).
    const implausible = entries.filter(
      (entry) => !/\d/.test(entry.lesson) || (!entry.className && courseTeachers(entry).length === 0),
    ).length;
    if (implausible > 0) {
      (implausible >= 3 && implausible * 2 >= entries.length ? problems : notes).push(
        `${label}: ${implausible} Einträge ohne gültige Klasse oder Stunde.`,
      );
    }

    stats.unknownColumns.forEach((column) => {
      notes.push(`${label}: Unbekannte Spalte „${column}“ wird nicht angezeigt.`);
    });
  });

  return { problems, notes: Array.from(new Set(notes)) };
}

/**
 * Always monitor2020 first; only if its first page does not come, the
 * school's second copy, without comparing the two. The next fetch tries
 * monitor2020 again, so it is back in use as soon as it answers. The
 * maintainer hears about each switch (lib/source-switch.ts); users do not.
 */
/**
 * The maintainer's message about the source never holds up the plan: a slow
 * or unreachable Redis (or webhook) gets this long, then it goes on alone.
 */
const SOURCE_REPORT_WAIT_MS = 1_500;
function reportSource(...args: Parameters<typeof reportPlanSource>) {
  return Promise.race([reportPlanSource(...args), wait(SOURCE_REPORT_WAIT_MS)]);
}

export async function fetchSubstitutionData(): Promise<SubstitutionPayload> {
  const primary = await fetchFrom(BASE_URL);
  if (primary.payload.success) {
    await reportSource("primary");
    return primary.payload;
  }
  if (!FALLBACK_BASE_URL) {
    return primary.payload;
  }
  const fallback = await fetchFrom(FALLBACK_BASE_URL);
  if (!fallback.payload.success) {
    // Both down: nothing has switched; the app shows its last plan.
    return primary.payload;
  }
  await reportSource("fallback", primary.reason);
  return fallback.payload;
}

/** The plan from one copy of the pages; `reason` says why its first page failed. */
async function fetchFrom(base: string): Promise<{ payload: SubstitutionPayload; reason: string | null }> {
  const warnings: string[] = [];
  const firstPage = await fetchPage(base, 1);

  if (firstPage.kind !== "ok") {
    return {
      payload: toFailurePayload(base, "Die erste Vertretungsplan-Seite konnte nicht geladen werden."),
      reason: firstPage.reason,
    };
  }

  const { pages: fetchedPages, failedPages, pageCount } = await collectPages(
    base,
    parseSubstitutionPage(firstPage.html, 1),
    warnings,
  );

  const { problems, notes } = checkParsedPages(fetchedPages);
  const diagnostics = [...problems, ...notes];
  if (diagnostics.length > 0) {
    console.warn("[substitution] Selbstkontrolle:", diagnostics.join(" "));
  }
  // Only real problems: notes (e.g. one all-day row) are information for
  // /api/health, not a reason to warn that the plan may be incomplete.
  await reportPlanProblems(problems);

  // Rows without a class are kept when they name a lesson and a teacher:
  // upper-school students with that teacher's course get them, and so do the
  // teachers named (also one who only stands in).
  const allEntries = sortEntries(
    fetchedPages
      .flatMap((page) => page.entries)
      .filter(
        (entry) =>
          entry.className ||
          (/\d/.test(entry.lesson) && (courseTeachers(entry).length > 0 || teacherCodes(entry.substitute).length > 0)),
      ),
  );
  const classes = Array.from(
    new Set(allEntries.map((entry) => entry.className).filter(Boolean)),
  ).sort((left, right) =>
    left.localeCompare(right, "de-DE", { numeric: true }),
  );
  const noticeMap = new Map<string, DayNotice>();
  fetchedPages.forEach(({ meta }) => {
    meta.notices.forEach((text) => {
      noticeMap.set(`${meta.date}|${text}`, { date: meta.date, text });
    });
  });
  const notices = Array.from(noticeMap.values());
  const dayMap = new Map<string, PlanDay>();
  fetchedPages.forEach(({ meta }) => {
    if (meta.date && !dayMap.has(meta.date)) {
      dayMap.set(meta.date, {
        date: meta.date,
        dayLabel: meta.dayLabel,
        weekLabel: meta.weekLabel,
      });
    }
  });
  const days = Array.from(dayMap.values()).sort((left, right) =>
    left.date.localeCompare(right.date),
  );
  const latestSourceUpdatedAt =
    fetchedPages
      .map((page) => page.meta.sourceUpdatedAt)
      .filter((value): value is string => Boolean(value))
      .sort()
      .at(-1) ?? null;
  const now = new Date().toISOString();

  const payload: SubstitutionPayload = {
    success: true,
    stale: false,
    days,
    diagnostics,
    sourceUrl: buildPageUrl(base, 1),
    pageCount,
    fetchedPages: fetchedPages.length,
    lastUpdated: now,
    lastSuccessfulUpdate: now,
    sourceUpdatedAt: latestSourceUpdatedAt,
    classes,
    entries: allEntries,
    notices,
    warnings: [...warnings, ...problems],
    error:
      problems.length > 0
        ? "Der Plan konnte nicht vollständig gelesen werden."
        : failedPages > 0
          ? "Ein Teil der Seiten konnte nicht geladen werden."
          : null,
  };
  return { payload, reason: null };
}

/**
 * The break supervisions from the school's second website, for the teacher
 * version. Read on their own: whatever happens here never touches the plan
 * (its entries, warnings or notifications). Incomplete counts as failed, so
 * that a missing supervision is not mistaken for "none".
 */
export async function fetchSupervisions(): Promise<SupervisionPayload> {
  const failure: SupervisionPayload = { success: false, days: [], sourceUpdatedAt: null, entries: [] };
  if (!SUPERVISION_BASE_URL) {
    return failure;
  }
  const firstPage = await fetchPage(SUPERVISION_BASE_URL, 1);
  if (firstPage.kind !== "ok") {
    return failure;
  }
  const { pages, failedPages } = await collectPages(
    SUPERVISION_BASE_URL,
    parseSubstitutionPage(firstPage.html, 1),
    [],
  );
  if (failedPages > 0 || pages.some((page) => !page.stats.headerFound && page.stats.tableRows > 0)) {
    return failure;
  }
  const entries = pages.flatMap((page) => page.supervisions);
  if (entries.some((entry) => entry.date === "")) {
    return failure;
  }
  return {
    success: true,
    days: [...new Set(pages.map((page) => page.meta.date).filter((date): date is string => date !== null))].sort(),
    sourceUpdatedAt:
      pages.map((page) => page.meta.sourceUpdatedAt).filter((value) => value !== null).sort().at(-1) ?? null,
    entries,
  };
}
