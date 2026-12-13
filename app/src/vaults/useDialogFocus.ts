import { useEffect, useRef } from "react";

export function useDialogFocus(open: boolean, busy: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  const busyRef = useRef(busy);
  const closeRef = useRef(close);
  busyRef.current = busy;
  closeRef.current = close;
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    const background = document.querySelector(".app-shell") as HTMLElement | null;
    const wasInert = background?.inert || false;
    if (background) background.inert = true;
    const node = ref.current;
    const focusable = () =>
      Array.from(
        node?.querySelectorAll<HTMLElement>(
          'button:not(:disabled),input:not(:disabled),textarea:not(:disabled),select:not(:disabled),a[href],[tabindex="0"]',
        ) || [],
      ).filter((el) => el.getClientRects().length > 0);
    (
      node?.querySelector<HTMLElement>("[data-initial-focus]:not(:disabled)") ||
      focusable()[0] ||
      node
    )?.focus();
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (!busyRef.current) closeRef.current();
      }
      if (event.key === "Tab") {
        const items = focusable(),
          first = items[0],
          last = items[items.length - 1];
        if (!first) {
          event.preventDefault();
          node?.focus();
        } else if (
          event.shiftKey &&
          (document.activeElement === first ||
            !node?.contains(document.activeElement))
        ) {
          event.preventDefault();
          last.focus();
        } else if (
          !event.shiftKey &&
          (document.activeElement === last ||
            !node?.contains(document.activeElement))
        ) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", key, true);
    return () => {
      document.removeEventListener("keydown", key, true);
      if (background) background.inert = wasInert;
      if (previous?.isConnected) previous.focus();
    };
  }, [open]);
  return ref;
}
