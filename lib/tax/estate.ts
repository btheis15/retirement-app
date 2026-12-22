/**
 * Estate and inheritance tax when the last person dies, 2026 rules.
 *
 *  - Federal: 40% above $15 million a person (indexed). A couple gets both
 *    amounts, assuming the first estate files to pass its unused part on.
 *  - Twelve states and DC have their own, some starting near $1–5 million. Most
 *    don't let a couple pass an unused amount on; Hawaii and Maryland do.
 *  - Pennsylvania and Nebraska tax what children inherit instead.
 *
 * Assumes everything goes to the spouse at the first death (no tax), then to
 * children. Trust planning that uses both spouses' amounts isn't modeled.
 *
 * ⚠️ Educational estimates only — not tax advice.
 */
import type { StateCode } from "./state";

type Table = [from: number, rate: number][];
const run = (x: number, t: Table) => {
  let tax = 0;
  for (let k = 0; k < t.length; k++) {
    const to = k + 1 < t.length ? t[k + 1][0] : Infinity;
    if (x > t[k][0]) tax += (Math.min(x, to) - t[k][0]) * t[k][1];
  }
  return tax;
};

export const FEDERAL_ESTATE_EXEMPTION = 15_000_000;
export const FEDERAL_ESTATE_RATE = 0.4;

/** The old federal credit table (IRC §2011) that several states still use.
 *  Applies to the estate less $60,000. */
const CREDIT: Table = [
  [40_000, 0.008], [90_000, 0.016], [140_000, 0.024], [240_000, 0.032], [440_000, 0.04], [640_000, 0.048], [840_000, 0.056],
  [1_040_000, 0.064], [1_540_000, 0.072], [2_040_000, 0.08], [2_540_000, 0.088], [3_040_000, 0.096], [3_540_000, 0.104],
  [4_040_000, 0.112], [5_040_000, 0.12], [6_040_000, 0.128], [7_040_000, 0.136], [8_040_000, 0.144], [9_040_000, 0.152], [10_040_000, 0.16],
];
const credit = (estate: number) => run(Math.max(0, estate - 60_000), CREDIT);

interface EstateRule {
  kind: "estate" | "inheritance";
  /** No tax at or below this. */
  exemption: number;
  indexed?: boolean;
  /** The survivor also gets the first spouse's unused amount. */
  portable?: boolean;
  /** Tax on an estate `e`, given the exemption `x` in force. */
  tax: (e: number, x: number) => number;
  note: string;
}

const over = (t: Table) => (e: number, x: number) => run(Math.max(0, e - x), t);

export const ESTATE_RULES: Partial<Record<StateCode, EstateRule>> = {
  CT: { kind: "estate", exemption: 15_000_000, indexed: true, tax: over([[0, 0.12]]), note: "Connecticut taxes the part of an estate above the federal amount at 12%." },
  DC: { kind: "estate", exemption: 4_988_400, indexed: true, tax: over([[0, 0.112], [11_600, 0.12], [1_011_600, 0.128], [2_011_600, 0.136], [3_011_600, 0.144], [4_011_600, 0.152], [5_011_600, 0.16]]), note: "DC taxes the part of an estate above about $5 million at 11.2% to 16%." },
  HI: { kind: "estate", exemption: 5_490_000, portable: true, tax: over([[0, 0.1], [1_000_000, 0.11], [2_000_000, 0.12], [3_000_000, 0.13], [4_000_000, 0.14], [5_000_000, 0.157], [10_000_000, 0.2]]), note: "Hawaii taxes the part of an estate above $5.49 million at 10% to 20%." },
  IL: {
    kind: "estate",
    exemption: 4_000_000,
    // The state's own formula: the credit on the estate after the tax itself,
    // held to 2/7 of the amount over $4 million.
    tax: (e, x) => {
      if (e <= x) return 0;
      let lo = 0;
      let hi = ((e - x) * 2) / 7;
      if (credit(e - hi) >= hi) return hi;
      for (let k = 0; k < 50; k++) {
        const t = (lo + hi) / 2;
        if (credit(e - t) >= t) lo = t;
        else hi = t;
      }
      return lo;
    },
    note: "Illinois taxes estates over $4 million. The amount hasn't changed since 2013 and isn't adjusted for inflation, and a couple can't add theirs together without trust planning.",
  },
  ME: { kind: "estate", exemption: 7_160_000, indexed: true, tax: over([[0, 0.08], [3_000_000, 0.1], [6_000_000, 0.12]]), note: "Maine taxes the part of an estate above about $7.2 million at 8% to 12%." },
  MD: { kind: "estate", exemption: 5_000_000, portable: true, tax: (e, x) => Math.min(credit(e), 0.16 * Math.max(0, e - x)), note: "Maryland taxes estates over $5 million at up to 16%." },
  MA: { kind: "estate", exemption: 2_000_000, tax: (e) => Math.max(0, credit(e) - 99_600), note: "Massachusetts taxes the part of an estate above $2 million at up to 16%." },
  MN: { kind: "estate", exemption: 3_000_000, tax: over([[0, 0.13], [4_100_000, 0.136], [5_100_000, 0.144], [6_100_000, 0.152], [7_100_000, 0.16]]), note: "Minnesota taxes the part of an estate above $3 million at 13% to 16%." },
  NY: {
    kind: "estate",
    exemption: 7_350_000,
    indexed: true,
    tax: (e, x) => {
      if (e <= x) return 0;
      const full = run(e, [[0, 0.0306], [500_000, 0.05], [1_000_000, 0.055], [1_500_000, 0.065], [2_100_000, 0.08], [2_600_000, 0.088], [3_100_000, 0.096], [3_600_000, 0.104], [4_100_000, 0.112], [5_100_000, 0.12], [6_100_000, 0.128], [7_100_000, 0.136], [8_100_000, 0.144], [9_100_000, 0.152], [10_100_000, 0.16]]);
      // The exemption shrinks to nothing between 100% and 105% of itself.
      const kept = Math.max(0, 1 - (e - x) / (0.05 * x));
      const back = run(x, [[0, 0.0306], [500_000, 0.05], [1_000_000, 0.055], [1_500_000, 0.065], [2_100_000, 0.08], [2_600_000, 0.088], [3_100_000, 0.096], [3_600_000, 0.104], [4_100_000, 0.112], [5_100_000, 0.12], [6_100_000, 0.128], [7_100_000, 0.136], [8_100_000, 0.144], [9_100_000, 0.152], [10_100_000, 0.16]]);
      return Math.max(0, full - back * kept);
    },
    note: "New York taxes estates over about $7.35 million. Past 105% of that, the whole estate is taxed, not just the part above.",
  },
  OR: { kind: "estate", exemption: 1_000_000, tax: over([[0, 0.1], [500_000, 0.1025], [1_500_000, 0.105], [2_500_000, 0.11], [3_500_000, 0.115], [4_500_000, 0.12], [5_500_000, 0.13], [6_500_000, 0.14], [7_500_000, 0.15], [8_500_000, 0.16]]), note: "Oregon taxes the part of an estate above $1 million at 10% to 16%." },
  RI: { kind: "estate", exemption: 1_838_056, indexed: true, tax: (e, x) => Math.max(0, credit(e) - credit(x)), note: "Rhode Island taxes the part of an estate above about $1.8 million at up to 16%." },
  VT: { kind: "estate", exemption: 5_000_000, tax: over([[0, 0.16]]), note: "Vermont taxes the part of an estate above $5 million at 16%." },
  WA: { kind: "estate", exemption: 3_000_000, tax: over([[0, 0.1], [1_000_000, 0.14], [2_000_000, 0.15], [3_000_000, 0.16], [4_000_000, 0.18], [6_000_000, 0.19], [7_000_000, 0.195], [9_000_000, 0.2]]), note: "Washington taxes the part of an estate above $3 million at 10% to 20%." },
  PA: { kind: "inheritance", exemption: 0, tax: over([[0, 0.045]]), note: "Pennsylvania taxes what children inherit at 4.5%, from the first dollar." },
  NE: { kind: "inheritance", exemption: 100_000, tax: over([[0, 0.01]]), note: "Nebraska taxes what each child inherits above $100,000 at 1%." },
};

export interface EstateTax {
  /** What's counted: accounts plus the home, less what's owed. */
  estate: number;
  federal: number;
  federalExemption: number;
  state: number;
  stateExemption: number;
  stateKind: "estate" | "inheritance" | null;
  total: number;
}

/** `couple` = a spouse died earlier, leaving their unused federal amount. */
export function estateTax(estate: number, state: StateCode | undefined, priceLevel: number, couple: boolean): EstateTax {
  const e = Math.max(0, estate);
  const rule = ESTATE_RULES[state ?? "IL"];
  const stateExemption = rule ? rule.exemption * (rule.indexed ? priceLevel : 1) * (rule.portable && couple ? 2 : 1) : 0;
  const stateTax = rule ? rule.tax(e, stateExemption) : 0;
  const federalExemption = FEDERAL_ESTATE_EXEMPTION * priceLevel * (couple ? 2 : 1);
  // State tax paid comes off the estate before the federal tax.
  const federal = FEDERAL_ESTATE_RATE * Math.max(0, e - stateTax - federalExemption);
  return { estate: e, federal, federalExemption, state: stateTax, stateExemption, stateKind: rule?.kind ?? null, total: stateTax + federal };
}
