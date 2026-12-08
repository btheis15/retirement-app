/**
 * AUDIT — the year's pace looks forward from the month the user says it is.
 *
 * Nothing is expected before the as-of month: what's left is spread over the
 * months left (counting that month), the tax still owed is split over the IRS
 * due dates still ahead (never one already past), the Social Security listed is
 * only the checks still to come, and what the user says is already paid or
 * withdrawn comes off. The to-do list's tax step follows the same dates.
 *
 * Run: npx tsx scripts/_audit_pace_asof.mts
 */
import { planYear } from "../lib/optimizer.ts";
import { buildYearPace } from "../lib/pace.ts";
import { buildChecklist } from "../lib/checklist.ts";
import type { Household } from "../lib/accounts.ts";

let fails = 0;
const check = (name: string, cond: boolean, extra = "") => {
  if (!cond) fails++;
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${extra ? ` (${extra})` : ""}`);
};
const near = (a: number, b: number, tol = 1) => Math.abs(a - b) < tol;

const CY = 2030;
const hh = (firstCheck?: number) =>
  ({
    self: { label: "Lee", birthYear: CY - 67, birthMonth: 3, socialSecurityAnnual: 36_000, ssClaimAge: 67, ...(firstCheck ? { ssFirstCheck: { year: CY, month: firstCheck } } : {}) },
    spouse: { label: "Cindy", birthYear: CY - 70, socialSecurityAnnual: 24_000, ssClaimAge: 67 },
    pensionAnnual: 0,
    annualSpending: 120_000,
    brokerageDividendsAnnual: 0,
    state: "IL",
    accounts: [
      { id: "a", label: "Lee IRA", kind: "traditional_ira", owner: "self", balance: 1_500_000 },
      { id: "b", label: "Cindy IRA", kind: "traditional_ira", owner: "spouse", balance: 600_000 },
      { id: "c", label: "Cash", kind: "cash", owner: "self", balance: 100_000 },
    ],
  }) as unknown as Household;

const h = hh(10); // Lee's first check: October
const plan = planYear(h, { strategy: "smart", bracketTarget: 0.22, year: CY, conversion: null });
const jan = new Date(CY, 0, 10);
const pace = (asOfMonth: number, extra: { taxPaid?: number; withdrawn?: number } = {}) =>
  buildYearPace(plan, h, { now: jan, asOfMonth, medicareEligible: true, ...extra });

// From January: the SS still to come is the whole year's payable SS.
{
  const p = pace(1);
  const ssTotal = p.ss.reduce((t, x) => t + x.totalLeft, 0);
  check("January: SS still to come = the year's SS", near(ssTotal, plan.fixed.socialSecurity), `${ssTotal.toFixed(0)} vs ${plan.fixed.socialSecurity.toFixed(0)}`);
  check("January: 12 months left", p.monthsLeft === 12 && !p.isPreview);
  const lee = p.ss.find((x) => x.who === "self")!;
  check("Lee starts in October: 3 checks, Oct–Dec", lee.checksLeft === 3 && lee.months === "Oct–Dec" && lee.startsThisYear);
  check("…late SS flagged for the annualized method", p.tax.lateIncome.some((t) => t.includes("Lee") && t.includes("October")));
  check("Cindy's full year: 12 checks", p.ss.find((x) => x.who === "spouse")!.checksLeft === 12);
}

// Every month: no retroactive asks.
for (let m = 1; m <= 12; m++) {
  const p = pace(m);
  const asOf = new Date(CY, m - 1, m === 1 ? 10 : 1);
  const paySum = p.tax.payments.reduce((t, x) => t + x.amount, 0);
  const ok =
    p.monthsLeft === 13 - m &&
    (p.tax.payments.length === 0 || near(paySum, p.tax.still)) &&
    p.tax.payments.every((x) => x.date >= asOf) &&
    near(p.tax.perMonth * p.monthsLeft, p.tax.still) &&
    p.items.every((it) => near(it.perMonth * p.monthsLeft, it.still) && near(it.still, it.annual)) &&
    p.ss.every((x) => x.checksLeft === Math.max(0, 13 - Math.max(m, x.firstMonth))) &&
    p.deadlines.every((d) => d.inDays >= 0);
  check(`as of month ${m}: all still-to-do, nothing before it`, ok, `payments ${p.tax.payments.map((x) => x.when).join(",")}`);
}

// December: one month left, one IRS date (Jan 15), 1 SS check each.
{
  const p = pace(12);
  check("December: tax still owed is due this month", near(p.tax.perMonth, p.tax.still));
  check("December: only the Jan 15 estimate is left", p.tax.payments.length === 1 && p.tax.payments[0].when === "Jan 15");
  check("December: one SS check left each", p.ss.every((x) => x.checksLeft === 1 && x.months === "Dec"));
  check("December is a preview when today is January", p.isPreview);
}

// June: Lee's checks haven't started → not counted as arriving now; November → they are.
{
  const june = pace(6);
  const nov = pace(11);
  const lee = june.ss.find((x) => x.who === "self")!;
  const cindy = june.ss.find((x) => x.who === "spouse")!;
  check("June: checks arriving now = Cindy's only", near(june.guaranteedMonthly, cindy.monthlyCheck));
  check("November: checks arriving now = both", near(nov.guaranteedMonthly, cindy.monthlyCheck + lee.monthlyCheck));
  check("June: payments Jun 15, Sep 15, Jan 15", june.tax.payments.map((x) => x.when).join(",") === "Jun 15,Sep 15,Jan 15");
}

// What the user says is done comes off.
{
  const p0 = pace(9);
  const p = pace(9, { taxPaid: 5_000, withdrawn: 20_000 });
  const tax = p.items.find((i) => i.tone === "tax")!;
  const draw = p.items.find((i) => i.label === "Withdraw from savings")!;
  check("tax paid comes off what's still owed", near(p.tax.still, Math.max(0, p0.tax.still - 5_000)) && tax.done === 5_000);
  check("withdrawn comes off what's still to take", near(draw.still, Math.max(0, draw.annual - 20_000)));
  const over = pace(9, { taxPaid: 10_000_000 });
  check("paid more than owed → nothing left, no payments", over.tax.still === 0 && over.tax.payments.length === 0);
}

// The to-do list's tax step uses the same remaining dates.
{
  const total = plan.tax.totalTax;
  const dec = buildChecklist(h, plan, { yearTaxTotal: total, now: jan, asOfMonth: 12 }).find((i) => i.kind === "tax")!;
  check("checklist (December): 'from December on'", dec.title.includes("from December on"), dec.title);
  check("checklist (December): no past due dates", !/Apr 15|Jun 15|Sep 15/.test(dec.detail) && (dec.deadline === "Jan 15" || dec.deadline === "with each withdrawal"), dec.deadline ?? "");
  const jan1 = buildChecklist(h, plan, { yearTaxTotal: total, now: jan }).find((i) => i.kind === "tax")!;
  check("checklist (January): all four dates", jan1.deadline === "with each withdrawal" || jan1.deadline === "Apr 15 · Jun 15 · Sep 15 · Jan 15", jan1.deadline ?? "");
  const paid = buildChecklist(h, plan, { yearTaxTotal: total, now: jan, asOfMonth: 9, taxPaid: total + 1 }).find((i) => i.kind === "tax")!;
  check("checklist: fully paid → 'paid for the year'", paid.title === "Tax: paid for the year" && paid.amount === 0);
  const part = buildChecklist(h, plan, { yearTaxTotal: total, now: jan, asOfMonth: 9, taxPaid: 2_000 }).find((i) => i.kind === "tax")!;
  check("checklist: part paid → the rest", near(part.amount ?? 0, total - 2_000), `${part.amount} vs ${total - 2_000}`);
}

console.log(fails ? `\n${fails} FAILURE(S)` : "\nAll pace checks pass.");
process.exit(fails ? 1 : 0);
