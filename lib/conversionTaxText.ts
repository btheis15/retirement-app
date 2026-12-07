/**
 * Plain-English wording for HOW a Roth conversion's tax gets paid — one source for
 * every view (the walkthrough's tax step, the Plan tab's to-do list, the yearly
 * check-in, the report), so the instruction always matches the numbers the plan
 * was built on (planYear's conversionFunding) and no view relies on the user
 * remembering what they picked somewhere else.
 */

import { money } from "./format";
import { ConversionFunding, ConversionTaxSource } from "./optimizer";

export const TAX_SOURCE_META: Record<ConversionTaxSource, { label: string; short: string; phrase: string; how: string }> = {
  outside: {
    label: "From savings, then by selling brokerage investments",
    short: "savings, then brokerage",
    phrase: "paying it from savings, then by selling brokerage investments",
    how: "The whole conversion lands in your Roth. You pay the tax separately: from cash savings first, then by selling some brokerage investments. Selling realizes capital gains, and that tax is included.",
  },
  cash: {
    label: "From savings only",
    short: "savings only",
    phrase: "paying it from savings only",
    how: "The tax comes from your cash savings (checking, savings, money market, CDs). Your investments are never sold for it. Once savings run out, the rest is withheld from the conversion.",
  },
  withhold: {
    label: "Withhold it from the conversion",
    short: "withheld from the conversion",
    phrase: "withholding it from the conversion",
    how: "On the conversion form, the custodian withholds the tax and sends it to the IRS. One step, and it counts as paid on time. Less lands in the Roth.",
  },
};

/** "you're under 59½" wording guard. */
const penaltyLine = (f: ConversionFunding) =>
  f.penalty > 0.5
    ? `Because you're under 59½, the withheld money counts as an early withdrawal: the IRS adds a 10% penalty of about ${money(f.penalty)}, which the withholding covers.`
    : null;

/** The exact steps for one year's conversion, in order. */
export function conversionSteps(conversion: number, f: ConversionFunding | null): string[] {
  if (conversion <= 0.5) return [];
  if (!f) return [`Convert ${money(conversion)} from your pre-tax IRA/401(k) to your Roth.`];
  const steps: string[] = [];
  steps.push(
    f.withheld > 0.5
      ? `Convert ${money(conversion)} from your pre-tax IRA/401(k) to your Roth. On the conversion form, have ${money(f.withheld)} withheld for taxes, so ${money(f.toRoth)} lands in your Roth.`
      : `Convert ${money(conversion)} from your pre-tax IRA/401(k) to your Roth. On the conversion form, choose no tax withholding, so all ${money(conversion)} lands in your Roth.`,
  );
  if (f.brokerageSale > 0.5)
    steps.push(
      `Sell about ${money(f.brokerageSale)} of your brokerage investments to pay ${f.fromCash > 0.5 ? "the rest of " : ""}the tax. That sale adds about ${money(f.gainTax)} of capital-gains tax, which this amount already covers.`,
    );
  const outside = f.fromCash + f.brokerageSale;
  if (outside > 0.5)
    steps.push(
      `Pay ${money(outside)} to the IRS${f.fromCash > 0.5 ? ` (${f.brokerageSale > 0.5 ? `${money(f.fromCash)} of it ` : ""}from your cash savings)` : ""} as an estimated tax payment (IRS Direct Pay or Form 1040-ES), by the next quarterly due date after you convert: Apr 15, Jun 15, Sep 15 or Jan 15.`,
    );
  const pen = penaltyLine(f);
  if (pen) steps.push(pen);
  return steps;
}

/** One-sentence summary: where this year's conversion tax comes from. */
export function fundingSummary(conversion: number, f: ConversionFunding | null, chosen = true): string {
  if (!f || conversion <= 0.5) return "";
  const parts: string[] = [];
  if (f.fromCash > 0.5) parts.push(`${money(f.fromCash)} from savings`);
  if (f.brokerageSale > 0.5) parts.push(`${money(f.brokerageSale)} from selling brokerage investments`);
  if (f.withheld > 0.5) parts.push(`${money(f.withheld)} withheld from the conversion`);
  const total = f.incomeTax + f.gainTax + f.penalty;
  return `Tax on it: about ${money(total)}, paid ${parts.join(" + ")} (${chosen ? "your choice" : "not chosen for this year yet, so using"}: ${TAX_SOURCE_META[f.source].short}). ${money(f.toRoth)} lands in your Roth.`;
}

/** Why the choice didn't fully hold this year (savings or brokerage ran out). */
export function fundingShortfallNote(f: ConversionFunding | null): string | null {
  if (!f || f.withheld <= 0.5 || f.source === "withhold") return null;
  return f.source === "cash"
    ? `Your cash savings can't cover all of it this year, so ${money(f.withheld)} is withheld from the conversion.`
    : `Your savings and brokerage can't cover all of it this year, so ${money(f.withheld)} is withheld from the conversion.`;
}
