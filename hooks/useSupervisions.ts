import { useEffect, useState } from "react";
import type { SupervisionPayload } from "@/lib/types";

export type SupervisionState =
  | { status: "loading" }
  | { status: "failed" }
  | { status: "ready"; data: SupervisionPayload };

const REQUEST_TIMEOUT_MS = 15_000;

/**
 * The break supervisions, only asked for in the teacher version, and again
 * whenever the plan was refreshed (`planVersion`). A failed refresh drops the
 * older answer: rather a clear "not available" than one that may be outdated.
 */
export function useSupervisions(active: boolean, planVersion: string | null): SupervisionState {
  const [state, setState] = useState<SupervisionState>({ status: "loading" });

  useEffect(() => {
    if (!active) {
      return;
    }
    let cancelled = false;
    fetch("/api/supervision", { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
      .then(async (response) => (await response.json()) as SupervisionPayload)
      .then((data) => {
        if (!cancelled) setState(data.success ? { status: "ready", data } : { status: "failed" });
      })
      .catch(() => {
        if (!cancelled) setState({ status: "failed" });
      });
    return () => {
      cancelled = true;
    };
  }, [active, planVersion]);

  return state;
}
