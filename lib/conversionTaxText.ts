/**
 * Plain-English wording for HOW a Roth conversion's tax gets paid — one source for
 * every view (the walkthrough's tax step, the Plan tab's to-do list, the yearly
 * check-in, the report), so the instruction always matches the numbers the plan
 * was built on (planYear's conversionFunding) and no view relies on the user
 * remembering what they picked somewhere else.
 */

import { money } from "./format";
import { ConversionFunding, ConversionTaxPick, ConversionTaxSource, WITHHOLD_PICK } from "./optimizer";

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
    how: "The tax comes from your cash savings (checking, savings, money market, CDs). Your investments are never sold for it. Once savings run out, the rest comes out of the converted money.",
  },
  accounts: {
    label: "Your own split",
    short: "your own split",
    phrase: "your own split across the accounts you picked",
    how: "You decide exactly where it comes from: a set dollar amount or a percent from any savings or brokerage account, part out of the converted money if you like, and the rest from the accounts you pick, in your order. Accounts you leave out are never touched for this tax. Anything your picks don't cover is withheld from the conversion.",
  },
  withhold: {
    label: "Pay it out of the converted money",
    short: "out of the converted money",
    phrase: "paying it out of the converted money",
    how: "When you convert, the custodian sends part of the converted money straight to the IRS for the tax (the conversion form calls this \"withholding\"). Nothing to pay separately, and it counts as paid on time, but less lands in the Roth.",
  },
};

/** "you're under 59½" wording guard. */
const penaltyLine = (f: ConversionFunding) =>
  f.penalty > 0.5
    ? `Because you're under 59½, the part sent to the IRS counts as an early withdrawal: the IRS adds a 10% penalty of about ${money(f.penalty)}, which also comes out of the converted money.`
    : null;

/** "$X from Savings, $Y from Brokerage" — the exact accounts, in order. */
export function accountList(f: ConversionFunding, kind?: "cash" | "brokerage"): string {
  const parts = f.byAccount.filter((p) => (!kind || p.kind === kind) && p.amount > 0.5).map((p) => `${money(p.amount)} from ${p.label}`);
  if (parts.length <= 1) return parts.join("");
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

/** The exact steps for one year's conversion, in order. */
export function conversionSteps(conversion: number, f: ConversionFunding | null): string[] {
  if (conversion <= 0.5) return [];
  if (!f) return [`Convert ${money(conversion)} from your pre-tax IRA/401(k) to your Roth.`];
  const steps: string[] = [];
  steps.push(
    f.withheld > 0.5
      ? `Convert ${money(conversion)} from your pre-tax IRA/401(k) to your Roth. On the conversion form, have ${money(f.withheld)} withheld for taxes (the custodian sends it to the IRS for you), so ${money(f.toRoth)} lands in your Roth.`
      : `Convert ${money(conversion)} from your pre-tax IRA/401(k) to your Roth. On the conversion form, choose no tax withholding, so all ${money(conversion)} lands in your Roth.`,
  );
  if (f.brokerageSale > 0.5)
    steps.push(
      `Sell ${accountList(f, "brokerage")} to pay ${f.fromCash > 0.5 ? "the rest of " : ""}the tax. Selling realizes about ${money(
        f.byAccount.reduce((t, p) => t + p.gain, 0),
      )} of capital gain, which adds about ${money(f.gainTax)} of tax; this amount already covers it.`,
    );
  const outside = f.fromCash + f.brokerageSale;
  if (outside > 0.5)
    steps.push(
      `Pay ${money(outside)} to the IRS (${accountList(f, "cash") ? `${accountList(f, "cash")}${f.brokerageSale > 0.5 ? ", plus the sale proceeds" : ""}` : "the sale proceeds"}) as an estimated tax payment (IRS Direct Pay or Form 1040-ES), by the next quarterly due date after you convert: Apr 15, Jun 15, Sep 15 or Jan 15.`,
    );
  if (f.source === "accounts" && f.withheld > 0.5)
    steps.push(`Per your split, ${money(f.withheld)} of the tax comes out of the converted money (that includes anything your picked accounts couldn't cover).`);
  const pen = penaltyLine(f);
  if (pen) steps.push(pen);
  return steps;
}

/** One-sentence summary: where this year's conversion tax comes from. */
export function fundingSummary(conversion: number, f: ConversionFunding | null, chosen = true): string {
  if (!f || conversion <= 0.5) return "";
  const parts: string[] = [];
  if (f.fromCash > 0.5) parts.push(accountList(f, "cash"));
  if (f.brokerageSale > 0.5) parts.push(`selling ${accountList(f, "brokerage")}`);
  if (f.withheld > 0.5) parts.push(`${money(f.withheld)} out of the converted money`);
  const total = f.incomeTax + f.gainTax + f.penalty;
  return `Tax on it: about ${money(total)}, paid ${parts.join(" + ")} (${chosen ? "your choice" : "not chosen for this year yet, so using"}: ${TAX_SOURCE_META[f.source].short}). ${money(f.toRoth)} lands in your Roth.`;
}

/** Why the choice didn't fully hold this year (savings or brokerage ran out). */
export function fundingShortfallNote(f: ConversionFunding | null): string | null {
  if (!f || f.withheld <= 0.5 || f.source === "withhold") return null;
  if (f.source === "accounts") return `Per your split, ${money(f.withheld)} comes out of the converted money this year.`;
  return f.source === "cash"
    ? `Your cash savings can't cover all of it this year, so ${money(f.withheld)} comes out of the converted money.`
    : `Your savings and brokerage can't cover all of it this year, so ${money(f.withheld)} comes out of the converted money.`;
}

/** The user's own split in words, in the order it's applied:
 *  "$1,000 from Savings, 25% out of the converted money, the rest from Brokerage". */
export function describePicks(picks: ConversionTaxPick[], accounts: { id: string; label: string }[]): string {
  const name = (id: string) => (id === WITHHOLD_PICK ? "out of the converted money" : `from ${accounts.find((a) => a.id === id)?.label ?? "an account"}`);
  const fixed = picks.filter((p) => p.mode !== "rest");
  const rest = picks.filter((p) => p.mode === "rest");
  const parts = [
    ...fixed.map((p) => `${p.mode === "pct" ? `${p.value}%` : money(p.value)} ${name(p.id)}`),
    ...rest.map((p, i) => `${i === 0 ? "the rest" : "then"} ${name(p.id)}`),
  ];
  return parts.length ? parts.join(", ") : "nothing picked, so all of it comes out of the converted money";
}
