/**
 * Social Security claiming math (per person).
 *
 * The benefit you enter is treated as your Primary Insurance Amount (PIA) — the
 * benefit at your Full Retirement Age (FRA). Claiming earlier permanently
 * REDUCES it; delaying past FRA (up to age 70) permanently INCREASES it via
 * delayed-retirement credits. These factors are set by SSA statute.
 *
 *  - Reduction: 5/9 of 1% per month for the first 36 months early, then
 *    5/12 of 1% per month beyond that (→ 70% of PIA at 62 when FRA is 67).
 *  - Credits: 2/3 of 1% per month after FRA, i.e. +8%/year (→ 124% at 70).
 *
 * The RETIREMENT EARNINGS TEST is modeled here too (earningsTestWithholding /
 * arfAdjustedClaimAge): claim before FRA while still earning wages and SSA
 * withholds $1 of benefits per $2 earned over an annual exempt amount ($1 per
 * $3 in the calendar year you reach FRA, counting only pre-FRA months) — and
 * then, at FRA, permanently RAISES the check as if you'd claimed later by the
 * number of withheld months (the "adjustment of the reduction factor", ARF).
 * Withheld ≠ lost; it's deferred.
 *
 * Modeling conventions (each errs in a stated direction):
 *  - No birth months exist in the model (ages are year − birthYear), so the
 *    FRA-year regime is placed in the calendar year containing the fractional
 *    FRA point. For the 1960+ cohort (integer FRA 67) that collapses to "the
 *    year you turn 67 is already test-free" — understates FRA-year withholding
 *    slightly; ARF pays withheld months back, so the lifetime bias is ≈ 0.
 *  - The FRA-year test assumes earnings arrive evenly through the year.
 *  - Withholding is dollar-exact rather than whole-check (SSA withholds whole
 *    checks then settles up — same annual total, smoother here).
 *  - Exempt amounts are indexed by the plan's price level (statutorily they
 *    follow the national Average Wage Index, which usually outpaces CPI — so
 *    future-year withholding is slightly OVERstated).
 *  - A person's wages hold back their own check, then the spousal benefit paid
 *    on their record too, in proportion.
 *
 * SPOUSAL BENEFIT (spousalTopUp): once both have claimed, the lower earner is
 * topped up to half of the other's full-retirement amount.
 *
 * ⚠️ Educational estimates only. Cost-of-living raises are layered on by the
 * projection.
 */

export const CLAIM_MIN = 62;
export const CLAIM_MAX = 70;

/** Full Retirement Age in years (can be fractional, e.g. 66.5) by birth year. */
export function fullRetirementAge(birthYear: number): number {
  if (birthYear <= 1954) return 66;
  if (birthYear >= 1960) return 67;
  return 66 + ((birthYear - 1954) * 2) / 12; // +2 months per year for 1955–1959
}

/** Benefit as a fraction of PIA for a claim age (≈0.70 at 62 up to ≈1.24 at 70). */
export function ssBenefitFactor(birthYear: number, claimAge: number): number {
  const fra = fullRetirementAge(birthYear);
  const a = Math.min(CLAIM_MAX, Math.max(CLAIM_MIN, claimAge));
  if (a < fra) {
    const monthsEarly = Math.round((fra - a) * 12);
    const first = Math.min(36, monthsEarly);
    const beyond = Math.max(0, monthsEarly - 36);
    const reduction = first * (5 / 9 / 100) + beyond * (5 / 12 / 100);
    return 1 - reduction;
  }
  if (a > fra) {
    const monthsLate = Math.round((a - fra) * 12);
    return 1 + monthsLate * (2 / 3 / 100); // +8%/yr
  }
  return 1;
}

/** Survivor benefits can start at 60. Started before full retirement age they are
 *  reduced: 71.5% of the deceased's check at 60, rising evenly to 100% at the
 *  survivor's full retirement age. */
export const SURVIVOR_MIN_AGE = 60;
export function survivorBenefitFactor(birthYear: number, startAge: number): number {
  const fra = fullRetirementAge(birthYear);
  if (startAge >= fra) return 1;
  if (startAge <= SURVIVOR_MIN_AGE) return 0.715;
  return 0.715 + (0.285 * (startAge - SURVIVOR_MIN_AGE)) / (fra - SURVIVOR_MIN_AGE);
}

/** What a survivor's check is based on, given the person who died:
 *  - `amount`: their check; or, if they had claimed early, their full-retirement
 *    amount, limited by `cap` (the larger of their own check and 82.5% of the
 *    full amount);
 *  - if they hadn't claimed yet: the full amount, with any credits earned by
 *    waiting past full retirement age. */
export function survivorBase(
  d: { socialSecurityAnnual: number; birthYear: number; ssClaimAge: number },
  ageAtDeath: number,
): { amount: number; cap: number } {
  const pia = Math.max(0, d.socialSecurityAnnual);
  const fra = fullRetirementAge(d.birthYear);
  if (ageAtDeath < d.ssClaimAge) return { amount: pia * ssBenefitFactor(d.birthYear, Math.max(fra, Math.min(CLAIM_MAX, ageAtDeath))), cap: Infinity };
  const check = pia * ssBenefitFactor(d.birthYear, d.ssClaimAge);
  return d.ssClaimAge < fra ? { amount: pia, cap: Math.max(check, 0.825 * pia) } : { amount: check, cap: Infinity };
}

/** The spousal part of a benefit, as a share of its full amount, by the age it
 *  starts: 25/36 of 1% less for each of the first 36 months before full
 *  retirement age, 5/12 of 1% for each month before that. Waiting past full
 *  retirement age never raises it. */
export function spousalFactor(birthYear: number, startAge: number): number {
  const early = Math.max(0, Math.round((fullRetirementAge(birthYear) - Math.max(CLAIM_MIN, startAge)) * 12));
  return 1 - (Math.min(36, early) * 25) / 3600 - (Math.max(0, early - 36) * 5) / 1200;
}

type SsPerson = { birthYear: number; ssClaimAge: number; ssFiledAge?: number; socialSecurityAnnual: number; birthMonth?: number; ssFirstCheck?: { year: number; month: number }; former?: FormerSpouse };
export interface SpousalTopUp {
  /** Who gets it, and whose record it's paid on. */
  who: "self" | "spouse";
  worker: "self" | "spouse";
  /** Half the worker's full-retirement amount. */
  half: number;
  /** The recipient's own amount it's topping up (full amount, or their check if larger). */
  own: number;
  /** half − own, before any reduction for starting early. */
  full: number;
  factor: number;
  /** A full year of it. */
  annual: number;
  startAge: number;
  startYear: number;
}

/**
 * The spousal benefit in a couple: the lower earner is paid the difference
 * between half of the other's full-retirement amount and their own. It starts
 * once BOTH have claimed (filing for one is filing for both), so it can begin
 * later than the person's own check. At most one spouse can have one.
 */
export function spousalTopUp(h: { self: SsPerson; spouse: SsPerson }): SpousalTopUp | null {
  if (!(h.spouse.birthYear > 1900)) return null;
  for (const [who, worker] of [["self", "spouse"], ["spouse", "self"]] as const) {
    const p = h[who];
    const w = h[worker];
    const half = Math.max(0, w.socialSecurityAnnual) / 2;
    const own = Math.max(p.socialSecurityAnnual, adjustedAnnualBenefit(p.socialSecurityAnnual, p.birthYear, p.ssClaimAge), 0);
    if (half - own <= 0.5) continue;
    const workerYear = w.birthYear + (w.ssFiledAge ?? w.ssClaimAge);
    const startAge = Math.max(p.ssClaimAge, workerYear - p.birthYear);
    const factor = spousalFactor(p.birthYear, startAge);
    return { who, worker, half, own, full: half - own, factor, annual: (half - own) * factor, startAge, startYear: Math.ceil(p.birthYear + startAge) };
  }
  return null;
}

/** Spousal checks that arrive in `year` (0–12): from when both have started. */
export function spousalChecksInYear(h: { self: SsPerson; spouse: SsPerson }, t: SpousalTopUp, year: number): number {
  const w = h[t.worker];
  return Math.min(ssChecksInYear(h[t.who], year), ssChecksInYear({ ...w, ssClaimAge: w.ssFiledAge ?? w.ssClaimAge }, year));
}

export interface FormerBenefit {
  kind: "divorced" | "died";
  startAge: number;
  startYear: number;
  /** divorced: half of theirs, your own full amount it tops up, and the cut for
   *  starting early. died: all of theirs, and the cut for starting before full
   *  retirement age. */
  base: number;
  own: number;
  factor: number;
  /** A full year once it and your own check have both started: the part above your own check. */
  annual: number;
  /** died: a full year of the survivor benefit itself. */
  whole: number;
}

/** What someone filing alone gets on a former or late spouse's record.
 *  Divorced after 10+ years: topped up to half of theirs, once the ex is 62 and
 *  this person has claimed. Widowed: the larger of the two checks; the survivor
 *  one can start at 60, on its own schedule. */
export function formerBenefit(h: { self: SsPerson; spouse: SsPerson }): FormerBenefit | null {
  const p = h.self;
  const x = p.former;
  if (h.spouse.birthYear > 1900 || !x || !(x.annual > 0)) return null;
  if (x.kind === "divorced") {
    const own = Math.max(p.socialSecurityAnnual, adjustedAnnualBenefit(p.socialSecurityAnnual, p.birthYear, p.ssClaimAge), 0);
    const base = x.annual / 2;
    if (base - own <= 0.5) return null;
    const startAge = Math.max(p.ssClaimAge, x.birthYear + CLAIM_MIN - p.birthYear);
    const factor = spousalFactor(p.birthYear, startAge);
    return { kind: x.kind, startAge, startYear: Math.ceil(p.birthYear + startAge), base, own, factor, annual: (base - own) * factor, whole: 0 };
  }
  const startAge = Math.max(SURVIVOR_MIN_AGE, x.startAge ?? p.ssClaimAge);
  const factor = survivorBenefitFactor(p.birthYear, startAge);
  const whole = x.annual * factor;
  const own = adjustedAnnualBenefit(p.socialSecurityAnnual, p.birthYear, p.ssClaimAge);
  // Never above their own check, and never before it: nothing to add.
  if (whole <= own && startAge >= p.ssClaimAge) return null;
  return { kind: x.kind, startAge, startYear: p.birthYear + startAge, base: x.annual, own, factor, annual: Math.max(0, whole - own), whole };
}

/** The part of `year`'s Social Security that comes from a former spouse's record. */
export function formerInYear(h: { self: SsPerson; spouse: SsPerson }, year: number): number {
  const b = formerBenefit(h);
  if (!b || year < b.startYear) return 0;
  const p = h.self;
  const ownChecks = p.socialSecurityAnnual > 0 ? ssChecksInYear(p, year) : 0;
  const checks = ssChecksInYear({ ...p, ssClaimAge: b.startAge, ssFirstCheck: p.ssFirstCheck }, year);
  if (b.kind === "divorced") return (b.annual * Math.min(checks, ownChecks || checks)) / 12;
  // Months with the survivor check only pay all of it; once both could, the larger one.
  const onlyMonths = Math.max(0, checks - ownChecks);
  return (b.whole * onlyMonths + b.annual * Math.min(checks, ownChecks)) / 12;
}

/** One person's yearly check once everything has started: their own plus any
 *  spousal top-up (this year's dollars, before any earnings test). */
export function fullBenefit(h: { self: SsPerson; spouse: SsPerson }, who: "self" | "spouse"): { own: number; spousal: number; total: number; topUp: SpousalTopUp | null; former: FormerBenefit | null } {
  const p = h[who];
  const own = adjustedAnnualBenefit(p.socialSecurityAnnual, p.birthYear, p.ssClaimAge);
  const t = spousalTopUp(h);
  const topUp = t?.who === who ? t : null;
  const former = who === "self" ? formerBenefit(h) : null;
  const spousal = (topUp?.annual ?? 0) + (former?.annual ?? 0);
  return { own, spousal, total: own + spousal, topUp, former };
}

/** What one person will collect and from when, for the read-outs around the app.
 *  Someone with no record of their own can still get a spousal benefit. */
export function ssPlanFor(h: { self: SsPerson; spouse: SsPerson }, who: "self" | "spouse") {
  const p = h[who];
  const b = fullBenefit(h, who);
  const other = b.topUp ?? b.former;
  const claimYear = p.birthYear + p.ssClaimAge;
  const startYear = b.former?.kind === "died" ? Math.min(b.former.startYear, b.own > 0.5 ? claimYear : Infinity) : b.own > 0.5 || !other ? claimYear : other.startYear;
  return { ...b, any: b.total > 0.5, startYear, startAge: startYear - p.birthYear, spousalLater: other && other.startYear > startYear ? other.startYear : null };
}

/** Social Security actually arriving in `year` for one person, before any
 *  earnings-test holdback, and how many monthly checks that is. */
export function ssInYear(h: { self: SsPerson; spouse: SsPerson }, who: "self" | "spouse", year: number): { amount: number; checks: number } {
  const b = fullBenefit(h, who);
  const ownChecks = b.own > 0.5 ? ssChecksInYear(h[who], year) : 0;
  const spChecks = b.topUp ? spousalChecksInYear(h, b.topUp, year) : 0;
  const former = who === "self" ? formerInYear(h, year) : 0;
  const formerChecks = former > 0 && b.former ? ssChecksInYear({ ...h[who], ssClaimAge: b.former.startAge }, year) : 0;
  return { amount: (b.own * ownChecks + (b.topUp?.annual ?? 0) * spChecks) / 12 + former, checks: Math.max(ownChecks, spChecks, formerChecks) };
}

/** Annual benefit at a claim age, given the PIA (full-retirement-age) benefit. */
export function adjustedAnnualBenefit(piaAnnual: number, birthYear: number, claimAge: number): number {
  return Math.max(0, piaAnnual) * ssBenefitFactor(birthYear, claimAge);
}

/** The month (1–12, or 13+ = next January on) the first Social Security check
 *  arrives in the claim year. Benefits are paid the month AFTER the month they
 *  are for. At 62 the first month you can be paid for is the month after your
 *  birthday month (you must be 62 all month); at 63+ claiming at your birthday,
 *  it's the birthday month itself. A known first-check month overrides this. */
export function ssFirstCheckMonth(p: {
  birthYear: number;
  ssClaimAge: number;
  birthMonth?: number;
  ssFirstCheck?: { year: number; month: number };
}): number {
  const claimYear = p.birthYear + p.ssClaimAge;
  if (p.ssFirstCheck && p.ssFirstCheck.year === claimYear) return Math.min(12, Math.max(1, p.ssFirstCheck.month));
  const bm = Math.min(12, Math.max(1, p.birthMonth ?? 6));
  return bm + (p.ssClaimAge <= 62 ? 2 : 1);
}

/** How many monthly Social Security checks arrive in `year` (0–12): none before
 *  the claim year, only the months from the first check on in the claim year,
 *  and all 12 after. */
export function ssChecksInYear(
  p: { birthYear: number; ssClaimAge: number; birthMonth?: number; ssFirstCheck?: { year: number; month: number } },
  year: number,
): number {
  const age = year - p.birthYear;
  if (age < p.ssClaimAge) return 0;
  // Fractional claim ages (an earnings-test recalculation) are already past
  // the start; count the year in full.
  if (age > p.ssClaimAge || !Number.isInteger(p.ssClaimAge)) return 12;
  return Math.max(0, Math.min(12, 13 - ssFirstCheckMonth(p)));
}

// ─── The retirement earnings test ────────────────────────────────────────────

import { SS_EARNINGS_TEST_2026 } from "./tax/constants";
import type { FormerSpouse } from "./accounts";

export interface EarningsTestParams {
  /** This year's claim-adjusted, COLA'd annual benefit (what would arrive with
   *  no test). 0 → nothing to withhold. */
  grossBenefit: number;
  /** This person's OWN earned income this year, nominal (already prorated for a
   *  stop year). Unearned income never counts. */
  earnings: number;
  birthYear: number;
  /** Calendar year being tested. */
  year: number;
  /** Price level for the year (indexes the exempt amounts; default 1). */
  inflationFactor?: number;
  /** Months actually worked this year, 1–12 (12 unless it's the stop year).
   *  Triggers the GRACE-YEAR monthly rule: in the year you retire mid-year,
   *  benefits for the non-working months are payable in full no matter how
   *  much the working months earned — so withholding is capped at the working
   *  months' share of the benefit. */
  monthsWorked?: number;
}

export interface EarningsTestResult {
  withheld: number;
  /** grossBenefit − withheld — the checks that actually arrive (and the only
   *  part that's taxable). */
  payable: number;
  /** Withheld dollars expressed in months of benefit — what ARF credits back
   *  at FRA. */
  monthsWithheldEquivalent: number;
  regime: "none" | "underFra" | "fraYear";
}

/** The calendar year the earnings test stops applying to this person (they are
 *  at/after FRA for the whole modeled year from here on). */
export function earningsTestEndYear(birthYear: number): number {
  return Math.ceil(birthYear + fullRetirementAge(birthYear));
}

/**
 * SSA's retirement earnings test for one person-year. Under FRA all year:
 * $1 withheld per $2 earned over the annual exempt amount. In the calendar
 * year FRA is reached: $1 per $3 over the (much higher) FRA-year exempt
 * amount, counting only the months before FRA. From FRA on: no test.
 * 2026 exempt amounts per the SSA COLA fact sheet; indexed by inflationFactor.
 */
export function earningsTestWithholding(p: EarningsTestParams): EarningsTestResult {
  const f = p.inflationFactor ?? 1;
  const none: EarningsTestResult = { withheld: 0, payable: Math.max(0, p.grossBenefit), monthsWithheldEquivalent: 0, regime: "none" };
  if (p.grossBenefit <= 0 || p.earnings <= 0) return { ...none, regime: p.year >= earningsTestEndYear(p.birthYear) ? "none" : none.regime };

  const fraPoint = p.birthYear + fullRetirementAge(p.birthYear);
  const fraCalendarYear = Math.floor(fraPoint);
  let regime: EarningsTestResult["regime"];
  if (p.year >= earningsTestEndYear(p.birthYear)) regime = "none";
  else if (p.year === fraCalendarYear) regime = "fraYear";
  else regime = "underFra";
  if (regime === "none") return none;

  let withheld: number;
  let cap = p.grossBenefit;
  if (regime === "underFra") {
    const exempt = SS_EARNINGS_TEST_2026.annualExemptUnderFra * f;
    withheld = Math.max(0, p.earnings - exempt) * SS_EARNINGS_TEST_2026.withholdRatioUnderFra;
  } else {
    // Months before the FRA point in its calendar year (e.g. FRA 66y8mo → 8).
    const monthsBeforeFra = Math.round((fraPoint - fraCalendarYear) * 12);
    if (monthsBeforeFra <= 0) return none;
    const testedEarnings = p.earnings * (monthsBeforeFra / 12); // even-earning assumption
    const exempt = SS_EARNINGS_TEST_2026.annualExemptFraYear * f;
    withheld = Math.max(0, testedEarnings - exempt) * SS_EARNINGS_TEST_2026.withholdRatioFraYear;
    cap = p.grossBenefit * (monthsBeforeFra / 12); // only pre-FRA checks can be held
  }
  // Grace year: a mid-year retiree keeps every non-working month's check.
  const monthsWorked = Math.min(12, Math.max(0, p.monthsWorked ?? 12));
  if (monthsWorked < 12) cap = Math.min(cap, p.grossBenefit * (monthsWorked / 12));

  withheld = Math.min(withheld, cap);
  const monthly = p.grossBenefit / 12;
  return {
    withheld,
    payable: p.grossBenefit - withheld,
    monthsWithheldEquivalent: monthly > 0 ? withheld / monthly : 0,
    regime,
  };
}

/**
 * ARF — at FRA, SSA recomputes the early-claim reduction as if you'd claimed
 * later by the number of months your benefits were withheld: the permanent
 * "you get it back" half of the earnings test. Never adjusts past FRA.
 */
export function arfAdjustedClaimAge(claimAge: number, monthsWithheld: number, birthYear: number): number {
  const fra = fullRetirementAge(birthYear);
  if (claimAge >= fra || monthsWithheld <= 0) return claimAge;
  return Math.min(fra, claimAge + monthsWithheld / 12);
}

/**
 * Nominal cumulative-dollars breakeven age between an earlier claim (ageA) and a
 * later claim (ageB > ageA): the age at which the bigger-but-later checks have
 * paid out more in total than the smaller-but-earlier ones. No COLA/discounting,
 * so it's a rule-of-thumb, not a guarantee.
 */
export function breakevenAge(piaAnnual: number, birthYear: number, ageA: number, ageB: number): number | null {
  const bA = adjustedAnnualBenefit(piaAnnual, birthYear, ageA);
  const bB = adjustedAnnualBenefit(piaAnnual, birthYear, ageB);
  if (bB <= bA) return null;
  // bA*(t-ageA) = bB*(t-ageB)  →  t = (bB*ageB - bA*ageA) / (bB - bA)
  return (bB * ageB - bA * ageA) / (bB - bA);
}
