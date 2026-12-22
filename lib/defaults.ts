import { Household, defaultRetirementYear } from "./accounts";
import { BracketTarget, ConversionTaxSource, ConversionTaxPick, StrategyId } from "./optimizer";
import type { LawChange } from "./law";
import type { Sex } from "./mortality";
import type { ReturnChoice } from "./returnOptions";

/**
 * What the user is optimizing FOR. The robo-advisor turns a goal into a concrete
 * plan (strategy + bracket + whether to do Roth conversions) by simulating the
 * candidates and picking the winner for that objective. See lib/goals.ts.
 */
export type GoalId = "maxCapital" | "lowestTax" | "lowestRate";

/** The one spending-slider ceiling, shared by every surface (the walkthrough,
 *  Spending Power, Compare) — they used to disagree (400k vs 500k), so a
 *  >$400k spender's walkthrough slider silently maxed out. */
export const SPEND_MAX = 500_000;

/** A blank household for "enter my own numbers" mode. */
export function emptyHousehold(): Household {
  const thisYear = new Date().getFullYear();
  return {
    self: { label: "You", birthYear: thisYear - 63, socialSecurityAnnual: 0, ssClaimAge: 67 },
    spouse: { label: "Spouse", birthYear: thisYear - 61, socialSecurityAnnual: 0, ssClaimAge: 67 },
    pensionAnnual: 0,
    annualSpending: 120_000,
    brokerageDividendsAnnual: 0,
    // state is left unset: the user picks it (the numbers assume Illinois until then).
    retirementYear: defaultRetirementYear(thisYear - 63),
    accounts: [],
  };
}

export interface PlannerSettings {
  /** The objective the robo-advisor optimizes for. */
  goal: GoalId;
  strategy: StrategyId;
  bracketTarget: BracketTarget;
  returnRate: number;
  /** Which mix-derived return card the rate came from (lib/returnOptions.ts).
   *  When set, HouseholdProvider keeps returnRate tracking the household's
   *  actual mix as holdings/prices change. Unset → returnRate is a custom
   *  number and is never touched. Optional so pre-existing saves load as-is. */
  returnChoice?: ReturnChoice;
  /** "Mark done" records from the Plan tab's step list: `${year}:${stepKind}` →
   *  when it was recorded and the dollars applied. Display state only — the
   *  real sync is that marking done adjusted the account balances themselves.
   *  Optional so pre-existing saves load unchanged. */
  doneActions?: Record<string, { at: number; amount: number }>;
  inflationRate: number;
  endAge: number;
  /** Whether the active plan rolls pre-tax → Roth in the low-tax window. */
  useConversions: boolean;
  /** How much to convert: "recommended" (rate-arbitrage, the default) or
   *  "fillBracket" (fill `bracketTarget` — the advanced manual lever). */
  convertMode: "recommended" | "fillBracket";
  /** Convert pre-tax → Roth each year through this (self) age. */
  convertUntilAge: number;
  /** The user's own Roth conversion for given calendar years (keyed by year): a
   *  dollar amount in that year's dollars, `skipped` ($0 that year), or `plan`
   *  (follow the plan that year, when the other years are set to none). Set from
   *  the walkthrough or any year-by-year table. Read with conversionPickFor and
   *  write with lib/yearEdits, never directly. */
  conversionPicks?: Record<string, YearConversion>;
  /** What the years the user didn't set do: follow the plan's own sizing
   *  ("plan", the default) or no conversion at all ("none"). */
  conversionOthers?: "plan" | "none";
  /** The user's own total pre-tax (IRA/401k) withdrawal for given years, RMD
   *  included, in that year's dollars. Never less than the RMD. */
  pretaxPicks?: Record<string, number>;
  /** Older saves: one year's conversion choice. Still read; lib/yearEdits moves
   *  it into conversionPicks on the next change. */
  conversionPick?: ConversionPick | null;
  /** The last calendar year the user finished the yearly check-in on the Plan
   *  tab (kept the plan, or customized and then kept it). When the calendar
   *  passes it, the check-in comes back. Optional so old saves load as-is. */
  checkInYear?: number;
  /** What the plan decided for each calendar year, recorded automatically from
   *  the Plan tab during that year (the latest state wins). The next year's
   *  check-in shows it for reference. Keyed by year; only recent years kept. */
  yearDecisions?: Record<string, YearDecision>;
  /** Model the surviving-spouse years (widow's penalty). On by default. */
  survivorModel: boolean;
  /** Age of the spouse who passes first, at the (assumed) first death. */
  firstDeathAge: number;
  /** Who passes first in the plan; unset = the older spouse (an assumption). */
  firstToDie?: "self" | "spouse";
  /** The survivor's spending as a share of the couple's; unset = 80% (assumption). */
  survivorSpendingFactor?: number;
  /** Show all future figures in today's (inflation-adjusted) dollars instead of
   *  nominal future dollars. Advanced display option; default nominal. */
  realDollars: boolean;
  /** Assumed marginal tax rate a non-spouse heir pays on the inherited pre-tax,
   *  spread over the SECURE Act 10-year window. Advanced; default 24%. */
  heirTaxRate: number;
  /** Spending behavior: "constant" real (default — grows with inflation), "flatNominal"
   *  (same dollars every year), or "guardrails" (Guyton-Klinger dynamic spending). */
  spendingStrategy: "constant" | "flatNominal" | "guardrails";
  /** What happens to dividends & interest your TAXABLE accounts throw off. "reinvest"
   *  (default) → they compound in the account and do NOT cover spending (you withdraw
   *  more to cover their yearly tax). "spend" → you take them as cash that funds
   *  spending. Either way they're taxed each year. No effect on retirement-account
   *  holdings (those aren't taxed until withdrawn). */
  dividendMode: "reinvest" | "spend";
  /** How the tax on a Roth conversion gets paid — the user's choice, made on its
   *  own walkthrough step: "outside" (cash savings first, then selling brokerage
   *  investments; the whole conversion reaches the Roth), "cash" (cash savings
   *  only; the rest is withheld), or "withhold" (withheld from the conversion).
   *  Every projection models it, so the numbers follow the choice. */
  conversionTaxSource: ConversionTaxSource;
  /** For conversionTaxSource "accounts": the cash/brokerage account ids the user
   *  allows to pay the conversion tax, in the order to use them. Any account left
   *  out (say, one set aside for the long term) is never touched for it. */
  conversionTaxAccounts?: ConversionTaxPick[];
  /** Each year's own confirmed choice of how to pay that year's conversion
   *  tax (keyed by year). A year without one isn't confirmed yet and uses the
   *  method above (conversionTaxSource / conversionTaxAccounts), which is
   *  also what the forecast uses for every later year. Each new year the user
   *  confirms again, with last year's choice shown. */
  conversionTaxPlans?: Record<string, ConversionTaxPlan>;
  /** Whether the forecast assumes each year's choice carries into the years
   *  after it (the default). Forecast only: every year is still chosen fresh.
   *  When false, conversionTaxSource / conversionTaxAccounts are the user's own
   *  separate method for all future years. */
  conversionTaxFutureSame?: boolean;
  /** Where the user is in the current year: the month it is (for a preview, or
   *  to match their own calendar) and what's already done. Keyed to its year,
   *  so it lapses on its own when the calendar turns. */
  yearProgress?: YearProgress;
  /** For the "most money" goal: how to rank candidate plans across simulated markets.
   *  "winRate" (most often ends richest — the default), "median" (highest typical
   *  ending estate), or "mean" (highest average/upside). All run on common random
   *  numbers. Only affects the maxCapital recommendation. */
  mostMoneyMetric: "winRate" | "median" | "mean";
  /** "What if the law changes" (Forecast → What if?). Unset = today's law. */
  law?: LawChange;
  /** Sex used for the Gompertz longevity model (survival curve / plan-to age).
   *  "blended" = unisex average; only affects the longevity display, not taxes. */
  selfSex: Sex;
  spouseSex: Sex;
  /** True once the user has manually adjusted the rollover (turned conversions
   *  on/off or switched smooth↔fill) away from the goal's recommendation. While
   *  false, the goal's recommended plan auto-applies — so the user never has to
   *  re-confirm or "apply" a plan after answering the goal question. Re-picking a
   *  goal resets this to false. */
  planCustomized: boolean;
  /** Which decisions the user has actually made (id → when). The app never
   *  makes a decision for the user: until one is made, the numbers use an
   *  assumed value that every view labels as "not chosen yet" (lib/decisions).
   *  Year-scoped decisions use ids like "conversion:2026". */
  decided?: Record<string, number>;
  /** How the user pays each year's tax (by calendar year): withholding from
   *  pre-tax withdrawals, or quarterly estimated payments. Unset = not chosen. */
  taxPayment?: Record<string, TaxPaymentMethod>;
  /** When the walkthrough was finished, per data mode. Once set for the active
   *  mode, the app opens on the Plan tab and the Setup tab shows a summary of
   *  answers instead of restarting the questions. Optional so old saves load. */
  walkthroughDone?: Partial<Record<"demo" | "own", number>>;
}

export interface YearDecision {
  /** After-tax spending planned for the year. */
  spending: number;
  /** The Roth conversion the plan did that year (0 = none). */
  conversion: number;
  /** The plan's recommended conversion that year (differs when the user chose). */
  recommendedConversion: number;
  /** How the conversion was decided. */
  conversionChoice: "recommended" | "custom" | "skipped" | "off";
  /** Required minimum distribution for the year. */
  rmd: number;
  /** Total savings when the year was first recorded (≈ start of year). */
  startBalance: number;
  /** How that year's conversion tax was paid, and whether the user chose it
   *  for that year (false = the plan's carried-over or default choice). */
  taxSource?: ConversionTaxSource;
  taxSourceChosen?: boolean;
  /** That year's split: withheld from the conversion, paid from cash savings,
   *  brokerage sold to pay it, and what landed in the Roth. */
  taxWithheld?: number;
  taxFromCash?: number;
  taxBrokerageSale?: number;
  toRoth?: number;
  /** Exactly which accounts paid it, e.g. "$19,762 from Savings and $9,893 from Brokerage". */
  taxPaidFrom?: string;
}

/** One year's choice of how to pay that year's conversion tax. */
export interface ConversionTaxPlan {
  source: ConversionTaxSource;
  accounts?: ConversionTaxPick[];
}

export interface YearProgress {
  year: number;
  /** 1–12. Unset → the current calendar month. */
  asOfMonth?: number;
  /** Income tax already paid for this year (withholding + estimates). */
  taxPaid?: number;
  /** Already withdrawn from savings this year (all accounts). */
  withdrawn?: number;
}

/** This year's progress record (an empty one if none, or if it's last year's). */
export function progressFor(s: PlannerSettings, year: number = new Date().getFullYear()): YearProgress {
  return s.yearProgress?.year === year ? s.yearProgress : { year };
}

export type TaxPaymentMethod = "withhold" | "estimates";

export function taxPaymentFor(s: PlannerSettings, year: number): TaxPaymentMethod | undefined {
  return s.taxPayment?.[String(year)];
}

/** Whether the forecast reuses each year's choice for the years after it. */
export function taxFutureSame(s: PlannerSettings): boolean {
  return s.conversionTaxFutureSame !== false;
}

/** Whether the user confirmed how to pay the conversion tax for `year`. */
export function taxSourceChosenFor(s: PlannerSettings, year: number = new Date().getFullYear()): boolean {
  return !!s.conversionTaxPlans?.[String(year)];
}

/** How `year`'s conversion tax is paid: that year's confirmed choice, else the
 *  method the forecast assumes for years not yet chosen. */
export function taxPlanFor(s: PlannerSettings, year: number = new Date().getFullYear()): ConversionTaxPlan {
  return s.conversionTaxPlans?.[String(year)] ?? { source: s.conversionTaxSource, accounts: s.conversionTaxAccounts };
}

/** planYear params for `year`'s conversion tax. */
export function taxPlanParams(s: PlannerSettings, year: number = new Date().getFullYear()) {
  const t = taxPlanFor(s, year);
  return { conversionTaxSource: t.source, conversionTaxAccounts: t.accounts };
}

export interface ConversionPick {
  year: number;
  amount: number;
  skipped?: boolean;
}

/** One year's own conversion choice (see PlannerSettings.conversionPicks). */
export type YearConversion = { amount: number; skipped?: boolean; plan?: undefined } | { plan: true };

/** Every year's own conversion choice, older single-year saves included. */
export function conversionPicksOf(s: PlannerSettings): Record<string, YearConversion> {
  const old = s.conversionPick;
  return { ...(old ? { [String(old.year)]: { amount: old.amount, skipped: old.skipped } } : {}), ...s.conversionPicks };
}

/** What the user set for `year`'s conversion, or null when that year follows the
 *  plan. A year left at "none" by conversionOthers counts as skipped. */
export function conversionPickFor(s: PlannerSettings, year: number = new Date().getFullYear()): ConversionPick | null {
  const p = conversionPicksOf(s)[String(year)];
  if (p) return p.plan ? null : { year, amount: p.amount, skipped: p.skipped };
  return s.useConversions && s.conversionOthers === "none" ? { year, amount: 0, skipped: true } : null;
}

/** The projection's `convert` assumption from settings (null = conversions off). */
export function convertFromSettings(s: PlannerSettings): {
  untilAge: number;
  mode: "recommended" | "fillBracket";
  yearAmounts: Record<string, number | "plan">;
  others: "plan" | "none";
} | null {
  if (!s.useConversions) return null;
  return {
    untilAge: s.convertUntilAge,
    mode: s.convertMode,
    yearAmounts: Object.fromEntries(Object.entries(conversionPicksOf(s)).map(([y, p]) => [y, p.plan ? "plan" : p.amount])),
    others: s.conversionOthers ?? "plan",
  };
}

/** What the survivor spends, as a share of the couple, until the user chooses (settings.survivorSpendingFactor). */
export const SURVIVOR_SPENDING_FACTOR = 0.8;

/** Build the projection's `survivor` assumption from settings (null = off). */
export function survivorFromSettings(s: PlannerSettings): { firstDeathAge: number; spendingFactor: number; firstWho?: "self" | "spouse" } | null {
  return s.survivorModel
    ? { firstDeathAge: s.firstDeathAge, spendingFactor: s.survivorSpendingFactor ?? SURVIVOR_SPENDING_FACTOR, firstWho: s.firstToDie }
    : null;
}

/** Whether the user has made decision `id` (see PlannerSettings.decided). */
export function isDecided(s: Pick<PlannerSettings, "decided">, id: string): boolean {
  return s.decided?.[id] != null;
}

/** A settings patch recording that the user made these decisions now. */
export function decide(s: Pick<PlannerSettings, "decided">, ...ids: string[]): Pick<PlannerSettings, "decided"> {
  const now = Date.now();
  return { decided: { ...s.decided, ...Object.fromEntries(ids.map((id) => [id, now])) } };
}

/** How long conversions are assumed to run until the user picks an age: through
 *  75, or ten more years for anyone 70 or over. A fixed 75 would leave someone
 *  who is 75 now with one year to convert, and someone 78 with none. */
export const conversionWindowAge = (selfAge: number) => (selfAge < 70 ? 75 : selfAge + 10);

/** The settings as the app uses them: the conversion window follows the person's
 *  age until they choose a plan. */
export function withWindow(s: PlannerSettings, household: { self: { birthYear: number } }, year = new Date().getFullYear()): PlannerSettings {
  if (s.planCustomized || s.decided?.plan) return s;
  const age = conversionWindowAge(year - household.self.birthYear);
  return s.convertUntilAge === age ? s : { ...s, convertUntilAge: age };
}

/** Ages to offer for "keep converting through". */
export function windowChoices(selfAge: number, current: number): number[] {
  const near = [70, 73, 75, 80, 85, 90].filter((a) => a > selfAge && a !== current).slice(0, 3);
  return [...near, current].sort((a, b) => a - b);
}

export const DEFAULT_SETTINGS: PlannerSettings = {
  goal: "maxCapital",
  strategy: "smart",
  bracketTarget: 0.22,
  returnRate: 0.05,
  inflationRate: 0.025,
  endAge: 95,
  useConversions: false,
  convertMode: "recommended",
  convertUntilAge: 75,
  survivorModel: true,
  firstDeathAge: 85,
  realDollars: false,
  heirTaxRate: 0.24,
  spendingStrategy: "constant",
  dividendMode: "reinvest",
  conversionTaxSource: "outside",
  mostMoneyMetric: "winRate",
  selfSex: "blended",
  spouseSex: "blended",
  planCustomized: false,
};
