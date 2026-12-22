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
import type { ReactNode } from "react";
import { M } from "@/components/MathPopup";
import { money, moneyCompact } from "@/lib/format";
import { YearDecision } from "@/lib/defaults";
import { TAX_SOURCE_META } from "@/lib/conversionTaxText";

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
  balanceNow,
  prev,
  prevConversionDone,
  taxSourceLabel,
  taxSourceChosen,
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
  balanceNow: number;
  /** What the plan decided for the last recorded year, for reference. */
  prev: (YearDecision & { year: number }) | null;
  /** Dollars the user marked done for last year's conversion, if they did. */
  prevConversionDone: number | null;
  /** How the conversion's tax is paid (the user's choice, or the default in use). */
  taxSourceLabel?: string;
  taxSourceChosen?: boolean;
  onKeep: () => void;
}) {
  const py = prev?.year;
  const prevConversion = (() => {
    if (!prev) return undefined;
    const rec = prev.recommendedConversion;
    let t: string;
    switch (prev.conversionChoice) {
      case "off":
        t = "conversions were off";
        break;
      case "skipped":
        t = rec > 0.5 ? `you skipped it (recommended was ${money(rec)})` : "you skipped it";
        break;
      case "custom":
        t = `you chose ${money(prev.conversion)}${rec > 0.5 ? ` (recommended was ${money(rec)})` : ""}`;
        break;
      default:
        t = prev.conversion > 0.5 ? `you took the recommended ${money(prev.conversion)}` : "none was recommended";
    }
    if (prevConversionDone != null) t += ` · marked done: ${money(prevConversionDone)}`;
    return t;
  })();
  const rows: { icon: string; label: string; value: ReactNode; note?: string; prev?: string; href?: string; action?: string }[] = [
    {
      icon: "💰",
      label: "Account balances",
      value: balancesAt ? `updated ${new Date(balancesAt).toLocaleDateString(undefined, { month: "short", year: "numeric" })}` : "—",
      note: "Start the year from your actual January balances.",
      prev: prev ? `started near ${moneyCompact(prev.startBalance)} · now ${moneyCompact(balanceNow)}` : undefined,
      href: "/accounts",
      action: "Update",
    },
    {
      icon: "💵",
      label: "Spending",
      value: <M t="spending">{money(spending)}/yr</M>,
      note: "What you plan to spend this year, after tax.",
      prev: prev ? `${money(prev.spending)}/yr` : undefined,
      href: adjustHref("spend"),
      action: "Change",
    },
  ];
  if (showConversion) {
    rows.push({
      icon: "🔁",
      label: `Roth conversion for ${year}`,
      value: !conversionsOn ? "off" : conversion > 0.5 ? <M t="conversion">{money(conversion)}</M> : "none this year",
      note: conversionsOn ? "Freshly sized for this year's brackets. Take it, pick your own amount, or skip." : "Turned off in your plan.",
      prev: prevConversion,
      href: adjustHref("rollconfirm"),
      action: "Customize",
    });
    if (conversionsOn && taxSourceLabel) {
      rows.push({
        icon: "🧾",
        label: "How the conversion's tax is paid",
        value: taxSourceLabel,
        note: taxSourceChosen
          ? `Your choice for ${year}. It decides how much of the tax comes out of the converted money and how much lands in your Roth.`
          : `Not chosen for ${year} yet, so the plan carries this over for now. Choose again for this year.`,
        prev:
          prev?.taxSource && py != null
            ? `${TAX_SOURCE_META[prev.taxSource].short}${
                (prev.taxWithheld ?? 0) > 0.5 ? `, ${money(prev.taxWithheld!)} out of the converted money` : ", none out of the converted money"
              }${prev.toRoth != null ? `, ${money(prev.toRoth)} into the Roth` : ""}`
            : undefined,
        href: adjustHref("convtax"),
        action: "Change",
      });
    }
  }
  if (rmd > 0.5) {
    rows.push({
      icon: "📌",
      label: "Required withdrawal (RMD)",
      value: <M t="rmd">{money(rmd)}</M>,
      note: "Set by law. Must be taken by Dec 31.",
      prev: prev && prev.rmd > 0.5 ? money(prev.rmd) : prev ? "none" : undefined,
    });
  }

  return (
    <section className="mt-3 rounded-2xl border border-primary/30 bg-primary/[0.05] p-4">
      <div className="text-[10px] font-semibold uppercase tracking-wide text-primary">New year · yearly check-in</div>
      <h2 className="mt-1 text-lg font-bold leading-snug">It&apos;s {year}. Keep your plan, or change something?</h2>
      <p className="mt-1 text-[13px] leading-relaxed text-foreground/70">
        Your plan was last confirmed for {lastYear}. A new year brings new tax brackets, a new RMD and a freshly sized
        conversion, and this page already uses them. Here&apos;s what your plan does in {year}
        {prev ? <>, with what you decided for {py} underneath for reference</> : null}:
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
              {r.prev && (
                <span className="mt-1 inline-block rounded-md bg-foreground/[0.05] px-1.5 py-0.5 text-[11px] leading-snug text-foreground/70">
                  <span className="font-semibold">{py}:</span> {r.prev}
                </span>
              )}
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
