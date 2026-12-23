export type SubstitutionEntry = {
  id: string;
  className: string;
  lesson: string;
  type: string;
  substitute: string;
  teacher: string;
  room: string;
  subject: string;
  text: string;
  date: string;
  page: number;
};

/** A break supervision someone takes over (only on the school's second website). */
export type Supervision = {
  date: string;
  /** "2/3": the break between the 2nd and the 3rd lesson; "0/1": before school. */
  lesson: string;
  /** The teacher's abbreviation as in the plan. */
  teacher: string;
  /** "05 C-EG", as in the plan. */
  place: string;
};

export type SupervisionPayload = {
  success: boolean;
  /** The days the source covers: on others nothing is known (not "none"). */
  days: string[];
  sourceUpdatedAt: string | null;
  entries: Supervision[];
};

export type DayNotice = {
  date: string | null;
  text: string;
};

export type PlanDay = {
  date: string;
  /** "Donnerstag" */
  dayLabel: string | null;
  /** "Woche A" */
  weekLabel: string | null;
};

export type SubstitutionPayload = {
  success: boolean;
  stale: boolean;
  /** All days covered by the fetched pages, ascending. */
  days: PlanDay[];
  pageCount: number;
  fetchedPages: number;
  lastUpdated: string | null;
  lastSuccessfulUpdate: string | null;
  sourceUpdatedAt: string | null;
  classes: string[];
  entries: SubstitutionEntry[];
  notices: DayNotice[];
  warnings: string[];
  /** Results of the self-check; non-empty means the plan may be incomplete. */
  diagnostics: string[];
  /** Link to the original plan, for checking by hand. */
  sourceUrl: string;
  error: string | null;
};

export type PageMetadata = {
  pageNumber: number;
  /** "Seite x / y" — Untis numbers pages per day. */
  pageOfDay: number | null;
  pagesOfDay: number | null;
  /** Page the Untis monitor shows next (meta refresh); 1 after the last page. */
  nextPage: number | null;
  date: string | null;
  dayLabel: string | null;
  weekLabel: string | null;
  sourceUpdatedAt: string | null;
  notices: string[];
};

export type ParseStats = {
  /** A substitution table header ("Klasse(n)", "Stunde", …) was recognised. */
  headerFound: boolean;
  /** Distinct data rows in the page's tables, counted independently of the parser. */
  tableRows: number;
  /** Of those, the rows the parser read into entries (counted the same way). */
  readRows: number;
  /** Header cells the parser does not know; their content is not shown. */
  unknownColumns: string[];
};

export type ParsedPage = {
  meta: PageMetadata;
  entries: SubstitutionEntry[];
  /** Break supervisions, kept apart: they are nothing for students. */
  supervisions: Supervision[];
  stats: ParseStats;
};

export type FetchedPage =
  | {
      kind: "ok";
      pageNumber: number;
      url: string;
      html: string;
    }
  | {
      kind: "missing";
      pageNumber: number;
      url: string;
      reason: string;
    }
  | {
      kind: "error";
      pageNumber: number;
      url: string;
      reason: string;
    };
