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

export type PlanJump = { day: string; target: string };

/** A notification can scroll once, after its refresh, unless the user has taken over. */
export function useNotificationJump(refresh: () => Promise<void>, day: string | null, canJump: boolean) {
  const sequence = useRef(0);
  const [request, setRequest] = useState<(PlanJump & { token: number }) | null>(null);
  const cancel = useCallback(() => { sequence.current += 1; }, []);
  const queue = useCallback((jump: PlanJump) => {
    const token = ++sequence.current;
    const started = performance.now();
    void refresh().then(() => {
      if (token === sequence.current && performance.now() - started < 8_000) {
        setRequest({ ...jump, token });
      }
    }).catch(() => undefined);
  }, [refresh]);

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
      if (!canJump || request.day !== day || document.querySelector("dialog[open]")) return;
      const cards = document.querySelectorAll<HTMLElement>(
        `[data-plan-entry="${request.target}"][data-plan-date="${request.day}"]`,
      );
      const card = Array.from(cards).find((item) =>
        item.getClientRects().length > 0 && getComputedStyle(item).visibility === "visible",
      );
      if (card) reveal(card);
    });
    return () => cancelAnimationFrame(frame);
  }, [request, canJump, day, cancel]);

  return { queue, cancel };
}
