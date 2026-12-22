/**
 * "Looking ahead" — turns the chosen plan's lifetime projection into a concrete,
 * year-by-year to-do list for the next several years, so the user can see what
 * they actually have to DO and plan around it (not just a chart).
 *
 * Each step is plain English in the user's own dollars: take the RMD, roll some
 * pre-tax to Roth, sell from the brokerage, etc. — plus the notable life events
 * that change the plan (Social Security starts, RMDs begin).
 *
 * ⚠️ Educational estimates only — not tax advice.
 */

import { ssPlanFor } from "./socialSecurity";
import type { AccountYear } from "./yearDetail";
import { Household, spouseIsReal, taxableOrderFor, taxableOrderPhrase } from "./accounts";
import { ProjectionResult, ProjectionRow } from "./projection";
import { rmdStartAge } from "./tax/constants";
import { money } from "./format";

export interface PlanAction {
  kind: "rmd" | "pretax" | "convert" | "taxable" | "roth" | "none";
  text: string;
  amount: number;
  /** Which accounts, whose, and how much each. */
  accounts?: { label: string; owner: string; amount: number }[];
}

export interface PlanYear {
  year: number;
  selfAge: number;
  /** Null when there is no spouse (or they've passed away by this year). */
  spouseAge: number | null;
  /** Notable events that begin THIS year (claim SS, RMDs start). */
  events: string[];
  actions: PlanAction[];
  tax: number;
  spendingTarget: number;
  /** True if guaranteed income alone covered spending (no withdrawals). */
  coveredByIncome: boolean;
}

/** Who is in the plan this year: no placeholder spouse, nobody who has passed. */
function livingPeople(household: Household, row: ProjectionRow): ("self" | "spouse")[] {
  return (["self", "spouse"] as const).filter((w) => (w === "self" || spouseIsReal(household)) && row.math.deceased !== w);
}

function eventsForYear(household: Household, row: ProjectionRow): string[] {
  const events: string[] = [];
  for (const who of livingPeople(household, row)) {
    const p = household[who];
    const ss = ssPlanFor(household, who);
    if (ss.any && ss.startYear === row.year) events.push(`${p.label} starts Social Security`);
    if (ss.spousalLater === row.year && !row.math.deceased) events.push(`${p.label}'s spousal benefit starts`);
    if (p.birthYear + rmdStartAge(p.birthYear) === row.year && row.rmdByOwner.some((d) => d.owner === who)) {
      events.push(`${p.label}'s RMDs begin`);
    }
  }
  return events;
}

function actionsForRow(household: Household, row: ProjectionRow, isCurrentYear: boolean): PlanAction[] {
  const actions: PlanAction[] = [];
  const voluntaryPretax = Math.max(0, row.fromPretax - row.rmd);
  const nameOf = (w: "self" | "spouse") => household[w].label || (w === "self" ? "You" : "Spouse");
  /** The accounts behind an amount this year, for one person or both. */
  const from = (amount: (a: AccountYear) => number, who?: "self" | "spouse") =>
    (row.detail?.accounts ?? [])
      .filter((a) => a.bucket === "pretax" && amount(a) > 0.5 && (!who || a.owner === who))
      .map((a) => ({ label: a.label || a.kind, owner: spouseIsReal(household) ? nameOf(a.owner) : "", amount: amount(a) }));

  if (row.rmd > 0.5) {
    // Each person's RMD must legally come out of THEIR OWN pre-tax accounts, so
    // a couple needs the two numbers, not the household total. The projection
    // tracks per-account balances year by year, so the split is exact for EVERY
    // year, not just the current one. The Dec 31 stamp stays current-year only
    // (it's true every year, but it's noise on a 2031 row).
    const details = row.rmdByOwner;
    if (details.length > 1) {
      for (const d of details) {
        const name = household[d.owner].label || (d.owner === "self" ? "You" : "Spouse");
        actions.push({
          kind: "rmd",
          amount: d.amount,
          accounts: from((a) => a.rmd, d.owner),
          text: `Take ${name}'s required RMD of ${money(d.amount)} — from ${name === "You" ? "your" : "their"} own pre-tax accounts${isCurrentYear ? ", by Dec 31" : ""}`,
        });
      }
    } else {
      actions.push({
        kind: "rmd",
        amount: row.rmd,
        accounts: from((a) => a.rmd),
        text: `Take ${details[0] && spouseIsReal(household) && nameOf(details[0].owner) !== "You" ? `${nameOf(details[0].owner)}'s` : "your"} required RMD of ${money(row.rmd)} from pre-tax${isCurrentYear ? " (by Dec 31)" : ""}`,
      });
    }
  }
  if (voluntaryPretax > 0.5) {
    actions.push({
      kind: "pretax",
      amount: voluntaryPretax,
      accounts: from((a) => a.withdrawn - Math.min(a.rmd, a.withdrawn)),
      // "more" only makes sense on top of an RMD row — without one it implies a
      // withdrawal that never appears anywhere.
      text: row.rmd > 0.5 ? `Withdraw ${money(voluntaryPretax)} more from pre-tax to fund spending` : `Withdraw ${money(voluntaryPretax)} from pre-tax to fund spending`,
    });
  }
  if (row.conversion > 0.5) {
    actions.push({
      kind: "convert",
      amount: row.conversion,
      accounts: from((a) => -a.converted),
      text: `Roll ${money(row.conversion)} from pre-tax → Roth (conversion)`,
    });
  }
  if (row.fromTaxable > 0.5) {
    actions.push({ kind: "taxable", amount: row.fromTaxable, text: `Draw ${money(row.fromTaxable)} from taxable savings (${taxableOrderPhrase(taxableOrderFor(household, row.year))})` });
  }
  if (row.fromRoth > 0.5) {
    actions.push({ kind: "roth", amount: row.fromRoth, text: `Tap ${money(row.fromRoth)} from Roth (tax-free)` });
  }
  if (actions.length === 0) {
    actions.push({ kind: "none", amount: 0, text: "Income covers your spending — no withdrawals needed" });
  }
  return actions;
}

/**
 * Build the next `years` years of the action plan from a projection.
 */
export function buildActionPlan(household: Household, proj: ProjectionResult, years = 6): PlanYear[] {
  return proj.rows.slice(0, years).map((row, i) => {
    const withdrawals = row.fromPretax + row.fromTaxable + row.fromRoth;
    return {
      year: row.year,
      selfAge: row.selfAge,
      spouseAge: livingPeople(household, row).includes("spouse") ? row.spouseAge : null,
      events: eventsForYear(household, row),
      actions: actionsForRow(household, row, i === 0),
      tax: row.tax,
      spendingTarget: row.spendingTarget,
      coveredByIncome: withdrawals < 0.5 && row.conversion < 0.5,
    };
  });
}
