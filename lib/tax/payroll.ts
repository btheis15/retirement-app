/**
 * Payroll tax on earned income (kept out of income tax; see YearPlan.ficaTax).
 *  - A paycheck: 6.2% Social Security up to the yearly wage base, plus 1.45%
 *    Medicare on all of it (the employer pays the other half).
 *  - Self-employment: both halves, on 92.35% of net earnings. Half of it is
 *    deducted before income tax.
 *  - 0.9% more on a household's earnings over $200,000 (single) or $250,000
 *    (joint). Those two amounts aren't raised for inflation; the wage base is.
 */
import type { FilingStatus } from "./constants";

export const SS_WAGE_BASE_2026 = 184_500;
const SE_SHARE = 0.9235;
const EXTRA_MEDICARE_OVER: Record<FilingStatus, number> = { mfj: 250_000, single: 200_000 };

export function payrollTax(
  people: { wages: number; selfEmployed?: boolean }[],
  status: FilingStatus,
  inflationFactor = 1,
): { total: number; by: number[]; extraMedicare: number; seDeduction: number } {
  const base = SS_WAGE_BASE_2026 * inflationFactor;
  let earned = 0;
  let seDeduction = 0;
  const by = people.map((p) => {
    const w = Math.max(0, p.wages);
    const taxed = p.selfEmployed ? w * SE_SHARE : w;
    earned += taxed;
    const tax = (Math.min(taxed, base) * 0.062 + taxed * 0.0145) * (p.selfEmployed ? 2 : 1);
    if (p.selfEmployed) seDeduction += tax / 2;
    return tax;
  });
  const extraMedicare = 0.009 * Math.max(0, earned - EXTRA_MEDICARE_OVER[status]);
  return { total: by.reduce((t, x) => t + x, 0) + extraMedicare, by, extraMedicare, seDeduction };
}
