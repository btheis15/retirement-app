/**
 * State income tax for all 50 states and DC, 2026 rules.
 *
 * Each state is one short function that starts from federal income and applies
 * that state's own subtractions, deductions, brackets and credits, for a
 * household of one or two people with no dependents taking the standard
 * deduction. `scripts/_audit_states.mts` checks every state against the figures
 * of an independent open tax model for a set of households.
 *
 * Kept simple on purpose, and said on the Learn page:
 *  - Itemizing, property-tax and renters' credits, and one-off rebates are left out.
 *  - Amounts a state adjusts for inflation grow with the plan's inflation;
 *    amounts its law fixes in dollars stay put (`f` is applied only to the former).
 *  - City and county income tax is a rate the user enters (LOCAL_TAX).
 *
 * ⚠️ Educational estimates only — not tax advice.
 */

import type { FilingStatus } from "./constants";

export type StateCode =
  | "AL" | "AK" | "AZ" | "AR" | "CA" | "CO" | "CT" | "DE" | "DC" | "FL" | "GA" | "HI" | "ID" | "IL" | "IN" | "IA" | "KS"
  | "KY" | "LA" | "ME" | "MD" | "MA" | "MI" | "MN" | "MS" | "MO" | "MT" | "NE" | "NV" | "NH" | "NJ" | "NM" | "NY" | "NC"
  | "ND" | "OH" | "OK" | "OR" | "PA" | "RI" | "SC" | "SD" | "TN" | "TX" | "UT" | "VT" | "VA" | "WA" | "WV" | "WI" | "WY"
  | "none";

/** One living person's own income, which is how most states limit their breaks. */
export interface StatePerson {
  age: number;
  /** IRA withdrawals and Roth conversions (the taxable part). */
  ira: number;
  /** 401(k), 403(b), 457(b) and TSP withdrawals and conversions. */
  plan: number;
  pension: number;
  /** Social Security received. */
  ss: number;
  wages: number;
  /** This person's share of interest, dividends, gains and rent. */
  investShare: number;
}

export interface StateTaxInput {
  /** Federal adjusted gross income, and the Social Security inside it. */
  agi: number;
  taxableSS: number;
  taxableInterest: number;
  ordinaryDividends: number;
  qualifiedDividends: number;
  longTermGains: number;
  wages?: number;
  rentalIncome?: number;
  otherTaxableIncome?: number;
  people: StatePerson[];
  /** The federal standard deduction with the 65+ amounts (no 2025–2028 extra). */
  federalStandard: number;
  /** Everything deducted on the federal return, and what that left. */
  federalDeductions: number;
  /** Federal income tax (a few states let you deduct it). */
  federalTax: number;
  /** The pension is from a government employer. */
  governmentPension?: boolean;
  /** City or county income tax rate (0–1). Unset → the state's assumed rate. */
  localRate?: number;
  inflationFactor?: number;
  filingStatus?: FilingStatus;
}

export interface StateLine {
  label: string;
  /** Signed: subtractions and credits are negative. */
  value: number;
}
export interface StateMath {
  start: StateLine;
  /** From the starting income to the state's taxable income. */
  subtractions: StateLine[];
  /** Tax by bracket (one entry for a flat tax). */
  brackets: { rate: number; amount: number; tax: number }[];
  /** Credits (negative) and extra taxes after the brackets. */
  after: StateLine[];
}

export interface StateTaxResult {
  state: StateCode;
  stateName: string;
  /** Total state (and any local) income tax. */
  tax: number;
  /** City or county income tax inside `tax`. */
  localTax: number;
  taxableIncome: number;
  /** Top state rate reached (0 when no tax). */
  rate: number;
  /** What the state does with retirement income, in one or two sentences. */
  note: string;
  /** The full line-by-line math, worked out only when asked for. */
  explain: () => StateMath;
}

// ─── The worksheet every state fills in ──────────────────────────────────────

type Table = [from: number, rate: number][];

class Sheet {
  x: number;
  tax = 0;
  taxable = 0;
  topRate = 0;
  math: StateMath | null;
  constructor(label: string, value: number, explain: boolean) {
    this.x = value;
    this.math = explain ? { start: { label, value }, subtractions: [], brackets: [], after: [] } : null;
  }
  /** Subtract from income. */
  less(label: string, v: number) {
    if (!(v > 0)) return;
    this.x -= v;
    if (v > 0.005) this.math?.subtractions.push({ label, value: -v });
  }
  /** Add to income. */
  plus(label: string, v: number) {
    if (!(v > 0)) return;
    this.x += v;
    this.math?.subtractions.push({ label, value: v });
  }
  /** Run what's left through a bracket table (thresholds times `f`). */
  brackets(table: Table, f = 1) {
    this.taxable = Math.max(0, this.x);
    this.tax += this.run(this.taxable, table, f);
  }
  flat(rate: number) {
    this.brackets([[0, rate]]);
  }
  run(amount: number, table: Table, f = 1, base = 0): number {
    let t = 0;
    for (let k = 0; k < table.length; k++) {
      const from = table[k][0] * f;
      const to = k + 1 < table.length ? table[k + 1][0] * f : Infinity;
      const slice = Math.min(base + amount, to) - Math.max(base, from);
      if (slice <= 0) continue;
      const rate = table[k][1];
      t += slice * rate;
      this.topRate = Math.max(this.topRate, rate);
      if (slice > 0.005) this.math?.brackets.push({ rate, amount: slice, tax: slice * rate });
    }
    return t;
  }
  extra(label: string, v: number) {
    if (!(v > 0.005)) return;
    this.tax += v;
    this.math?.after.push({ label, value: v });
  }
  /** A credit paid even when no tax is due. */
  refund(label: string, v: number) {
    if (!(v > 0)) return;
    this.tax -= v;
    this.math?.after.push({ label, value: -v });
  }
  /** A credit that can't take the tax below zero. */
  credit(label: string, v: number) {
    const c = Math.min(Math.max(0, v), Math.max(0, this.tax));
    if (!(c > 0.005)) return;
    this.tax -= c;
    this.math?.after.push({ label, value: -c });
  }
}

interface Ctx extends StateTaxInput {
  /** Filing jointly, people on the return, people 65+. */
  joint: boolean;
  n: number;
  n65: number;
  f: number;
  /** Interest, dividends and gains; and the same with rent and other income. */
  invest: number;
  other: number;
  w: number;
  explain: boolean;
}
const pick = (c: Ctx, single: number, joint: number) => (c.joint ? joint : single);
const retirement = (p: StatePerson) => p.ira + p.plan + p.pension;
const sum = (c: Ctx, g: (p: StatePerson) => number) => {
  let t = 0;
  for (const p of c.people) t += g(p);
  return t;
};
/** One person's part of the Social Security in federal income. */
const ssTaxed = (c: Ctx, p: StatePerson) => {
  const all = sum(c, (q) => q.ss);
  return all > 0 ? (c.taxableSS * p.ss) / all : 0;
};
const stepUp = (over: number, step: number) => (over > 0 ? Math.ceil(over / step - 1e-9) : 0);

const AGI = "Income on your federal return (AGI)";
const TI = "Taxable income on your federal return";
const SS = "Social Security (not taxed)";
const STD = "State standard deduction";
const FSTD = "Federal standard deduction (the state uses the same)";
const EX = "Personal exemptions";
const AGE = "Extra for being 65 or older";
const RET = "Retirement income the state doesn't tax";
const GOV = "Government pension (not taxed)";
const PEN = "Pension (not taxed)";
const EXTRA = "Federal extra for 65 or older (2025–2028)";
const PREMIUMS = "Medicare Part B premiums";
const GAINS = "Part of long-term gains (not taxed)";

/** Everything of a person's own that states tax (not Social Security). */
const own = (c: Ctx, p: StatePerson) => retirement(p) + p.wages + c.other * p.investShare;
/** The standard Medicare Part B premium, which a few states let you deduct. */
const partB = (c: Ctx) => 2434.8 * c.f * c.n65;
/** The federal deduction for 2025–2028 that some states follow. */
const federalExtra65 = (c: Ctx) => Math.max(0, c.federalDeductions - c.federalStandard);
/** Tax two people separately on one return: take the deduction from whoever has
 *  more income first, which is the split that costs least. */
const splitPair = (c: Ctx, taxable: number): number[] => {
  if (c.n < 2) return [taxable];
  const [a, b] = c.people.map((p) => own(c, p));
  const all = a + b;
  if (!(all > 0)) return [taxable / 2, taxable / 2];
  const low = Math.min(a, b, taxable / 2);
  return [taxable - low, low];
};

/** Start from AGI and take Social Security out, as most states do. */
const fromAgi = (c: Ctx) => {
  const s = new Sheet(AGI, c.agi, c.explain);
  s.less(SS, c.taxableSS);
  return s;
};
const federalTaxable = (c: Ctx) => Math.max(0, c.agi - c.federalDeductions);

interface StateConfig {
  name: string;
  /** What the state does with retirement income (shown to the user). */
  note: string;
  /** Unset: no income tax. */
  calc?: (c: Ctx) => Sheet;
}

const NO_TAX = "has no income tax, so withdrawals, conversions, pensions, Social Security and investment income are all free of state tax.";

export const STATE_TAX: Record<StateCode, StateConfig> = {
  AL: {
    name: "Alabama",
    note: "Alabama doesn't tax Social Security or most employer pensions. At 65, the first $6,000 a year of IRA and 401(k) money is exempt too; the rest is taxed at up to 5%. You can deduct your federal income tax.",
    calc: (c) => {
      const s = fromAgi(c);
      s.less(PEN, sum(c, (p) => p.pension));
      s.less("First $6,000 of IRA/401(k) money, each person 65+", sum(c, (p) => (p.age >= 65 ? Math.min(6000, p.ira + p.plan) : 0)));
      const steps = Math.floor(Math.max(0, s.x - 25_500) / 500);
      const std = Math.max(pick(c, 2500, 5000), pick(c, 3000, 8500) - steps * pick(c, 25, 175));
      s.less(STD, std);
      s.less(EX, pick(c, 1500, 3000));
      s.less("Federal income tax", c.federalTax);
      s.brackets(c.joint ? [[0, 0.02], [1000, 0.04], [6000, 0.05]] : [[0, 0.02], [500, 0.04], [3000, 0.05]]);
      return s;
    },
  },
  AK: { name: "Alaska", note: `Alaska ${NO_TAX}` },
  AZ: {
    name: "Arizona",
    note: "Arizona taxes IRA and 401(k) withdrawals, conversions and pensions at a flat 2.5%. Social Security isn't taxed, and a quarter of long-term gains is exempt.",
    calc: (c) => {
      const s = fromAgi(c);
      if (c.governmentPension) s.less("First $2,500 of a government pension", Math.min(2500, sum(c, (p) => p.pension)));
      s.less(GAINS, 0.25 * c.longTermGains);
      s.less(STD, pick(c, 16_100, 32_200) * c.f);
      s.less(AGE, 2100 * c.n65);
      s.less(EXTRA, federalExtra65(c));
      s.flat(0.025);
      return s;
    },
  },
  AR: {
    name: "Arkansas",
    note: "Arkansas exempts the first $6,000 a year of each person's retirement income, all Social Security and half of long-term gains. The rest is taxed at up to 3.7%.",
    calc: (c) => {
      const s = fromAgi(c);
      s.less("First $6,000 of retirement income, each person", sum(c, (p) => Math.min(6000, retirement(p))));
      s.less(GAINS, 0.5 * c.longTermGains);
      s.less(STD, 2520 * c.f * c.n);
      // Spouses are taxed on their own income, which uses the low brackets twice.
      const parts = c.people.map((p) =>
        Math.max(0, retirement(p) - Math.min(6000, retirement(p)) + p.wages + (c.other - 0.5 * c.longTermGains) * p.investShare - 2520 * c.f),
      );
      s.taxable = parts.reduce((a, b) => a + b, 0);
      for (const x of parts) {
        if (x <= 94_700 * c.f) s.tax += s.run(x, [[0, 0], [5600, 0.02], [11_200, 0.03], [16_000, 0.034], [26_400, 0.037]], c.f);
        else {
          s.tax += s.run(x, [[0, 0.02], [4700, 0.037]], c.f);
          s.refund("Adjustment just above $94,700", Math.max(0, 290 * c.f - (x - 94_700 * c.f) / 10));
        }
      }
      s.credit("Personal credits", 29 * (c.n + c.n65));
      return s;
    },
  },
  CA: {
    name: "California",
    note: "California doesn't tax Social Security. IRA and 401(k) withdrawals, conversions, pensions and gains are all taxed as regular income, from 1% to 13.3%.",
    calc: (c) => {
      const s = fromAgi(c);
      s.less(STD, pick(c, 5900, 11_800) * c.f);
      const t: Table = [[0, 0.01], [11_456, 0.02], [27_157, 0.04], [42_861, 0.06], [59_498, 0.08], [75_197, 0.093], [384_109, 0.103], [460_927, 0.113], [768_213, 0.123]];
      s.brackets(t, c.f * (c.joint ? 2 : 1));
      const cut = 6 * stepUp(c.agi - pick(c, 252_203, 504_411) * c.f, 2500);
      s.credit("Exemption credits", (c.n + c.n65) * Math.max(0, 158 * c.f - cut));
      s.extra("Extra 1% on income over $1 million", 0.01 * (s.taxable - 1_000_000));
      return s;
    },
  },
  CO: {
    name: "Colorado",
    note: "Colorado's tax is a flat 4.4%. At 65, each person can exclude up to $24,000 of retirement income, or all of their Social Security if that's more ($20,000 from 55 to 64).",
    calc: (c) => {
      const s = new Sheet(TI, federalTaxable(c), c.explain);
      if (c.agi > 300_000) s.plus("Federal deductions added back above $300,000", Math.max(0, Math.min(c.agi, c.federalDeductions) - pick(c, 1000, 2000)));
      s.less(
        RET,
        sum(c, (p) => {
          if (p.age < 55) return 0;
          const ss = ssTaxed(c, p);
          const cap = p.age >= 65 ? Math.max(24_000, ss) : c.agi <= pick(c, 75_000, 95_000) ? Math.max(20_000, ss) : 20_000;
          return Math.min(cap, retirement(p) + ss);
        }),
      );
      s.flat(0.044);
      return s;
    },
  },
  CT: {
    name: "Connecticut",
    note: "Connecticut exempts pensions, IRA and 401(k) money and Social Security for couples with income under $100,000 (single: $75,000). The break shrinks to nothing by $150,000 (single: $100,000).",
    calc: (c) => {
      const s = new Sheet(AGI, c.agi, c.explain);
      const ss = sum(c, (p) => p.ss);
      s.less("Social Security the state doesn't tax", c.agi < pick(c, 75_000, 100_000) ? c.taxableSS : c.taxableSS - Math.min(c.taxableSS, 0.25 * ss));
      const steps: Table = c.joint
        ? [[0, 1], [100_000, 0.85], [105_000, 0.7], [110_000, 0.55], [115_000, 0.4], [120_000, 0.25], [125_000, 0.1], [130_000, 0.05], [140_000, 0.025], [150_000, 0]]
        : [[0, 1], [75_000, 0.85], [77_500, 0.7], [80_000, 0.55], [82_500, 0.4], [85_000, 0.25], [87_500, 0.1], [90_000, 0.05], [95_000, 0.025], [100_000, 0]];
      s.less(RET, lookup(steps, c.agi) * sum(c, retirement));
      const agi = s.x;
      s.less("Personal exemption", Math.max(0, pick(c, 15_000, 24_000) - 1000 * stepUp(agi - pick(c, 30_000, 48_000), 1000)));
      const k = c.joint ? 2 : 1;
      s.brackets([[0, 0.02], [10_000, 0.045], [50_000, 0.055], [100_000, 0.06], [200_000, 0.065], [250_000, 0.069], [500_000, 0.0699]], k);
      s.extra("2% rate phased out", Math.min(pick(c, 250, 500), pick(c, 25, 50) * stepUp(agi - pick(c, 56_500, 100_500), 5000)));
      s.extra(
        "Lower brackets phased out",
        k *
          (Math.min(250, 25 * stepUp(agi - 105_000 * k, 5000 * k)) +
            Math.min(2700, 90 * stepUp(agi - 200_000 * k, 5000 * k)) +
            Math.min(450, 50 * stepUp(agi - 500_000 * k, 5000 * k))),
      );
      const share: Table = c.joint
        ? [[0, 0.75], [30_000, 0.7], [30_500, 0.65], [31_000, 0.6], [31_500, 0.55], [32_000, 0.5], [32_500, 0.45], [33_000, 0.4], [33_500, 0.35], [40_000, 0.3], [40_500, 0.25], [41_000, 0.2], [41_500, 0.15], [50_000, 0.14], [50_500, 0.13], [51_000, 0.12], [51_500, 0.11], [52_000, 0.1], [96_000, 0.09], [96_500, 0.08], [97_000, 0.07], [97_500, 0.06], [98_000, 0.05], [98_500, 0.04], [99_000, 0.03], [99_500, 0.02], [100_000, 0.01], [100_500, 0]]
        : [[0, 0.75], [18_800, 0.7], [19_300, 0.65], [19_800, 0.6], [20_300, 0.55], [20_800, 0.5], [21_300, 0.45], [21_800, 0.4], [22_300, 0.35], [25_000, 0.3], [25_500, 0.25], [26_000, 0.2], [26_500, 0.15], [31_300, 0.14], [31_800, 0.13], [32_300, 0.12], [32_800, 0.11], [33_300, 0.1], [60_000, 0.09], [60_500, 0.08], [61_000, 0.07], [61_500, 0.06], [62_000, 0.05], [62_500, 0.04], [63_000, 0.03], [63_500, 0.02], [64_000, 0.01], [64_500, 0]];
      s.credit("Personal tax credit", lookup(share, agi) * s.tax);
      return s;
    },
  },
  DE: {
    name: "Delaware",
    note: "Delaware doesn't tax Social Security. From 60, each person can exclude $12,500 a year of retirement and investment income; the rest is taxed at up to 6.6%.",
    calc: (c) => {
      const s = fromAgi(c);
      // A couple files on one form but each spouse is taxed on their own income.
      const parts = c.people.map((p) => {
        const own = retirement(p) + c.other * p.investShare;
        const out = Math.min(p.age >= 60 ? 12_500 : 2000, p.age >= 60 ? own : p.pension);
        return { out, std: 3250 + (p.age >= 65 ? 2500 : 0), x: own + p.wages - out };
      });
      s.less(RET, parts.reduce((t, p) => t + p.out, 0));
      s.less(STD, parts.reduce((t, p) => t + p.std, 0));
      const xs = parts.map((p) => Math.max(0, p.x - p.std));
      s.taxable = xs.reduce((a, b) => a + b, 0);
      for (const x of xs) s.tax += s.run(x, [[0, 0], [2000, 0.022], [5000, 0.039], [10_000, 0.048], [20_000, 0.052], [25_000, 0.0555], [60_000, 0.066]]);
      s.credit("Personal credits", 110 * (c.n + c.people.filter((p) => p.age >= 60).length));
      return s;
    },
  },
  DC: {
    name: "Washington, DC",
    note: "DC doesn't tax Social Security. IRA and 401(k) withdrawals, conversions, pensions and gains are taxed as regular income, from 4% to 10.75%.",
    calc: (c) => {
      const s = fromAgi(c);
      s.less(STD, pick(c, 15_300, 30_600) * c.f + (c.joint ? 1650 : 2050) * c.n65 * c.f);
      s.taxable = Math.max(0, s.x);
      // A couple can be taxed separately on one return, using the low brackets twice.
      for (const x of splitPair(c, s.taxable))
        s.tax += s.run(x, [[0, 0.04], [10_000, 0.06], [40_000, 0.065], [60_000, 0.085], [250_000, 0.0925], [500_000, 0.0975], [1_000_000, 0.1075]]);
      return s;
    },
  },
  FL: { name: "Florida", note: `Florida ${NO_TAX}` },
  GA: {
    name: "Georgia",
    note: "Georgia doesn't tax Social Security. Each person can exclude $65,000 a year of retirement and investment income from 65 ($35,000 from 62). The rest is taxed at a flat 4.99%.",
    calc: (c) => {
      const s = fromAgi(c);
      s.less(
        "Retirement and investment income excluded",
        sum(c, (p) => (p.age < 62 ? 0 : Math.min(p.age >= 65 ? 65_000 : 35_000, retirement(p) + c.other * p.investShare + Math.min(5000, p.wages)))),
      );
      s.less(STD, pick(c, 15_000, 30_000));
      s.flat(0.0499);
      return s;
    },
  },
  HI: {
    name: "Hawaii",
    note: "Hawaii doesn't tax Social Security or employer-paid pensions. IRA and 401(k) withdrawals and conversions are taxed, from 1.4% to 11%.",
    calc: (c) => {
      const s = fromAgi(c);
      s.less(PEN, sum(c, (p) => p.pension));
      s.less(STD, pick(c, 8000, 16_000));
      s.less(EX, 1144 * (c.n + c.n65));
      s.taxable = Math.max(0, s.x);
      const t: Table = [[0, 0.014], [9600, 0.032], [14_400, 0.055], [19_200, 0.064], [24_000, 0.068], [36_000, 0.072], [48_000, 0.076], [125_000, 0.079], [175_000, 0.0825], [225_000, 0.09], [275_000, 0.1], [325_000, 0.11]];
      const k = c.joint ? 2 : 1;
      const gain = Math.min(s.taxable, c.longTermGains);
      const quiet = new Sheet("", 0, false);
      const plain = quiet.run(s.taxable, t, k);
      const split = quiet.run(s.taxable - gain, t, k) + 0.0725 * gain;
      if (split < plain) {
        s.tax = s.run(s.taxable - gain, t, k);
        s.extra("Long-term gains at 7.25%", 0.0725 * gain);
      } else s.tax = s.run(s.taxable, t, k);
      return s;
    },
  },
  ID: {
    name: "Idaho",
    note: "Idaho doesn't tax Social Security. IRA and 401(k) withdrawals, conversions, most pensions and gains are taxed at 5.3%.",
    calc: (c) => {
      const s = fromAgi(c);
      s.less(FSTD, c.federalStandard);
      s.less(EXTRA, federalExtra65(c));
      s.less(PREMIUMS, partB(c));
      s.brackets([[0, 0], [pick(c, 4811, 9622), 0.053]], c.f);
      s.refund("Grocery credit", 155 * c.n);
      return s;
    },
  },
  IL: {
    name: "Illinois",
    note: "Illinois doesn't tax retirement income: IRA/401(k) withdrawals, RMDs, Roth conversions, pensions and Social Security are all exempt. Investment income (interest, dividends, capital gains), rent and wages are taxed at a flat 4.95%.",
    calc: (c) => {
      const s = fromAgi(c);
      s.less(RET, sum(c, retirement));
      if (c.agi <= pick(c, 250_000, 500_000)) {
        s.less(EX, 2925 * c.n * c.f);
        s.less(AGE, 1000 * c.n65);
      }
      s.flat(0.0495);
      return s;
    },
  },
  IN: {
    name: "Indiana",
    note: "Indiana doesn't tax Social Security. IRA and 401(k) withdrawals, conversions and pensions are taxed at a flat 2.95%, plus your county's rate.",
    calc: (c) => {
      const s = fromAgi(c);
      s.less(EX, 1000 * c.n);
      s.less(AGE, (1000 + (c.agi < 40_000 ? 500 : 0)) * c.n65);
      s.flat(0.0295);
      return s;
    },
  },
  IA: {
    name: "Iowa",
    note: "Iowa doesn't tax retirement income from age 55: IRA and 401(k) withdrawals, conversions and pensions are exempt, and Social Security is exempt at any age. Everything else is taxed at a flat 3.8%.",
    calc: (c) => {
      const s = new Sheet(TI, federalTaxable(c), c.explain);
      s.less(SS, c.taxableSS);
      s.less(RET, sum(c, (p) => (p.age >= 55 ? retirement(p) : 0)));
      s.flat(0.038);
      s.credit("Personal credits", 40 * c.n + 20 * c.n65);
      return s;
    },
  },
  KS: {
    name: "Kansas",
    note: "Kansas doesn't tax Social Security or government pensions. IRA and 401(k) withdrawals, conversions and private pensions are taxed at 5.2% to 5.58%.",
    calc: (c) => {
      const s = fromAgi(c);
      if (c.governmentPension) s.less(GOV, sum(c, (p) => p.pension));
      s.less(STD, pick(c, 3605, 8240) + pick(c, 850, 700) * c.n65);
      s.less(EX, pick(c, 9160, 18_320));
      s.brackets([[0, 0.052], [pick(c, 23_000, 46_000), 0.0558]]);
      return s;
    },
  },
  KY: {
    name: "Kentucky",
    note: "Kentucky doesn't tax Social Security, and each person can exclude $31,110 a year of IRA, 401(k) and pension income. The rest is taxed at a flat 3.5%.",
    calc: (c) => {
      const s = fromAgi(c);
      s.less("First $31,110 of retirement income, each person", sum(c, (p) => Math.min(31_110, retirement(p))));
      // Spouses figure their tax separately on one form, each with a deduction.
      const parts = c.people.map((p) => Math.max(0, Math.max(0, retirement(p) - 31_110) + p.wages + c.other * p.investShare - 3360 * c.f));
      const apart = parts.reduce((a, b) => a + b, 0);
      const together = Math.max(0, s.x - 3360 * c.f);
      s.less(STD, Math.max(0, s.x - Math.min(apart, together)));
      s.flat(0.035);
      s.credit("Credit for being 65 or older", 40 * c.n65);
      return s;
    },
  },
  LA: {
    name: "Louisiana",
    note: "Louisiana doesn't tax Social Security or government pensions. At 65, about $12,300 a year of each person's other retirement income is exempt; the rest is taxed at a flat 3%.",
    calc: (c) => {
      const s = fromAgi(c);
      if (c.governmentPension) s.less(GOV, sum(c, (p) => p.pension));
      s.less(RET, sum(c, (p) => (p.age >= 65 ? Math.min(12_324 * c.f, p.ira + p.plan + (c.governmentPension ? 0 : p.pension)) : 0)));
      s.less(STD, pick(c, 12_838, 25_676) * c.f);
      s.flat(0.03);
      return s;
    },
  },
  ME: {
    name: "Maine",
    note: "Maine doesn't tax Social Security. Each person can exclude up to $49,824 a year of pension, IRA and 401(k) income, less their Social Security. The rest is taxed at 5.8% to 7.15%.",
    calc: (c) => {
      const s = fromAgi(c);
      const keep = 1 - Math.min(1, Math.max(0, c.agi - pick(c, 125_000, 250_000) * c.f) / 100_000);
      s.less(RET, keep * sum(c, (p) => Math.min(p.pension + (p.age >= 60 ? p.ira + p.plan : 0), Math.max(0, 49_824 * c.f - p.ss))));
      const agi = s.x;
      const fade = (start: number, width: number) => 1 - Math.min(1, Math.max(0, agi - start * c.f) / width);
      s.less(STD, (pick(c, 15_700, 31_400) + pick(c, 2050, 1650) * c.n65) * c.f * fade(pick(c, 102_250, 204_550), pick(c, 75_000, 150_000)));
      s.less(EX, 5300 * c.f * c.n * fade(pick(c, 341_000, 409_150), 125_000));
      s.brackets(c.joint ? [[0, 0.058], [54_850, 0.0675], [129_750, 0.0715]] : [[0, 0.058], [27_400, 0.0675], [64_850, 0.0715]], c.f);
      s.extra("Extra 2% on very high income", 0.02 * (s.taxable - pick(c, 1_000_000, 1_500_000)));
      return s;
    },
  },
  MD: {
    name: "Maryland",
    note: "Maryland doesn't tax Social Security. At 65, part of a pension or 401(k) (not an IRA) can be excluded, less your Social Security. The rest is taxed at up to 6.5%, plus your county's rate.",
    calc: (c) => {
      const s = fromAgi(c);
      if (c.joint) s.less("Two-income couple", Math.min(1200, ...c.people.map((p) => own(c, p))));
      s.less("Pension and 401(k) exclusion (IRAs don't count)", sum(c, (p) => (p.age >= 65 ? Math.min(p.plan + p.pension, Math.max(0, 40_600 * c.f - p.ss)) : 0)));
      s.less(STD, pick(c, 3350, 6700) * c.f);
      const each = c.agi <= pick(c, 100_000, 150_000) ? 3200 : c.agi <= pick(c, 125_000, 175_000) ? 1600 : c.agi <= pick(c, 150_000, 200_000) ? 800 : 0;
      s.less(EX, each * c.n);
      s.less(AGE, 1000 * c.n65);
      s.brackets(
        c.joint
          ? [[0, 0.02], [1000, 0.03], [2000, 0.04], [3000, 0.0475], [150_000, 0.05], [175_000, 0.0525], [225_000, 0.055], [300_000, 0.0575], [600_000, 0.0625], [1_200_000, 0.065]]
          : [[0, 0.02], [1000, 0.03], [2000, 0.04], [3000, 0.0475], [100_000, 0.05], [125_000, 0.0525], [150_000, 0.055], [250_000, 0.0575], [500_000, 0.0625], [1_000_000, 0.065]],
      );
      if (c.agi > 350_000) s.extra("Extra 2% on gains (income over $350,000)", 0.02 * c.longTermGains);
      if (c.n65 > 0 && c.agi <= pick(c, 100_000, 150_000)) s.credit("Credit for being 65 or older", c.n65 === 2 ? 1750 : 1000);
      return s;
    },
  },
  MA: {
    name: "Massachusetts",
    note: "Massachusetts doesn't tax Social Security or government pensions. IRA and 401(k) withdrawals, conversions, private pensions, dividends and gains are taxed at 5%, with 4% more on income over about $1.1 million.",
    calc: (c) => {
      const s = fromAgi(c);
      if (c.governmentPension) s.less(GOV, sum(c, (p) => p.pension));
      s.less("Payroll tax paid (up to $2,000 each)", sum(c, (p) => Math.min(2000, 0.0765 * p.wages)));
      const agi = s.x;
      s.less(EX, pick(c, 4400, 8800));
      s.less(AGE, 700 * c.n65);
      s.flat(0.05);
      s.extra("Extra 4% on very high income", 0.04 * (s.taxable - 1_107_750 * c.f));
      const none = pick(c, 8000, 16_400 + 700 * c.n65);
      if (agi <= none) s.credit("Under the state's no-tax limit", s.tax);
      else if (agi <= 1.75 * none) s.credit("Limited-income credit", s.tax - 0.1 * (agi - none));
      return s;
    },
  },
  MI: {
    name: "Michigan",
    note: "From 2026, Michigan exempts pension, IRA and 401(k) income up to about $67,600 a person ($135,200 a couple), and all Social Security. The rest is taxed at a flat 4.25%.",
    calc: (c) => {
      const s = fromAgi(c);
      const ret = Math.min(pick(c, 67_610, 135_220) * c.f, sum(c, (p) => p.plan + p.pension + (p.age >= 60 ? p.ira : 0)));
      s.less(RET, ret);
      s.less(EX, 5900 * c.f * c.n);
      s.flat(0.0425);
      return s;
    },
  },
  MN: {
    name: "Minnesota",
    note: "Minnesota taxes IRA and 401(k) withdrawals, conversions and pensions at 5.35% to 9.85%. Social Security is exempt for couples with income under about $110,800 (single: $86,400), then less so as income rises.",
    calc: (c) => {
      const s = new Sheet(AGI, c.agi, c.explain);
      const start = pick(c, 86_410, 110_780) * c.f;
      s.less("Social Security the state doesn't tax", c.taxableSS * Math.max(0, 1 - 0.1 * stepUp(c.agi - start, 4000)));
      const std = (pick(c, 15_300, 30_600) + pick(c, 2000, 1600) * c.n65) * c.f;
      const [lo, hi] = [244_400 * c.f, 337_800 * c.f];
      const cut = Math.min(0.8 * std, 0.03 * Math.max(0, Math.min(c.agi, hi) - lo) + 0.1 * Math.max(0, c.agi - hi));
      s.less(STD, c.agi > 1_107_750 * c.f ? 0.2 * std : std - cut);
      s.brackets(
        c.joint ? [[0, 0.0535], [48_700, 0.068], [193_480, 0.0785], [337_930, 0.0985]] : [[0, 0.0535], [33_310, 0.068], [109_430, 0.0785], [203_150, 0.0985]],
        c.f,
      );
      s.extra("Extra 1% on investment income over $1 million", 0.01 * (c.invest + (c.rentalIncome ?? 0) - 1_000_000));
      return s;
    },
  },
  MS: {
    name: "Mississippi",
    note: "Mississippi doesn't tax retirement income: IRA and 401(k) withdrawals after 59½, conversions, pensions and Social Security are exempt. Everything else is taxed at 4% above the first $10,000.",
    calc: (c) => {
      const s = fromAgi(c);
      s.less(RET, sum(c, (p) => p.pension + (p.age >= 60 ? p.ira + p.plan : 0)));
      s.less(STD, pick(c, 2300, 4600));
      s.less(EX, pick(c, 6000, 12_000));
      s.less(AGE, 1500 * c.n65);
      s.brackets([[0, 0], [10_000, 0.04]]);
      return s;
    },
  },
  MO: {
    name: "Missouri",
    note: "Missouri doesn't tax Social Security, capital gains or government pensions (up to a limit). IRA and 401(k) withdrawals, conversions and private pensions are taxed at up to 4.7%, with a small exemption at lower incomes.",
    calc: (c) => {
      const s = fromAgi(c);
      s.less("Capital gains (not taxed)", c.longTermGains);
      const agi = c.agi - c.longTermGains;
      const rate = agi <= 25_000 ? 0.35 : agi <= 50_000 ? 0.25 : agi <= 100_000 ? 0.15 : agi <= 125_000 ? 0.05 : 0;
      if (c.governmentPension) s.less(GOV, sum(c, (p) => Math.max(0, Math.min(p.pension, 48_967 * c.f - p.ss))));
      const over = Math.max(0, agi - c.taxableSS - pick(c, 25_000, 32_000));
      s.less("First $6,000 of private retirement income, each person", Math.max(0, sum(c, (p) => Math.min(6000, p.ira + p.plan + (c.governmentPension ? 0 : p.pension))) - over));
      s.less("Part of your federal income tax", Math.min(pick(c, 5000, 10_000), rate * c.federalTax));
      s.less(PREMIUMS, partB(c));
      s.less(FSTD, c.federalStandard);
      s.taxable = Math.max(0, s.x);
      // Spouses are each taxed on their share, using the low brackets twice.
      const parts = c.people.map((p) => own(c, p) - c.longTermGains * p.investShare + ssTaxed(c, p));
      const all = parts.reduce((a, b) => a + b, 0);
      for (const x of parts) s.tax += s.run(all > 0 ? (s.taxable * x) / all : 0, [[0, 0], [1348, 0.02], [2696, 0.025], [4044, 0.03], [5392, 0.035], [6740, 0.04], [8088, 0.045], [9436, 0.047]], c.f);
      return s;
    },
  },
  MT: {
    name: "Montana",
    note: "Montana taxes retirement income, and Social Security as far as the federal return does, at 4.7% to 5.65%. Long-term gains have lower rates of 3% to 4.1%, and each person 65 or older subtracts about $5,800.",
    calc: (c) => {
      const s = new Sheet(TI, federalTaxable(c), c.explain);
      s.less(AGE, 5810 * c.f * c.n65);
      s.taxable = Math.max(0, s.x);
      const gain = Math.min(s.taxable, c.longTermGains);
      const top = pick(c, 47_500, 95_000);
      s.tax = s.run(s.taxable - gain, [[0, 0.047], [top, 0.0565]], c.f);
      if (gain > 0) s.tax += s.run(gain, [[0, 0.03], [top, 0.041]], c.f, s.taxable - gain);
      return s;
    },
  },
  NE: {
    name: "Nebraska",
    note: "Nebraska doesn't tax Social Security. IRA and 401(k) withdrawals, conversions, pensions and gains are taxed at 2.46% to 4.55%.",
    calc: (c) => {
      const s = fromAgi(c);
      s.less(STD, (pick(c, 8850, 17_700) + pick(c, 2050, 1700) * c.n65) * c.f);
      s.brackets(c.joint ? [[0, 0.0246], [8250, 0.0351], [49_530, 0.0455]] : [[0, 0.0246], [4130, 0.0351], [24_760, 0.0455]], c.f);
      s.credit("Personal credits", 176 * c.f * c.n);
      return s;
    },
  },
  NV: { name: "Nevada", note: `Nevada ${NO_TAX}` },
  NH: { name: "New Hampshire", note: `New Hampshire ${NO_TAX}` },
  NJ: {
    name: "New Jersey",
    note: "New Jersey doesn't tax Social Security. From 62, couples with total income up to $100,000 can exclude up to $100,000 of retirement income (single: $75,000). The break shrinks above $100,000 and ends at $150,000.",
    calc: (c) => {
      const s = fromAgi(c);
      const total = s.x;
      if (total <= pick(c, 10_000, 20_000)) {
        s.less("Under the state's filing limit", total);
        return s;
      }
      const share = total <= 100_000 ? 1 : total <= 125_000 ? pick(c, 0.375, 0.5) : total <= 150_000 ? pick(c, 0.1875, 0.25) : 0;
      const cap = pick(c, 75_000, 100_000);
      const old = c.people.filter((p) => p.age >= 62);
      const pension = Math.min(cap, share * old.reduce((t, p) => t + retirement(p), 0));
      s.less(RET, pension);
      if (c.w <= 3000 && old.length) {
        const all = old.reduce((t, p) => t + retirement(p) + p.wages + c.other * p.investShare, 0);
        s.less("Other income excluded from 62", Math.min(Math.max(0, Math.min(share * total, cap) - pension), Math.max(0, all - pension)));
      }
      s.less("Medicare premiums above 2% of income", partB(c) - 0.02 * s.x);
      s.less(EX, 1000 * (c.n + c.n65));
      s.brackets(
        c.joint
          ? [[0, 0.014], [20_000, 0.0175], [50_000, 0.0245], [70_000, 0.035], [80_000, 0.05525], [150_000, 0.0637], [500_000, 0.0897], [1_000_000, 0.1075]]
          : [[0, 0.014], [20_000, 0.0175], [35_000, 0.035], [40_000, 0.05525], [75_000, 0.0637], [500_000, 0.0897], [1_000_000, 0.1075]],
      );
      return s;
    },
  },
  NM: {
    name: "New Mexico",
    note: "New Mexico doesn't tax Social Security for couples with income up to $150,000 (single: $100,000). IRA and 401(k) withdrawals, conversions and pensions are taxed at 1.5% to 5.9%.",
    calc: (c) => {
      const s = new Sheet(AGI, c.agi, c.explain);
      if (c.agi <= pick(c, 100_000, 150_000)) s.less(SS, c.taxableSS);
      s.less(FSTD, c.federalStandard);
      // $8,000 each at 65+, falling by $1,000 per step of income to nothing.
      const age = c.joint ? 8000 - 1000 * stepUp(c.agi - 30_000, 3000) : 8000 - 1000 * stepUp(c.agi - 18_000, 1500);
      s.less(AGE, Math.max(0, age) * c.n65);
      if (c.agi <= pick(c, 36_667, 55_000)) s.less(EX, c.n * (2500 - pick(c, 0.15, 0.1) * Math.max(0, c.agi - pick(c, 20_000, 30_000))));
      s.less(GAINS, Math.min(2500, c.longTermGains));
      s.brackets(
        c.joint
          ? [[0, 0.015], [8000, 0.032], [25_000, 0.043], [50_000, 0.047], [100_000, 0.049], [315_000, 0.059]]
          : [[0, 0.015], [5500, 0.032], [16_500, 0.043], [33_500, 0.047], [66_500, 0.049], [210_000, 0.059]],
      );
      return s;
    },
  },
  NY: {
    name: "New York",
    note: "New York doesn't tax Social Security or government pensions. From 59½, each person can exclude $20,000 a year of IRA, 401(k) and private pension income, conversions included. The rest is taxed at 3.9% to 10.9%.",
    calc: (c) => {
      const s = fromAgi(c);
      if (c.governmentPension) s.less(GOV, sum(c, (p) => p.pension));
      s.less("First $20,000 of retirement income, each person", sum(c, (p) => (p.age >= 60 ? Math.min(20_000, p.ira + p.plan + (c.governmentPension ? 0 : p.pension)) : 0)));
      const agi = s.x;
      s.less(STD, pick(c, 8000, 16_050));
      const t: Table = c.joint
        ? [[0, 0.039], [17_150, 0.044], [23_600, 0.0515], [27_900, 0.054], [161_550, 0.059], [323_200, 0.0685], [2_155_350, 0.0965], [5_000_000, 0.103], [25_000_000, 0.109]]
        : [[0, 0.039], [8500, 0.044], [11_700, 0.0515], [13_900, 0.054], [80_650, 0.059], [215_400, 0.0685], [1_077_550, 0.0965], [5_000_000, 0.103], [25_000_000, 0.109]];
      s.brackets(t);
      // Above $107,650 the lower brackets are taken back, $50,000 at a time.
      if (agi > 107_650) {
        const back: [number, number, number][] = c.joint
          ? [[0, 0, 333], [161_550, 333, 807], [323_200, 1140, 3071], [2_155_350, 4211, 60_350], [5_000_000, 64_561, 32_500]]
          : [[0, 0, 567], [215_400, 567, 2047], [1_077_550, 2614, 30_172], [5_000_000, 32_786, 32_500]];
        let row = back[0];
        for (const r of back) if (s.taxable > r[0]) row = r;
        s.extra("Lower brackets taken back at higher incomes", row[1] + row[2] * Math.min(1, Math.max(0, agi - Math.max(107_650, row[0])) / 50_000));
      }
      return s;
    },
  },
  NC: {
    name: "North Carolina",
    note: "North Carolina doesn't tax Social Security. IRA and 401(k) withdrawals, conversions, pensions and gains are taxed at a flat 3.99%.",
    calc: (c) => {
      const s = fromAgi(c);
      s.less(STD, pick(c, 12_750, 25_500));
      s.flat(0.0399);
      return s;
    },
  },
  ND: {
    name: "North Dakota",
    note: "North Dakota doesn't tax Social Security, or 40% of long-term gains and qualified dividends. Other income is taxed at 0% to 2.5%; most retirees owe little or nothing.",
    calc: (c) => {
      const s = new Sheet(TI, federalTaxable(c), c.explain);
      s.less(SS, c.taxableSS);
      s.less("40% of long-term gains and qualified dividends", 0.4 * (c.longTermGains + c.qualifiedDividends));
      s.brackets(c.joint ? [[0, 0], [82_800, 0.0195], [304_850, 0.025]] : [[0, 0], [49_575, 0.0195], [250_400, 0.025]], c.f);
      if (c.joint) {
        // Makes up for a couple's brackets being less than twice a single person's.
        const single: Table = [[0, 0], [49_575, 0.0195], [250_400, 0.025]];
        const low = Math.max(0, Math.min(...c.people.map((p) => retirement(p) + p.wages)) - 16_100 * c.f);
        const quiet = new Sheet("", 0, false);
        s.credit("Marriage penalty credit", Math.min(319 * c.f, s.tax - quiet.run(low, single, c.f) - quiet.run(Math.max(0, s.taxable - low), single, c.f)));
      }
      return s;
    },
  },
  OH: {
    name: "Ohio",
    note: "Ohio doesn't tax Social Security. IRA and 401(k) withdrawals, conversions, pensions and gains are taxed at 2.75% above the first $26,050.",
    calc: (c) => {
      const s = fromAgi(c);
      const magi = s.x;
      s.less(EX, c.n * (magi <= 40_000 ? 2400 : magi <= 80_000 ? 2150 : magi <= 500_000 ? 1900 : 0));
      s.taxable = Math.max(0, s.x);
      if (s.taxable <= 26_050) {
        s.less("Income under $26,050 (not taxed)", s.taxable);
        s.taxable = 0;
        return s;
      }
      s.tax = s.run(s.taxable, [[0, 332 / 26_050], [26_050, 0.0275]]);
      if (s.x < 100_000) {
        const ret = sum(c, retirement);
        s.credit("Retirement income credit", ret > 8000 ? 200 : ret > 5000 ? 130 : ret > 3000 ? 80 : ret > 1500 ? 50 : ret > 500 ? 25 : 0);
        if (c.n65) s.credit("Credit for being 65 or older", 50);
      }
      if (c.joint && c.people.every((p) => retirement(p) + p.wages >= 500))
        s.credit("Joint filing credit", Math.min(650, s.tax * (s.x <= 25_000 ? 0.2 : s.x <= 50_000 ? 0.15 : s.x <= 75_000 ? 0.1 : s.x <= 500_000 ? 0.05 : 0)));
      return s;
    },
  },
  OK: {
    name: "Oklahoma",
    note: "Oklahoma doesn't tax Social Security, and each person can exclude $10,000 a year of retirement income. The rest is taxed at up to 4.5%.",
    calc: (c) => {
      const s = fromAgi(c);
      s.less("First $10,000 of retirement income, each person", sum(c, (p) => Math.min(10_000, retirement(p))));
      s.less(STD, pick(c, 6350, 12_700));
      s.less(EX, 1000 * (c.n + (c.agi <= pick(c, 15_000, 25_000) ? c.n65 : 0)));
      s.brackets([[0, 0], [3750, 0.025], [4900, 0.035], [7200, 0.045]], c.joint ? 2 : 1);
      return s;
    },
  },
  OR: {
    name: "Oregon",
    note: "Oregon doesn't tax Social Security. IRA and 401(k) withdrawals, conversions, pensions and gains are taxed at 4.75% to 9.9%. Part of your federal income tax can be subtracted.",
    calc: (c) => {
      const s = fromAgi(c);
      const k = c.joint ? 2 : 1;
      const cap = 8750 - 1750 * Math.min(5, c.agi < 125_000 * k ? 0 : Math.floor((c.agi - 125_000 * k) / (5000 * k)) + 1);
      s.less("Federal income tax (up to a limit)", Math.min(c.federalTax, Math.max(0, cap) * c.f));
      s.less(STD, pick(c, 2910, 5820) * c.f + pick(c, 1200, 1000) * c.n65);
      s.taxable = Math.max(0, s.x);
      s.tax = s.run(s.taxable, [[0, 0.0475], [4550 * k * c.f, 0.0675], [11_400 * k * c.f, 0.0875], [125_000 * k, 0.099]]);
      if (c.agi <= 100_000 * k) s.credit("Exemption credits", 263 * c.f * c.n);
      return s;
    },
  },
  PA: {
    name: "Pennsylvania",
    note: "Pennsylvania doesn't tax retirement income: IRA and 401(k) withdrawals after 59½, conversions, pensions and Social Security are exempt. Interest, dividends, gains, rent and wages are taxed at a flat 3.07%.",
    calc: (c) => {
      const s = fromAgi(c);
      s.less(RET, sum(c, (p) => p.pension + (p.age >= 60 ? p.ira + p.plan : 0)));
      const base = 6500 * c.n;
      const x = Math.max(0, s.x);
      s.flat(0.0307);
      if (x > 0 && x <= base + 2500) s.credit("Low-income tax forgiveness", s.tax * (1 - 0.1 * stepUp(x - base, 250)));
      return s;
    },
  },
  RI: {
    name: "Rhode Island",
    note: "Past full retirement age, with income under about $138,000 a couple (single: $110,500), Rhode Island exempts Social Security and up to $50,000 each of pension and 401(k) income (not IRAs). The rest is taxed at 3.75% to 5.99%.",
    calc: (c) => {
      const s = new Sheet(AGI, c.agi, c.explain);
      if (c.agi < pick(c, 110_500, 138_100) * c.f) {
        s.less("Social Security the state doesn't tax", sum(c, (p) => (p.age >= 67 ? ssTaxed(c, p) : 0)));
        s.less("Pension and 401(k) income, up to $50,000 each (not IRAs)", sum(c, (p) => (p.age >= 67 ? Math.min(50_000, p.plan + p.pension) : 0)));
      }
      const keep = Math.max(0, 1 - 0.2 * stepUp(s.x - 261_000 * c.f, 7450 * c.f));
      s.less(STD, pick(c, 11_200, 22_400) * c.f * keep);
      s.less(EX, 5250 * c.f * c.n * keep);
      s.brackets([[0, 0.0375], [82_050, 0.0475], [186_450, 0.0599]], c.f);
      return s;
    },
  },
  SC: {
    name: "South Carolina",
    note: "South Carolina doesn't tax Social Security. At 65, each person can deduct $15,000 of income, retirement income included, and 44% of long-term gains is exempt. The rest is taxed at 1.99% and 5.21%.",
    calc: (c) => {
      const s = fromAgi(c);
      s.less(GAINS, 0.44 * c.longTermGains);
      const ret = sum(c, (p) => Math.min(p.age >= 65 ? 10_000 : 3000, retirement(p)));
      s.less(RET, ret);
      s.less(AGE, sum(c, (p) => (p.age >= 65 ? 15_000 - Math.min(10_000, retirement(p)) : 0)));
      const amount = pick(c, 15_000, 30_000);
      const gone = Math.min(1, Math.max(0, c.agi - pick(c, 40_000, 80_000)) / pick(c, 55_000, 110_000));
      s.less("Income-adjusted deduction", amount - Math.floor((amount * gone) / 10) * 10);
      s.brackets([[0, 0.0199], [30_000, 0.0521]], c.f);
      return s;
    },
  },
  SD: { name: "South Dakota", note: `South Dakota ${NO_TAX}` },
  TN: { name: "Tennessee", note: `Tennessee ${NO_TAX}` },
  TX: { name: "Texas", note: `Texas ${NO_TAX}` },
  UT: {
    name: "Utah",
    note: "Utah taxes all income at a flat 4.45%, retirement income included. A credit cancels the tax on Social Security for couples with income up to $90,000 (single: $54,000) and shrinks above that.",
    calc: (c) => {
      const s = new Sheet(AGI, c.agi, c.explain);
      s.flat(0.0445);
      s.credit("Taxpayer credit", 0.06 * c.federalStandard - 0.013 * Math.max(0, c.agi - pick(c, 18_696, 37_392) * c.f));
      const ss = 0.0445 * c.taxableSS - 0.025 * Math.max(0, c.agi - pick(c, 54_000, 90_000));
      s.credit("Social Security credit", ss);
      return s;
    },
  },
  VT: {
    name: "Vermont",
    note: "Vermont taxes IRA and 401(k) withdrawals, conversions and pensions at 3.35% to 8.75%. Social Security is exempt for couples with income up to $70,000 (single: $55,000), and fully taxed from $80,000 ($65,000).",
    calc: (c) => {
      const s = new Sheet(AGI, c.agi, c.explain);
      const top = pick(c, 65_000, 80_000);
      s.less("Social Security the state doesn't tax", c.taxableSS * Math.min(1, Math.max(0, (top - c.agi) / 10_000)));
      s.less(GAINS, Math.min(5000, c.longTermGains, 0.4 * federalTaxable(c)));
      s.less(STD, (pick(c, 7850, 15_700) + 1300 * c.n65) * c.f);
      s.less(EX, 5300 * c.f * c.n);
      s.brackets(c.joint ? [[0, 0.0335], [84_700, 0.066], [204_750, 0.076], [312_050, 0.0875]] : [[0, 0.0335], [50_750, 0.066], [122_850, 0.076], [256_300, 0.0875]], c.f);
      if (c.agi > 150_000) s.extra("Minimum tax of 3% of income", 0.03 * c.agi - s.tax);
      return s;
    },
  },
  VA: {
    name: "Virginia",
    note: "Virginia doesn't tax Social Security. At 65, each person can deduct $12,000, less a dollar for every dollar of income over $75,000 a couple (single: $50,000). The rest is taxed at up to 5.75%.",
    calc: (c) => {
      const s = fromAgi(c);
      s.less("Deduction at 65 or older", 12_000 * c.n65 - Math.max(0, s.x - pick(c, 50_000, 75_000)));
      s.less(STD, pick(c, 8750, 17_500));
      s.less(EX, 930 * c.n + 800 * c.n65);
      const t: Table = [[0, 0.02], [3000, 0.03], [5000, 0.05], [17_000, 0.0575]];
      s.brackets(t);
      if (c.joint) {
        const low = Math.max(0, Math.min(s.taxable / 2, ...c.people.map((p) => own(c, p) - 930 - (p.age >= 65 ? 800 : 0))));
        const quiet = new Sheet("", 0, false);
        s.credit("Spouse tax adjustment", Math.min(259, s.tax - quiet.run(low, t) - quiet.run(s.taxable - low, t)));
      }
      return s;
    },
  },
  WA: {
    name: "Washington",
    note: "Washington has no tax on retirement income, wages or interest. Long-term gains over about $290,000 a year from a brokerage account are taxed at 7% to 9.9%.",
    calc: (c) => {
      const s = new Sheet("Long-term capital gains", c.longTermGains, c.explain);
      s.less("Yearly amount not taxed", Math.min(s.x, 290_000 * c.f));
      s.brackets([[0, 0.07], [1_000_000, 0.099]]);
      return s;
    },
  },
  WV: {
    name: "West Virginia",
    note: "West Virginia no longer taxes Social Security. IRA and 401(k) withdrawals, conversions, pensions and gains are taxed at 2.11% to 4.58%; each person 65 or older can deduct up to $8,000, less their Social Security.",
    calc: (c) => {
      const s = fromAgi(c);
      s.less(AGE, sum(c, (p) => (p.age >= 65 ? Math.max(0, Math.min(8000, retirement(p) + p.wages + c.other * p.investShare + ssTaxed(c, p)) - ssTaxed(c, p)) : 0)));
      s.less(EX, 2000 * c.n);
      s.brackets([[0, 0.0211], [10_000, 0.0281], [25_000, 0.0316], [40_000, 0.0422], [60_000, 0.0458]]);
      return s;
    },
  },
  WI: {
    name: "Wisconsin",
    note: "Wisconsin doesn't tax Social Security. From 67, each person can exclude $24,000 a year of retirement income, and 30% of long-term gains is exempt. The rest is taxed at 3.5% to 7.65%.",
    calc: (c) => {
      const s = fromAgi(c);
      s.less(GAINS, 0.3 * c.longTermGains);
      s.less(PREMIUMS, partB(c));
      const old = c.people.filter((p) => p.age >= 67);
      s.less("Retirement income excluded from 67 ($24,000 each)", Math.min(24_000 * old.length, old.reduce((t, p) => t + retirement(p), 0)));
      const agi = s.x;
      s.less(STD, Math.max(0, pick(c, 13_960, 25_840) * c.f - pick(c, 0.12, 0.19778) * Math.max(0, agi - pick(c, 20_120, 29_040) * c.f)));
      s.less(EX, 700 * c.n + 250 * c.n65);
      s.brackets(c.joint ? [[0, 0.035], [20_150, 0.044], [69_260, 0.053], [443_630, 0.0765]] : [[0, 0.035], [15_110, 0.044], [51_950, 0.053], [332_720, 0.0765]], c.f);
      return s;
    },
  },
  WY: { name: "Wyoming", note: `Wyoming ${NO_TAX}` },
  none: { name: "No state", note: "No state income tax is counted." },
};

/** The value on the row a number falls in (rows start above their threshold). */
function lookup(rows: Table, x: number): number {
  let v = rows[0][1];
  for (const [from, val] of rows) if (x >= from) v = val;
  return v;
}

// ─── City and county income tax ──────────────────────────────────────────────

/** States where a city or county adds its own income tax to retirement or
 *  investment income. `assumed` is used until the user enters their own rate. */
export const LOCAL_TAX: Partial<Record<StateCode, { what: string; assumed: number; hint: string }>> = {
  MD: { what: "county", assumed: 0.032, hint: "Every Maryland county charges its own, from 2.25% to 3.3%. Most are 3% or more." },
  IN: { what: "county", assumed: 0.0175, hint: "Every Indiana county charges its own, from about 0.5% to 3%." },
  NY: { what: "city", assumed: 0, hint: "New York City residents pay about 3% to 3.9% more; enter 3.8% for most incomes there. Elsewhere, enter 0." },
  MI: { what: "city", assumed: 0, hint: "Detroit is 2.4% and about 20 other cities charge around 1%. Cities don't tax retirement income, so this applies to the rest." },
};

const byName = (a: StateCode, b: StateCode) => STATE_TAX[a].name.localeCompare(STATE_TAX[b].name);
/** Every state and DC, in alphabetical order. */
export const STATE_LIST = (Object.keys(STATE_TAX) as StateCode[]).filter((s) => s !== "none").sort(byName);
export const hasIncomeTax = (s: StateCode) => !!STATE_TAX[s]?.calc;

/** What screens call the tax being counted: "federal + Ohio", or just "federal". */
export const taxScope = (s: StateCode | undefined) => (hasIncomeTax(s ?? "IL") ? `federal + ${STATE_TAX[s ?? "IL"].name}` : "federal");

/** State tax on `amount` of IRA money (a withdrawal or a conversion) at 70, with
 *  nothing else coming in: 0 means the state leaves retirement withdrawals alone. */
const IRA_FREE = new Map<StateCode, boolean>();
export function iraFree(s: StateCode | undefined): boolean {
  const st = s ?? "IL";
  let free = IRA_FREE.get(st);
  if (free === undefined) {
    const people: StatePerson[] = [{ age: 70, ira: 300_000, plan: 0, pension: 0, ss: 0, wages: 0, investShare: 1 }];
    free =
      computeStateTax(
        { agi: 300_000, taxableSS: 0, taxableInterest: 0, ordinaryDividends: 0, qualifiedDividends: 0, longTermGains: 0, people, federalStandard: 16_100, federalDeductions: 18_150, federalTax: 0, localRate: 0, filingStatus: "single" },
        st,
      ).tax < 1;
    IRA_FREE.set(st, free);
  }
  return free;
}

/** States that treat a government pension differently from a private one. */
export const GOV_PENSION_STATES: StateCode[] = ["AZ", "KS", "LA", "MA", "MO", "NY"];

function run(input: StateTaxInput, state: StateCode, explain: boolean) {
  const cfg = STATE_TAX[state] ?? STATE_TAX.none;
  if (!cfg.calc) return null;
  const rent = input.rentalIncome ?? 0;
  const misc = input.otherTaxableIncome ?? 0;
  const invest = input.taxableInterest + input.ordinaryDividends + input.qualifiedDividends + input.longTermGains;
  let n65 = 0;
  for (const p of input.people) if (p.age >= 65) n65++;
  const c: Ctx = {
    ...input,
    joint: input.filingStatus !== "single",
    n: input.people.length,
    n65,
    f: input.inflationFactor ?? 1,
    invest,
    other: invest + rent + misc,
    w: input.wages ?? 0,
    explain,
  };
  const s = cfg.calc(c);
  s.tax = Math.max(0, s.tax);
  const loc = LOCAL_TAX[state];
  let local = 0;
  if (loc) {
    const rate = input.localRate ?? loc.assumed;
    local = rate * Math.max(0, s.taxable);
    if (local > 0.005) s.math?.after.push({ label: `${loc.what === "city" ? "City" : "County"} income tax, ${(rate * 100).toFixed(2).replace(/\.?0+$/, "")}% of the same income`, value: local });
  }
  return { s, local };
}

export function computeStateTax(input: StateTaxInput, state: StateCode = "IL"): StateTaxResult {
  const cfg = STATE_TAX[state] ?? STATE_TAX.none;
  const r = run(input, state, false);
  const base = { state, stateName: cfg.name, note: cfg.note };
  if (!r) return { ...base, tax: 0, localTax: 0, taxableIncome: 0, rate: 0, explain: () => ({ start: { label: AGI, value: input.agi }, subtractions: [], brackets: [], after: [] }) };
  return {
    ...base,
    tax: r.s.tax + r.local,
    localTax: r.local,
    taxableIncome: r.s.taxable,
    rate: r.s.topRate,
    explain: () => run(input, state, true)!.s.math!,
  };
}
