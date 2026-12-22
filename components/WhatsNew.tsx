"use client";

/**
 * The quick guide: where everything is, and what's new. It opens by itself once,
 * after the launch splash, and again only when GUIDE_VERSION changes. The sidebar
 * and the Learn tab can open it any time (openGuide).
 */

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useStore } from "@/components/HouseholdProvider";
import { SPLASH_DONE } from "@/components/SplashScreen";
import { useModal } from "@/components/useModal";

/** Change this when there's something new worth opening the guide for. */
const GUIDE_VERSION = "2026-12";
const KEY = "rto-guide-seen";
const OPEN = "rto-guide-open";

export const openGuide = () => window.dispatchEvent(new Event(OPEN));

type Item = { icon: string; title: string; text: string; href?: string; go?: string };

const places = (setup: string): Item[] => [
  { icon: "✏️", title: "Setup", text: "Your answers. Tap any one to change it, and every page updates.", href: setup },
  { icon: "📋", title: "Plan", text: "What to do this year, in order, with the amount for each account. Your PDF report is here too.", href: "/plan" },
  { icon: "📊", title: "Forecast", text: "How long the money lasts. Three views: Overview, Year by year and What if?", href: "/projection" },
  { icon: "⚖️", title: "Compare", text: "Any two plans side by side: tax, RMDs and what's left for family.", href: "/scenarios" },
  { icon: "💼", title: "Accounts", text: "Your balances and who owns each one. Your saved plans are here too.", href: "/accounts" },
  { icon: "📖", title: "Learn", text: "The rules and terms in plain English.", href: "/learn" },
];

const NEWS: Item[] = [
  { icon: "🔎", title: "See the math behind any number", text: "Tap a number with a dotted underline to see how it's worked out, together or for each spouse." },
  { icon: "🗂️", title: "Keep more than one plan", text: "Copy your plan, name it and try things out. The original stays as it was.", href: "/accounts", go: "See your plans" },
  { icon: "✍️", title: "Set your own amounts", text: "Change a Roth conversion or withdrawal for one year or several.", href: "/projection#years", go: "Open Year by year" },
  { icon: "⚖️", title: "Compare side by side", text: "See your numbers next to the recommendation, or next to another plan, at each age.", href: "/scenarios", go: "Open Compare" },
  { icon: "🏡", title: "Home, health and care", text: "Add your home, health insurance before 65 and long-term care costs.", href: "/?step=homehealth", go: "Add them" },
];

/** Has this browser used the app before? */
const usedBefore = () => ["rto-mode", "rto-plans", "rto-own-household", "rto-settings", "rto-demo-settings"].some((k) => localStorage.getItem(k) != null);

export function WhatsNew() {
  const [open, setOpen] = useState(false);
  const pathname = usePathname();
  const [returning, setReturning] = useState(true);
  const path = useRef(pathname);
  path.current = pathname;

  useEffect(() => {
    // Checked now, before the app saves anything of its own.
    try {
      setReturning(usedBefore());
    } catch {
      /* storage blocked */
    }
    const show = () => setOpen(true);
    const first = () => {
      try {
        // The report is a page to read and print, so nothing opens over it.
        if (localStorage.getItem(KEY) !== GUIDE_VERSION && !path.current.startsWith("/report")) show();
      } catch {
        /* storage blocked: it couldn't remember being closed, so don't open it */
      }
    };
    window.addEventListener(OPEN, show);
    window.addEventListener(SPLASH_DONE, first);
    return () => {
      window.removeEventListener(OPEN, show);
      window.removeEventListener(SPLASH_DONE, first);
    };
  }, []);

  const close = useCallback(() => {
    try {
      localStorage.setItem(KEY, GUIDE_VERSION);
    } catch {
      /* fine: it just closes */
    }
    setOpen(false);
  }, []);
  return open ? createPortal(<Guide returning={returning} onClose={close} />, document.body) : null;
}

function Guide({ returning, onClose }: { returning: boolean; onClose: () => void }) {
  const { mode, settings } = useStore();
  const titleId = useId();
  const panel = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState<"where" | "new">("where");
  useModal(panel, onClose);
  useEffect(() => {
    body.current?.scrollTo({ top: 0 });
  }, [page]);

  const items = page === "where" ? places(settings.walkthroughDone?.[mode] ? "/setup" : "/") : NEWS;
  const row = (x: Item) => (
    <>
      <span aria-hidden className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-xl leading-none">{x.icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] font-semibold leading-snug">{x.title}</span>
        <span className="block text-[13px] leading-snug text-foreground/75">{x.text}</span>
        {x.go && <span className="mt-0.5 block text-[13px] font-semibold text-primary">{x.go} →</span>}
      </span>
      {x.href && !x.go && <span aria-hidden className="shrink-0 text-foreground/50">›</span>}
    </>
  );
  return (
    <div className="fixed inset-0 z-[80] flex items-end justify-center print:hidden lg:items-center lg:p-6">
      <div className="scrim-in absolute inset-0 bg-black/45" onClick={onClose} aria-hidden />
      <div
        ref={panel}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        style={{ outline: "none", boxShadow: "0 25px 50px -12px rgb(0 0 0 / 0.25)" }}
        className="sheet-panel relative flex max-h-[92%] w-full flex-col overflow-hidden rounded-t-3xl bg-card shadow-2xl outline-none lg:max-h-full lg:max-w-xl lg:rounded-2xl"
      >
        <div className="flex items-start justify-between gap-3 px-4 pt-3.5">
          <div>
            <h2 id={titleId} className="text-[20px] font-bold leading-snug">{returning ? "What's new" : "A quick guide"}</h2>
            <p className="text-[13px] leading-snug text-foreground/70">{returning ? "A lot has changed. Here's where to find everything." : "Here's where to find everything."}</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="press -mr-1.5 -mt-1 flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[22px] text-foreground/65">
            ×
          </button>
        </div>
        <div className="border-b border-border px-4 pb-3 pt-2.5">
          <div role="group" aria-label="Guide" className="flex rounded-xl bg-foreground/[0.06] p-0.5">
            {([["where", "Where things are"], ["new", returning ? "New things to try" : "Things to try"]] as const).map(([k, label]) => (
              <button key={k} type="button" onClick={() => setPage(k)} aria-pressed={page === k} className={`press flex-1 rounded-[10px] px-3 py-2 text-[13px] font-semibold lg:py-1.5 ${page === k ? "bg-card text-primary shadow-sm" : "text-foreground/70"}`}>
                {label}
              </button>
            ))}
          </div>
        </div>
        <div ref={body} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 py-1.5">
          <ul>
            {items.map((x) => (
              <li key={x.title}>
                {x.href ? (
                  <Link
                    href={x.href}
                    onClick={(e) => {
                      // Already on that page: move to the view directly, which the page listens for.
                      const [path, hash] = x.href!.split("#");
                      if (hash && window.location.pathname === path) {
                        e.preventDefault();
                        window.location.hash = hash;
                      }
                      onClose();
                    }}
                    className="press flex items-center gap-3 rounded-xl px-2 py-2 hover:bg-foreground/5">{row(x)}</Link>
                ) : (
                  <div className="flex items-center gap-3 px-2 py-2">{row(x)}</div>
                )}
              </li>
            ))}
          </ul>
        </div>
        <div className="border-t border-border px-4 pt-3" style={{ paddingBottom: "calc(0.75rem + env(safe-area-inset-bottom))" }}>
          <button type="button" onClick={() => (page === "where" ? setPage("new") : onClose())} className="press w-full rounded-xl bg-primary px-4 py-3 text-[15px] font-semibold text-white lg:py-2.5">
            {page === "where" ? (returning ? "Next: what's new" : "Next: things to try") : "Got it"}
          </button>
          <p className="mt-2 text-center text-[12px] text-foreground/65">
            Open this again from <span className="lg:hidden">the Learn tab</span><span className="hidden lg:inline">the menu on the left</span>.
          </p>
        </div>
      </div>
    </div>
  );
}
