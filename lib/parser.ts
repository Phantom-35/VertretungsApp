import { OPEN_ROOM, OPEN_SUBSTITUTE, getEntryKind } from "@/lib/entries";
import {
  findByClass,
  findElements,
  getAttribute,
  hasClass,
  parseHtml,
  textOf,
  type HtmlElement,
  type HtmlNode,
} from "@/lib/html";
import { schoolLocalToIso } from "@/lib/time";
import type { PageMetadata, ParsedPage, SubstitutionEntry, Supervision } from "@/lib/types";

const tableHeaderAliases: Record<string, keyof ParsedRow> = {
  "klasse(n)": "className",
  klasse: "className",
  stunde: "lesson",
  std: "lesson",
  art: "type",
  vertreter: "substitute",
  vertretung: "substitute",
  fach: "subject",
  text: "text",
  hinweis: "text",
  // The school's second website names the subject instead of the teacher.
  "(fach)": "subject",
  "(lehrer)": "teacher",
  lehrer: "teacher",
  raum: "room",
};

type ParsedRow = {
  className: string;
  lesson: string;
  type: string;
  substitute: string;
  teacher: string;
  room: string;
  subject: string;
  text: string;
};

// Untis fills cells without a real value with these markers (e.g. EVA rows).
const placeholderValues = new Set(["+", "-", "---", "???"]);

export function normalizeWhitespace(value: string) {
  // `\s` also covers non-breaking spaces (&nbsp;).
  return value.replace(/\s+/g, " ").trim();
}

function normalizeHeader(value: string) {
  return normalizeWhitespace(value).toLowerCase();
}

function normalizeCell(value: string) {
  const normalized = normalizeWhitespace(value);
  return placeholderValues.has(normalized) ? "" : normalized;
}

function pad(value: number) {
  return value.toString().padStart(2, "0");
}

function parseGermanDateTime(value: string) {
  const match = value.match(
    /(\d{1,2})\.(\d{1,2})\.(\d{4})\s+(\d{1,2}):(\d{2})/,
  );

  if (!match) {
    return null;
  }

  const [, dayText, monthText, yearText, hourText, minuteText] = match;
  return schoolLocalToIso(
    Number(yearText),
    Number(monthText),
    Number(dayText),
    Number(hourText),
    Number(minuteText),
  );
}

function parseGermanDate(value: string) {
  const match = value.match(/(\d{1,2})\.(\d{1,2})\.(\d{4})/);

  if (!match) {
    return null;
  }

  const [, dayText, monthText, yearText] = match;
  return `${yearText}-${pad(Number(monthText))}-${pad(Number(dayText))}`;
}

/** A cell's text; a line break ("SWI<br>TU3") separates words like a space. */
function cellText(cell: HtmlElement) {
  return normalizeWhitespace(textOf(cell, " "));
}

function bodyText(page: HtmlNode) {
  return findElements(page, "body").map((body) => textOf(body)).join("");
}

function extractTitle(page: HtmlNode) {
  const titleElement = findByClass(page, "mon_title");
  const title = titleElement ? normalizeWhitespace(textOf(titleElement)) : "";
  if (title) {
    return title;
  }

  // Fallback for layouts without the CSS class: the line with date and page.
  return (
    bodyText(page)
      .split(/\r?\n/)
      .map((line) => normalizeWhitespace(line))
      .find((line) => /\d{1,2}\.\d{1,2}\.\d{4}/.test(line) && /Seite\s+\d+/i.test(line)) ??
    ""
  );
}

/** `<meta http-equiv="refresh" content="10; URL=subst_002.htm">` -> 2 */
function extractNextPage(page: HtmlNode) {
  const refresh = findElements(page, "meta").find(
    (element) => getAttribute(element, "http-equiv")?.toLowerCase() === "refresh",
  );
  const content = (refresh && getAttribute(refresh, "content")) ?? "";
  const match = content.match(/subst_(\d+)\.htm/i);
  return match ? Number(match[1]) : null;
}

/** Rows of the "Nachrichten zum Tag" table. */
function extractNotices(page: HtmlNode) {
  const infoTables = findElements(page, "table").filter((table) => hasClass(table, "info"));
  // A Set, because a row of a nested table is found from both tables.
  const rows = new Set(infoTables.flatMap((table) => findElements(table, "tr")));

  return Array.from(rows)
    .map((row) =>
      findElements(row, "td")
        .map((cell) =>
          // "<b>Revision</b><br>09:20 Mathe": the lines of a notice stay apart.
          textOf(cell, "\n")
            .split("\n")
            .map(normalizeWhitespace)
            .filter(Boolean)
            .join(" · "),
        )
        .filter(Boolean)
        .join(" – "),
    )
    .filter(Boolean);
}

function extractMetadata(page: HtmlNode, pageNumber: number): PageMetadata {
  // e.g. "8.10.2026 Donnerstag, Woche A (Seite 1 / 3)". The page counter
  // restarts for every day.
  const title = extractTitle(page);
  const dateMatch = title.match(/(\d{1,2}\.\d{1,2}\.\d{4})(?:\s+([A-Za-zÄÖÜäöüß]+))?/);
  const weekMatch = title.match(/Woche\s+[A-Z]\b/i);
  const pageMatch = title.match(/Seite\s+(\d+)\s*\/\s*(\d+)/i);
  const sourceMatch = bodyText(page).match(
    /Stand:\s*(\d{1,2}\.\d{1,2}\.\d{4}\s+\d{1,2}:\d{2})/,
  );

  return {
    pageNumber,
    pageOfDay: pageMatch ? Number(pageMatch[1]) : null,
    pagesOfDay: pageMatch ? Number(pageMatch[2]) : null,
    nextPage: extractNextPage(page),
    date: dateMatch ? parseGermanDate(dateMatch[1]) : null,
    dayLabel: dateMatch?.[2] ?? null,
    weekLabel: weekMatch ? weekMatch[0] : null,
    sourceUpdatedAt: sourceMatch ? parseGermanDateTime(sourceMatch[1]) : null,
    notices: extractNotices(page),
  };
}

function getHeaderMap(table: HtmlElement) {
  const rows = findElements(table, "tr");

  for (let index = 0; index < rows.length; index += 1) {
    // Keep empty cells so that column indices stay aligned with the data rows.
    const cells = findElements(rows[index], "th", "td").map((cell) =>
      normalizeHeader(cellText(cell)),
    );

    if (
      cells.filter(Boolean).length >= 4 &&
      cells.some((cell) => cell.includes("klasse")) &&
      cells.some((cell) => cell.includes("stunde"))
    ) {
      const mapping = new Map<number, keyof ParsedRow>();
      const unknownColumns: string[] = [];

      cells.forEach((cell, cellIndex) => {
        const alias = tableHeaderAliases[cell];
        if (alias) {
          mapping.set(cellIndex, alias);
        } else if (cell) {
          unknownColumns.push(cell);
        }
      });

      return { headerRowIndex: index, mapping, unknownColumns };
    }
  }

  return null;
}

function buildEntryId(entry: Omit<SubstitutionEntry, "id">) {
  return [
    entry.page,
    entry.className,
    entry.lesson,
    entry.type,
    entry.substitute,
    entry.teacher,
    entry.room,
    entry.subject,
    entry.text,
  ].join("|");
}

/**
 * Counts the data rows of the substitution tables without relying on the
 * header detection, so that the parse result can be cross-checked.
 */
/** A data row's cells as the self-check compares them ("???" stays, see OPEN_SUBSTITUTE). */
function cellTexts(rowElement: HtmlElement) {
  return findElements(rowElement, "td").map((cell) => {
    const text = cellText(cell);
    return text === "???" ? text : normalizeCell(text);
  });
}

function countDataRows(page: HtmlNode) {
  const rows = new Set<string>();

  findElements(page, "table")
    .filter((table) => !hasClass(table, "info") && !hasClass(table, "mon_head"))
    .flatMap((table) => findElements(table, "tr"))
    .forEach((rowElement) => {
      const cells = cellTexts(rowElement);
      const isHeader =
        normalizeHeader(cells[0] ?? "").startsWith("klasse") &&
        normalizeHeader(cells[1] ?? "") === "stunde";

      // Skipped by the parser as well (see there).
      const isSupervision = !cells[0] && cells.some((cell) => normalizeHeader(cell) === "pausenaufsicht");

      if (cells.length >= 4 && !isHeader && !isSupervision && cells.some(Boolean)) {
        rows.add(cells.join("|"));
      }
    });

  return rows.size;
}

export function parseSubstitutionPage(html: string, pageNumber: number): ParsedPage {
  const page = parseHtml(html);
  const meta = extractMetadata(page, pageNumber);
  const parsedEntries: SubstitutionEntry[] = [];
  const supervisions = new Map<string, Supervision>();
  let headerFound = false;
  const unknownColumns = new Set<string>();
  const readRows = new Set<string>();

  findElements(page, "table").forEach((table) => {
    const header = getHeaderMap(table);

    if (!header || header.mapping.size === 0) {
      return;
    }

    headerFound = true;
    header.unknownColumns.forEach((column) => unknownColumns.add(column));

    const rows = findElements(table, "tr").slice(header.headerRowIndex + 1);

    rows.forEach((rowElement) => {
      const cells = findElements(rowElement, "td", "th");
      if (cells.length === 0) {
        return;
      }

      const row: ParsedRow = {
        className: "",
        lesson: "",
        type: "",
        substitute: "",
        teacher: "",
        room: "",
        subject: "",
        text: "",
      };
      let openRoom = false;

      cells.forEach((cell, index) => {
        const key = header.mapping.get(index);
        if (!key) {
          return;
        }

        const value = cellText(cell);
        // "???" as substitute: nobody found yet, which students should see.
        row[key] = key === "substitute" && value === OPEN_SUBSTITUTE ? value : normalizeCell(value);
        if (key === "room" && value === OPEN_ROOM) {
          openRoom = true;
        }
      });
      // "???" as room: not decided yet. It matters where the lesson takes
      // place, not for a cancelled lesson or self-study.
      if (openRoom && !row.room && !["cancelled", "self-study"].includes(getEntryKind(row.type))) {
        row.room = OPEN_ROOM;
      }

      // Long tables can repeat the header row.
      if (
        normalizeHeader(row.className).startsWith("klasse") &&
        normalizeHeader(row.lesson) === "stunde"
      ) {
        return;
      }

      // Break supervision (only on the school's second website) is for
      // teachers, has no class and is no change for students: kept apart.
      if (!row.className && normalizeHeader(row.type) === "pausenaufsicht") {
        const supervision = {
          date: meta.date ?? "",
          lesson: row.lesson,
          teacher: row.substitute,
          place: row.room === OPEN_ROOM ? "" : row.room,
        };
        supervisions.set(Object.values(supervision).join("|"), supervision);
        return;
      }

      if (
        !row.lesson &&
        !row.className &&
        !row.type &&
        !row.substitute &&
        !row.teacher &&
        !row.room &&
        !row.subject &&
        !row.text
      ) {
        return;
      }

      const entryBase = {
        className: row.className,
        lesson: row.lesson,
        type: row.type,
        substitute: row.substitute,
        teacher: row.teacher,
        room: row.room,
        subject: row.subject,
        text: row.text,
        date: meta.date ?? "",
        page: pageNumber,
      };

      parsedEntries.push({
        ...entryBase,
        id: buildEntryId(entryBase),
      });
      // Only full rows, as countDataRows counts them: a note spanning the
      // whole table is read, but must not hide a row that was not. Rows that
      // differ only in an unknown column still count once (one is lost).
      if (cellTexts(rowElement).length >= 4) {
        readRows.add(buildEntryId(entryBase));
      }
    });
  });

  const uniqueEntries = Array.from(
    new Map(parsedEntries.map((entry) => [entry.id, entry])).values(),
  );

  return {
    meta,
    entries: uniqueEntries,
    supervisions: [...supervisions.values()],
    stats: {
      headerFound,
      tableRows: countDataRows(page),
      readRows: readRows.size,
      unknownColumns: Array.from(unknownColumns),
    },
  };
}
