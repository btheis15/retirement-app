/**
 * Year pace — turns the year's plan into "where should I be TODAY?"
 *
 * The plan says things like "withdraw $150,000 this year and roll $60,000 to
 * Roth." A retiree opening the app in July needs that translated into a pace:
 * roughly how much per month, how much should already be done by now, and which
 * real calendar deadlines are coming up (quarterly estimated taxes, the Dec 31
 * RMD/conversion deadline, Medicare open enrollment). Pure and date-injected so
 * it's testable; the UI passes `new Date()`.
 *
 * ⚠️ Educational estimates only — not tax, legal, or investment advice.
 */

import { YearPlan } from "./optimizer";
import { Household, monthsWorkedInYear } from "./accounts";
import { adjustedAnnualBenefit, ssChecksInYear, ssFirstCheckMonth } from "./socialSecurity";

export interface PaceItem {
  /** Short label, e.g. "Withdraw from savings". */
  label: string;
  /** Total planned for the year (nominal dollars). */
  annual: number;
  /** What the user says is already done this year (null = not entered). */
  done: number | null;
  /** Still to do from the as-of month on (annual − done, or all of it). */
  still: number;
  /** `still` spread over the months left (counting the as-of month). */
  perMonth: number;
  tone: "taxable" | "deferred" | "roth" | "tax" | "ss";
}

export interface PaceDeadline {
  /** e.g. "Sep 15" */
  when: string;
  date: Date;
  label: string;
  detail: string;
  /** Days from the as-of date (0 = that day). */
  inDays: number;
}

/** One person's Social Security checks still to come this year. */
export interface SsUpcoming {
  who: "self" | "spouse";
  label: string;
  /** One monthly check (after any earnings-test holdback, approximately). */
  monthlyCheck: number;
  checksLeft: number;
  /** e.g. "Oct–Dec" (empty when none are left). */
  months: string;
  totalLeft: number;
  /** True when this year is the first year of checks. */
  startsThisYear: boolean;
  /** First check this year (1–12), or 13 for next January. */
  firstMonth: number;
}

export interface TaxPayment {
  when: string;
  date: Date;
  amount: number;
}

export interface YearPace {
  year: number;
  /** The month the user says it is (1–12); defaults to today's. */
  asOfMonth: number;
  monthName: string;
  /** True when the as-of month isn't the real calendar month. */
  isPreview: boolean;
  /** Months left in the year, counting the as-of month. */
  monthsLeft: number;
  /** 0..1 — how much of the year is behind the as-of month. */
  yearFraction: number;
  items: PaceItem[];
  /** Steady checks arriving each month as of the as-of month (SS + pension +
   *  other streams + take-home pay while still working). */
  guaranteedMonthly: number;
  /** The year's spending target / 12. */
  spendingMonthly: number;
  /** Total savings draw for the year (all buckets, RMD included). */
  totalDraw: number;
  /** This year's Roth conversion (0 when none). */
  conversion: number;
  ss: SsUpcoming[];
  tax: {
    /** The year's income tax the user pays themselves (withheld-from-the-
     *  conversion part excluded by the caller via extraTax). */
    year: number;
    paid: number | null;
    still: number;
    /** `still` spread over the months left: what to set aside each month from here. */
    perMonth: number;
    /** Remaining IRS estimated-tax due dates, with `still` split across them. */
    payments: TaxPayment[];
    /** Income that arrives late in the year (why the annualized method helps). */
    lateIncome: string[];
  };
  /** The next estimated payment's amount (0 if trivial) — kept for callers. */
  estTaxQuarterly: number;
  deadlines: PaceDeadline[];
}

export const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function fmtWhen(d: Date): string {
  return `${MONTHS[d.getMonth()].slice(0, 3)} ${d.getDate()}`;
}

function daysBetween(a: Date, b: Date): number {
  return Math.round((b.getTime() - a.getTime()) / 86_400_000);
}

/** IRS Form 1040-ES due dates covering the given tax year. */
function estimatedTaxDates(year: number): Date[] {
  return [
    new Date(year, 3, 15), // Apr 15
    new Date(year, 5, 15), // Jun 15
    new Date(year, 8, 15), // Sep 15
    new Date(year + 1, 0, 15), // Jan 15 next year
  ];
}

const monthSpan = (from: number, to: number) =>
  from > to ? "" : from === to ? MONTHS[from - 1].slice(0, 3) : `${MONTHS[from - 1].slice(0, 3)}–${MONTHS[to - 1].slice(0, 3)}`;

/**
 * The year's plan from where the user is now. Nothing is assumed to have been
 * done (or saved) before the as-of month unless the user says so: what's left
 * is spread over the months that are left, and the tax is split over the IRS
 * due dates still ahead.
 */
export function buildYearPace(
  plan: YearPlan,
  household: Household,
  opts: {
    now: Date;
    /** The month the user says it is (1–12). Unset → `now`'s month. */
    asOfMonth?: number;
    /** Tax already paid this year (withholding + estimates), if the user said. */
    taxPaid?: number;
    /** Already withdrawn from savings this year, if the user said. */
    withdrawn?: number;
    medicareEligible: boolean;
    /** Tax the caller knows about beyond this plan's own (e.g. the active
     *  projection's conversion tax when `plan` was computed without it). */
    extraTax?: number;
    /** This year's Roth conversion when `plan` was computed without it. */
    conversion?: number;
  },
): YearPace {
  const conversion = opts.conversion ?? plan.conversion;
  const year = opts.now.getFullYear();
  const realMonth = opts.now.getMonth() + 1;
  const asOfMonth = Math.min(12, Math.max(1, Math.round(opts.asOfMonth ?? realMonth)));
  const isPreview = asOfMonth !== realMonth;
  // The as-of DATE: today when it's the real month, else the 1st of that month.
  const asOf = isPreview ? new Date(year, asOfMonth - 1, 1) : opts.now;
  const monthsLeft = 13 - asOfMonth;
  const yearFraction = (asOfMonth - 1) / 12;

  const w = plan.withdrawals;
  const totalDraw = w.pretax + w.taxable + w.roth;
  const item = (label: string, annual: number, done: number | undefined, tone: PaceItem["tone"]): PaceItem => {
    const d = done != null && done >= 0 ? done : null;
    const still = Math.max(0, annual - (d ?? 0));
    return { label, annual, done: d, still, perMonth: still / monthsLeft, tone };
  };

  const yearTax = plan.tax.totalTax + plan.conversionTax + (opts.extraTax ?? 0);
  const items: PaceItem[] = [];
  if (totalDraw > 0.5) items.push(item("Withdraw from savings", totalDraw, opts.withdrawn, "taxable"));
  if (yearTax > 0.5) items.push(item("Pay income tax", yearTax, opts.taxPaid, "tax"));
  const taxItem = items.find((i) => i.tone === "tax");
  const taxStill = taxItem?.still ?? 0;

  // Social Security still to come, per person: the claim year pays only from
  // the first check on, and only the checks from the as-of month on are ahead.
  const spouseReal = household.spouse.birthYear > 1900;
  const people = (["self", "spouse"] as const).filter((w) => w === "self" || spouseReal);
  const grossOf = (who: "self" | "spouse") => {
    const p = household[who];
    return (adjustedAnnualBenefit(p.socialSecurityAnnual, p.birthYear, p.ssClaimAge) * ssChecksInYear(p, year)) / 12;
  };
  const grossAll = people.reduce((t, w) => t + grossOf(w), 0);
  // The engine's payable total already nets any earnings-test holdback.
  const payRatio = grossAll > 0 ? Math.min(1, plan.fixed.socialSecurity / grossAll) : 0;
  const ss: SsUpcoming[] = people
    .map((who) => {
      const p = household[who];
      const checks = ssChecksInYear(p, year);
      if (p.socialSecurityAnnual <= 0 || checks <= 0) return null;
      const startsThisYear = p.birthYear + p.ssClaimAge === year && Number.isInteger(p.ssClaimAge);
      const firstMonth = startsThisYear ? ssFirstCheckMonth(p) : 1;
      const monthlyCheck = (grossOf(who) / checks) * payRatio;
      const from = Math.max(asOfMonth, firstMonth);
      const checksLeft = Math.max(0, 13 - from);
      return {
        who,
        label: p.label || (who === "self" ? "You" : "Spouse"),
        monthlyCheck,
        checksLeft,
        months: monthSpan(from, 12),
        totalLeft: monthlyCheck * checksLeft,
        startsThisYear,
        firstMonth,
      };
    })
    .filter(Boolean) as SsUpcoming[];

  // Steady checks arriving each month as of the as-of month.
  const ssNow = ss.filter((x) => x.firstMonth <= asOfMonth).reduce((t, x) => t + x.monthlyCheck, 0);
  const monthsWorked = Math.max(monthsWorkedInYear(household.self, household, year), spouseReal ? monthsWorkedInYear(household.spouse, household, year) : 0);
  const payNow = monthsWorked >= asOfMonth && monthsWorked > 0 ? Math.max(0, plan.fixed.wages - plan.ficaTax) / monthsWorked : 0;
  const guaranteedMonthly = ssNow + plan.fixed.pension / 12 + plan.fixed.otherIncome / 12 + payNow;

  // The IRS due dates still ahead, with what's left split across them.
  const remaining = estimatedTaxDates(year).filter((d) => d >= asOf);
  const payments: TaxPayment[] =
    taxStill >= 1_000 ? remaining.map((date) => ({ when: fmtWhen(date), date, amount: taxStill / remaining.length })) : [];
  // Income that lands late in the year — the case where the annualized method
  // (Form 2210, Schedule AI) keeps the earlier quarters penalty-free.
  const lateIncome: string[] = [];
  if (conversion > 0.5) lateIncome.push("the Roth conversion");
  for (const x of ss) if (x.startsThisYear && x.firstMonth >= 4 && x.firstMonth <= 12) lateIncome.push(`${x.label}'s Social Security (starting in ${MONTHS[x.firstMonth - 1]})`);

  // Real calendar anchors, soonest first. Only future dates within ~14 months.
  const deadlines: PaceDeadline[] = [];
  const push = (date: Date, label: string, detail: string) => {
    const inDays = daysBetween(asOf, date);
    if (inDays < 0 || inDays > 430) return;
    deadlines.push({ when: fmtWhen(date), date, label, detail, inDays });
  };
  if (payments.length) {
    push(
      payments[0].date,
      "Estimated tax payment",
      `Pay about ${Math.round(payments[0].amount).toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 })} to the IRS (1040-ES), unless you have it withheld from a withdrawal instead.`,
    );
  }
  if (plan.rmd > 0.5) {
    push(new Date(year, 11, 31), "RMD deadline", "Your required minimum distribution must be fully out of pre-tax accounts by December 31.");
  }
  if (conversion > 0.5) {
    push(
      new Date(year, 11, 31),
      "Roth conversion deadline",
      "A conversion counts for the year it happens — complete it by December 31. One transfer or a few chunks both work.",
    );
  }
  if (opts.medicareEligible) {
    const oeStart = new Date(year, 9, 15); // Oct 15
    const oeEnd = new Date(year, 11, 7); // Dec 7
    push(asOf <= oeEnd ? oeStart : new Date(year + 1, 9, 15), "Medicare open enrollment", "Review your Part D / Advantage coverage — Oct 15 to Dec 7 every year.");
  }
  deadlines.sort((a, b) => a.inDays - b.inDays);

  return {
    year,
    asOfMonth,
    monthName: MONTHS[asOfMonth - 1],
    isPreview,
    monthsLeft,
    yearFraction,
    items,
    guaranteedMonthly,
    spendingMonthly: plan.spendingTarget / 12,
    totalDraw,
    conversion,
    ss,
    tax: {
      year: yearTax,
      paid: taxItem?.done ?? null,
      still: taxStill,
      perMonth: taxStill / monthsLeft,
      payments,
      lateIncome,
    },
    estTaxQuarterly: payments[0]?.amount ?? 0,
    deadlines,
  };
}
