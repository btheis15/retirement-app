/**
 * Withdrawal optimizer — the core of the app.
 *
 * Given a household's accounts, ages, fixed income (Social Security + pension),
 * and a target spending level, it decides WHICH accounts to pull from and HOW
 * MUCH, to cover spending while paying as little federal tax as possible — and
 * it always satisfies Required Minimum Distributions (RMDs) first.
 *
 * Key tax-law facts baked in:
 *  - RMDs apply ONLY to pre-tax accounts (Traditional IRA / 401k / rollover),
 *    starting at age 73 or 75 depending on birth year (SECURE 2.0). Roth IRAs
 *    have NO lifetime RMDs for the owner — a common misconception is that they
 *    do. So you are never *forced* to drain your Roth.
 *  - Pulling pre-tax money is ordinary income and can also make more of your
 *    Social Security taxable and push capital gains out of the 0% bracket — the
 *    engine accounts for all of that together.
 *
 * ⚠️ Educational estimates only — not tax advice.
 */

import { computeTaxes, ordinaryBracketCeiling, arbitrageCeiling, irmaaFor, TaxResult } from "./tax/engine";
import { hasIncomeTax, StateCode, StatePerson, STATE_TAX } from "./tax/state";
import { healthInYear, HealthYear, MarketplaceInput } from "./health";
import type { LawYear } from "./law";
import { rmdStartAge, uniformLifetimeFactor, FilingStatus, FILING_CONSTANTS } from "./tax/constants";
import {
  Account,
  Household,
  Person,
  bucketOf,
  ageInYear,
  wageForYear,
  monthsWorkedInYear,
  otherIncomeForYear,
  pretaxOrderFor,
  taxableOrderFor,
  TaxableOrder,
  splitTaxableDraw,
  spouseIsReal as hasRealSpouse,
} from "./accounts";
import { adjustedAnnualBenefit, earningsTestWithholding, formerInYear, ssChecksInYear, spousalTopUp, spousalChecksInYear } from "./socialSecurity";
import { jointLifeFactor } from "./tax/jointLife";
import { payrollTax } from "./tax/payroll";
import { earlyShare, EarlyCost, moneyOutOf, penaltyFree, PretaxSplit } from "./earlyWithdrawal";
import { money } from "./format";

export type StrategyId = "smart" | "conventional" | "proportional";

export const STRATEGY_META: Record<StrategyId, { label: string; blurb: string }> = {
  smart: {
    label: "Pre-tax first (bracket-fill)",
    blurb:
      "Take required RMDs, then fill up the low tax brackets with pre-tax dollars, use the brokerage next, and spend tax-free Roth last. Aims for the lowest lifetime tax.",
  },
  conventional: {
    label: "Brokerage-first (conventional)",
    blurb:
      "The common rule of thumb: spend taxable (brokerage) first, then pre-tax, then Roth last — RMDs still come out first.",
  },
  proportional: {
    label: "Proportional",
    blurb: "Pull from every account in proportion to its balance. Simple, but rarely tax-optimal.",
  },
};

/** Target ceiling (top of ordinary bracket) the smart strategy fills pre-tax to. */
export type BracketTarget = 0.12 | 0.22 | 0.24 | 0.32;

export interface Draws {
  pretax: number;
  taxable: number;
  roth: number;
}

export interface RmdDetail {
  owner: "self" | "spouse";
  age: number;
  startAge: number;
  pretaxBalance: number;
  factor: number;
  amount: number;
  /** The IRS joint-life table was used (spouse 10+ years younger, sole beneficiary). */
  joint?: boolean;
}

/** Per-owner RMD for the year (current balance approximates prior year-end). */
export function computeRmd(household: Household, year: number, alone = false): { total: number; details: RmdDetail[] } {
  const details: RmdDetail[] = [];
  // A non-real spouse (the app's "no spouse" sentinel is birthYear <= 1900) must
  // never emit an RMD of their own — a sentinel age ~130 hits the age-120 floor
  // (factor 2.0) and would force out 50% of the balance every year. But any
  // account data still marked owner:"spouse" is REAL money, so it's attributed to
  // self (otherwise it would silently never get an RMD at all).
  const spouseIsReal = household.spouse.birthYear > 1900;
  for (const who of ["self", "spouse"] as const) {
    const person = household[who];
    if (who === "spouse" && !spouseIsReal) continue;
    const age = ageInYear(person.birthYear, year);
    const startAge = rmdStartAge(person.birthYear);
    const pretaxBalance = household.accounts
      .filter((a) => (a.owner === who || (who === "self" && !spouseIsReal && a.owner === "spouse")) && bucketOf(a.kind) === "pretax")
      .reduce((s, a) => s + a.balance, 0);
    // A spouse more than 10 years younger who is the only beneficiary: the IRS
    // joint-life table, a larger divisor (never once one of them has died).
    const other = household[who === "self" ? "spouse" : "self"];
    const joint = spouseIsReal && !alone && !!person.spouseOnlyBeneficiary && other.birthYear - person.birthYear > 10;
    const factor = age < startAge ? 0 : joint ? jointLifeFactor(age, ageInYear(other.birthYear, year)) : uniformLifetimeFactor(age);
    const amount = factor > 0 ? pretaxBalance / factor : 0;
    details.push({ owner: who, age, startAge, pretaxBalance, factor, amount, joint: joint && factor > 0 });
  }
  return { total: details.reduce((s, d) => s + d.amount, 0), details };
}

/** Which pre-tax accounts a year's pre-tax money comes out of, and how much
 *  from each. Each person's RMD comes from their OWN accounts (the law). Any
 *  more (a voluntary withdrawal, a Roth conversion) follows the order the user
 *  chose for that year (pretaxOrderFor): one person's accounts first, then the
 *  other's once those run out, or both in proportion to their balances. Within
 *  one person, accounts share pro rata, except that someone under 59½ takes a
 *  withdrawal from accounts without the 10% penalty first (a conversion has no
 *  penalty, so it shares evenly: pass `forConversion`).
 *  `rmd` = each owner's RMD already due from `accounts` (omit when it's been
 *  taken, e.g. for a conversion after the year's withdrawals). */
export function pretaxTakes(
  household: Household,
  accounts: Account[],
  amount: number,
  rmd: { owner: "self" | "spouse"; amount: number }[] = [],
  year: number = new Date().getFullYear(),
  forConversion = false,
): { account: Account; take: number }[] {
  const spouseIsReal = household.spouse.birthYear > 1900;
  const ownerOf = (a: Account): "self" | "spouse" => (a.owner === "spouse" && spouseIsReal ? "spouse" : "self");
  const pretax = accounts.filter((a) => bucketOf(a.kind) === "pretax" && a.balance > 0);
  const left = new Map(pretax.map((a) => [a.id, a.balance]));
  const takes = new Map<string, number>();
  let rem = Math.max(0, amount);
  const takeEvenly = (set: Account[], want: number) => {
    const bal = set.reduce((t, a) => t + (left.get(a.id) ?? 0), 0);
    const use = Math.min(bal, want, rem);
    if (use <= 0.005 || bal <= 0) return;
    for (const a of set) {
      const t = (use * (left.get(a.id) ?? 0)) / bal;
      left.set(a.id, (left.get(a.id) ?? 0) - t);
      takes.set(a.id, (takes.get(a.id) ?? 0) + t);
    }
    rem -= use;
  };
  const early = (w: "self" | "spouse") => !forConversion && earlyShare(household[w], year) > 0;
  // One person's accounts: penalty-free ones first when they're under 59½.
  const takeFromSet = (set: Account[], want: number) => {
    const free = set.filter(penaltyFree);
    if (!free.length || free.length === set.length || !early(ownerOf(set[0]))) return takeEvenly(set, want);
    const bal = free.reduce((t, a) => t + (left.get(a.id) ?? 0), 0);
    takeEvenly(free, Math.min(want, bal));
    if (want - bal > 0.005) takeEvenly(set.filter((a) => !penaltyFree(a)), want - bal);
  };
  const takeFrom = (owner: "self" | "spouse", want: number) => takeFromSet(pretax.filter((a) => ownerOf(a) === owner), want);
  for (const r of rmd) takeFrom(r.owner, r.amount);
  const order = spouseIsReal ? pretaxOrderFor(household, year) : "split";
  if (order === "self" || order === "spouse") {
    takeFrom(order, rem);
    takeFrom(order === "self" ? "spouse" : "self", rem);
  }
  // "split" (and anything still owed): pro rata across what's left.
  if (rem > 0.005) {
    const by = (w: "self" | "spouse") => pretax.filter((a) => ownerOf(a) === w);
    const bal = (set: Account[]) => set.reduce((t, a) => t + (left.get(a.id) ?? 0), 0);
    const [mine, theirs] = [by("self"), by("spouse")];
    const total = bal(mine) + bal(theirs);
    const want = Math.min(rem, total);
    const share = total > 0 ? bal(mine) / total : 1;
    if (mine.length) takeFromSet(mine, want * share);
    if (theirs.length) takeFromSet(theirs, want * (1 - share));
  }
  return pretax.filter((a) => (takes.get(a.id) ?? 0) > 0.005).map((a) => ({ account: a, take: takes.get(a.id)! }));
}

interface YearContext {
  year: number;
  /** Pension PLUS annuity streams — ordinary income that Illinois exempts. */
  pension: number;
  /** Net rental income this year — ordinary + IL-taxable + NIIT. */
  rentalIncome: number;
  /** Other non-retirement ordinary income (royalties, misc.) — ordinary + IL. */
  otherTaxableIncome: number;
  /** Household gross wages this year (both spouses, already prorated/COLA'd).
   *  Ordinary income federally AND in Illinois; cash that funds spending first. */
  wages: number;
  /** Payroll tax on those wages (FICA or SE by person) — a cash cost off
   *  netCash, deliberately NOT part of income tax (tax.totalTax). */
  ficaTax: number;
  /** Half of any self-employment tax: deducted before income tax. */
  seDeduction: number;
  /** Whose retirement money comes out, how much of it is after-tax, and what
   *  taking it before 59½ costs. */
  moneyOut: ReturnType<typeof moneyOutOf>;
  /** Each living person's own income apart from withdrawals (for state tax). */
  people: (StatePerson & { who: "self" | "spouse" })[];
  governmentPension?: boolean;
  localTaxRate?: number;
  /** Marketplace insurance and long-term care this year. */
  health: HealthYear;
  marketplace?: MarketplaceInput;
  /** Taxable gain on selling the home this year. */
  homeGain: number;
  /** "What if tax rates rise" (1 = today's law). */
  rateFactor: number;
  socialSecurity: number;
  dividends: number; // qualified
  ordinaryDividends: number;
  /** LONG-TERM capital-gains distributions from funds this year — forced taxable
   *  income even when reinvested; taxed as long-term gains (preferential). Taxable
   *  accounts only. */
  ltCapGainDistributions: number;
  /** SHORT-TERM capital-gains distributions from funds this year — taxed as ordinary
   *  income (+ NIIT), like a non-qualified dividend. Taxable accounts only. */
  stCapGainDistributions: number;
  taxableInterest: number;
  taxExemptInterest: number;
  /** When false/undefined (the default) dividends & interest are REINVESTED: they're
   *  still taxed each year (see the ctx.* fields fed to computeTaxes) but they do NOT
   *  cover spending, so the household withdraws more. When true they're taken as cash
   *  that covers spending (the opt-in). */
  spendDividends?: boolean;
  num65Plus: number;
  // Taxable withdrawals come CASH-FIRST: the first `cashTaxable` dollars are cash/
  // savings (zero embedded gain), and only dollars beyond that sell appreciated
  // brokerage at `brokerageGainFraction`. This realizes the least capital gain and
  // preserves the most-appreciated lots for the step-up at death — and the engine's
  // tax math must match the projection's cash-first draw order.
  cashTaxable: number;
  /** Brokerage (non-cash taxable) balance, and the order the user chose (or the
   *  assumption) for which of cash/brokerage a taxable withdrawal comes from. */
  brokerageTaxable: number;
  taxableOrder: TaxableOrder;
  brokerageGainFraction: number; // unrealized-gain share of a brokerage (non-cash) sale
  balances: { pretax: number; roth: number; taxable: number };
  state: StateCode;
  inflationFactor: number;
  filingStatus: FilingStatus;
  /** MAGI from 2 years prior, for the IRMAA lookback (undefined → same-year). */
  irmaaMagi?: number;
}

/** How much more pre-tax can come out (up to `cap`) before income passes the
 *  line where the marketplace insurance credit ends. */
function acaRoom(ctx: YearContext, base: Draws, cap: number, converting = false): number {
  const aca = ctx.marketplace ? evaluate(ctx, base).tax.aca : null;
  if (!aca || aca.credit <= 0 || cap <= 0) return Math.max(0, cap);
  const past = (x: number) => (evaluate(ctx, { ...base, pretax: base.pretax + x }, false, 0, converting ? x : 0).tax.aca?.income ?? 0) > aca.cutoff;
  if (!past(cap)) return cap;
  let lo = 0;
  let hi = cap;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (past(mid)) hi = mid;
    else lo = mid;
  }
  return Math.max(0, lo - 1);
}

/** Full tax + cash picture for a candidate set of withdrawals. `wantMarginal`
 *  turns on the effective-marginal-rate finite difference — a 2nd tax pass we
 *  only need on the FINAL committed plan, not on the ~40 bisection probes per
 *  year, so the default skips it (a big Monte-Carlo speedup). */
/** Dollars of a taxable draw that SELL brokerage (and so realize gain), under the
 *  year's cash/brokerage order. Matches projection.ts drawFromBucket. */
export function brokerageShareOfDraw(order: TaxableOrder, draw: number, cash: number, brokerage: number): number {
  if (draw <= 0) return 0;
  if (order === "brokerage") return Math.min(brokerage, draw) + Math.max(0, draw - brokerage - cash);
  if (order === "split") {
    const tot = cash + brokerage;
    return tot > 0 ? (Math.min(draw, tot) * brokerage) / tot + Math.max(0, draw - tot) : draw;
  }
  return Math.max(0, draw - cash);
}

function evaluate(
  ctx: YearContext,
  draws: Draws,
  wantMarginal = false,
  /** Long-term gain realized outside the spending draws (selling specific
   *  brokerage accounts to pay a conversion's tax). */
  extraLongTermGains = 0,
  /** The part of draws.pretax that is a Roth conversion, which has no
   *  early-withdrawal penalty. */
  converting = 0,
): { tax: TaxResult; grossInflow: number; netCash: number; early: EarlyCost | null; split: PretaxSplit } {
  const { split, early } = ctx.moneyOut(draws.pretax - converting, draws.roth, converting);
  const afterTax = split.afterTax.self + split.afterTax.spouse;
  const people = ctx.people.map((p) => ({
    ...p,
    ira: split.ira[p.who] - split.afterTax[p.who] + (early?.rothGrowthBy[p.who] ?? 0),
    plan: split.plan[p.who],
  }));
  // Cash-first: the first ctx.cashTaxable dollars realize no gain; only the excess
  // sells brokerage and realizes long-term gain. A fund's LONG-TERM cap-gain
  // distributions are long-term gains too (forced on you yearly, taxable even when
  // reinvested); its SHORT-TERM cap-gain distributions are ordinary income instead.
  const longTermGains =
    brokerageShareOfDraw(ctx.taxableOrder, draws.taxable, ctx.cashTaxable, ctx.brokerageTaxable) * ctx.brokerageGainFraction +
    ctx.ltCapGainDistributions +
    ctx.homeGain +
    extraLongTermGains;
  let tax = computeTaxes({
    otherOrdinaryIncome: ctx.pension,
    wages: ctx.wages - ctx.seDeduction,
    rentalIncome: ctx.rentalIncome,
    otherTaxableIncome: ctx.otherTaxableIncome,
    preTaxWithdrawals: draws.pretax - afterTax + (early?.rothTaxable ?? 0),
    people,
    governmentPension: ctx.governmentPension,
    localTaxRate: ctx.localTaxRate,
    medicalExpenses: ctx.health.medical,
    marketplace: ctx.marketplace,
    rateFactor: ctx.rateFactor,
    socialSecurity: ctx.socialSecurity,
    qualifiedDividends: ctx.dividends,
    longTermGains,
    taxableInterest: ctx.taxableInterest,
    ordinaryDividends: ctx.ordinaryDividends + ctx.stCapGainDistributions,
    taxExemptInterest: ctx.taxExemptInterest,
    num65Plus: ctx.num65Plus,
    year: ctx.year,
    irmaaMagi: ctx.irmaaMagi,
    state: ctx.state,
    inflationFactor: ctx.inflationFactor,
    filingStatus: ctx.filingStatus,
    _noMarginal: !wantMarginal,
  });
  // The 10% for early withdrawals is part of the year's federal tax bill.
  if (early && early.penalty > 0) tax = { ...tax, federalTax: tax.federalTax + early.penalty, totalTax: tax.totalTax + early.penalty };
  // Dividends & interest are taxed every year regardless (the ctx.* fields above feed
  // computeTaxes). Whether they ALSO cover spending is the household's choice: by
  // default they're reinvested (compound in the account, don't reduce withdrawals);
  // only when the user opts to spend them do they count as cash in hand here.
  const investmentIncome =
    ctx.dividends + ctx.ordinaryDividends + ctx.ltCapGainDistributions + ctx.stCapGainDistributions + ctx.taxableInterest + ctx.taxExemptInterest;
  // Wages and the other income streams are cash in hand like SS/pension — they
  // fund spending before any withdrawal does.
  const fixedIncome =
    ctx.socialSecurity + ctx.pension + ctx.wages + ctx.rentalIncome + ctx.otherTaxableIncome + (ctx.spendDividends ? investmentIncome : 0);
  const grossInflow = fixedIncome + draws.pretax + draws.taxable + draws.roth;
  // Payroll tax (FICA/SE) comes off cash in hand but stays out of tax.totalTax —
  // the set-aside/withholding guidance is about INCOME tax, and payroll tax is
  // already gone from a paycheck before it arrives.
  return { tax, grossInflow, netCash: grossInflow - tax.totalTax - ctx.ficaTax, early, split };
}

/**
 * Binary-search the additional draw from one bucket needed to reach the
 * after-tax `targetNet`, capped at `cap`. netCash is monotonic in the draw, so
 * a bisection converges. Returns the draw amount (≤ cap).
 */
function solveBucket(
  ctx: YearContext,
  base: Draws,
  bucket: keyof Draws,
  cap: number,
  targetNet: number,
): number {
  if (cap <= 0) return 0;
  const atCap = evaluate(ctx, { ...base, [bucket]: base[bucket] + cap }).netCash;
  if (atCap < targetNet) return cap; // even the whole bucket isn't enough
  let lo = 0;
  let hi = cap;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    const net = evaluate(ctx, { ...base, [bucket]: base[bucket] + mid }).netCash;
    if (net >= targetNet) hi = mid;
    else lo = mid;
  }
  return hi;
}

/**
 * Largest extra pre-tax amount (withdrawal OR conversion) that keeps ordinary
 * taxable income at or below `targetOTI`, given everything else in the year
 * (Social Security taxability bends the curve, so this is a bisection). Used
 * both by the smart "fill the bracket" spending step and by the Roth-conversion
 * overlay to fill up to any income target.
 */
export function pretaxRoomToTarget(ctx: YearContext, base: Draws, targetOTI: number, cap: number): number {
  if (cap <= 0) return 0;
  const atCap = evaluate(ctx, { ...base, pretax: base.pretax + cap }).tax.ordinaryTaxableIncome;
  if (atCap <= targetOTI) return cap;
  let lo = 0;
  let hi = cap;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    const oti = evaluate(ctx, { ...base, pretax: base.pretax + mid }).tax.ordinaryTaxableIncome;
    if (oti <= targetOTI) lo = mid;
    else hi = mid;
  }
  return lo;
}

/** How much more pre-tax can come out (up to `cap`) before any early-withdrawal
 *  penalty starts. */
function penaltyFreePretax(ctx: YearContext, base: Draws, cap: number): number {
  const now = cap > 0 ? ctx.moneyOut(base.pretax, base.roth).early?.penalty : undefined;
  if (now === undefined) return Math.max(0, cap);
  const adds = (x: number) => ctx.moneyOut(base.pretax + x, base.roth).early!.penalty - now > 0.005;
  if (!adds(cap)) return cap;
  let lo = 0;
  let hi = cap;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (adds(mid)) hi = mid;
    else lo = mid;
  }
  return lo;
}

export interface YearPlan {
  year: number;
  selfAge: number;
  spouseAge: number;
  strategy: StrategyId;
  rmd: number;
  rmdDetails: RmdDetail[];
  fixed: {
    /** PAYABLE Social Security this year — after any earnings-test withholding
     *  (the checks that actually arrive; also the only taxable part). */
    socialSecurity: number;
    /** The same, split by whose check it is. */
    socialSecurityBy: { self: number; spouse: number };
    /** The spousal top-up inside socialSecurityBy, by who receives it. */
    spousalBy: { self: number; spouse: number };
    pension: number;
    /** Household gross wages this year (0 once everyone has stopped working). */
    wages: number;
    wagesBy: { self: number; spouse: number };
    /** Other income streams this year (annuity + rental + other, nominal). */
    otherIncome: number;
    dividends: number;
    ordinaryDividends: number;
    taxableInterest: number;
    taxExemptInterest: number;
  };
  /** Everything the IRS counts as income this year, by type (gross, before any
   *  tax), the conversion included. Money that isn't income (Roth withdrawals,
   *  the cost-basis part of a brokerage sale) is left out. */
  income: {
    wages: number;
    socialSecurity: number;
    pension: number;
    otherIncome: number;
    qualifiedDividends: number;
    ordinaryDividends: number;
    capGainDistributions: number;
    taxableInterest: number;
    taxExemptInterest: number;
    /** Gain realized by selling brokerage investments (for spending, and for
     *  paying a conversion's tax). */
    saleGains: number;
    /** Taxable gain on selling the home this year. */
    homeGain: number;
    /** Pre-tax (IRA/401k) withdrawals, RMD included. */
    pretaxWithdrawals: number;
    /** Subtracted: the after-tax part of IRA withdrawals and conversions. */
    afterTaxIra: number;
    /** Roth growth taken out too early to be tax-free. */
    rothGrowth: number;
    conversion: number;
    /** Subtracted: half of any self-employment tax. */
    seDeduction: number;
  };
  /** The cost of taking retirement money before 59½ (null when none). Its
   *  penalty is inside tax.totalTax. */
  early: EarlyCost | null;
  /** Whose IRAs and plans the year's withdrawals and conversion come out of. */
  split: PretaxSplit;
  /** What Social Security was multiplied by ("what if it's cut"; 1 = today's law). */
  ssFactor: number;
  /** Marketplace insurance and long-term care, already inside spendingTarget. */
  health: HealthYear;
  /** Added to spendingTarget: what the next home costs beyond the sale's money. */
  homeShort: number;
  /** Payroll tax (FICA/SE) on this year's wages — a cash cost shown separately;
   *  NOT inside `tax.totalTax` (income tax only). */
  ficaTax: number;
  /** Benefits the earnings test held back this year (claiming before FRA while
   *  earning). Not received, not taxed; credited back at FRA via ARF. */
  ssWithheld: number;
  /** Per-person earnings-test detail (only people with withholding). */
  earningsTest: { who: "self" | "spouse"; withheld: number; monthsWithheldEquivalent: number }[];
  withdrawals: Draws; // pretax INCLUDES the RMD
  spendingTarget: number;
  grossInflow: number;
  netCash: number;
  shortfall: number; // > 0 means assets ran out / target unmet
  tax: TaxResult; // INCLUDES the tax on any Roth conversion below
  /** Gross pre-tax dollars converted to Roth this year (0 if none). Separate
   *  from `withdrawals` because a conversion funds Roth, not spending. */
  conversion: number;
  /** Incremental tax (federal + state) caused by this year's conversion (already
   *  in `tax`). Some states don't tax conversions, so there it's federal only. */
  conversionTax: number;
  /** Where the conversion's tax money comes from (null when nothing converts). */
  conversionFunding: ConversionFunding | null;
  /** Inflation index used for this year's brackets — callers (e.g. the
   *  opportunity detector) must scale nominal bracket ceilings by it. */
  inflationFactor: number;
  /** Filing status used this year (so callers like the opportunity detector
   *  pick the right brackets/IRMAA tiers). */
  filingStatus: FilingStatus;
  /** People 65 or older this year (extra deductions, Medicare). */
  num65Plus: number;
  /** The income Medicare's surcharge was looked up on (two years earlier when
   *  known, else this year's without the conversion). */
  irmaaIncome: number;
  notes: string[];
}

export interface PlanParams {
  strategy: StrategyId;
  bracketTarget: BracketTarget;
  year: number;
  /**
   * When set, AFTER funding spending the planner converts pre-tax → Roth (the
   * "rollover to defuse the RMD tax bomb" move). Two modes:
   *  - fillBracket: fill up to the top of `toBracket` (the advanced manual lever).
   *  - recommended: rate-arbitrage — convert only while today's marginal rate is
   *    at or below `futureRate` (the rate this household is projected to face in
   *    its worst future RMD year), filling up to the top of that future bracket,
   *    optionally capped at `capOTI`. This is the smart default.
   * Either way it's NOT spending: the dollars land in Roth and the extra tax is
   * paid from cash (or withheld), shrinking future forced RMDs.
   */
  conversion?: ConversionParam;
  /** Inflation index for this year vs. the base year — scales the tax brackets,
   *  deductions, and the conversion/spending bracket targets. Default 1. */
  inflationFactor?: number;
  /** Filing status this year — "single" once a surviving spouse files alone. Default "mfj". */
  filingStatus?: FilingStatus;
  /** MAGI from 2 years prior, for the IRMAA lookback (a projection supplies it;
   *  the single-year planner omits it and IRMAA falls back to this year's MAGI). */
  irmaaMagi?: number;
  /** Who is still living, in the years a surviving spouse files alone. Decides
   *  whose age counts for the 65+ deductions and Medicare. */
  survivor?: "self" | "spouse";
  /** Taxable gain on selling the home this year, and any money the next home
   *  needs beyond what the sale brings in. */
  homeGain?: number;
  homeShort?: number;
  /** "What if the law changes" factors for this year. */
  law?: LawYear;
  /** The user's own total pre-tax (IRA/401k) withdrawal for this year, RMD
   *  included. Never less than the RMD (the law) or more than the balance. Any
   *  spending it doesn't cover comes from taxable savings, then the Roth; any
   *  extra is saved like leftover RMD money. */
  pretaxDraw?: number;
  /** "reinvest" (default) → dividends & interest compound and don't cover spending;
   *  "spend" → they're taken as cash that reduces withdrawals. */
  dividendMode?: "reinvest" | "spend";
  /** How the conversion's tax is paid (default "outside"). */
  conversionTaxSource?: ConversionTaxSource;
  /** With conversionTaxSource "accounts": the cash/brokerage account ids the user
   *  allows to pay it, in the order to use them. Accounts not listed are never
   *  touched; whatever these can't cover is withheld from the conversion. */
  conversionTaxAccounts?: ConversionTaxPick[];
}

/**
 * How the user chose to pay the tax on a Roth conversion (their decision; the app
 * recommends one and shows what each does):
 *  - "outside": from cash savings first, then by selling brokerage investments. The
 *    whole conversion lands in the Roth. Selling realizes capital gains, whose own
 *    tax is included. Anything those can't cover is withheld from the conversion.
 *  - "cash": from cash savings only (never sells investments); the rest is withheld.
 *  - "withhold": the custodian withholds it from the conversion itself, so less
 *    lands in the Roth. One form, no separate payment.
 * Withheld dollars are a distribution: under age 59½ they also owe the IRS's 10%
 * additional tax, which is withheld too.
 */
export type ConversionTaxSource = "outside" | "cash" | "withhold" | "accounts";

/** One piece of the user's own split of a conversion's tax: an account (or
 *  WITHHOLD_PICK = withholding from the conversion) paying a set dollar amount,
 *  a percent of the tax, or "rest" (whatever's still owed, in list order). Set
 *  amounts and percents are taken first, then the "rest" pieces. */
export interface ConversionTaxPick {
  id: string;
  mode: "rest" | "pct" | "amount";
  /** Dollars (mode "amount") or percent 0–100 (mode "pct"). */
  value: number;
}
export const WITHHOLD_PICK = "withhold";

/** Accept older saved lists (plain account ids) as "rest" picks. */
export function normalizeTaxPicks(list: (string | ConversionTaxPick)[] | undefined | null): ConversionTaxPick[] {
  return (list ?? []).map((x) => (typeof x === "string" ? { id: x, mode: "rest" as const, value: 0 } : x));
}

/** One account's part in paying a conversion's tax. */
export interface ConversionTaxPayment {
  id: string;
  label: string;
  kind: "cash" | "brokerage";
  /** Dollars taken from this account (for brokerage: the gross sale). */
  amount: number;
  /** Capital gain realized by selling it (brokerage only). */
  gain: number;
}

export interface ConversionFunding {
  source: ConversionTaxSource;
  /** Income tax caused by the conversion itself (federal + state). */
  incomeTax: number;
  /** Paid from cash savings (checking, savings, money market, CDs). */
  fromCash: number;
  /** Brokerage investments sold to pay the tax (gross sale). */
  brokerageSale: number;
  /** Extra capital-gains tax that sale causes (already counted in the total). */
  gainTax: number;
  /** Withheld from the conversion by the custodian (sent to the IRS). */
  withheld: number;
  /** Exactly which accounts paid, and how much each (in the order used). */
  byAccount: ConversionTaxPayment[];
  /** 10% early-distribution penalty on the withheld dollars (under 59½). */
  penalty: number;
  /** What actually lands in the Roth. */
  toRoth: number;
}

export type ConversionParam =
  | { mode: "fillBracket"; toBracket: BracketTarget }
  | { mode: "recommended"; futureRate: number; capOTI?: number }
  // A pre-set dollar amount to convert (capped at the pre-tax left after spending).
  // Used by the spend-impact sweep so the rollover is a CONSTANT baseline across
  // spending levels — see the note in planYear's conversion overlay.
  | { mode: "fixed"; amount: number }
  | null;

/**
 * Build one year's withdrawal plan. `household.annualSpending` is the desired
 * AFTER-TAX spend; the engine grosses it up to cover the resulting tax.
 */
/**
 * IRMAA cliff guard for RECOMMENDED conversions. Bracket ceilings don't line up
 * with IRMAA MAGI thresholds, so a bracket-filling conversion can overshoot a
 * Medicare tier line by a few thousand dollars — and IRMAA is a step function:
 * $1 over the line costs the household the FULL next-tier surcharge for a year
 * (billed two years later, to whoever is on Medicare then). When the premium
 * jump costs more than the overshoot dollars save in rate arbitrage, trim the
 * conversion back to sit exactly on the tier line.
 *
 * Approximations, both in the safe (slightly-more-trimming) direction:
 *  - Thresholds are indexed with THIS year's inflation factor, not the billing
 *    year's (two years later, ~5% higher) — so the guard sees cliffs a touch
 *    lower than where they'll really be.
 *  - MAGI is assumed to move $1 per conversion dollar. Where the SS torpedo
 *    makes the true slope steeper, trimming by the overshoot lands BELOW the
 *    line, never above it.
 *
 * Manual fill-the-bracket conversions are deliberately NOT capped — that mode
 * is the user explicitly choosing a bracket; the IRMAA note still warns them.
 */
function capConversionBelowIrmaaCliff(args: {
  preMagi: number; // MAGI with spending withdrawals but before the conversion
  withMagi: number; // MAGI with the sized conversion
  conversion: number;
  futureRate: number; // effective rate the conversion avoids later (RMD era)
  rateNow: number; // effective marginal rate on the conversion's top dollars
  filingStatus: FilingStatus;
  inflationFactor: number;
  enrolleesAtBilling: number; // people 65+ two years out, when this MAGI is billed
}): { conversion: number; trimmed: number; cliffLabel: string } | null {
  const { preMagi, futureRate, rateNow, filingStatus, inflationFactor: f, enrolleesAtBilling } = args;
  if (enrolleesAtBilling <= 0) return null; // nobody on Medicare when this MAGI bills
  const tiers = FILING_CONSTANTS[filingStatus].irmaaTiers;
  const annualAt = (magi: number) => irmaaFor(magi, f, tiers, enrolleesAtBilling).householdAnnual;

  let magi = args.withMagi;
  let conversion = args.conversion;
  let trimmed = 0;
  // Walk down the crossed tier lines from the top; keep an overshoot only when
  // its one-time arbitrage saving beats the one-year premium jump it triggers.
  for (let guard = 0; guard < tiers.length; guard++) {
    const cliff = tiers
      .map((t) => t.upTo * f)
      .filter((c) => Number.isFinite(c) && c >= preMagi && c < magi)
      .sort((a, b) => b - a)[0];
    if (cliff == null) break;
    const overshoot = magi - cliff;
    if (overshoot >= conversion - 1) break; // spending alone crossed it — trimming can't help
    const jumpCost = annualAt(magi) - annualAt(cliff);
    const arbSaving = Math.max(0, futureRate - rateNow) * overshoot;
    if (jumpCost <= arbSaving) break; // the overshoot earns its premium — keep it
    conversion -= overshoot;
    trimmed += overshoot;
    magi = cliff;
  }
  if (trimmed < 1) return null;
  return { conversion, trimmed, cliffLabel: irmaaFor(magi, f, tiers, enrolleesAtBilling).label };
}

/** One plain sentence: where this conversion's tax money comes from. */
export function conversionFundingNote(conversion: number, f: ConversionFunding): string {
  const parts: string[] = [];
  if (f.fromCash > 0.5) parts.push(`${money(f.fromCash)} from cash savings`);
  if (f.brokerageSale > 0.5)
    parts.push(
      `${money(f.brokerageSale)} from selling brokerage investments${f.gainTax > 0.5 ? ` (that sale adds ${money(f.gainTax)} of capital-gains tax, included)` : ""}`,
    );
  if (f.withheld > 0.5)
    parts.push(
      `${money(f.withheld)} withheld from the conversion${f.penalty > 0.5 ? ` (including the ${money(f.penalty)} early-withdrawal penalty, since you're under 59½)` : ""}`,
    );
  return `Paying the conversion's tax: ${parts.join(", ")}. ${money(f.toRoth)} of the ${money(conversion)} lands in the Roth.`;
}

/**
 * What each cash/brokerage account still holds after `taxableDraw` dollars of
 * spending are taken from them — the way the projection takes them: in the
 * year's cash/brokerage order (cash accounts one by one, brokerage pro-rata,
 * drawFromBucket). This is what's actually
 * available to pay a conversion's tax.
 */
export function taxableLeftAfterDraw(accounts: Account[], taxableDraw: number, order: TaxableOrder = "cash"): Map<string, number> {
  const taxableAccts = accounts.filter((a) => bucketOf(a.kind) === "taxable");
  const brokerageAccts = taxableAccts.filter((a) => a.kind !== "cash");
  const brokerageBal = brokerageAccts.reduce((t, a) => t + Math.max(0, a.balance), 0);
  const left = new Map<string, number>();
  const cashBal = taxableAccts.filter((a) => a.kind === "cash").reduce((t, a) => t + Math.max(0, a.balance), 0);
  const parts = splitTaxableDraw(order, taxableDraw, cashBal, brokerageBal);
  let rem = parts.cash;
  for (const a of taxableAccts.filter((x) => x.kind === "cash")) {
    const take = Math.min(Math.max(0, a.balance), Math.max(0, rem));
    left.set(a.id, Math.max(0, a.balance) - take);
    rem -= take;
  }
  const ratio = brokerageBal > 0 ? Math.min(1, Math.max(0, parts.brokerage + rem) / brokerageBal) : 0;
  for (const a of brokerageAccts) left.set(a.id, Math.max(0, a.balance) * (1 - ratio));
  return left;
}

export function planYear(household: Household, params: PlanParams): YearPlan {
  const { year, strategy, bracketTarget } = params;
  const selfAge = ageInYear(household.self.birthYear, year);
  const spouseAge = ageInYear(household.spouse.birthYear, year);
  const filingStatus: FilingStatus = params.filingStatus ?? "mfj";
  const spouseReal = hasRealSpouse(household);
  // Filing alone counts one person's age: the one still living (params.survivor),
  // or you when there is no spouse. Never the person who died.
  const aloneAge = !spouseReal
    ? selfAge
    : params.survivor
      ? params.survivor === "self"
        ? selfAge
        : spouseAge
      : Math.min(selfAge, spouseAge);
  /** People 65 or older `bump` years from now. */
  const count65 = (bump = 0) =>
    filingStatus === "single"
      ? aloneAge + bump >= 65
        ? 1
        : 0
      : (selfAge + bump >= 65 ? 1 : 0) + (spouseReal && spouseAge + bump >= 65 ? 1 : 0);
  const num65Plus = count65();

  // The stored benefit is the full-retirement (PIA) amount; the actual check is
  // reduced for early claiming or boosted by delayed-retirement credits, and is
  // only received once each spouse reaches their claim age.
  // In the claim year itself, only the checks from the first one on (see
  // ssChecksInYear); a full year after that.
  // A spousal top-up needs both to have claimed, and both to be living.
  const topUp = filingStatus === "single" ? null : spousalTopUp(household);
  const spousalGross = topUp ? (topUp.annual * spousalChecksInYear(household, topUp, year)) / 12 : 0;
  // Filing alone from the start: a former or late spouse's record can pay more.
  const formerGross = filingStatus === "single" && !spouseReal ? formerInYear(household, year) : 0;
  const spousalOf = (w: "self" | "spouse") => (topUp?.who === w ? spousalGross : w === "self" ? formerGross : 0);
  const ssSelf =
    selfAge >= household.self.ssClaimAge
      ? (adjustedAnnualBenefit(household.self.socialSecurityAnnual, household.self.birthYear, household.self.ssClaimAge) *
          ssChecksInYear(household.self, year)) /
        12
      : 0;
  const ssSpouse =
    spouseReal && spouseAge >= household.spouse.ssClaimAge
      ? (adjustedAnnualBenefit(household.spouse.socialSecurityAnnual, household.spouse.birthYear, household.spouse.ssClaimAge) *
          ssChecksInYear(household.spouse, year)) /
        12
      : 0;
  // Earned income (a still-working spouse, part-time work, or the final months of
  // the year someone retires) — per person, prorated in the stop year, growing
  // with inflation. Payroll tax is priced per person by W-2 vs self-employed.
  const inflF = params.inflationFactor ?? 1;
  const wagesSelf = wageForYear(household.self, household, year, inflF);
  const wagesSpouse = spouseReal ? wageForYear(household.spouse, household, year, inflF) : 0;
  const wages = wagesSelf + wagesSpouse;
  const payroll = payrollTax(
    [
      { wages: wagesSelf, selfEmployed: household.self.work?.selfEmployed },
      { wages: wagesSpouse, selfEmployed: household.spouse.work?.selfEmployed },
    ],
    filingStatus,
    inflF,
  );
  const ficaTax = payroll.total;

  // Unearned income streams beyond the pension. Annuities share the pension's
  // tax treatment (ordinary, IL-exempt) so they ride in ctx.pension; rental and
  // "other" carry their own characters (see YearContext).
  const streams = otherIncomeForYear(household.otherIncome, year, inflF);

  // Retirement earnings test: claiming before FRA while still earning withholds
  // benefits ($1 per $2/$3 over the exempt amounts) — per person, against their
  // OWN wages only. The stop year's monthsWorked triggers the grace-year cap (a
  // mid-year retiree keeps every non-working month's check). Only the PAYABLE
  // benefit reaches taxes/cash — withheld checks were never received, so they
  // are rightly untaxed here; the projection credits them back at FRA via ARF.
  const testFor = (who: "self" | "spouse", gross: number, wage: number) =>
    earningsTestWithholding({
      grossBenefit: gross,
      earnings: wage,
      birthYear: household[who].birthYear,
      year,
      inflationFactor: inflF,
      monthsWorked: monthsWorkedInYear(household[who], household, year) || 12,
    });
  // Wages hold back everything paid on the earner's record: their own check and
  // the spousal top-up it pays, in proportion. Then the person receiving the
  // top-up is tested on what's left, against their own wages.
  const own = { self: ssSelf, spouse: ssSpouse };
  const spousal = { self: spousalOf("self"), spouse: spousalOf("spouse") };
  const wageOf = { self: wagesSelf, spouse: wagesSpouse };
  const tested = { self: { withheld: 0, months: 0 }, spouse: { withheld: 0, months: 0 } };
  const order: ("self" | "spouse")[] = topUp?.who === "self" ? ["spouse", "self"] : ["self", "spouse"];
  for (const w of order) {
    const pays = topUp && topUp.worker === w ? topUp.who : null;
    const onRecord = own[w] + (pays ? spousal[pays] : 0) + spousal[w];
    const t = testFor(w, onRecord, wageOf[w]);
    if (t.withheld <= 0 || onRecord <= 0) continue;
    const keep = 1 - t.withheld / onRecord;
    tested[w].withheld += (own[w] + spousal[w]) * (1 - keep);
    tested[w].months = t.monthsWithheldEquivalent;
    own[w] *= keep;
    spousal[w] *= keep;
    if (pays) {
      tested[pays].withheld += spousal[pays] * (1 - keep);
      spousal[pays] *= keep;
    }
  }
  const etSelf = { withheld: tested.self.withheld, payable: own.self + spousal.self, monthsWithheldEquivalent: tested.self.months };
  const etSpouse = { withheld: tested.spouse.withheld, payable: own.spouse + spousal.spouse, monthsWithheldEquivalent: tested.spouse.months };
  // A "what if Social Security is cut" test lowers every check alike.
  const ssCut = params.law?.ssFactor ?? 1;
  if (ssCut !== 1)
    for (const [w, et] of [["self", etSelf], ["spouse", etSpouse]] as const) {
      et.payable *= ssCut;
      et.withheld *= ssCut;
      spousal[w] *= ssCut;
    }
  const ssWithheld = etSelf.withheld + etSpouse.withheld;
  const socialSecurityPayable = etSelf.payable + etSpouse.payable;
  const earningsTest = [
    { who: "self" as const, withheld: etSelf.withheld, monthsWithheldEquivalent: etSelf.monthsWithheldEquivalent },
    { who: "spouse" as const, withheld: etSpouse.withheld, monthsWithheldEquivalent: etSpouse.monthsWithheldEquivalent },
  ].filter((e) => e.withheld > 0);

  const balances = {
    pretax: household.accounts.filter((a) => bucketOf(a.kind) === "pretax").reduce((s, a) => s + a.balance, 0),
    roth: household.accounts.filter((a) => bucketOf(a.kind) === "roth").reduce((s, a) => s + a.balance, 0),
    taxable: household.accounts.filter((a) => bucketOf(a.kind) === "taxable").reduce((s, a) => s + a.balance, 0),
  };
  const { total: rmd, details: rmdDetails } = computeRmd(household, year, filingStatus === "single");
  // Cash-first taxable draw: the cash/savings tranche (zero gain) is sold before any
  // appreciated brokerage, so the marginal taxable dollar realizes brokerage gain
  // only after cash is exhausted. The projection draws in this same order.
  const taxableAccts = household.accounts.filter((a) => bucketOf(a.kind) === "taxable");
  const cashTaxable = taxableAccts.filter((a) => a.kind === "cash").reduce((s, a) => s + a.balance, 0);
  const brokerageAccts = taxableAccts.filter((a) => a.kind !== "cash");
  const brokerageBal = brokerageAccts.reduce((s, a) => s + a.balance, 0);
  const brokerageGain = brokerageAccts.reduce((s, a) => s + Math.max(0, a.balance - (a.costBasis ?? a.balance)), 0);
  const brokerageGainFraction = brokerageBal > 0 ? Math.min(1, brokerageGain / brokerageBal) : 0;
  const taxableOrder = taxableOrderFor(household, year);

  // The one person living, when there's only one.
  const alone = filingStatus === "single" ? (spouseReal && params.survivor ? params.survivor : "self") : undefined;
  const health = healthInYear(household, year, inflF, alone);
  const covered = health.marketplaceBy.self + health.marketplaceBy.spouse;
  const pensionWho = alone ?? (spouseReal && household.pensionOwner === "spouse" ? "spouse" : "self");
  const living = (["self", "spouse"] as const).filter((w) => (alone ? w === alone : w === "self" || spouseReal));
  const taxableBal = household.accounts.reduce((t, a) => (bucketOf(a.kind) === "taxable" ? t + a.balance : t), 0);
  const people = living.map((w) => {
    const mine = household.accounts.reduce((t, a) => (bucketOf(a.kind) === "taxable" && a.owner === w ? t + a.balance : t), 0);
    return {
      who: w,
      age: w === "self" ? selfAge : spouseAge,
      ira: 0,
      plan: 0,
      pension: pensionWho === w ? household.pensionAnnual + streams.annuity : 0,
      ss: w === "self" ? etSelf.payable : etSpouse.payable,
      wages: (w === "self" ? wagesSelf : wagesSpouse) * (wages > 0 ? 1 - payroll.seDeduction / wages : 1),
      investShare: living.length === 1 ? 1 : taxableBal > 0 ? mine / taxableBal : 0.5,
    };
  });

  const ctx: YearContext = {
    year,
    pension: household.pensionAnnual + streams.annuity,
    rentalIncome: streams.rental,
    otherTaxableIncome: streams.other,
    wages,
    ficaTax,
    seDeduction: payroll.seDeduction,
    moneyOut: moneyOutOf(household, year, rmdDetails),
    people,
    governmentPension: household.pensionGov,
    localTaxRate: household.localTaxRate,
    health,
    marketplace: covered > 0 ? { price: covered, size: living.length } : undefined,
    homeGain: params.homeGain ?? 0,
    rateFactor: params.law?.rateFactor ?? 1,
    socialSecurity: socialSecurityPayable,
    dividends: household.brokerageDividendsAnnual,
    ordinaryDividends: household.ordinaryDividendsAnnual ?? 0,
    ltCapGainDistributions: household.ltCapGainDistributionsAnnual ?? 0,
    stCapGainDistributions: household.stCapGainDistributionsAnnual ?? 0,
    taxableInterest: household.taxableInterestAnnual ?? 0,
    taxExemptInterest: household.taxExemptInterestAnnual ?? 0,
    num65Plus,
    cashTaxable,
    brokerageTaxable: brokerageBal,
    taxableOrder,
    brokerageGainFraction,
    balances,
    state: household.state ?? "IL",
    inflationFactor: params.inflationFactor ?? 1,
    filingStatus,
    irmaaMagi: params.irmaaMagi,
    spendDividends: params.dividendMode === "spend",
  };

  const notes: string[] = [];

  if (ssWithheld > 1) {
    notes.push(
      `Working while claiming early: Social Security holds back ${money(ssWithheld)} of this year's benefit under the earnings test — it isn't lost, it comes back after full retirement age as a permanently larger check.`,
    );
  }

  // 1) Mandatory: take the RMD out of pre-tax first.
  const draws: Draws = { pretax: Math.min(rmd, balances.pretax), taxable: 0, roth: 0 };
  if (rmd > 0) {
    notes.push(
      `Required minimum distribution of ${money(rmd)} must come out of pre-tax accounts this year (ages ${rmdDetails
        .filter((d) => d.amount > 0)
        .map((d) => `${d.owner === "self" ? household.self.label : household.spouse.label} ${d.age}`)
        .join(", ")}).`,
    );
  }

  // The user's own amount for the year replaces the strategy's pre-tax draw.
  const ownPretax = params.pretaxDraw != null && Number.isFinite(params.pretaxDraw) ? params.pretaxDraw : null;
  if (ownPretax != null) draws.pretax = Math.min(balances.pretax, Math.max(draws.pretax, ownPretax));

  const target = household.annualSpending + health.total + (params.homeShort ?? 0);
  let net = evaluate(ctx, draws).netCash;

  if (net >= target) {
    const incomeWords = [
      wages > 0 ? "work income" : "",
      "Social Security",
      household.pensionAnnual + streams.annuity > 0 ? "pension" : "",
      streams.rental + streams.other > 0 ? "other income" : "",
      ctx.spendDividends ? "dividends" : "",
    ]
      .filter(Boolean)
      .join(", ")
      .replace(/, ([^,]*)$/, " and $1");
    notes.push(
      rmd > 0
        ? ownPretax != null
          ? `${incomeWords} plus your own ${money(draws.pretax)} pre-tax withdrawal cover your spending. Any extra is saved.`
          : `${incomeWords} plus the required RMD already cover your spending — no extra withdrawals needed (any surplus is reinvested in your brokerage).`
        : `${incomeWords} already cover your spending — no withdrawals needed yet${wages > 0 ? " (any surplus is reinvested in your brokerage)" : ""}.`,
    );
  } else {
    // 2) Fill the gap by strategy.
    const remainingPretax = () => balances.pretax - draws.pretax;
    const remainingTaxable = () => balances.taxable - draws.taxable;
    const remainingRoth = () => balances.roth - draws.roth;

    const fill = (bucket: keyof Draws, cap: number) => {
      if (cap <= 0) return;
      const add = solveBucket(ctx, draws, bucket, cap, target);
      draws[bucket] += add;
      net = evaluate(ctx, draws).netCash;
    };

    if (ownPretax != null) {
      // The IRA amount is the user's; the gap comes from everything else first.
      fill("taxable", remainingTaxable());
      if (net < target) fill("roth", remainingRoth());
      const before = draws.pretax;
      if (net < target) fill("pretax", remainingPretax());
      notes.push(
        draws.pretax > before + 1
          ? `You set the pre-tax withdrawal to ${money(before)}, but the other accounts ran out, so ${money(draws.pretax - before)} more had to come from pre-tax to cover spending.`
          : `You set this year's pre-tax withdrawal to ${money(before)}; the rest of your spending comes from taxable savings, then the Roth.`,
      );
    } else if (strategy === "smart") {
      const ceiling = ordinaryBracketCeiling(bracketTarget, ctx.filingStatus) * ctx.inflationFactor;
      const room = pretaxRoomToTarget(ctx, draws, ceiling, remainingPretax());
      // Before 59½ an IRA dollar costs 10% extra, so "low brackets first" stops
      // at what has no penalty; the rest of the bracket waits behind savings.
      // The same goes for income that would end the marketplace insurance credit.
      const free = Math.min(penaltyFreePretax(ctx, draws, room), acaRoom(ctx, draws, room));
      fill("pretax", free);
      if (net < target) fill("taxable", remainingTaxable());
      if (net < target && free < room - 0.5) fill("pretax", pretaxRoomToTarget(ctx, draws, ceiling, remainingPretax()));
      if (net < target) fill("roth", remainingRoth());
      if (net < target) fill("pretax", remainingPretax());
      notes.push(
        `Filled the ${(bracketTarget * 100).toFixed(0)}% bracket with pre-tax dollars, then drew from the brokerage, keeping tax-free Roth in reserve.`,
      );
    } else if (strategy === "conventional") {
      fill("taxable", remainingTaxable());
      if (net < target) fill("pretax", remainingPretax());
      if (net < target) fill("roth", remainingRoth());
      notes.push("Spent the brokerage first, then pre-tax, leaving Roth for last.");
    } else {
      // proportional across whatever balances remain
      const totalRem = remainingPretax() + remainingTaxable() + remainingRoth();
      if (totalRem > 0) {
        const gap = target - net;
        const grab = Math.min(gap * 1.4, totalRem); // rough gross-up, then trim
        fill("pretax", (remainingPretax() / totalRem) * grab);
        fill("taxable", (remainingTaxable() / totalRem) * grab);
        fill("roth", (remainingRoth() / totalRem) * grab);
        if (net < target) fill("pretax", remainingPretax());
        if (net < target) fill("taxable", remainingTaxable());
        if (net < target) fill("roth", remainingRoth());
      }
      notes.push("Drew from every bucket in proportion to its size.");
    }
  }

  const finalEval = evaluate(ctx, draws, true); // committed plan → wants the effective marginal rate
  const early = finalEval.early && finalEval.early.penalty + finalEval.early.rothTaxable > 0.5 ? finalEval.early : null;
  if (early && early.penalty > 0.5) {
    const who = (["self", "spouse"] as const).filter((w) => early.pretaxBy[w] + early.rothBy[w] > 0.5);
    notes.push(
      `Retirement money taken before age 59½ costs an extra ${early.simpleBy.self + early.simpleBy.spouse > 0.5 ? "10% (25% from a SIMPLE IRA in its first two years)" : "10%"}: ${money(early.penalty)} this year, on ${money(
        who.reduce((t, w) => t + early.pretaxBy[w] + early.rothBy[w], 0),
      )} from ${who.map((w) => `${household[w].label || (w === "self" ? "your" : "your spouse")}'s`).join(" and ")} accounts. It's included in the year's tax.`,
    );
  }
  const shortfall = Math.max(0, target - finalEval.netCash);
  if (shortfall > 1) {
    notes.push(`⚠️ Assets can't fully cover spending this year — short by about ${money(shortfall)}.`);
  }

  // --- Optional Roth-conversion overlay -------------------------------------
  // Once spending is funded, fill remaining pre-tax room up to an income target
  // by moving pre-tax → Roth. pretaxRoomToTarget finds the largest extra pre-tax
  // amount that stays at/under that target, given everything else this year (SS
  // taxability, gains stacking). Skipped in a shortfall year (no point adding tax).
  let conversion = 0;
  let conversionTax = 0;
  let taxResult = finalEval.tax;
  const conv = params.conversion;
  /** "$X in tax now", and whether the state is part of it. */
  const costText = (t: TaxResult) => {
    const none = hasIncomeTax(ctx.state) && t.stateTax - finalEval.tax.stateTax < 1;
    return `It costs roughly ${money(conversionTax)} in ${none || !hasIncomeTax(ctx.state) ? "federal" : "federal and state"} tax now${
      none ? ` (${STATE_TAX[ctx.state].name} doesn't tax it, so that's the whole bill)` : ""
    }`;
  };
  if (conv && shortfall <= 1) {
    const remainingPretax = Math.max(0, balances.pretax - draws.pretax);

    if (conv.mode === "fixed") {
      // A pre-set dollar conversion. The spend-impact sweep uses this so the
      // rollover stays a FIXED baseline as it varies spending — otherwise a
      // bracket-fill rule re-solves at every spend level (shrinking as spending
      // rises), which makes this year's MAGI move BACKWARDS as you spend more and
      // the Medicare/tax read-outs run the wrong way. A constant conversion keeps
      // MAGI a clean, monotonic function of spending while still reflecting the
      // rollover's tax and IRMAA. Capped at the pre-tax left after funding spending.
      conversion = Math.min(Math.max(0, conv.amount), remainingPretax);
      if (conversion > 1) {
        const withConv = evaluate(ctx, { ...draws, pretax: draws.pretax + conversion }, true, 0, conversion);
        conversionTax = Math.max(0, withConv.tax.totalTax - finalEval.tax.totalTax);
        taxResult = withConv.tax;
        notes.push(
          `Roll about ${money(conversion)} from pre-tax to Roth this year. ${costText(withConv.tax)}, but it permanently shrinks the pre-tax balance that drives future RMDs.`,
        );
      }
    } else {
    // The ordinary-taxable-income level to fill pre-tax up to (−1 = don't convert).
    let targetOTI = -1;
    let label = "";
    if (conv.mode === "fillBracket") {
      targetOTI = ordinaryBracketCeiling(conv.toBracket, ctx.filingStatus) * ctx.inflationFactor;
      label = `filling the ${(conv.toBracket * 100).toFixed(0)}% bracket`;
    } else {
      // Recommended (smoothing): convert only the dollars that are STRICTLY
      // cheaper now than later — BUT keep it smooth by never filling past the
      // user's comfort bracket (bracketTarget, e.g. 22%). The goal is steady,
      // low-bracket rollovers, not a single huge conversion that itself jumps
      // into a high bracket. So we fill up to whichever is LOWER:
      //   • the floor of the future RMD-era bracket (rate-arbitrage ceiling), or
      //   • the top of the comfort bracket (the "stay smooth" cap).
      // Pushing higher than the comfort bracket is the advanced fill-the-bracket
      // option, which the user opts into deliberately.
      // Compare TRUE marginal cost now vs. later — the effective marginal rate
      // folds in the Social Security tax torpedo, NIIT, and the senior-bonus
      // phaseout, so we never convert a dollar whose real cost today exceeds the
      // future rate we're avoiding (futureRate is likewise an effective rate).
      const rNow = finalEval.tax.effectiveMarginalRate;
      if (conv.futureRate > 0 && rNow < conv.futureRate - 1e-9) {
        const arbCeiling = arbitrageCeiling(conv.futureRate, ctx.filingStatus);
        const comfortCeiling = ordinaryBracketCeiling(bracketTarget, ctx.filingStatus);
        const fillTo = Math.min(arbCeiling, comfortCeiling);
        targetOTI = fillTo * ctx.inflationFactor;
        if (conv.capOTI != null) targetOTI = Math.min(targetOTI, conv.capOTI);
        // The bracket whose TOP is the fill line (the arbitrage ceiling is the FLOOR of
        // the future bracket, i.e. the top of the one below it).
        const filledBracket = [...FILING_CONSTANTS[ctx.filingStatus].ordinary].reverse().find((b) => b.upTo <= fillTo + 1);
        const reachedBracket = Math.round((filledBracket ? filledBracket.rate : bracketTarget) * 100);
        label = `filling your ${reachedBracket <= 22 ? "low " : ""}brackets up to about ${reachedBracket}% — staying below the ${Math.round(
          conv.futureRate * 100,
        )}% your future RMDs would otherwise hit`;
      }
    }

    if (targetOTI > 0) {
      const room = pretaxRoomToTarget(ctx, draws, targetOTI, remainingPretax);
      if (room > 1) {
        conversion = room;
        let withConv = evaluate(ctx, { ...draws, pretax: draws.pretax + conversion }, true, 0, conversion); // committed → wants marginal

        // IRMAA cliff guard (recommended mode only — a manual bracket fill is
        // the user's explicit choice). Bill lands two years out, so count the
        // Medicare enrollees THEN, not now — this also protects a 63/64-year-old
        // whose income this year sets their very first premium at 65.
        if (conv.mode === "recommended") {
          const enrolleesAtBilling = count65(2);
          const capped = capConversionBelowIrmaaCliff({
            preMagi: finalEval.tax.magi,
            withMagi: withConv.tax.magi,
            conversion,
            futureRate: conv.futureRate,
            rateNow: withConv.tax.effectiveMarginalRate,
            filingStatus: ctx.filingStatus,
            inflationFactor: ctx.inflationFactor,
            enrolleesAtBilling,
          });
          if (capped && capped.conversion < conversion - 0.5) {
            conversion = capped.conversion > 1 ? capped.conversion : 0;
            withConv =
              conversion > 1 ? evaluate(ctx, { ...draws, pretax: draws.pretax + conversion }, true, 0, conversion) : finalEval;
            // The bracket-fill label no longer holds once trimmed — say where it stops.
            label = `stopping just under the ${capped.cliffLabel.toLowerCase()} Medicare (IRMAA) line`;
            notes.push(
              `Trimmed the conversion by ${money(capped.trimmed)} to sit on the ${capped.cliffLabel.toLowerCase()} Medicare (IRMAA) line — that last slice would have cost more in premiums two years out than it saved in tax.`,
            );
          }
        }

        // Same idea for the marketplace insurance credit: past its cutoff the whole
        // credit is lost, so stop just under it unless crossing still pays.
        const acaNow = finalEval.tax.aca;
        if (conv.mode === "recommended" && conversion > 1 && acaNow && acaNow.credit > 0 && withConv.tax.aca?.credit === 0) {
          const under = acaRoom(ctx, draws, conversion, true);
          const at = under > 1 ? evaluate(ctx, { ...draws, pretax: draws.pretax + under }, true, 0, under) : finalEval;
          const extraTax = withConv.tax.totalTax - at.tax.totalTax;
          if (extraTax > conv.futureRate * (conversion - under)) {
            notes.push(
              `Trimmed the conversion by ${money(conversion - under)} to keep income under ${money(acaNow.cutoff)}. Past that, the year's health-insurance credit (${money(at.tax.aca?.credit ?? 0)}) would be lost.`,
            );
            conversion = under > 1 ? under : 0;
            withConv = at;
            label = "stopping just under the line where the health-insurance credit ends";
          }
        }

        if (conversion > 1) {
          conversionTax = Math.max(0, withConv.tax.totalTax - finalEval.tax.totalTax);
          taxResult = withConv.tax; // the year's tax now reflects the conversion income
          notes.push(
            `Roll about ${money(conversion)} from pre-tax to Roth this year, ${label}. ${costText(withConv.tax)}, but it permanently shrinks the pre-tax balance that drives future RMDs, then grows tax-free with no RMDs of its own.`,
          );
        }
      }
    }
    }
  }

  // --- Paying the conversion's tax, the way the user chose -------------------
  let conversionFunding: ConversionFunding | null = null;
  if (conversion > 1) {
    const source = params.conversionTaxSource ?? "outside";
    const incomeTax = conversionTax;
    const convTaxResult = taxResult;
    // What each cash/brokerage account still holds after this year's spending
    // draw — taken the way the projection takes it: cash accounts first (in
    // order), then brokerage pro-rata.
    const left = taxableLeftAfterDraw(household.accounts, draws.taxable, taxableOrder);
    const gainFrac = (a: Account) =>
      a.kind === "cash" || a.balance <= 0 ? 0 : Math.min(1, Math.max(0, a.balance - (a.costBasis ?? a.balance)) / a.balance);
    // Who pays, in order. Each group is used up before the next; within a group
    // the accounts share pro-rata (the "outside" option sells brokerage evenly).
    const cashAccts = taxableAccts.filter((x) => x.kind === "cash");
    const groups: Account[][] =
      source === "withhold"
        ? []
        : source === "cash"
          ? cashAccts.map((a) => [a])
          : [...cashAccts.map((a) => [a]), brokerageAccts];
    // The user's own split ("accounts"): set amounts and percents first, in list
    // order, then the "rest" pieces in order. A withholding piece reserves its
    // share for withholding; an account pays at most what it has left.
    const picks = normalizeTaxPicks(params.conversionTaxAccounts).filter(
      (p) => p.id === WITHHOLD_PICK || taxableAccts.some((a) => a.id === p.id),
    );
    const allocatePicks = (need: number) => {
      const takes: { a: Account; amount: number }[] = [];
      let rem = need;
      const used = new Map<string, number>();
      const pay = (p: ConversionTaxPick, target: number) => {
        const t = Math.min(Math.max(0, target), rem);
        if (t <= 0.005) return;
        if (p.id === WITHHOLD_PICK) {
          rem -= t; // left unpaid here → withheld below
          return;
        }
        const a = taxableAccts.find((x) => x.id === p.id)!;
        const cap = Math.max(0, (left.get(a.id) ?? 0) - (used.get(a.id) ?? 0));
        const amt = Math.min(cap, t);
        if (amt <= 0.005) return;
        used.set(a.id, (used.get(a.id) ?? 0) + amt);
        const prev = takes.find((x) => x.a.id === a.id);
        if (prev) prev.amount += amt;
        else takes.push({ a, amount: amt });
        rem -= amt;
      };
      for (const p of picks) if (p.mode !== "rest") pay(p, p.mode === "pct" ? (need * p.value) / 100 : p.value);
      for (const p of picks) if (p.mode === "rest") pay(p, rem);
      return takes;
    };
    // Allocate `need` across the groups; returns each account's take.
    const allocate = (need: number) => {
      if (source === "accounts") return allocatePicks(need);
      const takes: { a: Account; amount: number }[] = [];
      let rem = need;
      for (const g of groups) {
        if (rem <= 0.005) break;
        const cap = g.reduce((t, a) => t + (left.get(a.id) ?? 0), 0);
        if (cap <= 0.005) continue;
        const use = Math.min(cap, rem);
        for (const a of g) {
          const amt = (use * (left.get(a.id) ?? 0)) / cap;
          if (amt > 0.005) takes.push({ a, amount: amt });
        }
        rem -= use;
      }
      return takes;
    };
    // Selling brokerage realizes gain, and that gain's tax must be paid too:
    // iterate to a fixed point (the gain tax is a fraction of the sale).
    let takes = allocate(incomeTax);
    let gainTax = 0;
    for (let i = 0; i < 10; i++) {
      const ltg = takes.reduce((t, x) => t + x.amount * gainFrac(x.a), 0);
      if (ltg <= 0.5) break;
      const extra = Math.max(
        0,
        evaluate(ctx, { pretax: draws.pretax + conversion, taxable: draws.taxable, roth: draws.roth }, false, ltg, conversion).tax.totalTax -
          convTaxResult.totalTax,
      );
      const done = Math.abs(extra - gainTax) < 0.5;
      gainTax = extra;
      takes = allocate(incomeTax + gainTax);
      if (done) break;
    }
    const ltg = takes.reduce((t, x) => t + x.amount * gainFrac(x.a), 0);
    if (ltg > 0.5) {
      const final = evaluate(ctx, { pretax: draws.pretax + conversion, taxable: draws.taxable, roth: draws.roth }, true, ltg, conversion);
      gainTax = Math.max(0, final.tax.totalTax - convTaxResult.totalTax);
      taxResult = final.tax;
    }
    const byAccount: ConversionTaxPayment[] = takes.map((x) => ({
      id: x.a.id,
      label: x.a.label || x.a.kind,
      kind: x.a.kind === "cash" ? "cash" : "brokerage",
      amount: x.amount,
      gain: x.amount * gainFrac(x.a),
    }));
    const fromCash = byAccount.filter((x) => x.kind === "cash").reduce((t, x) => t + x.amount, 0);
    const brokerageSale = byAccount.filter((x) => x.kind === "brokerage").reduce((t, x) => t + x.amount, 0);
    // Whatever cash and the sale didn't cover is withheld from the conversion.
    const unpaid = Math.max(0, incomeTax + gainTax - fromCash - brokerageSale);
    // Withheld dollars are a distribution; under 59½ the 10% additional tax applies
    // to them, and it's withheld too (so the withholding grosses up: W = unpaid/0.9).
    // The penalty goes by the age of the person whose IRA is being converted.
    const convertedBy = { self: 0, spouse: 0 };
    {
      const after = household.accounts.map((a) => ({ ...a }));
      for (const { account, take } of pretaxTakes(household, after, draws.pretax, rmdDetails, year)) account.balance -= take;
      for (const { account, take } of pretaxTakes(household, after, conversion, [], year, true))
        convertedBy[account.owner === "spouse" && spouseReal ? "spouse" : "self"] += take;
    }
    const convertedAll = convertedBy.self + convertedBy.spouse;
    const under59Share =
      convertedAll > 0
        ? ((selfAge <= 59 ? convertedBy.self : 0) + (spouseReal && spouseAge <= 59 ? convertedBy.spouse : 0)) / convertedAll
        : 0;
    let withheld = unpaid;
    let penalty = 0;
    if (unpaid > 0.5 && under59Share > 0) {
      const rate = 0.1 * under59Share;
      withheld = unpaid / (1 - rate);
      penalty = withheld * rate;
      taxResult = { ...taxResult, federalTax: taxResult.federalTax + penalty, totalTax: taxResult.totalTax + penalty };
    }
    withheld = Math.min(conversion, withheld);
    conversionTax = incomeTax + gainTax + penalty;
    conversionFunding = {
      source,
      incomeTax,
      fromCash,
      brokerageSale,
      gainTax,
      withheld,
      penalty,
      byAccount,
      toRoth: Math.max(0, conversion - withheld),
    };
    notes.push(conversionFundingNote(conversion, conversionFunding));
  }

  const split = conversion > 0 ? ctx.moneyOut(draws.pretax, draws.roth, conversion).split : finalEval.split;

  // IRMAA fallback years must not price the conversion. When the caller has no
  // 2-year MAGI lookback yet (the first two projection years), the engine falls
  // back to same-year MAGI — but those years' real premiums were set by income
  // from BEFORE the projection window, which this year's conversion cannot have
  // raised. Left as-is, an early conversion was billed in the fallback years AND
  // again when the real lookback kicked in (double-billed), biasing the advisor
  // against early conversions. Price the fallback on pre-conversion MAGI instead.
  // The same goes for a one-time gain on selling the home.
  const irmaaIncome = params.irmaaMagi ?? finalEval.tax.magi - ctx.homeGain;
  if (params.irmaaMagi == null && (conversion > 0 || ctx.homeGain > 0)) {
    taxResult = { ...taxResult, irmaa: ctx.homeGain > 0 ? irmaaFor(irmaaIncome, inflF, FILING_CONSTANTS[filingStatus].irmaaTiers, ctx.num65Plus) : finalEval.tax.irmaa };
  }

  // IRMAA / NIIT awareness — reflect the conversion income too.
  if (taxResult.irmaa.perPerson > 0) {
    notes.push(
      `Heads up: this income lands in a Medicare IRMAA tier (${taxResult.irmaa.label}) — about ${money(
        taxResult.irmaa.householdAnnual,
      )}/yr in extra Part B & D premiums for the couple, two years out.`,
    );
  }
  if (taxResult.niit > 0) {
    notes.push(`The 3.8% Net Investment Income Tax applies (${money(taxResult.niit)}).`);
  }

  return {
    year,
    selfAge,
    spouseAge,
    strategy,
    rmd,
    rmdDetails,
    fixed: {
      socialSecurity: socialSecurityPayable,
      socialSecurityBy: { self: etSelf.payable, spouse: etSpouse.payable },
      spousalBy: spousal,
      pension: household.pensionAnnual,
      wages,
      wagesBy: { self: wagesSelf, spouse: wagesSpouse },
      otherIncome: streams.total,
      dividends: household.brokerageDividendsAnnual,
      ordinaryDividends: household.ordinaryDividendsAnnual ?? 0,
      taxableInterest: household.taxableInterestAnnual ?? 0,
      taxExemptInterest: household.taxExemptInterestAnnual ?? 0,
    },
    income: {
      wages,
      socialSecurity: socialSecurityPayable,
      pension: household.pensionAnnual,
      otherIncome: streams.total,
      qualifiedDividends: household.brokerageDividendsAnnual,
      ordinaryDividends: household.ordinaryDividendsAnnual ?? 0,
      capGainDistributions: (household.ltCapGainDistributionsAnnual ?? 0) + (household.stCapGainDistributionsAnnual ?? 0),
      taxableInterest: household.taxableInterestAnnual ?? 0,
      taxExemptInterest: household.taxExemptInterestAnnual ?? 0,
      homeGain: ctx.homeGain,
      afterTaxIra: split.afterTax.self + split.afterTax.spouse,
      saleGains:
        brokerageShareOfDraw(taxableOrder, draws.taxable, cashTaxable, brokerageBal) * brokerageGainFraction +
        (conversionFunding?.byAccount.reduce((t, x) => t + x.gain, 0) ?? 0),
      pretaxWithdrawals: draws.pretax,
      rothGrowth: finalEval.early?.rothTaxable ?? 0,
      conversion,
      seDeduction: payroll.seDeduction,
    },
    early,
    split,
    ssFactor: ssCut,
    health,
    homeShort: params.homeShort ?? 0,
    ficaTax,
    ssWithheld,
    earningsTest,
    withdrawals: draws,
    spendingTarget: target,
    grossInflow: finalEval.grossInflow,
    netCash: finalEval.netCash,
    shortfall,
    tax: taxResult,
    conversion,
    conversionTax,
    conversionFunding,
    inflationFactor: params.inflationFactor ?? 1,
    filingStatus,
    num65Plus,
    irmaaIncome,
    notes,
  };
}
