/**
 * Two health costs that sit on top of everyday spending:
 *
 *  - Health insurance bought on the marketplace (HealthCare.gov or a state's
 *    own site) before Medicare starts at 65, and the federal tax credit that
 *    lowers it. The credit depends on the year's income, so withdrawals and
 *    Roth conversions change it, and above a cutoff it's gone completely.
 *  - Long-term care: a yearly cost for a chosen number of years, less anything
 *    care insurance pays.
 *
 * ⚠️ Educational estimates only — not tax advice.
 */
import type { Household, Person } from "./accounts";
import { spouseIsReal } from "./accounts";

// ─── Marketplace insurance ───────────────────────────────────────────────────

/** Federal poverty guideline used for 2026 coverage (48 states and DC). */
export const FPL_2026 = { first: 15_650, each: 5_500 };
/** The credit ends above this multiple of the poverty guideline. */
export const ACA_CUTOFF = 4;
/** 2026 share of income a household is expected to pay (Rev. Proc. 2025-25). */
const ACA_SHARE: [from: number, to: number, atStart: number, atEnd: number][] = [
  [0, 1.33, 0.021, 0.021],
  [1.33, 1.5, 0.0314, 0.0419],
  [1.5, 2, 0.0419, 0.066],
  [2, 2.5, 0.066, 0.0844],
  [2.5, 3, 0.0844, 0.0996],
  [3, 4, 0.0996, 0.0996],
];

export interface MarketplaceInput {
  /** The year's full price for everyone covered, before the credit. */
  price: number;
  /** People on the tax return. */
  size: number;
}
export interface AcaCredit {
  /** Income the credit goes by: AGI plus untaxed Social Security and muni interest. */
  income: number;
  poverty: number;
  /** Income above this ends the credit. */
  cutoff: number;
  /** Share of income the household pays itself. */
  share: number;
  credit: number;
}

export const povertyLine = (size: number, f = 1) => (FPL_2026.first + FPL_2026.each * Math.max(0, size - 1)) * f;

export function acaCredit(m: MarketplaceInput, income: number, f = 1): AcaCredit {
  const poverty = povertyLine(m.size, f);
  const cutoff = poverty * ACA_CUTOFF;
  const x = Math.max(0, income) / poverty;
  if (m.price <= 0 || income > cutoff) return { income, poverty, cutoff, share: 0, credit: 0 };
  const row = ACA_SHARE.find((r) => x < r[1]) ?? ACA_SHARE[ACA_SHARE.length - 1];
  const share = row[2] + (row[3] - row[2]) * Math.min(1, Math.max(0, (x - row[0]) / (row[1] - row[0])));
  return { income, poverty, cutoff, share, credit: Math.max(0, m.price - share * Math.max(0, income)) };
}

/** Months this person is on the marketplace in `year`: until the month they turn 65. */
export function marketplaceMonths(p: Person, year: number): number {
  if (!p.marketplaceMonthly) return 0;
  const bm = Math.min(12, Math.max(1, p.birthMonth ?? 6));
  return Math.min(12, Math.max(0, 12 * (p.birthYear + 65 - year) + bm - 1));
}

/** One person's full price for the year (`f` = the price level). */
export const marketplacePrice = (p: Person, year: number, f = 1) => ((p.marketplaceMonthly ?? 0) * marketplaceMonths(p, year)) * f;

// ─── Long-term care ──────────────────────────────────────────────────────────

/** National median yearly costs (CareScout Cost of Care Survey, 2025). */
export const CARE_COSTS = [
  { id: "home", label: "Care at home", annual: 80_080 },
  { id: "assisted", label: "Assisted living", annual: 74_400 },
  { id: "nursing", label: "Nursing home, private room", annual: 129_575 },
] as const;

export interface CarePlan {
  /** Yearly cost, today's dollars. */
  annual: number;
  startAge: number;
  years: number;
  /** What care insurance pays a year, today's dollars. */
  insuranceAnnual?: number;
}

/** One person's care in `year`: the bill, and what insurance pays of it. */
export function careInYear(p: Person, year: number, f = 1): { cost: number; insurance: number } {
  const c = p.care;
  const age = year - p.birthYear;
  if (!c || !(c.annual > 0) || age < c.startAge || age >= c.startAge + c.years) return { cost: 0, insurance: 0 };
  const cost = c.annual * f;
  return { cost, insurance: Math.min(cost, Math.max(0, c.insuranceAnnual ?? 0) * f) };
}

// ─── Both, for a year ────────────────────────────────────────────────────────

export type By = { self: number; spouse: number };
export interface HealthYear {
  /** Marketplace insurance at full price, by person. */
  marketplaceBy: By;
  careBy: By;
  careInsuranceBy: By;
  /** What gets added to the year's spending. */
  total: number;
  /** Costs that count toward the medical deduction. */
  medical: number;
}

/** `alone` = the one person living (a survivor, or a single household). */
export function healthInYear(h: Household, year: number, f = 1, alone?: "self" | "spouse"): HealthYear {
  const out: HealthYear = { marketplaceBy: { self: 0, spouse: 0 }, careBy: { self: 0, spouse: 0 }, careInsuranceBy: { self: 0, spouse: 0 }, total: 0, medical: 0 };
  for (const w of ["self", "spouse"] as const) {
    if (alone ? w !== alone : w === "spouse" && !spouseIsReal(h)) continue;
    const c = careInYear(h[w], year, f);
    out.marketplaceBy[w] = marketplacePrice(h[w], year, f);
    out.careBy[w] = c.cost;
    out.careInsuranceBy[w] = c.insurance;
    out.medical += c.cost - c.insurance;
    out.total += out.marketplaceBy[w] + c.cost - c.insurance;
  }
  return out;
}

/** The first and last year anyone has care or marketplace costs (null = never). */
export function healthYears(h: Household): { care: boolean; marketplace: boolean } {
  const people = spouseIsReal(h) ? [h.self, h.spouse] : [h.self];
  const now = new Date().getFullYear();
  return { care: people.some((p) => (p.care?.annual ?? 0) > 0), marketplace: people.some((p) => marketplaceMonths(p, now) > 0) };
}
