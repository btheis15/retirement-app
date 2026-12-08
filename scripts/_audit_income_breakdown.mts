/**
 * AUDIT — the "everything the IRS counts as income" breakdown is complete.
 *
 * For every archetype, several years, each withdrawal order, with and without
 * a conversion (paid each way), and both dividend modes, the YearPlan's income
 * parts must add up to AGI once the untaxed part of Social Security and
 * tax-exempt interest are taken out:
 *
 *   Σ income − (Social Security − taxable SS) − tax-exempt interest = AGI
 *
 * so the "Full income picture" can't leave out a kind of income again.
 *
 * Run: npx tsx scripts/_audit_income_breakdown.mts
 */
import { planYear } from "../lib/optimizer.ts";
import { archetypes, fmt } from "./audit-kit.mts";

let failures = 0;
let checked = 0;
const fail = (msg: string) => {
  failures++;
  if (failures <= 15) console.log("FAIL  " + msg);
};

const CY = new Date().getFullYear();
for (const { label, hh } of archetypes()) {
  for (const year of [CY, CY + 3, CY + 8, CY + 15]) {
    for (const strategy of ["smart", "conventional", "proportional"] as const) {
      for (const conv of [0, 40_000, 250_000]) {
        for (const src of ["outside", "cash", "withhold"] as const) {
          if (conv === 0 && src !== "outside") continue;
          for (const dividendMode of ["reinvest", "spend"] as const) {
            const yp = planYear(hh, {
              strategy, bracketTarget: 0.22, year, dividendMode,
              filingStatus: hh.spouse && hh.spouse.birthYear > 1900 ? "mfj" : "single",
              conversion: conv ? { mode: "fixed", amount: conv } : null,
              conversionTaxSource: src,
            } as any);
            checked++;
            const i = yp.income;
            const sum = Object.values(i as Record<string, number>).reduce((t, v) => t + v, 0);
            const agi = sum - (i.socialSecurity - yp.tax.taxableSocialSecurity) - i.taxExemptInterest;
            if (Math.abs(agi - yp.tax.agi) > 1)
              fail(`${label} | ${year} ${strategy} conv ${conv} ${src} ${dividendMode}: parts give ${fmt(agi)}, AGI ${fmt(yp.tax.agi)}`);
          }
        }
      }
    }
  }
}
console.log(`Years checked: ${checked}`);
if (failures) {
  console.log(`${failures} FAILURE(S)`);
  process.exit(1);
}
console.log("PASS  every year's income breakdown adds up to AGI");
