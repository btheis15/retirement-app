/**
 * The home you own: what it's worth, what's owed on it, and an optional sale.
 *
 * It isn't an account, so nothing is withdrawn from it. It counts in what's
 * left for family and toward estate tax. When a sale is planned, the money left
 * after costs, the loan and any next home goes into savings that year, and gain
 * above the federal exclusion is taxed as a long-term gain.
 *
 * Mortgage payments are part of everyday spending, so they aren't added here.
 */
export interface Home {
  /** Today's value. */
  value: number;
  /** Still owed on it today. */
  owed?: number;
  /** The year the loan is paid off. Unset with a loan → 15 years from now. */
  paidOffYear?: number;
  /** What was paid for it plus improvements. Unset → no taxable gain is assumed. */
  basis?: number;
  saleYear?: number;
  /** Cost of the next home in today's dollars (0 or unset = renting after). */
  nextHome?: number;
}

/** Agent fees, transfer taxes and closing, as a share of the price. */
export const SELLING_COST = 0.06;
/** Gain nobody pays federal tax on (fixed in the law since 1997). */
export const HOME_EXCLUSION = { single: 250_000, mfj: 500_000 } as const;
const LOAN_YEARS_UNSET = 15;

export const loanEndYear = (h: Home, startYear: number) => h.paidOffYear ?? startYear + LOAN_YEARS_UNSET;

/** Owed at the start of `year` (paid down evenly, a simplification). */
export function owedIn(h: Home, year: number, startYear: number): number {
  const owed = Math.max(0, h.owed ?? 0);
  const end = loanEndYear(h, startYear);
  if (owed <= 0 || year >= end) return 0;
  return year <= startYear ? owed : (owed * (end - year)) / (end - startYear);
}

export interface HomeSale {
  price: number;
  costs: number;
  owed: number;
  basis: number | null;
  exclusion: number;
  /** Gain after costs, and the part that's taxed. */
  gain: number;
  taxableGain: number;
  nextHome: number;
  /** What reaches savings (negative = the next home costs more). */
  toSavings: number;
}

export function saleOf(h: Home, price: number, owed: number, priceLevel: number, status: "single" | "mfj"): HomeSale {
  const costs = price * SELLING_COST;
  const exclusion = HOME_EXCLUSION[status];
  const gain = h.basis == null ? 0 : Math.max(0, price - costs - h.basis);
  const nextHome = Math.max(0, h.nextHome ?? 0) * priceLevel;
  return { price, costs, owed, basis: h.basis ?? null, exclusion, gain, taxableGain: Math.max(0, gain - exclusion), nextHome, toSavings: price - costs - owed - nextHome };
}
