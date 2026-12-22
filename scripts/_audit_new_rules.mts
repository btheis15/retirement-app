/**
 * AUDIT — estate tax, home sales, long-term care, marketplace insurance, after-tax
 * IRA money, new Roths and SIMPLE IRAs, former and late spouses, and law tests.
 * Each expected value is worked out here from the published rule, not read back
 * from the code being checked.
 *
 * Run: npx tsx scripts/_audit_new_rules.mts
 */
import { activeAssumptions, yearPlanFor, yearPlanParams } from "../lib/planContext.ts";
import { projectLifetime } from "../lib/projection.ts";
import { planYear } from "../lib/optimizer.ts";
import { DEFAULT_SETTINGS, type PlannerSettings } from "../lib/defaults.ts";
import type { Account, Household } from "../lib/accounts.ts";
import { estateTax } from "../lib/tax/estate.ts";
import { acaCredit, careInYear, marketplaceMonths } from "../lib/health.ts";
import { owedIn, saleOf } from "../lib/home.ts";
import { formerBenefit, fullBenefit } from "../lib/socialSecurity.ts";
import { moneyOutOf } from "../lib/earlyWithdrawal.ts";
import { computeTaxes } from "../lib/tax/engine.ts";
import { iraFree } from "../lib/tax/state.ts";

let checks = 0;
let fails = 0;
const ok = (label: string, cond: boolean, info = "") => {
  checks++;
  if (!cond) {
    fails++;
    console.log(`FAIL ${label} ${info}`);
  }
};
const near = (label: string, got: number, want: number, tol = 1) => ok(label, Math.abs(got - want) <= tol, `got ${got.toFixed(2)}, want ${want.toFixed(2)}`);
const Y = new Date().getFullYear();
const S: PlannerSettings = { ...DEFAULT_SETTINGS, useConversions: false, survivorModel: false };

// ─── Estate tax: published amounts ───────────────────────────────────────────
near("IL $5M", estateTax(5e6, "IL", 1, false).state, 285_714);
near("IL $6M", estateTax(6e6, "IL", 1, false).state, 456_071);
near("IL $4M", estateTax(4e6, "IL", 1, false).state, 0);
near("MA $3M", estateTax(3e6, "MA", 1, false).state, 82_400);
near("NY $8M (past the cliff, all of it is taxed)", estateTax(8e6, "NY", 1, false).state, 773_200);
near("OR $2.5M", estateTax(2.5e6, "OR", 1, false).state, 50_000 + 0.1025 * 1e6);
near("WA $5M", estateTax(5e6, "WA", 1, false).state, 240_000);
near("MN $4M", estateTax(4e6, "MN", 1, false).state, 130_000);
near("PA $1M", estateTax(1e6, "PA", 1, false).state, 45_000);
near("TX $20M: no state tax", estateTax(20e6, "TX", 1, false).state, 0);
near("federal, one person $40M", estateTax(40e6, "TX", 1, false).federal, 0.4 * 25e6);
near("federal, a couple $40M", estateTax(40e6, "TX", 1, true).federal, 0.4 * 10e6);
near("federal exemption rises with prices", estateTax(40e6, "TX", 2, false).federal, 0.4 * 10e6);

// ─── Marketplace credit (2026) ───────────────────────────────────────────────
near("poverty line for two", acaCredit({ price: 1, size: 2 }, 0).poverty, 21_150);
near("credit at 400% exactly", acaCredit({ price: 24_000, size: 2 }, 84_600).credit, 24_000 - 0.0996 * 84_600);
near("one dollar over: gone", acaCredit({ price: 24_000, size: 2 }, 84_601).credit, 0);
near("credit at 200%", acaCredit({ price: 24_000, size: 1 }, 31_300).credit, 24_000 - 0.066 * 31_300);
ok("covers until the birthday month", marketplaceMonths({ birthYear: Y - 65, birthMonth: 4, marketplaceMonthly: 1 } as never, Y) === 3);
{
  // Social Security counts even where it isn't taxed.
  const t = computeTaxes({ otherOrdinaryIncome: 0, preTaxWithdrawals: 20_000, socialSecurity: 30_000, qualifiedDividends: 0, longTermGains: 0, taxableInterest: 0, num65Plus: 0, state: "none", marketplace: { price: 20_000, size: 2 } } as never);
  near("credit income = AGI + untaxed Social Security", t.aca!.income, 50_000);
}

// ─── Households ──────────────────────────────────────────────────────────────
const acct = (id: string, kind: Account["kind"], balance: number, more: Partial<Account> = {}): Account => ({ id, label: id, kind, owner: "self", balance, ...more });
const solo = (age: number, accounts: Account[], more: Partial<Household> = {}): Household => ({
  self: { label: "Pat", birthYear: Y - age, socialSecurityAnnual: 24_000, ssClaimAge: 67 },
  spouse: { label: "", birthYear: 1900, socialSecurityAnnual: 0, ssClaimAge: 67 },
  pensionAnnual: 0, annualSpending: 60_000, brokerageDividendsAnnual: 0, state: "TX", accounts, ...more,
});

// The plan keeps income under the insurance cutoff when other money can cover it.
{
  const h = solo(62, [acct("ira", "traditional_ira", 900_000), acct("cash", "cash", 400_000)], { annualSpending: 90_000, self: { label: "Pat", birthYear: Y - 62, socialSecurityAnnual: 24_000, ssClaimAge: 67, marketplaceMonthly: 1_200 } });
  const p = yearPlanFor(h, { ...S, strategy: "smart" }, Y, null);
  near("insurance is added to spending", p.spendingTarget, 90_000 + 14_400);
  ok("income stays under the cutoff", p.tax.aca!.income <= p.tax.aca!.cutoff && p.tax.aca!.credit > 0, JSON.stringify(p.tax.aca));
  near("the credit lowers the federal tax", p.tax.federalTax, p.tax.ordinaryTax + p.tax.capitalGainsTax + p.tax.niit - p.tax.aca!.credit);
  const all = yearPlanFor(h, { ...S, strategy: "smart", useConversions: true, convertMode: "recommended" }, Y, { futureRate: 0.12 });
  ok("a recommended conversion doesn't lose the credit by a hair", all.conversion < 1 || all.tax.aca!.credit > 0 || all.tax.aca!.income > all.tax.aca!.cutoff * 1.2, `${all.conversion} ${JSON.stringify(all.tax.aca)}`);
}

// Long-term care.
{
  const care = { annual: 100_000, startAge: 80, years: 2, insuranceAnnual: 30_000 };
  const p = { birthYear: Y - 80, care } as never;
  near("care, with prices up 10%", careInYear(p, Y + 1, 1.1).cost, 110_000);
  near("no care after it ends", careInYear(p, Y + 2).cost, 0);
  const h = solo(80, [acct("ira", "traditional_ira", 2_000_000)], { self: { label: "Pat", birthYear: Y - 80, socialSecurityAnnual: 24_000, ssClaimAge: 67, care } });
  const y = yearPlanFor(h, S, Y, null);
  near("care, less insurance, joins the spending", y.spendingTarget, 60_000 + 70_000);
  near("medical deduction = cost above 7.5% of AGI", y.tax.medicalDeduction, Math.max(0, 70_000 - 0.075 * y.tax.agi));
  const life = projectLifetime(h, activeAssumptions(S));
  near("only in the years chosen", life.rows.filter((r) => r.math.health.total > 0.5).length, 2, 0);
}

// Home sale.
{
  const home = { value: 1_000_000, owed: 100_000, paidOffYear: Y + 10, basis: 200_000, saleYear: Y, nextHome: 300_000 };
  near("loan paid down evenly", owedIn(home, Y + 5, Y), 50_000);
  const s = saleOf(home, 1_000_000, 100_000, 1, "single");
  near("to savings", s.toSavings, 540_000);
  near("taxable gain", s.taxableGain, 1_000_000 - 60_000 - 200_000 - 250_000);
  near("a couple's exclusion", saleOf(home, 1_000_000, 0, 1, "mfj").taxableGain, 240_000);
  const h = solo(70, [acct("ira", "traditional_ira", 500_000), acct("cash", "cash", 300_000)], { home });
  const kept = { ...h, home: { ...home, saleYear: undefined } };
  const [a, b] = [h, kept].map((x) => projectLifetime(x, { ...activeAssumptions(S), returnRate: 0 } as never));
  const plan = yearPlanFor(h, S, Y, null);
  near("the gain is on that year's return", plan.income.homeGain, 490_000);
  near("savings go up by the sale, less the tax on it", a.rows[0].endTotal - b.rows[0].endTotal, 540_000 - (a.rows[0].tax - b.rows[0].tax) - (a.rows[0].irmaa - b.rows[0].irmaa));
  near("a one-time gain doesn't stand in for past income", plan.irmaaIncome, plan.tax.magi - 490_000);
  const n = b.rows.length;
  near("kept: it grows with prices", b.endingHome, 1_000_000 * Math.pow(1 + S.inflationRate, n), 5);
  near("the estate counts it", b.endingEstateTax.estate, b.endingEstate + b.endingHome);
}

// After-tax IRA money comes out pro rata, per person, and is used up.
{
  const h = solo(70, [acct("a", "traditional_ira", 300_000, { afterTax: 60_000 }), acct("b", "rollover_401k", 300_000, { label: "Rollover IRA" }), acct("k", "traditional_401k", 400_000)]);
  const out = moneyOutOf(h, Y, []);
  const x = out(120_000, 0);
  ok("a 401(k) isn't part of the IRA pool", Math.abs(x.split.afterTax.self - 0.1 * x.split.ira.self) < 0.5, JSON.stringify(x.split));
  near("IRA and plan add to the withdrawal", x.split.ira.self + x.split.plan.self, 120_000);
  const only = moneyOutOf(solo(70, [acct("a", "traditional_ira", 300_000, { afterTax: 60_000 })]), Y, [])(50_000, 0, 40_000);
  near("a conversion shares it too", only.split.afterTax.self, 0.2 * 90_000);
  const p = projectLifetime(solo(70, [acct("a", "traditional_ira", 600_000, { afterTax: 100_000 })], { annualSpending: 90_000 }), activeAssumptions(S));
  const used = p.rows.reduce((t, r) => t + r.detail!.plan.income.afterTaxIra, 0);
  near("never more tax-free than was put in", used + p.endingAfterTaxIra, 100_000, 5);
}

// SIMPLE IRA: 25% in the first two years, 10% after, nothing from 59½.
{
  const pen = (age: number, since: number) => moneyOutOf(solo(age, [acct("s", "simple_ira", 100_000, { simpleSince: since })]), Y, [])(40_000, 0).early?.penalty ?? 0;
  near("first two years: 25%", pen(50, Y), 10_000);
  near("later: 10%", pen(50, Y - 5), 4_000);
  near("past 59½: none", pen(63, Y), 0);
}

// A Roth's five-year clock past 59½.
{
  const roth = (since: number | undefined) => moneyOutOf(solo(65, [acct("r", "roth_ira", 100_000, { rothPutIn: 30_000, rothSince: since })]), Y, [])(0, 50_000).early;
  near("under five years: growth is taxed", roth(Y - 2)?.rothTaxable ?? 0, 20_000);
  near("but not penalized", roth(Y - 2)?.penalty ?? 0, 0);
  near("five years on: tax-free", roth(Y - 5)?.rothTaxable ?? 0, 0);
  near("not entered: treated as past it", roth(undefined)?.rothTaxable ?? 0, 0);
}

// A former or late spouse's record.
{
  const who = (former: object, own = 6_000, claim = 67) => ({ self: { label: "Pat", birthYear: 1962, socialSecurityAnnual: own, ssClaimAge: claim, former }, spouse: { label: "", birthYear: 1900, socialSecurityAnnual: 0, ssClaimAge: 67 } }) as never;
  near("divorced: half of theirs, less your own", formerBenefit(who({ kind: "divorced", annual: 40_000, birthYear: 1960 }))!.annual, 14_000);
  near("divorced, at 62: 35% less", formerBenefit(who({ kind: "divorced", annual: 40_000, birthYear: 1950 }, 0, 62))!.annual, 20_000 * 0.65);
  near("widowed at full retirement age: all of theirs", fullBenefit(who({ kind: "died", annual: 30_000, birthYear: 1960, startAge: 67 }), "self").total, 30_000);
  near("widowed at 60: 71.5%", formerBenefit(who({ kind: "died", annual: 30_000, birthYear: 1960, startAge: 60 }, 0))!.whole, 30_000 * 0.715);
  near("your own is larger: nothing added", formerBenefit(who({ kind: "divorced", annual: 10_000, birthYear: 1960 }, 24_000))?.annual ?? 0, 0);
}

// Law tests.
{
  const h = solo(72, [acct("ira", "traditional_ira", 1_500_000)], { annualSpending: 90_000 });
  const law = { taxUp: 0.2, taxFrom: Y, ssCut: 0.25, ssFrom: Y };
  const params = { ...yearPlanParams(h, S, Y), pretaxDraw: 90_000 };
  const [a, b] = [planYear(h, params), planYear(h, { ...params, law: { rateFactor: 1.2, ssFactor: 1 } })];
  near("20% higher rates, same income: 20% more tax", b.tax.ordinaryTax, 1.2 * a.tax.ordinaryTax, 1);
  const cut = yearPlanFor(h, { ...S, law }, Y, null);
  near("Social Security cut by a quarter", cut.fixed.socialSecurity, 0.75 * a.fixed.socialSecurity);
  const later = projectLifetime(h, activeAssumptions({ ...S, law: { ssCut: 0.25, ssFrom: Y + 5 } }));
  const now = projectLifetime(h, activeAssumptions(S));
  near("nothing before the year it starts", later.rows[4].socialSecurity, now.rows[4].socialSecurity);
  near("the cut from that year on", later.rows[5].socialSecurity, 0.75 * now.rows[5].socialSecurity);
}

// States that leave IRA money alone (the notes and advice go by this).
for (const s of ["IL", "PA", "MS", "IA", "FL"] as const) ok(`${s} leaves IRA money alone`, iraFree(s));
for (const s of ["CA", "NY", "OH", "GA"] as const) ok(`${s} taxes IRA money`, !iraFree(s));

console.log(`${checks} checks, ${fails} failed`);
if (fails) process.exit(1);
