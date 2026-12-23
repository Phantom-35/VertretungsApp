import { fetchSupervisions } from "@/lib/scraper";
import type { SupervisionPayload } from "@/lib/types";

const CACHE_TTL_MS = 5 * 60_000;
/** After a failure the school's server is left alone for a moment. */
const FAILURE_BACKOFF_MS = 60_000;

type State = { payload: SupervisionPayload; expiresAt: number };
let state: State | null = null;
let inFlight: Promise<SupervisionPayload> | null = null;

/** The break supervisions, read at most every few minutes per server instance. */
export async function getSupervisions(): Promise<SupervisionPayload> {
  if (state && state.expiresAt > Date.now()) {
    return state.payload;
  }
  inFlight ??= fetchSupervisions()
    .then((payload) => {
      state = { payload, expiresAt: Date.now() + (payload.success ? CACHE_TTL_MS : FAILURE_BACKOFF_MS) };
      return payload;
    })
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}
