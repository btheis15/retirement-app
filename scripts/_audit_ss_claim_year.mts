/**
 * AUDIT — Social Security in the year a person starts claiming.
 *
 * Checks arrive only from the first check on: benefits are paid the month after
 * the month they're for; at 62 the first payable month is the one after the
 * birthday month, at 63+ (claiming at the birthday) the birthday month itself.
 * A known first-check month for the claim year overrides that; one for a
 * different year (a stale entry) is ignored. The year after is a full year.
 *
 * Run: npx tsx scripts/_audit_ss_claim_year.mts
 */
import { planYear } from "../lib/optimizer.ts";
import { adjustedAnnualBenefit, ssChecksInYear, ssFirstCheckMonth } from "../lib/socialSecurity.ts";
import type { Household, Person } from "../lib/accounts.ts";

let fails = 0;
const check = (name: string, cond: boolean, extra = "") => {
  if (!cond) fails++;
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${extra ? ` (${extra})` : ""}`);
};
const near = (a: number, b: number) => Math.abs(a - b) < 1;

const CY = 2030;
const person = (over: Partial<Person>): Person => ({ label: "You", birthYear: CY - 67, socialSecurityAnnual: 36_000, ssClaimAge: 67, ...over });
const ssIn = (p: Person, year: number) => {
  const hh = {
    self: p,
    spouse: { label: "Sp", birthYear: 1900, socialSecurityAnnual: 0, ssClaimAge: 67 },
    pensionAnnual: 0, annualSpending: 30_000, brokerageDividendsAnnual: 0, state: "IL",
    accounts: [{ id: "a", label: "IRA", kind: "traditional_ira", owner: "self", balance: 900_000 }],
  } as unknown as Household;
  return planYear(hh, { strategy: "smart", bracketTarget: 0.22, year, filingStatus: "single", conversion: null }).fixed.socialSecurity;
};

// Born March, claim at 67 → first check April → 9 checks.
{
  const p = person({ birthMonth: 3 });
  const full = adjustedAnnualBenefit(p.socialSecurityAnnual, p.birthYear, 67);
  check("born March, claim 67: first check April", ssFirstCheckMonth(p) === 4);
  check("…9 checks in the claim year", ssChecksInYear(p, CY) === 9);
  check("…engine pays 9/12 of the year", near(ssIn(p, CY), (full * 9) / 12), `${ssIn(p, CY).toFixed(0)} vs ${((full * 9) / 12).toFixed(0)}`);
  check("…full year after", near(ssIn(p, CY + 1), full));
  check("…nothing the year before", ssIn(p, CY - 1) === 0);
}
// Claim at 62, born March → first payable month April, paid May → 8 checks.
{
  const p = person({ birthYear: CY - 62, ssClaimAge: 62, birthMonth: 3 });
  check("born March, claim 62: 8 checks", ssChecksInYear(p, CY) === 8);
}
// Born November, claim 62 → first check January next year → 0 in the claim year.
{
  const p = person({ birthYear: CY - 62, ssClaimAge: 62, birthMonth: 11 });
  check("born November, claim 62: no checks in the claim year", ssChecksInYear(p, CY) === 0 && ssIn(p, CY) === 0);
  check("…full year after", ssChecksInYear(p, CY + 1) === 12);
}
// Known first check (October of the claim year) → 3 checks.
{
  const p = person({ birthMonth: 3, ssFirstCheck: { year: CY, month: 10 } });
  check("first check October: 3 checks", ssChecksInYear(p, CY) === 3);
  const stale = person({ birthMonth: 3, ssFirstCheck: { year: CY - 1, month: 10 } });
  check("a first-check month for another year is ignored", ssChecksInYear(stale, CY) === 9);
}
// No birth month → mid-year (June birthday, first check July) → 6 checks.
check("no birth month: 6 checks", ssChecksInYear(person({}), CY) === 6);
// Already claiming / a recalculated (fractional) claim age → full year.
check("past the claim year: 12", ssChecksInYear(person({ birthYear: CY - 70 }), CY) === 12);
check("fractional claim age (earnings-test recalculation): 12", ssChecksInYear(person({ ssClaimAge: 66.5, birthYear: CY - 67 }), CY) === 12);

if (fails) {
  console.log(`${fails} FAILURE(S)`);
  process.exit(1);
}
console.log("ALL PASS");
