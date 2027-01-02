import { useEffect, useRef, useState } from "react";

const FIRST = 12;
const MORE = 24;

/** How many cards each column had rendered, so that going back to the board finds its scroll position. */
const limits = new Map<string, number>();

/**
 * The cards of a column to render: the first few, and more as the column is
 * scrolled. Every rendered card takes part in each step of a drag, so a board
 * with hundreds of them would stutter. `endRef` goes on an element that
 * reaches up from the end of the list (board-view.tsx).
 *
 * The dragged card always stays rendered: dropped on a long column's free
 * space, its place is after the cards shown so far.
 *
 * `place` names the column and the visit to the board (the history entry).
 */
export function useCardWindow(ids: string[], activeId: string | null, place: string) {
  const [limit, setLimit] = useState(() => limits.get(place) ?? FIRST);
  const endRef = useRef<HTMLSpanElement>(null);
  const more = ids.length > limit;
  useEffect(() => {
    const end = endRef.current;
    if (!more || !end) return;
    // A new observer for each limit: it reports at once whether the end is still in reach.
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setLimit((current) => current + MORE);
    });
    observer.observe(end);
    return () => observer.disconnect();
  }, [more, limit]);

  useEffect(() => {
    if (limit > FIRST) limits.set(place, limit);
  }, [limit, place]);

  let shown = more ? ids.slice(0, limit) : ids;
  if (more && activeId && !shown.includes(activeId) && ids.includes(activeId)) shown = [...shown, activeId];
  return { shown, more, endRef };
}
