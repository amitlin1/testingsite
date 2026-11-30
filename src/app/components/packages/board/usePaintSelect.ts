"use client";
import React from "react";

/** Marks a row the paint can reach: `data-pick-id={id}` on its outer element. */
export const PICK_ROW_ATTR = "data-pick-id";

type Drag = { ids: string[]; anchor: number; last: number; paint: boolean; before: Set<string> };

/**
 * A checkbox column you can paint: pressing a row's checkbox flips it at once,
 * and dragging up or down from there gives every row between the first and
 * the one under the pointer that same state (moving back gives the rows left
 * behind their state again). A plain click is a one-row paint. The keyboard
 * goes through `toggle` (Space on the focused checkbox).
 *
 * `ids` are the rows that can be picked, in their order on screen.
 */
export function usePaintSelect(ids: string[]) {
  const [selected, setSelected] = React.useState<Set<string>>(() => new Set());
  const [painting, setPainting] = React.useState(false);
  const drag = React.useRef<Drag | null>(null);

  const paintTo = React.useCallback((to: number) => {
    const d = drag.current;
    if (!d || to === d.last) return;
    d.last = to;
    const [lo, hi] = d.anchor <= to ? [d.anchor, to] : [to, d.anchor];
    const next = new Set(d.before);
    for (let i = lo; i <= hi; i++) {
      if (d.paint) next.add(d.ids[i]);
      else next.delete(d.ids[i]);
    }
    setSelected(next);
  }, []);

  const onPickPointerDown = React.useCallback((id: string, e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const anchor = ids.indexOf(id);
    if (anchor < 0) return;
    e.preventDefault();
    window.getSelection()?.removeAllRanges();
    drag.current = { ids, anchor, last: -1, paint: !selected.has(id), before: new Set(selected) };
    setPainting(true);
    paintTo(anchor);

    const move = (ev: PointerEvent) => {
      const row = document.elementFromPoint(ev.clientX, ev.clientY)?.closest<HTMLElement>(`[${PICK_ROW_ATTR}]`);
      const i = row ? drag.current?.ids.indexOf(row.getAttribute(PICK_ROW_ATTR) ?? "") ?? -1 : -1;
      if (i >= 0) paintTo(i);
    };
    // The press already flipped the box: the click that follows must reach
    // neither the checkbox (it would flip it back) nor the row (it would open it).
    const swallow = (ev: MouseEvent) => { ev.stopPropagation(); ev.preventDefault(); };
    const up = () => {
      drag.current = null;
      setPainting(false);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      window.addEventListener("click", swallow, { capture: true, once: true });
      window.setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 400);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  }, [ids, selected, paintTo]);

  const toggle = React.useCallback((id: string) => {
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  }, []);

  const clear = React.useCallback(() => setSelected(new Set()), []);

  return { selected, painting, onPickPointerDown, toggle, clear };
}
