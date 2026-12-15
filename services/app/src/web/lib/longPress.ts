/**
 * A long press on a touch screen, for what a Cmd- or Ctrl-click does with a mouse (Kael,
 * 2026-12-15: leaving a breakdown's category or transaction out on a phone). A touch held still
 * for `LONG_PRESS_MS` calls the handler; the click that may follow it, and the device's own menu
 * for a held touch, are swallowed. Mice and pens are left alone.
 */
import { useEffect, useRef, type MouseEvent, type PointerEvent } from "react";

/** As long as the charts' (ledger-graphs-ui's `LONG_PRESS_MS`; not imported, so the charts stay
 * out of the first load). */
export const LONG_PRESS_MS = 500;

/** Whether a click asks to toggle: Cmd on a Mac, Ctrl elsewhere. */
export const toggles = (e: MouseEvent) => e.metaKey || e.ctrlKey;

type Press = { timer: ReturnType<typeof setTimeout>; x: number; y: number } | null;

/** `press(handler)`: the props that make an element call `handler` on a long press. */
export function useLongPress() {
  const pressing = useRef<Press>(null);
  const fired = useRef(false);
  const cancel = () => {
    if (pressing.current) clearTimeout(pressing.current.timer);
    pressing.current = null;
  };
  useEffect(() => cancel, []);
  return (handler: () => void) => ({
    onPointerDown: (e: PointerEvent) => {
      cancel();
      fired.current = false;
      if (e.pointerType !== "touch") return;
      pressing.current = {
        x: e.clientX,
        y: e.clientY,
        timer: setTimeout(() => {
          pressing.current = null;
          fired.current = true;
          navigator.vibrate?.(15);
          handler();
        }, LONG_PRESS_MS),
      };
    },
    onPointerMove: (e: PointerEvent) => {
      const at = pressing.current;
      if (at && Math.hypot(e.clientX - at.x, e.clientY - at.y) > 10) cancel();
    },
    onPointerUp: cancel,
    onPointerCancel: cancel,
    onContextMenu: (e: MouseEvent) => {
      if (pressing.current || fired.current) e.preventDefault();
    },
    // Capture: before a link or button acts on the click a long press can end in.
    onClickCapture: (e: MouseEvent) => {
      if (!fired.current) return;
      fired.current = false;
      e.preventDefault();
      e.stopPropagation();
    },
  });
}
