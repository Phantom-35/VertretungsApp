import { useCallback, useEffect, useRef, useState } from "react";

function fullyVisible(card: HTMLElement) {
  const rect = card.getBoundingClientRect();
  const stickyHeader = card.closest("main")?.querySelector("header.sticky");
  const top = Math.max(0, stickyHeader?.getBoundingClientRect().bottom ?? 0);
  return rect.width > 0 && rect.height > 0 && rect.top >= top && rect.bottom <= window.innerHeight
    && rect.left >= 0 && rect.right <= window.innerWidth;
}

function reveal(card: HTMLElement) {
  if (!fullyVisible(card)) card.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
  card.focus({ preventScroll: true });
}

/** Only jump to an off-screen card that still carries a visible „Neu“ badge. */
export function useNewEntryJump(scope: string) {
  const listRef = useRef<HTMLDivElement>(null);
  const last = useRef<{ scope: string; target: string } | null>(null);
  const jumpToNew = () => {
    const cards = Array.from(listRef.current?.querySelectorAll<HTMLElement>("[data-new-entry]") ?? []);
    const after = last.current?.scope === scope
      ? cards.findIndex((card) => card.dataset.planEntry === last.current?.target) + 1
      : 0;
    const card = [...cards.slice(after), ...cards.slice(0, after)].find((item) => !fullyVisible(item));
    if (!card?.dataset.planEntry) return;
    last.current = { scope, target: card.dataset.planEntry };
    reveal(card);
  };
  return { listRef, jumpToNew };
}

export type PlanJump = { day: string; target: string; slot: string | null };

export type NotificationNotice =
  | { kind: "changed"; day: string; slot: string; target: string }
  | { kind: "missing" | "uncertain" };

function visibleCards(selector: string) {
  return Array.from(document.querySelectorAll<HTMLElement>(selector)).filter((item) =>
    item.getClientRects().length > 0 && getComputedStyle(item).visibility === "visible",
  );
}

function slotCards(day: string, slot: string) {
  const cards = visibleCards(`[data-plan-slot="${slot}"][data-plan-date="${day}"]`);
  // Some Untis uploads repeat the same row on two pages.
  return [...new Map(cards.map((card) => [card.dataset.planEntry, card])).values()];
}

/** A notification can scroll once, after its refresh, unless the user has taken over. */
export function useNotificationJump(
  refresh: () => Promise<void>, day: string | null, ownPlan: boolean, canVerify: boolean,
) {
  const sequence = useRef(0);
  const [request, setRequest] = useState<(PlanJump & { token: number; late: boolean }) | null>(null);
  const [notice, setNotice] = useState<NotificationNotice | null>(null);
  const dismiss = useCallback(() => setNotice(null), []);
  const cancel = useCallback(() => { sequence.current += 1; }, []);
  const queue = useCallback((jump: PlanJump) => {
    dismiss();
    const token = ++sequence.current;
    const started = performance.now();
    void refresh().then(() => {
      if (token === sequence.current) {
        setRequest({ ...jump, token, late: performance.now() - started >= 8_000 });
      }
    }).catch(() => undefined);
  }, [dismiss, refresh]);

  useEffect(() => {
    const events = ["pointerdown", "touchmove", "wheel", "keydown"] as const;
    events.forEach((type) => window.addEventListener(type, cancel, { passive: true }));
    return () => {
      cancel();
      events.forEach((type) => window.removeEventListener(type, cancel));
    };
  }, [cancel]);

  useEffect(() => {
    if (!request || request.token !== sequence.current) return;
    const frame = requestAnimationFrame(() => {
      if (request.token !== sequence.current) return;
      cancel();
      if (!ownPlan || document.querySelector("dialog[open]")) return;
      if (request.day === day) {
        const [card] = visibleCards(`[data-plan-entry="${request.target}"][data-plan-date="${request.day}"]`);
        if (card) {
          if (!request.late) reveal(card);
          return;
        }
      }
      if (!canVerify) {
        setNotice({ kind: "uncertain" });
        return;
      }
      const matches = request.slot && request.day === day ? slotCards(day, request.slot) : [];
      const target = matches[0]?.dataset.planEntry;
      if (matches.length === 1 && target && request.slot) {
        setNotice({ kind: "changed", day: request.day, slot: request.slot, target });
      } else {
        setNotice({ kind: matches.length > 1 ? "uncertain" : "missing" });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [request, ownPlan, canVerify, day, cancel]);

  const openReplacement = () => {
    if (notice?.kind !== "changed" || !ownPlan || !canVerify || notice.day !== day) return;
    const matches = slotCards(notice.day, notice.slot);
    if (matches.length === 1 && matches[0].dataset.planEntry === notice.target) reveal(matches[0]);
  };

  return { queue, cancel, notice, dismiss, openReplacement };
}
