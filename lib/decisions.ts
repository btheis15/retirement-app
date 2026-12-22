/**
 * Every decision the user makes, and whether they've made it.
 *
 * The app never makes a decision for the user. Until one is made, the numbers
 * use an assumed value so the plan can still be shown — and every view says
 * it's an assumption, not a choice, with a link to the step where the user
 * decides. This is the one list of those decisions (the Plan tab's "Decisions
 * you haven't made yet" card and the walkthrough's finale read it).
 */
import { Household, bucketOf, pretaxOrderChosen, pretaxOrderFor, taxableOrderChosen, taxableOrderFor, taxableOrderPhrase, SURPLUS_TO_UNCHOSEN } from "./accounts";
import { PlannerSettings, isDecided, taxSourceChosenFor, conversionPickFor, taxPlanFor, taxPaymentFor, conversionPicksOf, SURVIVOR_SPENDING_FACTOR } from "./defaults";
import { GOAL_META, planGist } from "./goals";
import { TAX_SOURCE_META } from "./conversionTaxText";
import { lawText } from "./law";
import { LOCAL_TAX, STATE_TAX } from "./tax/state";

export interface DecisionStatus {
  id: string;
  /** What the decision is, as a question-free label ("How much you spend"). */
  label: string;
  chosen: boolean;
  /** The value in effect (chosen, or assumed until the user chooses). */
  value: string;
  /** Walkthrough step key where the user decides (see adjustHref). */
  step: string;
}

const pct = (r: number) => `${Math.round(r * 1000) / 10}%`;
const money = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });

/** Whether the "plan" decision (withdrawal method, bracket, conversions) was made:
 *  an explicit choice, or (older saves) a plan the user changed by hand. */
export function planChosen(s: PlannerSettings): boolean {
  return isDecided(s, "plan") || !!s.planCustomized;
}

/** Whether this year's conversion amount (take the plan's amount, your own, or
 *  skip) was chosen. */
export function conversionChosen(s: PlannerSettings, year: number): boolean {
  return isDecided(s, `conversion:${year}`) || conversionPicksOf(s)[String(year)] != null || conversionPickFor(s, year) != null;
}

export function decisionList(household: Household, settings: PlannerSettings, year: number): DecisionStatus[] {
  const out: DecisionStatus[] = [];
  const spouseReal = household.spouse.birthYear > 1900;
  const name = (w: "self" | "spouse") => household[w].label || (w === "self" ? "You" : "Spouse");
  const total = household.accounts.reduce((t, a) => t + a.balance, 0);
  const pretax = household.accounts.filter((a) => bucketOf(a.kind) === "pretax").reduce((t, a) => t + a.balance, 0);
  const pretaxShare = total > 0 ? pretax / total : 0;
  const invIncome =
    (household.brokerageDividendsAnnual ?? 0) +
    (household.ordinaryDividendsAnnual ?? 0) +
    (household.taxableInterestAnnual ?? 0) +
    (household.ltCapGainDistributionsAnnual ?? 0) +
    (household.stCapGainDistributionsAnnual ?? 0);
  const add = (id: string, label: string, chosen: boolean, value: string, step: string) => out.push({ id, label, chosen, value, step });

  add("household", "Planning for one person or a couple", isDecided(settings, "household"), spouseReal ? "A couple" : "Just one person", "aboutyou");
  add("endAge", "How long to plan for", isDecided(settings, "endAge"), `To age ${settings.endAge}`, "longevity");
  if (spouseReal)
    add(
      "survivor",
      "Planning for the surviving spouse's years",
      isDecided(settings, "survivor"),
      settings.survivorModel
        ? `Yes: ${name(settings.firstToDie ?? (household.self.birthYear <= household.spouse.birthYear ? "self" : "spouse"))} passes first at ${settings.firstDeathAge}; the survivor spends ${Math.round((settings.survivorSpendingFactor ?? SURVIVOR_SPENDING_FACTOR) * 100)}%`
        : "No",
      "longevity",
    );
  if (household.self.socialSecurityAnnual > 0 || (spouseReal && household.spouse.socialSecurityAnnual > 0))
    add(
      "ssClaim",
      "When to claim Social Security",
      isDecided(settings, "ssClaim"),
      spouseReal ? `${name("self")} at ${household.self.ssClaimAge}, ${name("spouse")} at ${household.spouse.ssClaimAge}` : `At ${household.self.ssClaimAge}`,
      "ssclaim",
    );
  if (spouseReal && settings.survivorModel && (household.pensionAnnual > 0 || (household.otherIncome ?? []).some((s) => s.kind === "annuity" && s.annual > 0)))
    add("pensionSurvivor", "How much of the pension a survivor keeps", household.pensionSurvivorShare != null, `${Math.round((household.pensionSurvivorShare ?? 1) * 100)}%`, "otherincome");
  if (spouseReal && household.pensionAnnual > 0) add("pensionOwner", "Whose pension it is", household.pensionOwner != null, name(household.pensionOwner ?? "self"), "otherincome");
  const gap = Math.abs(household.self.birthYear - household.spouse.birthYear);
  const first = household.self.birthYear < household.spouse.birthYear ? "self" : "spouse";
  if (spouseReal && gap > 10 && household.accounts.some((a) => a.owner === first && bucketOf(a.kind) === "pretax" && a.balance > 0))
    add("beneficiary", `Whether ${name(first === "self" ? "spouse" : "self")} is the only beneficiary of ${name(first)}'s accounts`, household[first].spouseOnlyBeneficiary != null, household[first].spouseOnlyBeneficiary ? "Yes (smaller RMDs)" : "No (standard RMDs)", "accounts");
  if (invIncome > 200)
    add("dividendMode", "Dividends & interest: reinvest or spend", isDecided(settings, "dividendMode"), settings.dividendMode === "spend" ? "Spend them" : "Reinvest them", "dividends");
  add("goal", "Your goal for this money", isDecided(settings, "goal"), GOAL_META[settings.goal].short, "goal");
  add(
    "plan",
    "Your plan (how withdrawals and conversions work)",
    planChosen(settings),
    planGist({ strategy: settings.strategy, bracketTarget: settings.bracketTarget, useConversions: settings.useConversions, convertMode: settings.convertMode }),
    "goal",
  );
  add("spending", "How much you spend", isDecided(settings, "spending"), `${money(household.annualSpending)}/yr after tax`, "spend");
  add(
    "spendingStrategy",
    "How your spending changes over the years",
    isDecided(settings, "spendingStrategy"),
    settings.spendingStrategy === "flatNominal" ? "Same dollars every year" : settings.spendingStrategy === "guardrails" ? "Adjusts with markets (guardrails)" : "Grows with inflation",
    "spend",
  );
  add("returns", "What your investments earn", isDecided(settings, "returns"), `${pct(settings.returnRate)} a year`, "markets");
  add("inflation", "Inflation", isDecided(settings, "inflation"), `${pct(settings.inflationRate)} a year`, "markets");
  if (pretaxShare > 0.2) {
    const pick = conversionPickFor(settings, year);
    add(
      `conversion:${year}`,
      `Roth conversion in ${year}`,
      conversionChosen(settings, year),
      !settings.useConversions || pick?.skipped ? "None" : pick ? `${money(pick.amount)}` : "The recommended amount",
      "rollconfirm",
    );
    if (settings.useConversions && !pick?.skipped)
      add(
        `convtax:${year}`,
        `How ${year}'s conversion tax is paid`,
        taxSourceChosenFor(settings, year),
        TAX_SOURCE_META[taxPlanFor(settings, year).source].label,
        "convtax",
      );
  }
  const owners = new Set(household.accounts.filter((a) => bucketOf(a.kind) === "pretax" && a.balance > 0).map((a) => (a.owner === "spouse" ? "spouse" : "self")));
  if (spouseReal && owners.size === 2) {
    const o = pretaxOrderFor(household, year);
    add(
      `pretaxOrder:${year}`,
      `Whose pre-tax accounts go first in ${year}`,
      pretaxOrderChosen(household, year),
      o === "split" ? "Both, in proportion to the balances" : `${name(o)}'s first`,
      "pretaxorder",
    );
  }
  const has = (pred: (a: Household["accounts"][number]) => boolean) => household.accounts.some((a) => a.balance > 0.5 && pred(a));
  if (has((a) => a.kind === "cash") && has((a) => bucketOf(a.kind) === "taxable" && a.kind !== "cash")) {
    const t = taxableOrderPhrase(taxableOrderFor(household, year));
    add(`taxableOrder:${year}`, `Cash or brokerage first in ${year}`, taxableOrderChosen(household, year), t.charAt(0).toUpperCase() + t.slice(1), "savingsorder");
  }
  if (has((a) => bucketOf(a.kind) === "pretax")) {
    const to = household.surplusTo ?? SURPLUS_TO_UNCHOSEN;
    const tp = taxPaymentFor(settings, year);
    add(`taxPayment:${year}`, `How you pay ${year}'s tax`, tp != null, tp === "withhold" ? "Withholding" : tp === "estimates" ? "Estimated payments" : "nothing (your to-do shows both ways)", "taxpay");
    add("surplusTo", "Where leftover RMD money goes", household.surplusTo != null, to === "brokerage" ? "Invested in the brokerage" : "Kept in cash/savings", "savingsorder");
  }
  add("heirTaxRate", "Tax rate your heirs pay on inherited pre-tax money", isDecided(settings, "heirTaxRate"), `${Math.round(settings.heirTaxRate * 100)}%`, "rollconfirm");
  add("state", "Your state (for state income tax)", household.state != null, household.state === "none" ? "No state tax counted" : STATE_TAX[household.state ?? "IL"].name, "aboutyou");
  const local = LOCAL_TAX[household.state ?? "IL"];
  if (local) add("localTax", `Your ${local.what} income tax rate`, household.localTaxRate != null, pct(household.localTaxRate ?? local.assumed), "aboutyou");
  const people = spouseReal ? [household.self, household.spouse] : [household.self];
  if (people.some((p) => year - p.birthYear < 65)) {
    const has = people.some((p) => (p.marketplaceMonthly ?? 0) > 0);
    add("marketplace", "Buying health insurance before 65", has || isDecided(settings, "marketplace"), has ? `${money(people.reduce((t, p) => t + (p.marketplaceMonthly ?? 0), 0))} a month, before credits` : "None counted", "homehealth");
  }
  const home = household.home;
  add("home", "Your home", home != null || isDecided(settings, "home"), home ? `${money(home.value)}${home.saleYear ? `, sold in ${home.saleYear}` : ", kept"}` : "Not counted", "homehealth");
  const care = people.filter((p) => p.care);
  add("care", "Long-term care", care.length > 0 || isDecided(settings, "care"), care.length ? care.map((p) => `${money(p.care!.annual)} a year from ${p.care!.startAge}`).join("; ") : "None counted", "homehealth");
  if (settings.law) add("law", "Testing a law change", true, lawText(settings.law), "markets");
  return out;
}

/** The decisions not made yet. */
export function openDecisions(household: Household, settings: PlannerSettings, year: number): DecisionStatus[] {
  return decisionList(household, settings, year).filter((d) => !d.chosen);
}
