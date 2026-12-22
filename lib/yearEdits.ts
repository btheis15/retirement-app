/**
 * Years the user set by hand: their own Roth conversion or IRA/401k withdrawal
 * for any number of years. Every view that lets someone change a year (the
 * year-by-year tables, the Plan tab, the walkthrough) writes through here, and
 * every number in the app reads the result through planContext.activeAssumptions,
 * so an amount changed in one place changes everywhere.
 *
 * Amounts are stored in the year's own (future) dollars.
 */
import { conversionPicksOf, PlannerSettings, YearConversion } from "./defaults";

type Patch = Partial<PlannerSettings>;

/** No hand-set conversions (IRA withdrawals kept): what the plan itself would convert. */
export const NO_CONVERSION_EDITS: Patch = {
  conversionPick: null,
  conversionPicks: undefined,
  conversionOthers: undefined,
};

/** No hand-set years at all (spread into a patch when switching plans). */
export const NO_YEAR_EDITS: Patch = { ...NO_CONVERSION_EDITS, pretaxPicks: undefined };

const thisYear = () => new Date().getFullYear();

/** The hand-set conversion years from `from` on (nothing when conversions are off). */
function activeConversionPicks(s: PlannerSettings, from = thisYear()): [number, YearConversion][] {
  if (!s.useConversions) return [];
  return Object.entries(conversionPicksOf(s))
    .map(([y, p]) => [Number(y), p] as [number, YearConversion])
    .filter(([y]) => y >= from)
    .sort((a, b) => a[0] - b[0]);
}

function pretaxYears(s: PlannerSettings, from = thisYear()): number[] {
  return Object.keys(s.pretaxPicks ?? {}).map(Number).filter((y) => y >= from).sort((a, b) => a - b);
}

/** Whether any year from now on differs from the plan because the user set it. */
export function hasYearEdits(s: PlannerSettings, from = thisYear()): boolean {
  return (s.useConversions && s.conversionOthers === "none") || activeConversionPicks(s, from).length > 0 || pretaxYears(s, from).length > 0;
}

/** Set (or clear) conversions. A number is that year's amount (0 = none that
 *  year), "plan" follows the plan that year, null clears the year. */
export function setConversionYears(s: PlannerSettings, changes: Record<string, number | "plan" | null>): Patch {
  const now = thisYear();
  // With conversions off, an amount applies to the years set and nothing else:
  // the app doesn't start converting other years on its own.
  const others: "plan" | "none" = s.useConversions ? (s.conversionOthers ?? "plan") : "none";
  const picks: Record<string, YearConversion> = Object.fromEntries(activeConversionPicks(s, now));
  for (const [y, v] of Object.entries(changes)) {
    if (v == null || (v === "plan" && others === "plan")) delete picks[y];
    else if (v === "plan") picks[y] = { plan: true };
    else {
      const amount = Math.max(0, Math.round(v));
      picks[y] = amount > 0 ? { amount } : { amount: 0, skipped: true };
    }
  }
  const at = Date.now();
  const decided = { ...s.decided };
  for (const [y, v] of Object.entries(changes)) if (v != null) decided[`conversion:${y}`] = at;
  return { ...withPicks(picks, others), decided };
}

function withPicks(picks: Record<string, YearConversion>, others: "plan" | "none"): Patch {
  const converts = others === "plan" || Object.values(picks).some((p) => p.plan || p.amount > 0);
  return converts
    ? { useConversions: true, conversionOthers: others === "none" ? "none" : undefined, conversionPicks: picks, conversionPick: null }
    : { useConversions: false, conversionOthers: undefined, conversionPicks: undefined, conversionPick: null };
}

/** What the years the user didn't set do: the plan's own amount, or nothing. */
export function setConversionOthers(s: PlannerSettings, others: "plan" | "none"): Patch {
  const picks = Object.fromEntries(activeConversionPicks(s).filter(([, p]) => others === "none" || !p.plan));
  return withPicks(picks, others);
}

/** Set (or clear, with null) the total pre-tax withdrawal for years. */
export function setPretaxYears(s: PlannerSettings, changes: Record<string, number | null>): Patch {
  const now = thisYear();
  const picks: Record<string, number> = Object.fromEntries(Object.entries(s.pretaxPicks ?? {}).filter(([y]) => Number(y) >= now));
  for (const [y, v] of Object.entries(changes)) {
    if (v == null) delete picks[y];
    else picks[y] = Math.max(0, Math.round(v));
  }
  return { pretaxPicks: Object.keys(picks).length ? picks : undefined };
}

/** Put every year back to the plan's own amounts. */
export function clearYearEdits(s: PlannerSettings): Patch {
  return { ...NO_YEAR_EDITS, ...withPicks({}, s.useConversions ? (s.conversionOthers ?? "plan") : "none") };
}

/** "2027, 2029–2031" */
export function yearRanges(years: number[]): string {
  const out: string[] = [];
  for (let i = 0; i < years.length; ) {
    let j = i;
    while (j + 1 < years.length && years[j + 1] === years[j] + 1) j++;
    out.push(j > i ? `${years[i]}–${years[j]}` : `${years[i]}`);
    i = j + 1;
  }
  return out.join(", ");
}

/** The hand-set years in words, e.g. "your own Roth conversions in 2027–2029".
 *  Empty when there are none. */
export function yearEditsPhrase(s: PlannerSettings): string {
  const conv = activeConversionPicks(s).filter(([, p]) => !p.plan).map(([y]) => y);
  const pre = pretaxYears(s);
  const parts: string[] = [];
  if (conv.length) parts.push(`your own Roth conversions in ${yearRanges(conv)}`);
  if (s.useConversions && s.conversionOthers === "none") parts.push("no conversions in the other years");
  if (pre.length) parts.push(`your own IRA withdrawals in ${yearRanges(pre)}`);
  return parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}` : (parts[0] ?? "");
}
