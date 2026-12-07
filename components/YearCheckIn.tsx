"use client";

/**
 * The yearly check-in: a once-a-year event on the Plan tab. When a new calendar
 * year starts, the plan's year-specific decisions (this year's spending, Roth
 * conversion, RMD, balances) are shown for the new year, and the user either
 * keeps the plan as it stands or changes any part of it. It stays up until they
 * choose "Keep this plan", so customizing first and then confirming works.
 *
 * Pure display: every number is passed in from app/plan/page.tsx.
 */

import Link from "next/link";
import { money } from "@/lib/format";

const adjustHref = (step: string) => `/?step=${step}`;

/** The last year the user completed a check-in, or null if they haven't
 *  finished setup. A plan set up in some year counts as checked in for it. */
export function lastCheckInYear(checkInYear: number | undefined, walkthroughDoneAt: number | undefined): number | null {
  if (checkInYear != null) return checkInYear;
  return walkthroughDoneAt != null ? new Date(walkthroughDoneAt).getFullYear() : null;
}

export function YearCheckIn({
  year,
  lastYear,
  spending,
  conversion,
  conversionsOn,
  showConversion,
  rmd,
  balancesAt,
  onKeep,
}: {
  year: number;
  lastYear: number;
  spending: number;
  /** This year's conversion as the plan stands (the recommendation, unless the
   *  user already picked an amount for this year). */
  conversion: number;
  conversionsOn: boolean;
  /** Whether a Roth conversion is relevant for this household at all. */
  showConversion: boolean;
  rmd: number;
  balancesAt: number | null;
  onKeep: () => void;
}) {
  const rows: { icon: string; label: string; value: string; note?: string; href?: string; action?: string }[] = [
    {
      icon: "💰",
      label: "Account balances",
      value: balancesAt ? `updated ${new Date(balancesAt).toLocaleDateString(undefined, { month: "short", year: "numeric" })}` : "—",
      note: "Start the year from your actual January balances.",
      href: "/accounts",
      action: "Update",
    },
    {
      icon: "💵",
      label: "Spending",
      value: `${money(spending)}/yr`,
      note: "What you plan to spend this year, after tax.",
      href: adjustHref("spend"),
      action: "Change",
    },
  ];
  if (showConversion) {
    rows.push({
      icon: "🔁",
      label: `Roth conversion for ${year}`,
      value: !conversionsOn ? "off" : conversion > 0.5 ? money(conversion) : "none this year",
      note: conversionsOn ? "Freshly sized for this year's brackets. Take it, pick your own amount, or skip." : "Turned off in your plan.",
      href: adjustHref("rollconfirm"),
      action: "Customize",
    });
  }
  if (rmd > 0.5) {
    rows.push({
      icon: "📌",
      label: "Required withdrawal (RMD)",
      value: money(rmd),
      note: "Set by law. Must be taken by Dec 31.",
    });
  }

  return (
    <section className="mt-3 rounded-2xl border border-primary/30 bg-primary/[0.05] p-4">
      <div className="text-[10px] font-semibold uppercase tracking-wide text-primary">New year · yearly check-in</div>
      <h2 className="mt-1 text-lg font-bold leading-snug">It&apos;s {year}. Keep your plan, or change something?</h2>
      <p className="mt-1 text-[13px] leading-relaxed text-foreground/70">
        Your plan was last confirmed for {lastYear}. A new year brings new tax brackets, a new RMD and a freshly sized
        conversion, and this page already uses them. Here&apos;s what your plan does in {year}:
      </p>

      <ul className="mt-3 divide-y divide-border/60 overflow-hidden rounded-xl border border-border bg-card">
        {rows.map((r) => (
          <li key={r.label} className="flex items-center gap-3 px-3 py-2.5">
            <span className="text-base" aria-hidden>{r.icon}</span>
            <span className="min-w-0 flex-1">
              <span className="flex flex-wrap items-baseline justify-between gap-x-2">
                <span className="text-[13px] font-medium">{r.label}</span>
                <span className="tabular text-[13px] font-semibold">{r.value}</span>
              </span>
              {r.note && <span className="block text-[11px] leading-snug text-foreground/60">{r.note}</span>}
            </span>
            {r.href ? (
              <Link
                href={r.href}
                className="press shrink-0 rounded-full border border-primary/30 bg-primary/5 px-3 py-1 text-[12px] font-semibold text-primary"
              >
                {r.action} →
              </Link>
            ) : (
              <span className="w-[5.75rem] shrink-0" aria-hidden />
            )}
          </li>
        ))}
      </ul>

      <div className="mt-3 flex flex-col gap-2 sm:flex-row">
        <button
          onClick={onKeep}
          className="press flex-1 rounded-xl bg-primary px-3 py-2.5 text-[14px] font-semibold text-white"
        >
          ✓ Keep this plan for {year}
        </button>
        <Link
          href={adjustHref("aboutyou")}
          className="press flex-1 rounded-xl border border-primary/30 bg-card px-3 py-2.5 text-center text-[14px] font-semibold text-primary"
        >
          Walk through everything again
        </Link>
      </div>
      <p className="mt-2 text-[11px] leading-snug text-foreground/60">
        Changes you make save as you go. This check-in stays here until you keep the plan, so you can customize first and
        then confirm. It comes back every January.
      </p>
    </section>
  );
}
