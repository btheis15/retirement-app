"use client";

import { RefObject, useEffect } from "react";

/** What every pop-up needs while it's open: the page behind stays put, Escape
 *  closes it, and Tab stays inside it. */
export function useModal(panel: RefObject<HTMLElement | null>, onClose: () => void) {
  useEffect(() => {
    const before = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    panel.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
      if (e.key === "Tab" && panel.current) {
        const all = [...panel.current.querySelectorAll<HTMLElement>("button, select, a[href], [tabindex='0']")].filter((x) => x.offsetParent);
        if (!all.length) return;
        const first = all[0];
        const last = all[all.length - 1];
        const at = document.activeElement;
        if (e.shiftKey && (at === first || at === panel.current)) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && at === last) { e.preventDefault(); first.focus(); }
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.body.style.overflow = before;
      document.removeEventListener("keydown", onKey, true);
    };
  }, [panel, onClose]);
}
