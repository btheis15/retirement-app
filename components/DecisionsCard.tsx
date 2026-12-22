"use client";

/**
 * "Decisions you haven't made yet" — the app never decides for the user, so
 * every decision still open is listed with the value the numbers assume until
 * then, and a link to the step where the user makes it.
 */
import Link from "next/link";
import { useState } from "react";
import { useStore } from "@/components/HouseholdProvider";
import { openDecisions } from "@/lib/decisions";

export function DecisionsCard({ year = new Date().getFullYear(), className = "" }: { year?: number; className?: string }) {
  const { household, settings } = useStore();
  const open = openDecisions(household, settings, year);
  const [show, setShow] = useState(false);
  if (open.length === 0) return null;
  return (
    <div className={`rounded-2xl border border-accent/40 bg-accent/[0.07] p-4 ${className}`}>
      <button onClick={() => setShow((x) => !x)} aria-expanded={show} className="press flex w-full items-center gap-2 text-left">
        <span aria-hidden className="text-lg leading-none">🧭</span>
        <span className="min-w-0 flex-1">
          <span className="block font-semibold">{`${open.length} decision${open.length === 1 ? "" : "s"} you haven't made yet`}</span>
          <span className="block text-[12.5px] leading-snug text-foreground/70">
            The numbers use an assumption for each until you choose. None of them is a recommendation.
          </span>
        </span>
        <span className="shrink-0 text-[13px] font-semibold text-primary">{show ? "Hide" : "Review"}</span>
      </button>
      {show && (
      <ul className="mt-2 divide-y divide-border/60">
        {open.map((d) => (
          <li key={d.id} className="flex items-center justify-between gap-3 py-1.5 text-[12.5px]">
            <span className="min-w-0">
              <span className="font-medium">{d.label}</span>
              <span className="block text-[11.5px] text-foreground/60">Assumed for now: {d.value}</span>
            </span>
            <Link href={`/?step=${d.step}`} className="press shrink-0 rounded-full border border-primary px-2.5 py-0.5 text-[12px] font-semibold text-primary">
              Decide
            </Link>
          </li>
        ))}
      </ul>
      )}
    </div>
  );
}
