/**
 * AUDIT PROBE — rules that apply to some households, against answers worked out by hand:
 * the spousal benefit, the survivor's check, the joint-life RMD table, money
 * taken before 59½ (IRA, 401(k), Roth), payroll tax, and a survivor's pension.
 *
 * Run: npx tsx scripts/_audit_rules.mts
 */
import type { Account, Household, Person } from "../lib/accounts.ts";
import { earlyShare, reaches59Half, earlyCostOf } from "../lib/earlyWithdrawal.ts";
import { computeRmd, planYear, type StrategyId } from "../lib/optimizer.ts";
import { projectLifetime, type ProjectionAssumptions } from "../lib/projection.ts";
import { fullBenefit, fullRetirementAge, spousalFactor, ssInYear, ssPlanFor, survivorBase } from "../lib/socialSecurity.ts";
import { uniformLifetimeFactor } from "../lib/tax/constants.ts";
import { jointLifeFactor } from "../lib/tax/jointLife.ts";
import { payrollTax } from "../lib/tax/payroll.ts";

let fails = 0;
let n = 0;
const near = (a: number, b: number, tol = 1) => Math.abs(a - b) <= tol;
const is = (label: string, got: number, want: number, tol = 1) => {
  n++;
  if (!near(got, want, tol)) fails++, console.log(`FAIL ${label}: got ${got}, want ${want}`);
};
const yes = (label: string, ok: boolean, info: unknown = "") => {
  n++;
  if (!ok) fails++, console.log(`FAIL ${label} ${info}`);
};
const Y = new Date().getFullYear();
const P = (birthYear: number, pia: number, claim: number, more: Partial<Person> = {}): Person =>
  ({ label: "A", birthYear, socialSecurityAnnual: pia, ssClaimAge: claim, ...more }) as Person;
const H = (self: Person, spouse: Person, accounts: Partial<Account>[], more: Partial<Household> = {}): Household =>
  ({ self, spouse, pensionAnnual: 0, annualSpending: 60_000, brokerageDividendsAnnual: 0, state: "none", accounts: accounts.map((a, i) => ({ id: `${i}`, label: `${i}`, owner: "self", balance: 0, kind: "traditional_ira", ...a })), ...more }) as Household;
const assume: ProjectionAssumptions = { strategy: "smart", bracketTarget: 0.12, returnRate: 0.05, inflationRate: 0, endAge: 95, convert: null, survivor: null };
const plan = (h: Household, year = Y, strategy: StrategyId = "smart", more = {}) => planYear(h, { strategy, bracketTarget: 0.12, year, ...more });

// ── Spousal benefit ─────────────────────────────────────────────────────────
// Full retirement age 67. Worker's full amount $40,000 → half is $20,000.
is("spousal at 67 is all of it", spousalFactor(1965, 67), 1, 1e-9);
is("spousal at 70 isn't more", spousalFactor(1965, 70), 1, 1e-9);
is("spousal at 64 (36 months early) is 75%", spousalFactor(1965, 64), 0.75, 1e-9);
is("spousal at 62 (60 months early) is 65%", spousalFactor(1965, 62), 0.65, 1e-9);
is("no record, starting at 62: 32.5% of the worker's amount", fullBenefit({ self: P(1960, 40_000, 62), spouse: P(1960, 0, 62) }, "spouse").total, 13_000);
is("…at 67: 50%, whatever age the worker claimed", fullBenefit({ self: P(1960, 40_000, 62), spouse: P(1960, 0, 67) }, "spouse").total, 20_000);
is("worker waiting to 70 doesn't raise it", fullBenefit({ self: P(1960, 40_000, 70), spouse: P(1960, 0, 67) }, "spouse").total, 20_000);
is("own $12,000 at 67: topped up to $20,000", fullBenefit({ self: P(1960, 40_000, 67), spouse: P(1960, 12_000, 67) }, "spouse").total, 20_000);
is("own $12,000 at 62: 70% of own + 65% of the $8,000 top-up", fullBenefit({ self: P(1960, 40_000, 62), spouse: P(1960, 12_000, 62) }, "spouse").total, 8_400 + 5_200);
is("own over half: none", fullBenefit({ self: P(1960, 40_000, 67), spouse: P(1960, 21_000, 67) }, "spouse").spousal, 0);
is("the worker never gets one", fullBenefit({ self: P(1960, 40_000, 67), spouse: P(1960, 0, 67) }, "self").spousal, 0);
is("single: none", fullBenefit({ self: P(1960, 0, 67), spouse: P(1900, 40_000, 67) }, "self").total, 0);
{
  // Own check at 62; the top-up waits until the worker files at 70, when the recipient is 68.
  const h = { self: P(1960, 40_000, 70), spouse: P(1962, 6_000, 62) };
  const b = fullBenefit(h, "spouse");
  is("starts when the worker files, by then with no cut", b.spousal, 14_000);
  yes("start years", ssPlanFor(h, "spouse").startYear === 2024 && ssPlanFor(h, "spouse").spousalLater === 2030, JSON.stringify(ssPlanFor(h, "spouse")));
  is("only the own check before that", ssInYear(h, "spouse", 2028).amount, 4_200);
  is("both after", ssInYear(h, "spouse", 2032).amount, 18_200);
}
{
  const fra = fullRetirementAge(Y - 68);
  const h = H(P(Y - 68, 40_000, fra), P(Y - 68, 0, fra), [{ balance: 500_000 }]);
  is("the year's plan pays it", plan(h).fixed.socialSecurity, 60_000);
  is("…and reports whose it is", plan(h).fixed.spousalBy.spouse, 20_000);
  const r = projectLifetime(h, { ...assume, survivor: { firstDeathAge: 80, spendingFactor: 0.8, firstWho: "self" } }).rows;
  const after = r.find((x) => x.math.deceased);
  yes("widowed years exist", !!after);
  if (after) is("widowed: the larger check only, no top-up", after.socialSecurity, 40_000);
}

// ── Survivor's check ────────────────────────────────────────────────────────
is("died before claiming, at 63: the full amount", survivorBase(P(1960, 30_000, 70), 63).amount, 30_000);
is("died at 69 waiting for 70: 2 years of credits", survivorBase(P(1960, 30_000, 70), 69).amount, 34_800);
is("claimed at 62: at most 82.5% of the full amount", survivorBase(P(1960, 30_000, 62), 80).cap, 24_750);
is("claimed at 66: at most their own check (93.33%)", survivorBase(P(1960, 30_000, 66), 80).cap, 28_000);
is("claimed at 70: all of it", survivorBase(P(1960, 30_000, 70), 80).amount, 37_200);

// ── Joint-life RMD table ────────────────────────────────────────────────────
const old = (more: Partial<Person>, gap: number) => H(P(Y - 75, 0, 70, more), P(Y - 75 + gap, 0, 70), [{ balance: 1_000_000 }]);
is("75 and 60, only beneficiary: ÷ 28.3", computeRmd(old({ spouseOnlyBeneficiary: true }, 15), Y).total, 1_000_000 / 28.3);
is("not answered: the standard ÷ 24.6", computeRmd(old({}, 15), Y).total, 1_000_000 / 24.6);
is("exactly 10 years: the standard table", computeRmd(old({ spouseOnlyBeneficiary: true }, 10), Y).total, 1_000_000 / 24.6);
for (let a = 73; a <= 100; a++)
  for (let s = 40; s < a - 10; s++) {
    yes(`joint ${a}/${s} is never a bigger RMD`, jointLifeFactor(a, s) >= uniformLifetimeFactor(a), jointLifeFactor(a, s));
    if (s > 40) yes(`joint ${a}/${s} falls with the spouse's age`, jointLifeFactor(a, s) <= jointLifeFactor(a, s - 1));
  }

// ── Before 59½ ──────────────────────────────────────────────────────────────
is("born January: 59½ in July of the year they turn 59", reaches59Half({ birthYear: 1970, birthMonth: 1 }).month, 7);
yes("born September: March of the year they turn 60", reaches59Half({ birthYear: 1970, birthMonth: 9 }).year === 2030 && reaches59Half({ birthYear: 1970, birthMonth: 9 }).month === 3);
is("half of that year for a January birthday", earlyShare({ birthYear: 1970, birthMonth: 1 }, 2029), 7 / 12, 1e-9);
is("none the year after", earlyShare({ birthYear: 1970, birthMonth: 1 }, 2030), 0, 1e-9);
const young = (accts: Partial<Account>[], more: Partial<Household> = {}) => H(P(Y - 55, 0, 67), P(1900, 0, 67), accts, more);
{
  const p = plan(young([{ balance: 900_000 }]));
  is("IRA at 55: 10% of what's taken", p.early!.penalty, p.withdrawals.pretax * 0.1);
  is("spending is still met after the penalty", p.netCash, 60_000, 5);
  is("the penalty is in the federal tax", p.tax.federalTax, p.tax.ordinaryTax + p.early!.penalty);
  yes("401(k) marked exempt: none", plan(young([{ kind: "traditional_401k", balance: 900_000, noEarlyPenalty: true }])).early === null);
  yes("government 457(b): none", plan(young([{ kind: "govt_457b", balance: 900_000 }])).early === null);
  yes("at 61: none", plan(H(P(Y - 61, 0, 67), P(1900, 0, 67), [{ balance: 900_000 }])).early === null);
  const both = plan(young([{ balance: 900_000 }, { kind: "traditional_401k", balance: 900_000, noEarlyPenalty: true }]));
  yes("the exempt account goes first", both.early === null && both.withdrawals.pretax > 0);
  yes("savings go before penalized money", plan(young([{ balance: 900_000 }, { kind: "cash", balance: 200_000 }])).early === null);
  const conv = plan(young([{ balance: 900_000 }, { kind: "cash", balance: 400_000 }]), Y, "smart", { conversion: { mode: "fixed", amount: 50_000 } });
  yes("a conversion itself isn't penalized", conv.conversion > 49_999 && conv.early === null, conv.conversion);
}
{
  const cost = (accts: Partial<Account>[], draw: number, year = Y) => earlyCostOf(young(accts), year, [])!(0, draw);
  const roth = { kind: "roth_ira" as const, balance: 100_000, rothPutIn: 30_000, rothConversions: [{ year: Y - 6, amount: 20_000 }, { year: Y - 2, amount: 25_000 }] };
  is("Roth: what was put in is free", cost([roth], 30_000).penalty, 0, 0.01);
  is("…then a 6-year-old conversion is free", cost([roth], 50_000).penalty, 0, 0.01);
  is("…then a 2-year-old one costs 10%, no tax", cost([roth], 60_000).penalty, 1_000, 0.01);
  is("…which isn't income", cost([roth], 60_000).rothTaxable, 0, 0.01);
  is("…then growth: 10% of $30,000", cost([roth], 80_000).penalty, 3_000, 0.01);
  is("…of which $5,000 is income", cost([roth], 80_000).rothTaxable, 5_000, 0.01);
}

// ── Payroll tax ─────────────────────────────────────────────────────────────
is("$100,000 paycheck: 7.65%", payrollTax([{ wages: 100_000 }], "single").total, 7_650, 0.01);
is("$250,000 single: capped, plus 0.9% over $200,000", payrollTax([{ wages: 250_000 }], "single").total, 184_500 * 0.062 + 250_000 * 0.0145 + 450, 0.01);
is("$250,000 couple: the 0.9% doesn't start", payrollTax([{ wages: 150_000 }, { wages: 100_000 }], "mfj").extraMedicare, 0, 0.01);
is("self-employed $100,000", payrollTax([{ wages: 100_000, selfEmployed: true }], "single").total, 14_129.55, 0.01);
is("…half is deducted", payrollTax([{ wages: 100_000, selfEmployed: true }], "single").seDeduction, 7_064.775, 0.01);

// ── The pension after one passes ────────────────────────────────────────────
for (const [share, want] of [[undefined, 30_000], [0.5, 15_000], [0, 0]] as const) {
  const h = H(P(Y - 74, 30_000, 70), P(Y - 72, 20_000, 70), [{ balance: 2_000_000 }], { pensionAnnual: 30_000, pensionSurvivorShare: share });
  const rows = projectLifetime(h, { ...assume, survivor: { firstDeathAge: 80, spendingFactor: 0.8, firstWho: "self" } }).rows;
  const w = rows.find((r) => r.math.deceased);
  yes(`survivor years exist (${share})`, !!w);
  if (w) is(`pension continuing at ${share ?? "unanswered"}`, w.math.pension, want);
}

console.log(fails ? `\n${fails} of ${n} FAILED` : `\nALL ${n} PASS`);
process.exit(fails ? 1 : 0);
