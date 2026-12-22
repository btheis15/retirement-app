/**
 * Multi-year lifetime projection.
 *
 * Runs the withdrawal strategy year by year: plan the year, draw the money out
 * of the real accounts, reinvest any forced RMD surplus, grow what's left, and
 * inflate next year's spending. Accumulates lifetime federal tax so two
 * strategies can be compared apples-to-apples.
 *
 * ⚠️ Educational estimates only — not tax advice. Returns/inflation are
 * assumptions, not predictions.
 */

import { Account, Household, bucketOf, splitTaxableDraw, taxableOrderFor, TaxableOrder, SurplusTo, SURPLUS_TO_UNCHOSEN, spouseIsReal } from "./accounts";
import { planYear, StrategyId, BracketTarget, YearPlan, ConversionTaxSource, ConversionTaxPick, ConversionFunding, ConversionParam, RmdDetail, pretaxTakes } from "./optimizer";
import { adjustedAnnualBenefit, fullRetirementAge, earningsTestEndYear, arfAdjustedClaimAge, ssBenefitFactor, survivorBase, survivorBenefitFactor, SURVIVOR_MIN_AGE } from "./socialSecurity";
import { afterTaxLeft, useUpAfterTax, useUpRothLayers } from "./earlyWithdrawal";
import { HomeSale, owedIn, saleOf } from "./home";
import { LawChange, lawIn } from "./law";
import { estateTax, EstateTax } from "./tax/estate";
import type { HealthYear } from "./health";
import { dividendBreakdown, bucketGrowthFactor } from "./dividends";
import { recordAccounts, YearDetail } from "./yearDetail";

export interface ProjectionAssumptions {
  strategy: StrategyId;
  bracketTarget: BracketTarget;
  /** Nominal annual growth on invested balances (e.g. 0.05). */
  returnRate: number;
  /** Annual inflation applied to spending (e.g. 0.025). */
  inflationRate: number;
  /** Project until BOTH spouses would be older than this age. */
  endAge: number;
  /**
   * When set, each year through `untilAge` (self's age) the plan converts
   * pre-tax → Roth. mode "recommended" (default) uses rate arbitrage against the
   * household's projected future RMD-era rate; mode "fillBracket" fills the
   * `bracketTarget` bracket. The "rollover to defuse the RMD tax bomb" plan.
   */
  convert?: {
    untilAge: number;
    mode: "recommended" | "fillBracket";
    /** Years the user set themselves: a dollar amount (0 = none that year), or
     *  "plan" (follow `mode` that year even when `others` is "none"). A dollar
     *  amount applies whatever the age. */
    yearAmounts?: Record<string, number | "plan">;
    /** What the years the user didn't set do: follow `mode` (default) or nothing. */
    others?: "plan" | "none";
  } | null;
  /** The user's own total pre-tax withdrawal (RMD included) for given years. */
  pretaxByYear?: Record<string, number>;
  /**
   * Model the surviving-spouse years (widow's penalty). After the spouse who
   * passes first (`firstWho`, else the older) reaches `firstDeathAge`, the survivor files SINGLE (half-width brackets),
   * keeps only the larger Social Security check, inherits the pre-tax (RMDs
   * continue on their age), and spends `spendingFactor`× the couple's amount.
   */
  survivor?: { firstDeathAge: number; spendingFactor: number; firstWho?: "self" | "spouse" } | null;
  /** Monte Carlo: per-year nominal return (yearIndex from start). Overrides the
   *  flat returnRate for growth when present. */
  returnFor?: ((yearIndex: number) => number) | null;
  /** Monte Carlo: per-year realized inflation (yearIndex from start). Overrides
   *  the flat inflationRate for spending growth, SS COLA, and bracket indexing
   *  when present (a stochastic AR(1) path). */
  inflationFor?: ((yearIndex: number) => number) | null;
  /** Skip the inner conventional baseline and use this as the recommended-mode
   *  future RMD rate (set by Monte Carlo so conversions don't chase noisy returns). */
  futureRateOverride?: number | null;
  /** Marginal rate a non-spouse heir pays on inherited pre-tax, spread over the
   *  SECURE 10-year window. Drives the after-tax estate. Default 0.24. */
  heirTaxRate?: number;
  /** Spending behavior. "constant" (default) = a fixed REAL amount — the nominal
   *  spend grows with inflation each year, holding lifestyle steady. "flatNominal" =
   *  the same DOLLAR amount every year (real value erodes). "guardrails" =
   *  Guyton-Klinger dynamic spending: flex up in good markets and trim in bad ones. */
  spendingStrategy?: "constant" | "flatNominal" | "guardrails";
  /** "reinvest" (default) → dividends & interest compound in the taxable account and
   *  don't cover spending (so withdrawals rise to cover their yearly tax). "spend" →
   *  they're taken as cash that funds spending (the prior behavior). */
  dividendMode?: "reinvest" | "spend";
  /** "What if the law changes" (unset = today's law throughout). */
  law?: LawChange | null;
  /** How each conversion's tax is paid: from savings then brokerage ("outside",
   *  default), savings only ("cash"), or withheld from the conversion. */
  conversionTaxSource?: ConversionTaxSource;
  /** With "accounts": which cash/brokerage accounts pay it, in order. */
  conversionTaxAccounts?: ConversionTaxPick[];
  /** Years with their own confirmed choice (keyed by year); they override the
   *  two fields above for that year only. */
  conversionTaxByYear?: Record<string, { source: ConversionTaxSource; accounts?: ConversionTaxPick[] }>;
}

/** Every assumption except the plan itself (strategy, bracket, conversions):
 *  the user's other choices, which every plan is run with. Built in one place
 *  (planContext.baseAssumptions) so a new choice can't be left out anywhere. */
export type BaseAssumptions = Omit<ProjectionAssumptions, "strategy" | "bracketTarget" | "convert" | "pretaxByYear">;

/** The conversion one year does under a plan. The single rule both the forecast
 *  and every this-year view use, so they can't disagree. */
export function conversionParamFor(
  convert: ProjectionAssumptions["convert"],
  year: number,
  selfAge: number,
  futureRate: number,
  bracketTarget: BracketTarget,
): ConversionParam {
  if (!convert) return null;
  const own = convert.yearAmounts?.[String(year)];
  if (typeof own === "number") return { mode: "fixed", amount: own };
  if (own == null && convert.others === "none") return null;
  if (selfAge > convert.untilAge) return null;
  return convert.mode === "recommended" ? { mode: "recommended", futureRate } : { mode: "fillBracket", toBracket: bracketTarget };
}

/** Every number behind one year, for the views that show the math. Two sums
 *  hold exactly:
 *   income + withdrawals − tax on spending − payroll tax = netCash
 *   start − money out + leftover saved + growth = end */
export interface YearMath {
  filingStatus: "mfj" | "single";
  /** Who has passed away by this year (survivor years). */
  deceased: "self" | "spouse" | null;
  /** Each living person's own RMD: their balance ÷ their divisor. */
  rmd: RmdDetail[];
  pretaxBy: { self: number; spouse: number };
  conversionBy: { self: number; spouse: number };
  ssBy: { self: number; spouse: number };
  pension: number;
  dividends: number;
  interest: number;
  /** Whether dividends & interest were taken as cash (else they stay invested). */
  investmentIncomeSpent: boolean;
  saleGains: number;
  agi: number;
  deductions: number;
  taxableIncome: number;
  /** Marketplace insurance and long-term care (inside the spending target). */
  health: HealthYear;
  /** The home sale that year, if one is planned. */
  homeSale: HomeSale | null;
  federalTax: number;
  stateTax: number;
  ficaTax: number;
  /** The 10% on money taken before 59½ (already in federalTax). */
  earlyPenalty: number;
  /** The conversion's part of the year's tax (already in `tax`). */
  conversionTax: number;
  /** Conversion tax taken out of the accounts (cash, brokerage sale, withheld). */
  conversionTaxPaid: number;
  /** Medicare surcharge paid from savings (what leftover cash didn't cover). */
  premiumFromSavings: number;
  growth: number;
  endBuckets: { pretax: number; roth: number; taxable: number };
}

export interface ProjectionRow {
  year: number;
  selfAge: number;
  spouseAge: number;
  rmd: number;
  fromPretax: number;
  fromTaxable: number;
  fromRoth: number;
  /** Pre-tax dollars rolled to Roth this year (0 if none). */
  conversion: number;
  /** After-tax money left over this year (forced RMD beyond spending) and put
   *  where the user chose (household.surplusTo). */
  leftoverSaved: number;
  /** How that conversion's tax was paid (cash / brokerage sale / withheld) and
   *  what reached the Roth; null when nothing converted. */
  conversionFunding: ConversionFunding | null;
  tax: number;
  taxableSS: number;
  marginalRate: number;
  /** TRUE marginal cost of the next ordinary dollar (incl. SS torpedo / NIIT) —
   *  used to size rate-arbitrage conversions against the real future cost. */
  effMarginalRate: number;
  /** Household gross wages this year (a still-working spouse, part-time work,
   *  or the final working months of a mid-year retirement). 0 once retired. */
  wages: number;
  /** Other income streams this year (annuity + rental + other, nominal). */
  otherIncome: number;
  /** PAYABLE Social Security this year (after earnings-test withholding). */
  socialSecurity: number;
  /** Benefit dollars the earnings test held back this year (0 once past FRA or
   *  not working). Credited back from FRA via the ARF claim-age bump. */
  ssWithheld: number;
  /** MAGI this year — kept so a later year's IRMAA can look back 2 years. */
  magi: number;
  /** Cumulative price level at this year (realized-inflation product). Lets a
   *  Monte-Carlo run deflate this year's balance to today's dollars by ITS OWN
   *  inflation path, not a flat average. */
  inflationFactor: number;
  /** Per-owner RMD split this year (only owners actually owing; empty when no
   *  RMD). Populated from live per-account balances inside the projection, so a
   *  couple's future years split correctly too — each spouse's RMD must come
   *  from their OWN accounts. */
  rmdByOwner: { owner: "self" | "spouse"; amount: number }[];
  /** Annual household Medicare IRMAA surcharge triggered by this year's income. */
  irmaa: number;
  /** IRMAA tier index this year (0 = standard premium, −1 = not on Medicare yet).
   *  Dollar amounts inflate with the price level, so tier CROSSINGS must be
   *  detected from this index, not from year-over-year dollar changes. */
  irmaaTier: number;
  /** Human label for the IRMAA tier ("Standard premium", "Tier 1 surcharge", …). */
  irmaaLabel: string;
  netCash: number;
  spendingTarget: number;
  startBalances: { pretax: number; roth: number; taxable: number; total: number };
  endTotal: number;
  shortfall: boolean;
  math: YearMath;
  /** Account by account, for the "see the math" pop-ups. Left out of the
   *  thousands of simulated-market runs, which only need the totals. */
  detail?: YearDetail;
}

export interface ProjectionResult {
  rows: ProjectionRow[];
  lifetimeTax: number;
  /** lifetimeTax in today's (start-year) dollars. */
  lifetimeTaxReal: number;
  /** Cumulative Medicare IRMAA surcharges paid over the projection (a cash cost
   *  driven up by conversions/RMDs that lift MAGI into higher tiers). */
  lifetimeIrmaa: number;
  /** lifetimeIrmaa in today's dollars. */
  lifetimeIrmaaReal: number;
  endingEstate: number; // GROSS total balance left at the end
  /** endingEstate in today's dollars. */
  endingEstateReal: number;
  /** endingEstateAfterTax in today's dollars. */
  endingEstateAfterTaxReal: number;
  /** After-tax estate: pre-tax discounted by an assumed heir rate, taxable
   *  gains by 15%. A fair apples-to-apples comparison between strategies, since
   *  a pre-tax dollar still owes income tax when withdrawn. */
  endingEstateAfterTax: number;
  /** The home at the end, less anything owed on it. */
  endingHome: number;
  /** After-tax money still inside the pre-tax accounts at the end. */
  endingAfterTaxIra: number;
  /** Estate (or inheritance) tax on what's left. */
  endingEstateTax: EstateTax;
  endingBuckets: { pretax: number; roth: number; taxable: number; taxableGain: number };
  /** Final cumulative price level — divide an ending NOMINAL dollar figure by
   *  this to state it in today's dollars (the deflator behind the *Real fields). */
  endDeflator: number;
  yearsModeled: number;
  depleted: boolean; // ran out of money before endAge
  /** Years funded before the first shortfall (= yearsModeled if never short). Lets
   *  the advisor rank failing plans by how long they last, not just pass/fail. */
  solventYears: number;
  /** Lowest real (today's-dollars) spending in any year ÷ the initial spend. 1.0
   *  means spending never dipped below plan; <1 means a dynamic-spending cut. */
  minRealSpendRatio: number;
  /** Total pre-tax dollars rolled to Roth across the whole projection. */
  totalConverted: number;
  /** Largest single-year RMD across the projection (the "tax bomb" peak). */
  peakRmd: number;
  /** Highest ordinary tax bracket touched in any year (conversions included) —
   *  how "high" the plan ever pushes you. Lower = smoother. */
  peakMarginalRate: number;
  /** The worst future RMD-era marginal rate used for recommended conversions
   *  (from the conventional baseline). Exposed so Monte Carlo can reuse it. */
  futureRate: number;
  /** Year the surviving spouse begins filing single (0 if not modeled/in range). */
  survivorYear: number;
}

/** Assumed ordinary rate the heirs/owner eventually pay to liquidate pre-tax
 *  dollars (used only for the after-tax estate comparison). */
export const ASSUMED_LIQUIDATION_RATE = 0.22;

function cloneHousehold(h: Household): Household {
  return {
    ...h,
    self: { ...h.self },
    spouse: { ...h.spouse },
    accounts: h.accounts.map((a) => ({ ...a })),
  };
}

/** Draw `amount` out of the accounts in one bucket, basis-aware. Pre-tax/Roth are
 *  drawn pro-rata. The TAXABLE bucket follows the user's cash/brokerage order for
 *  the year (taxableOrderFor; "cash first" until they choose), matching the
 *  optimizer's gain math (brokerageShareOfDraw). */
export function drawFromBucket(accounts: Account[], bucket: "pretax" | "roth" | "taxable", amount: number, order: TaxableOrder = "cash") {
  if (amount <= 0) return;
  const inBucket = accounts.filter((a) => bucketOf(a.kind) === bucket);
  const total = inBucket.reduce((s, a) => s + a.balance, 0);
  if (total <= 0) return;

  if (bucket === "taxable") {
    const cashTot = inBucket.filter((x) => x.kind === "cash").reduce((s, a) => s + a.balance, 0);
    const brkTot = total - cashTot;
    // How much comes from cash under the chosen order; brokerage covers the rest.
    const parts = splitTaxableDraw(order, amount, cashTot, brkTot);
    // 1) The cash part (zero gain realized).
    let remaining = parts.cash;
    for (const a of inBucket.filter((x) => x.kind === "cash")) {
      if (remaining <= 0) break;
      if (a.balance <= 0) continue;
      const take = Math.min(a.balance, remaining);
      if (a.costBasis != null) a.costBasis = a.costBasis * (1 - take / a.balance);
      a.balance -= take;
      remaining -= take;
    }
    // 2) The brokerage part, sold pro-rata (blended basis, matching the engine's tax calc).
    remaining += parts.brokerage;
    if (remaining > 0) {
      const brk = inBucket.filter((x) => x.kind !== "cash");
      const brkTotal = brk.reduce((s, a) => s + a.balance, 0);
      if (brkTotal > 0) {
        const ratio = Math.min(1, remaining / brkTotal);
        for (const a of brk) {
          if (a.balance <= 0) continue;
          const take = a.balance * ratio;
          if (a.costBasis != null) a.costBasis = a.costBasis * (1 - take / a.balance);
          a.balance -= take;
        }
      }
    }
    return;
  }

  // pre-tax / Roth: pro-rata (no basis to optimize)
  const ratio = Math.min(1, amount / total);
  for (const a of inBucket) {
    if (a.balance <= 0) continue; // nothing to sell (avoids 0/0 on basis)
    a.balance -= a.balance * ratio;
  }
}

/** Credit converted dollars into the OWNER's Roth: a conversion can only land in
 *  the converting person's own Roth (an IRA can't be converted into a spouse's
 *  Roth). Their largest Roth IRA, else their largest Roth of any kind, else a new
 *  Roth IRA in their name. */
function creditRoth(accounts: Account[], amount: number, owner: "self" | "spouse", year: number) {
  if (amount <= 0) return;
  const mine = accounts.filter((a) => bucketOf(a.kind) === "roth" && (a.owner ?? "self") === owner);
  const byBal = (xs: Account[]) => [...xs].sort((a, b) => b.balance - a.balance)[0];
  const target = byBal(mine.filter((a) => a.kind === "roth_ira")) ?? byBal(mine);
  const layer = { year, amount }; // each conversion has its own five-year clock before 59½
  if (target) {
    target.balance += amount;
    target.rothConversions = [...(target.rothConversions ?? []), layer];
  }
  else accounts.push({ id: `roth-converted-${owner}`, label: "Roth IRA (converted)", kind: "roth_ira", owner, balance: amount, rothConversions: [layer], rothSince: year });
}

/**
 * Move a Roth conversion through the real accounts, paying its tax the way the
 * user chose (planYear's conversionFunding): pull the gross from pre-tax, take
 * each account's share of the tax from exactly that account (cash, or a brokerage
 * sale at its own basis, as the tax was computed), and credit what isn't withheld
 * to the Roth.
 */
/** Take pre-tax money account by account (see pretaxTakes: each RMD from its
 *  owner, the rest in the order the user chose for that year). */
function drawPretax(h: Household, year: number, amount: number, rmd: { owner: "self" | "spouse"; amount: number }[] = [], forConversion = false) {
  const byOwner = { self: 0, spouse: 0 };
  const takes = pretaxTakes(h, h.accounts, amount, rmd, year, forConversion);
  useUpAfterTax(h, takes);
  for (const { account, take } of takes) {
    const t = Math.min(account.balance, take);
    account.balance -= t;
    byOwner[(account.owner ?? "self") === "spouse" ? "spouse" : "self"] += t;
  }
  return byOwner;
}

export function applyConversion(h: Household, plan: YearPlan) {
  const accounts = h.accounts;
  const gross = plan.conversion;
  if (gross <= 0) return { self: 0, spouse: 0 };
  const f = plan.conversionFunding;
  const byOwner = drawPretax(h, plan.year, gross, [], true);
  for (const p of f?.byAccount ?? []) {
    const a = accounts.find((x) => x.id === p.id);
    if (!a || a.balance <= 0) continue;
    const take = Math.min(a.balance, p.amount);
    if (a.costBasis != null) a.costBasis = a.costBasis * (1 - take / a.balance);
    a.balance -= take;
  }
  // Each person's converted dollars land in their own Roth; tax withheld comes
  // out of each conversion in proportion to its size.
  const toRoth = f ? f.toRoth : gross;
  const drawn = byOwner.self + byOwner.spouse;
  if (drawn <= 0) creditRoth(accounts, toRoth, "self", plan.year);
  else for (const o of ["self", "spouse"] as const) creditRoth(accounts, (toRoth * byOwner[o]) / drawn, o, plan.year);
  return byOwner;
}

/**
 * Distribute (pay out) `amount` of dividend/interest income from the brokerage,
 * proportionally, balance only. Dividends aren't return of capital, so basis is
 * unchanged — the share price drops by the dividend, so the unrealized gain
 * correctly shrinks. This carves the distributed income OUT of the brokerage's
 * total-return growth so it isn't double-counted (received as taxable income AND
 * left to compound) — the real reason a taxable account lags a tax-free Roth.
 */
function distributeFromBrokerage(accounts: Account[], amount: number) {
  if (amount <= 0) return;
  const brk = accounts.filter((a) => a.kind !== "cash" && bucketOf(a.kind) === "taxable");
  const total = brk.reduce((s, a) => s + a.balance, 0);
  if (total <= 0) return;
  const ratio = Math.min(1, amount / total);
  for (const a of brk) a.balance -= a.balance * ratio;
}

/** Put after-tax surplus (RMD money beyond spending) where the user chose:
 *  "brokerage" invests it (new money = full basis; opens a brokerage account if
 *  there is none), "cash" keeps it in savings (which the forecast doesn't grow).
 *  Never silently dropped. */
export function reinvestSurplus(accounts: Account[], amount: number, to: SurplusTo = "brokerage") {
  if (amount <= 0) return;
  if (to === "cash") {
    let cash = accounts.find((a) => a.kind === "cash");
    if (!cash) {
      cash = { id: "surplus-cash", label: "Savings (leftover RMD money)", kind: "cash", owner: "self", balance: 0, costBasis: 0 };
      accounts.push(cash);
    }
    cash.balance += amount;
    if (cash.costBasis != null) cash.costBasis += amount;
    return;
  }
  // Strictly a BROKERAGE account — never fall back to cash, which growAll()
  // treats as non-growing: parking decades of forced-RMD surplus at 0% for a
  // pretax+cash household understated the ending estate by millions.
  let brokerage = accounts.find((a) => a.kind === "brokerage");
  if (!brokerage) {
    brokerage = { id: "surplus-brokerage", label: "Brokerage (reinvested surplus)", kind: "brokerage", owner: "self", balance: 0, costBasis: 0 };
    accounts.push(brokerage);
  }
  brokerage.balance += amount;
  brokerage.costBasis = (brokerage.costBasis ?? 0) + amount;
}

function growAll(accounts: Account[], rate: number) {
  for (const a of accounts) {
    if (a.kind === "cash") continue; // treat cash as non-growing
    a.balance *= 1 + rate;
  }
}

/**
 * Guyton-Klinger dynamic spending — next year's spend from this year's. Compares
 * the current withdrawal rate to the INITIAL planning rate (W0/P0) and applies:
 *  • Modified Withdrawal Rule: skip the inflation raise after a down year if the
 *    rate is already above the initial rate.
 *  • Capital-Preservation Rule: cut 10% if the rate climbs >20% above initial
 *    (suspended in the final ~15 years — no need to preserve for a short horizon).
 *  • Prosperity Rule: raise 10% if the rate falls >20% below initial.
 */
function guytonKlinger(
  prevSpend: number,
  portfolio: number,
  lastReturn: number,
  refSpend: number,
  p0: number,
  inflation: number,
  yearsLeft: number,
): number {
  if (portfolio <= 0 || p0 <= 0) return prevSpend * (1 + inflation);
  const initWR = refSpend / p0;
  let spend = prevSpend * (1 + inflation);
  // Modified Withdrawal Rule.
  if (lastReturn < 0 && spend / portfolio > initWR) spend = prevSpend;
  const wr = spend / portfolio;
  // Capital Preservation (cut) / Prosperity (raise) — mutually exclusive.
  if (yearsLeft > 15 && wr > 1.2 * initWR) spend *= 0.9;
  else if (wr < 0.8 * initWR) spend *= 1.1;
  return spend;
}

export function projectLifetime(household: Household, assumptions: ProjectionResultInput): ProjectionResult {
  const { strategy, bracketTarget, returnRate, inflationRate, endAge, convert, survivor, returnFor, futureRateOverride } =
    assumptions;
  const heirTaxRate = assumptions.heirTaxRate ?? ASSUMED_LIQUIDATION_RATE;
  const h = cloneHousehold(household);
  // A genuinely single household (never-married / no living spouse) is encoded by
  // the absence of a real spouse — the app's convention is spouse.birthYear <= 1900
  // (see app/projection/page.tsx hasSpouse). Such a person must file SINGLE for the
  // ENTIRE projection (never MFJ), and the widow's-penalty transition must NOT run
  // for them (no spending cut, no "keep the larger SS" — they were always single).
  // Without this, a single retiree is silently taxed on the MFJ curve for life
  // (double-width brackets, 2× standard deduction, 2× IRMAA headroom), which
  // overstates the estate by hundreds of thousands and understates lifetime tax.
  const isSingle = !spouseIsReal(household);
  const startYear = new Date().getFullYear();
  const rows: ProjectionRow[] = [];
  let lifetimeTax = 0;
  let lifetimeTaxReal = 0; // same, in today's (start-year) dollars
  let depleted = false;
  let totalConverted = 0;
  let lifetimeIrmaa = 0; // cumulative Medicare IRMAA surcharges — a real cash drag
  let lifetimeIrmaaReal = 0;
  let peakRmd = 0;
  let peakRmdMarginal = 0; // highest marginal rate seen in an RMD year (the bomb's real rate)
  let peakMarginalRate = 0; // highest ordinary bracket touched in ANY year (incl. conversions)
  // IRMAA for premium year T is set by MAGI from year T−2 (statutory lookback).
  // Record each year's MAGI so a later year can look it up. The first two years
  // have no in-projection lookback — but a new retiree's REAL first premiums are
  // set by their old working income, so when the household provides those prior
  // years' MAGI we seed the map with them and the existing lookback just works.
  // Unset → the engine falls back to same-year MAGI (the old approximation).
  const magiByYear = new Map<number, number>();
  if (household.priorMagi?.twoYearsAgo != null && household.priorMagi.twoYearsAgo > 0)
    magiByYear.set(startYear - 2, household.priorMagi.twoYearsAgo);
  if (household.priorMagi?.lastYear != null && household.priorMagi.lastYear > 0)
    magiByYear.set(startYear - 1, household.priorMagi.lastYear);

  // Earnings-test bookkeeping for ARF: months of benefit withheld accumulate per
  // person while they work before FRA; the first test-free year, SSA recomputes
  // the reduction as if they'd claimed that many months later — a permanently
  // larger check. (Withheld ≠ lost — this is the paying-it-back half.)
  const monthsWithheld = { self: 0, spouse: 0 };
  const arfApplied = { self: false, spouse: false };

  // For recommended-mode conversions, derive the marginal rate this household
  // would face in its worst future RMD year if it did NOTHING extra. We use a
  // CONVENTIONAL, no-conversion baseline (forced RMDs, minimal voluntary pre-tax
  // draws) — and KEEP the survivor model so the target reflects the survivor's
  // steeper single-filer rates, which is what makes converting now valuable. The
  // inner call has convert:null (no recursion) and returnFor:null (deterministic,
  // so conversions aren't sized against noisy Monte-Carlo returns).
  let futureRate = 0;
  if (convert && convert.mode === "recommended") {
    if (futureRateOverride != null) {
      futureRate = futureRateOverride;
    } else {
      const baseline = projectLifetime(household, {
        ...assumptions,
        strategy: "conventional",
        convert: null,
        pretaxByYear: undefined, // the user's own withdrawals aren't the "do nothing" baseline
        returnFor: null,
      });
      futureRate = baseline.rows.reduce((m, r) => (r.rmd > 0 ? Math.max(m, r.effMarginalRate) : m), 0);
    }
  }

  // Survivor (widow's-penalty) setup: the spouse the user says passes first (the
  // older one until they choose) dies at firstDeathAge; the other survives, files
  // single, keeps the larger SS, and inherits the pre-tax (RMDs then run on the
  // survivor's age). Applied once, at the transition. (`olderWho` names the one
  // who passes first.)
  const olderWho = survivor?.firstWho ?? (h.self.birthYear <= h.spouse.birthYear ? "self" : "spouse");
  const survivorWho = olderWho === "self" ? "spouse" : "self";
  // Both people are here today, so the first passing is never before next year
  // (someone already past the assumed age would otherwise be counted as gone now).
  const firstDeathYear = survivor ? Math.max(startYear + 1, h[olderWho].birthYear + survivor.firstDeathAge) : Infinity;
  let survivorApplied = false;
  let survivorYear = 0;

  // Tax-drag base: the entered dividends/interest reflect today's balances. Each
  // year we scale them with the relevant balance, so a growing brokerage throws
  // off proportionally more (annually taxed) income and a depleted one less —
  // the real annual tax drag that makes tax-free Roth worth more than taxable.
  const isBrokerage = (a: Account) => a.kind !== "cash" && bucketOf(a.kind) === "taxable";
  // Per-holding dividend model: when taxable holdings carry real dividend data
  // (DPS auto-filled from the market feed / entered), derive this year's dividend
  // income from shares × DPS and GROW it at the modeled dividend-growth path —
  // NOT at the price return. Income then tracks (a) the modeled DPS growth and
  // (b) how many shares are still held (shareFraction, which only moves when the
  // brokerage is actually sold/reinvested, never from price). Falls back to the
  // entered household totals scaled by balance when there's no holdings data.
  const taxableHoldings = h.accounts.filter((a) => bucketOf(a.kind) === "taxable").flatMap((a) => a.holdings ?? []);
  const divModel = dividendBreakdown(taxableHoldings);
  const useDivModel = divModel.hasData;
  const HORIZON = 62; // loop runs startYear .. startYear+60
  const qualFactor: number[] = [];
  const ordFactor: number[] = [];
  if (useDivModel) {
    for (let t = 0; t < HORIZON; t++) {
      qualFactor.push(bucketGrowthFactor(taxableHoldings, "qualified", t));
      ordFactor.push(bucketGrowthFactor(taxableHoldings, "ordinary", t));
    }
  }
  let shareFraction = 1; // fraction of the original dividend-paying position still held
  const brokBalNow = () => h.accounts.filter(isBrokerage).reduce((s, a) => s + a.balance, 0);

  const baseDivQ = useDivModel ? divModel.qualifiedYear0 : household.brokerageDividendsAnnual;
  const baseDivO = useDivModel ? divModel.ordinaryYear0 : (household.ordinaryDividendsAnnual ?? 0);
  // Fund capital-gains distributions: held FLAT per share (they swing too much year
  // to year to justify a growth path), scaled only by how much of the position is
  // still held. LT is taxed as long-term gains, ST as ordinary income — both forced
  // taxable income even if reinvested.
  const baseLtCapGain = useDivModel ? divModel.ltCapGainDistYear0 : (household.ltCapGainDistributionsAnnual ?? 0);
  const baseStCapGain = useDivModel ? divModel.stCapGainDistYear0 : (household.stCapGainDistributionsAnnual ?? 0);
  const baseInt = household.taxableInterestAnnual ?? 0;
  const baseMuni = household.taxExemptInterestAnnual ?? 0;
  const initBrokerage = h.accounts.filter(isBrokerage).reduce((s, a) => s + a.balance, 0);
  const initCash = h.accounts.filter((a) => a.kind === "cash").reduce((s, a) => s + a.balance, 0);

  // Guyton-Klinger references: initial spend (W0) and initial portfolio (P0) set
  // the planning withdrawal rate the guardrails defend. refSpend is dropped at the
  // survivor transition so the rate recenters on the survivor's lower baseline.
  const useGuardrails = assumptions.spendingStrategy === "guardrails";
  const flatNominal = assumptions.spendingStrategy === "flatNominal";
  const W0 = h.annualSpending;
  const P0 = h.accounts.reduce((s, a) => s + a.balance, 0);
  let refSpend = W0; // the intended real spend (steps down at the survivor transition)
  let minSpendRatio = Infinity; // lowest (actual real spend ÷ intended) — guardrail cut depth
  // Cumulative price level — the inflation index applied to brackets/IRMAA and the
  // real-dollar deflator. Built as a PRODUCT of each year's REALIZED inflation
  // (constant when inflationFor is absent; a stochastic AR(1) path under Monte
  // Carlo), so every inflation-sensitive site moves together off one number.
  const inflationFor = assumptions.inflationFor;
  let priceLevel = 1;
  const bucketNow = (b: "pretax" | "roth" | "taxable") => h.accounts.reduce((s, a) => (bucketOf(a.kind) === b ? s + a.balance : s), 0);

  // The home isn't an account: it grows on its own and can be sold once.
  const home = household.home;
  let homeValue = Math.max(0, home?.value ?? 0);
  let homeSold = false;

  for (let year = startYear; year <= startYear + 60; year++) {
    const selfAge = year - h.self.birthYear;
    const spouseAge = year - h.spouse.birthYear;
    if (selfAge > endAge && spouseAge > endAge) break;

    const startBalances = {
      pretax: h.accounts.filter((a) => bucketOf(a.kind) === "pretax").reduce((s, a) => s + a.balance, 0),
      roth: h.accounts.filter((a) => bucketOf(a.kind) === "roth").reduce((s, a) => s + a.balance, 0),
      taxable: h.accounts.filter((a) => bucketOf(a.kind) === "taxable").reduce((s, a) => s + a.balance, 0),
      total: 0,
    };
    startBalances.total = startBalances.pretax + startBalances.roth + startBalances.taxable;

    // Inflation index for this year (= cumulative price level at its START). The
    // tax engine uses it to index brackets, deductions, and IRMAA tiers, and it
    // doubles as the real-dollar deflator below — one number, no drift.
    const inflationFactor = priceLevel;

    // Tax drag: scale this year's investment income with the current balances.
    const curBrokerage = h.accounts.filter(isBrokerage).reduce((s, a) => s + a.balance, 0);
    const curCash = h.accounts.filter((a) => a.kind === "cash").reduce((s, a) => s + a.balance, 0);
    const divFactor = initBrokerage > 0 ? curBrokerage / initBrokerage : 1;
    const intFactor = initCash > 0 ? curCash / initCash : 1;
    if (useDivModel) {
      // Modeled DPS growth × shares still held. shareFraction is updated below,
      // when this year's withdrawals/reinvestment actually change the position.
      const t = year - startYear;
      h.brokerageDividendsAnnual = baseDivQ * (qualFactor[t] ?? qualFactor[qualFactor.length - 1] ?? 1) * shareFraction;
      h.ordinaryDividendsAnnual = baseDivO * (ordFactor[t] ?? ordFactor[ordFactor.length - 1] ?? 1) * shareFraction;
      // Cap-gain distributions ride shareFraction only — flat per share, no growth.
      h.ltCapGainDistributionsAnnual = baseLtCapGain * shareFraction;
      h.stCapGainDistributionsAnnual = baseStCapGain * shareFraction;
    } else {
      h.brokerageDividendsAnnual = baseDivQ * divFactor;
      h.ordinaryDividendsAnnual = baseDivO * divFactor;
      h.ltCapGainDistributionsAnnual = baseLtCapGain * divFactor;
      h.stCapGainDistributionsAnnual = baseStCapGain * divFactor;
    }
    h.taxExemptInterestAnnual = baseMuni * divFactor;
    h.taxableInterestAnnual = baseInt * intFactor;

    // Survivor transition: apply the one-time changes the first year on/after the
    // older spouse's death — keep the larger SS, stop the smaller, inherit the
    // pre-tax (spousal rollover), and drop spending to the survivor factor.
    const isSurvivorYear = !isSingle && survivor != null && year >= firstDeathYear;
    if (isSurvivorYear && !survivorApplied) {
      survivorApplied = true;
      survivorYear = year;
      const sv = h[survivorWho];
      const svAge = year - sv.birthYear;
      // Survivor's benefit becomes the larger check, with a neutral (FRA) claim
      // factor so adjustedAnnualBenefit returns it directly; the deceased's stops.
      // EXACT (possibly fractional) FRA — rounding it gave 1955–59 birth years a
      // spurious ±few-% claim adjustment on the kept benefit for life.
      // The kept check simply continues: never prorated as a new claim year.
      const svFra = fullRetirementAge(sv.birthYear);
      // (A spousal top-up stops here: it was paid because both were living.)
      const ownBenefit = adjustedAnnualBenefit(sv.socialSecurityAnnual, sv.birthYear, sv.ssClaimAge);
      const gone = survivorBase(h[olderWho], year - h[olderWho].birthYear);
      const deceasedBenefit = Math.min(gone.amount, gone.cap);
      if (svAge >= svFra) {
        h[survivorWho] = {
          ...sv,
          socialSecurityAnnual: Math.max(ownBenefit, deceasedBenefit),
          ssClaimAge: svFra,
          ssFirstCheck: { year: sv.birthYear + svFra, month: 1 },
        };
      } else if (deceasedBenefit > ownBenefit) {
        // Younger than full retirement age: a survivor's check can start at 60,
        // reduced for starting early. It never pays less than their own check.
        const start = Math.max(SURVIVOR_MIN_AGE, svAge);
        const kept = Math.max(ownBenefit, Math.min(gone.amount * survivorBenefitFactor(sv.birthYear, start), gone.cap));
        // Stored so the claim-age formula (which floors at 62) returns `kept`.
        h[survivorWho] = {
          ...sv,
          socialSecurityAnnual: kept / ssBenefitFactor(sv.birthYear, start),
          ssClaimAge: start,
          ssFirstCheck: { year: sv.birthYear + start, month: 1 },
        };
      } // else their own check is the larger one: it carries on as they planned.
      // The deceased's wages stop with them (the survivor's own work continues).
      // Rental and other income carries on. The pension and annuities pay the
      // survivor the share the user gave (all of it until they say).
      const keep = Math.min(1, Math.max(0, household.pensionSurvivorShare ?? 1));
      // A pension that is the survivor's own carries on whole.
      if (household.pensionOwner !== survivorWho) h.pensionAnnual *= keep;
      h.otherIncome = h.otherIncome?.map((x) => (x.kind === "annuity" ? { ...x, annual: x.annual * keep } : x));
      h[olderWho] = { ...h[olderWho], socialSecurityAnnual: 0, work: undefined };
      for (const a of h.accounts) if (a.owner === olderWho) a.owner = survivorWho;
      h.annualSpending *= survivor.spendingFactor;
      refSpend *= survivor.spendingFactor; // recenter the guardrail rate on the survivor's lower spend
    }
    const filingStatus = isSingle || isSurvivorYear ? ("single" as const) : ("mfj" as const);

    // ARF: the first year a person is past the earnings test, credit back their
    // withheld months as a permanently higher claim age (never past FRA). Done
    // BEFORE planYear so this year's benefit already reflects the bump. (Edge:
    // a survivor whose benefit was swapped to the deceased's larger check at a
    // neutral FRA factor keeps that check — their own pending ARF credit is
    // moot by then, a stated simplification.)
    for (const who of ["self", "spouse"] as const) {
      if (!arfApplied[who] && monthsWithheld[who] > 0 && year >= earningsTestEndYear(h[who].birthYear)) {
        arfApplied[who] = true;
        h[who] = { ...h[who], ssFiledAge: h[who].ssClaimAge, ssClaimAge: arfAdjustedClaimAge(h[who].ssClaimAge, monthsWithheld[who], h[who].birthYear) };
      }
    }

    const conversionParam = conversionParamFor(convert, year, selfAge, futureRate, bracketTarget);
    // The full home-sale exclusion lasts two years after a spouse dies.
    const homeStatus = filingStatus === "mfj" || (isSurvivorYear && year - survivorYear < 2) ? "mfj" : "single";
    const homeSale = home && !homeSold && home.saleYear === year ? saleOf(home, homeValue, owedIn(home, year, startYear), inflationFactor, homeStatus) : null;
    const plan: YearPlan = planYear(h, {
      homeGain: homeSale?.taxableGain,
      homeShort: homeSale ? Math.max(0, -homeSale.toSavings) : undefined,
      law: lawIn(assumptions.law, year),
      strategy,
      bracketTarget,
      year,
      conversion: conversionParam,
      inflationFactor,
      filingStatus,
      survivor: isSurvivorYear ? survivorWho : undefined,
      pretaxDraw: assumptions.pretaxByYear?.[String(year)],
      irmaaMagi: magiByYear.get(year - 2), // IRMAA's 2-year MAGI lookback
      dividendMode: assumptions.dividendMode,
      conversionTaxSource: assumptions.conversionTaxByYear?.[String(year)]?.source ?? assumptions.conversionTaxSource,
      conversionTaxAccounts: assumptions.conversionTaxByYear?.[String(year)]
        ? assumptions.conversionTaxByYear[String(year)].accounts
        : assumptions.conversionTaxAccounts,
    });
    const priorMagi = magiByYear.get(year - 2) ?? null;
    magiByYear.set(year, plan.tax.magi);
    const record = returnFor ? null : recordAccounts(h);
    const people = { self: h.self, spouse: h.spouse };
    for (const e of plan.earningsTest) monthsWithheld[e.who] += e.monthsWithheldEquivalent;

    // Apply withdrawals. pretax draw includes the RMD.
    const pretaxBy = drawPretax(h, plan.year, plan.withdrawals.pretax, plan.rmdDetails);
    // Track how much of the dividend-paying (non-cash) position the taxable draw
    // actually sells — cash-first means small draws sell zero brokerage, so they
    // don't cut the dividend. Price growth never moves shareFraction.
    const brokBeforeDraw = useDivModel ? brokBalNow() : 0;
    const tOrder = taxableOrderFor(h, year);
    drawFromBucket(h.accounts, "taxable", plan.withdrawals.taxable, tOrder);
    if (useDivModel && brokBeforeDraw > 0) shareFraction *= brokBalNow() / brokBeforeDraw;
    useUpRothLayers(h, plan.withdrawals.roth);
    drawFromBucket(h.accounts, "roth", plan.withdrawals.roth);
    record?.mark("withdrawn");

    // Roll pre-tax → Roth, paying its tax the way the user chose. Shrinks future RMDs.
    let conversionBy = { self: 0, spouse: 0 };
    if (plan.conversion > 0) {
      conversionBy = applyConversion(h, plan);
      totalConverted += plan.conversion;
      record?.mark("converted");
    }

    // The Medicare IRMAA premium is a real out-of-pocket cash cost this year — it
    // isn't an income tax, so it's NOT inside plan.tax.totalTax or netCash. Pay it
    // from savings now so those dollars leave the compounding base, exactly like
    // spending and income tax already do. A forced-RMD surplus (netCash above the
    // spending need) covers it first; any remainder is drawn from savings cash-first.
    const irmaaCost = plan.tax.irmaa.householdAnnual;
    const leftover = plan.netCash - plan.spendingTarget; // forced-RMD surplus, before the premium
    const reinvestAmt = Math.max(0, leftover - irmaaCost);
    const premiumFromSavings = Math.max(0, irmaaCost - Math.max(0, leftover));
    const totalNow = () => h.accounts.reduce((s, a) => s + a.balance, 0);
    const beforePremium = totalNow();
    if (reinvestAmt > 0) {
      const brokBeforeReinvest = useDivModel ? brokBalNow() : 0;
      reinvestSurplus(h.accounts, reinvestAmt, h.surplusTo ?? SURPLUS_TO_UNCHOSEN);
      if (useDivModel && brokBeforeReinvest > 0) shareFraction *= brokBalNow() / brokBeforeReinvest;
    } else if (premiumFromSavings > 0) {
      const brokBeforePremium = useDivModel ? brokBalNow() : 0;
      drawFromBucket(h.accounts, "taxable", premiumFromSavings, tOrder);
      if (useDivModel && brokBeforePremium > 0) shareFraction *= brokBalNow() / brokBeforePremium;
    }

    const premiumPaid = reinvestAmt > 0 ? 0 : beforePremium - totalNow();
    // Money from selling the home goes where leftover money goes.
    if (homeSale) {
      const before = useDivModel ? brokBalNow() : 0;
      reinvestSurplus(h.accounts, Math.max(0, homeSale.toSavings), h.surplusTo ?? SURPLUS_TO_UNCHOSEN);
      if (useDivModel && before > 0) shareFraction *= brokBalNow() / before;
      homeValue = homeSale.nextHome;
      homeSold = true;
    }

    // Cut depth = actual real spend vs. the intended real spend (refSpend already
    // includes the survivor step-down), so constant-real reads 0 cut and only
    // guardrail-driven trims below plan count.
    if (refSpend > 0) minSpendRatio = Math.min(minSpendRatio, (plan.spendingTarget - plan.health.total - plan.homeShort) / inflationFactor / refSpend);
    lifetimeTax += plan.tax.totalTax;
    lifetimeIrmaa += plan.tax.irmaa.householdAnnual;
    // Deflate to today's dollars by this year's price level (same index used for
    // brackets — a tax paid in year T is worth less in real terms).
    lifetimeTaxReal += plan.tax.totalTax / inflationFactor;
    lifetimeIrmaaReal += plan.tax.irmaa.householdAnnual / inflationFactor;
    peakRmd = Math.max(peakRmd, plan.rmd);
    if (plan.rmd > 0) peakRmdMarginal = Math.max(peakRmdMarginal, plan.tax.marginalOrdinaryRate);
    peakMarginalRate = Math.max(peakMarginalRate, plan.tax.marginalOrdinaryRate);

    record?.mark("saved");
    const beforeGrowth = totalNow();
    growAll(h.accounts, returnFor ? returnFor(year - startYear) : returnRate);
    // In "spend" mode the brokerage's dividends/interest were received as cash this
    // year (funding spending), so carve them out of its total-return growth — leaving
    // them to also compound would double-count vs. a tax-free Roth. In the default
    // "reinvest" mode they were NOT taken as cash, so they stay invested and compound
    // (their tax is still owed — covered by a slightly larger withdrawal instead).
    if (assumptions.dividendMode === "spend") {
      distributeFromBrokerage(
        h.accounts,
        (h.brokerageDividendsAnnual ?? 0) +
          (h.ordinaryDividendsAnnual ?? 0) +
          (h.ltCapGainDistributionsAnnual ?? 0) +
          (h.stCapGainDistributionsAnnual ?? 0) +
          (h.taxExemptInterestAnnual ?? 0),
      );
    } else {
      // Reinvest mode. Two credits keep the books honest:
      // (1) CASH INTEREST — growAll() treats cash as non-growing, so unlike the
      //     brokerage (whose dividends ride inside total-return growth) the cash
      //     interest the household was just TAXED on has to be credited explicitly,
      //     or it's income that was taxed and then vanished.
      const interest = h.taxableInterestAnnual ?? 0;
      if (interest > 0) {
        const cashAccts = h.accounts.filter((a) => a.kind === "cash");
        const cashTotal = cashAccts.reduce((s, a) => s + a.balance, 0);
        for (const a of cashAccts) {
          const share = cashTotal > 0 ? a.balance / cashTotal : 1 / Math.max(1, cashAccts.length);
          a.balance += interest * share;
          if (a.costBasis != null) a.costBasis += interest * share;
        }
      }
      // (2) BASIS STEP-UP on retained brokerage payouts — a dividend that was taxed
      //     this year and stays invested is after-tax new money (exactly like a real
      //     reinvested distribution), so it raises cost basis. Without this, every
      //     retained dividend is later taxed AGAIN as unrealized gain on sale and
      //     overstates the gain the robust-estate yardstick prices in.
      const retained =
        (h.brokerageDividendsAnnual ?? 0) +
        (h.ordinaryDividendsAnnual ?? 0) +
        (h.ltCapGainDistributionsAnnual ?? 0) +
        (h.stCapGainDistributionsAnnual ?? 0) +
        (h.taxExemptInterestAnnual ?? 0);
      if (retained > 0) {
        const brk = h.accounts.filter((a) => a.kind !== "cash" && bucketOf(a.kind) === "taxable");
        const brkTotal = brk.reduce((s, a) => s + a.balance, 0);
        if (brkTotal > 0) {
          for (const a of brk) {
            a.costBasis = Math.min(a.balance, (a.costBasis ?? 0) + retained * (a.balance / brkTotal));
          }
        }
      }
    }

    record?.mark("growth");
    const endTotal = h.accounts.reduce((s, a) => s + a.balance, 0);

    rows.push({
      year,
      selfAge,
      spouseAge,
      rmd: plan.rmd,
      rmdByOwner: plan.rmdDetails.filter((d) => d.amount > 0.5).map((d) => ({ owner: d.owner, amount: d.amount })),
      fromPretax: plan.withdrawals.pretax,
      fromTaxable: plan.withdrawals.taxable,
      fromRoth: plan.withdrawals.roth,
      conversion: plan.conversion,
      leftoverSaved: reinvestAmt,
      conversionFunding: plan.conversionFunding,
      tax: plan.tax.totalTax,
      taxableSS: plan.tax.taxableSocialSecurity,
      marginalRate: plan.tax.marginalOrdinaryRate,
      effMarginalRate: plan.tax.effectiveMarginalRate,
      wages: plan.fixed.wages,
      otherIncome: plan.fixed.otherIncome,
      socialSecurity: plan.fixed.socialSecurity,
      ssWithheld: plan.ssWithheld,
      magi: plan.tax.magi,
      inflationFactor,
      irmaa: plan.tax.irmaa.householdAnnual,
      irmaaTier: plan.tax.irmaa.tierIndex,
      irmaaLabel: plan.tax.irmaa.label,
      netCash: plan.netCash,
      spendingTarget: plan.spendingTarget,
      startBalances,
      endTotal,
      shortfall: plan.shortfall > 1,
      math: {
        filingStatus,
        deceased: isSurvivorYear ? olderWho : null,
        rmd: plan.rmdDetails.filter((d) => !(isSurvivorYear && d.owner === olderWho)),
        pretaxBy,
        conversionBy,
        ssBy: plan.fixed.socialSecurityBy,
        pension: plan.fixed.pension,
        dividends: plan.income.qualifiedDividends + plan.income.ordinaryDividends + plan.income.capGainDistributions,
        interest: plan.income.taxableInterest + plan.income.taxExemptInterest,
        investmentIncomeSpent: assumptions.dividendMode === "spend",
        saleGains: plan.income.saleGains,
        health: plan.health,
        homeSale,
        agi: plan.tax.agi,
        deductions: plan.tax.deductions,
        taxableIncome: plan.tax.taxableIncome,
        federalTax: plan.tax.federalTax,
        stateTax: plan.tax.stateTax,
        ficaTax: plan.ficaTax,
        earlyPenalty: (plan.early?.penalty ?? 0) + (plan.conversionFunding?.penalty ?? 0),
        conversionTax: plan.conversionTax,
        conversionTaxPaid: plan.conversionFunding
          ? plan.conversionFunding.fromCash + plan.conversionFunding.brokerageSale + plan.conversionFunding.withheld
          : 0,
        premiumFromSavings: premiumPaid,
        growth: endTotal - beforeGrowth,
        endBuckets: {
          pretax: bucketNow("pretax"),
          roth: bucketNow("roth"),
          taxable: bucketNow("taxable"),
        },
      },
      detail: record
        ? {
            year,
            plan,
            accounts: record.done(plan),
            people,
            couple: !isSingle,
            deceased: isSurvivorYear ? olderWho : null,
            state: h.state,
            dividendsSpent: assumptions.dividendMode === "spend",
            magiTwoYearsAgo: priorMagi,
            homeSale,
            grown: true,
          }
        : undefined,
    });

    if (plan.shortfall > 1 && !depleted) depleted = true;

    // This year's realized inflation (stochastic under MC, else the flat rate) and
    // return — used to grow next year's spending/COLA and advance the price level.
    const yearReturn = returnFor ? returnFor(year - startYear) : returnRate;
    const yearInfl = inflationFor ? inflationFor(year - startYear) : inflationRate;
    if (useGuardrails) {
      h.annualSpending = guytonKlinger(h.annualSpending, endTotal, yearReturn, refSpend, P0, yearInfl, endAge - selfAge);
    } else if (flatNominal) {
      // "Flat" = the SAME dollar amount every year. Spending does NOT grow, so its
      // real purchasing power erodes with inflation (an opt-in for those who want it).
    } else {
      // Default: constant REAL spending — grow the nominal amount with inflation so
      // the lifestyle stays the same year to year.
      h.annualSpending *= 1 + yearInfl;
    }
    // Social Security COLA (tracks realized inflation, like the indexed brackets).
    h.self = { ...h.self, socialSecurityAnnual: h.self.socialSecurityAnnual * (1 + yearInfl) };
    h.spouse = { ...h.spouse, socialSecurityAnnual: h.spouse.socialSecurityAnnual * (1 + yearInfl) };
    if (h.self.former) h.self.former = { ...h.self.former, annual: h.self.former.annual * (1 + yearInfl) };
    homeValue *= 1 + yearInfl; // the home keeps pace with prices
    priceLevel *= 1 + yearInfl; // advance to next year's start
  }

  const endPretax = h.accounts.filter((a) => bucketOf(a.kind) === "pretax").reduce((s, a) => s + a.balance, 0);
  const endRoth = h.accounts.filter((a) => bucketOf(a.kind) === "roth").reduce((s, a) => s + a.balance, 0);
  const endTaxable = h.accounts.filter((a) => bucketOf(a.kind) === "taxable").reduce((s, a) => s + a.balance, 0);
  const endTaxableGain = h.accounts
    .filter((a) => bucketOf(a.kind) === "taxable")
    .reduce((s, a) => s + Math.max(0, a.balance - (a.costBasis ?? a.balance)), 0);

  const endingEstate = endPretax + endRoth + endTaxable;
  // Leftover pre-tax is a deferred tax bill (income in respect of a decedent — it
  // does NOT get a step-up). A non-spouse heir must drain it within 10 years
  // (SECURE Act), so we value it at the HEIR's assumed marginal bracket spread
  // over that window (default 24%), not the original owner's RMD rate.
  const liquidationRate = heirTaxRate;
  // Brokerage assets get a STEP-UP IN BASIS at death (IRC §1014): the embedded
  // unrealized gain is forgiven, so heirs inherit at full value and owe $0 income
  // tax on it. Roth is already tax-free. (Heirs selling later realize only
  // post-death gains, ~$0 at the moment of death.)
  // The lifetime Medicare IRMAA surcharges are NOT subtracted here — they are now
  // paid as a real cash outflow from savings each year (see the loop above), so the
  // remaining balances already reflect them. lifetimeIrmaa is kept only as a
  // reported cost line. Floor at 0: a depleted plan leaves a $0 estate.
  const endYear = (rows[rows.length - 1]?.year ?? startYear) + 1;
  const endingHome = Math.max(0, homeValue - (home && !homeSold ? owedIn(home, endYear, startYear) : 0));
  const endingAfterTaxIra = Math.min(endPretax, afterTaxLeft(h.accounts));
  // Estate tax goes by everything owned, at the last death. A couple's survivor
  // also has the first spouse's unused federal amount.
  const endingEstateTax = estateTax(endingEstate + endingHome, household.state, priceLevel, !isSingle);
  const endingEstateAfterTax = Math.max(
    0,
    endPretax - (endPretax - endingAfterTaxIra) * liquidationRate + endRoth + endTaxable + endingHome - endingEstateTax.total,
  );

  // Today's-dollars versions: the ending estate sits at the final modeled year, so
  // deflate it by that many years of inflation.
  // Final cumulative price level (built from realized inflation) deflates the
  // ending estate to today's dollars — matches the per-year deflation above.
  const endDeflator = priceLevel;
  const endingEstateReal = endingEstate / endDeflator;
  const endingEstateAfterTaxReal = endingEstateAfterTax / endDeflator; // already floored at 0

  // Years funded before the first shortfall (for ranking failing plans by how long
  // they last — "runs dry at 86" should rank below "runs dry at 95"). Equals the
  // full horizon when the plan never falls short.
  const firstShortfallIdx = rows.findIndex((r) => r.shortfall);
  const solventYears = firstShortfallIdx < 0 ? rows.length : firstShortfallIdx;

  return {
    rows,
    lifetimeTax,
    lifetimeTaxReal,
    lifetimeIrmaa,
    lifetimeIrmaaReal,
    endingEstate,
    endingEstateReal,
    endingEstateAfterTax,
    endingEstateAfterTaxReal,
    endingHome,
    endingAfterTaxIra,
    endingEstateTax,
    endingBuckets: { pretax: endPretax, roth: endRoth, taxable: endTaxable, taxableGain: endTaxableGain },
    endDeflator,
    yearsModeled: rows.length,
    depleted,
    solventYears,
    minRealSpendRatio: minSpendRatio === Infinity ? 1 : Math.min(1, minSpendRatio),
    totalConverted,
    peakRmd,
    peakMarginalRate,
    futureRate,
    survivorYear,
  };
}

// Alias kept readable in the function signature above.
type ProjectionResultInput = ProjectionAssumptions;

/** The same account-by-account record for a year planned on its own (this year's
 *  plan, before any growth). */
export function yearDetailOf(household: Household, plan: YearPlan, opts: { dividendsSpent: boolean; homeSale?: HomeSale | null }): YearDetail {
  const h = cloneHousehold(household);
  const record = recordAccounts(h);
  const order = taxableOrderFor(h, plan.year);
  drawPretax(h, plan.year, plan.withdrawals.pretax, plan.rmdDetails);
  drawFromBucket(h.accounts, "taxable", plan.withdrawals.taxable, order);
  drawFromBucket(h.accounts, "roth", plan.withdrawals.roth);
  record.mark("withdrawn");
  applyConversion(h, plan);
  record.mark("converted");
  const left = plan.netCash - plan.spendingTarget;
  const premium = plan.tax.irmaa.householdAnnual;
  if (left > premium) reinvestSurplus(h.accounts, left - premium, h.surplusTo ?? SURPLUS_TO_UNCHOSEN);
  else drawFromBucket(h.accounts, "taxable", premium - Math.max(0, left), order);
  if (opts.homeSale) reinvestSurplus(h.accounts, Math.max(0, opts.homeSale.toSavings), h.surplusTo ?? SURPLUS_TO_UNCHOSEN);
  record.mark("saved");
  return {
    year: plan.year,
    plan,
    accounts: record.done(plan),
    people: { self: household.self, spouse: household.spouse },
    couple: spouseIsReal(household),
    deceased: null,
    state: household.state,
    dividendsSpent: opts.dividendsSpent,
    magiTwoYearsAgo: household.priorMagi?.twoYearsAgo || null,
    grown: false,
    homeSale: opts.homeSale ?? null,
  };
}
