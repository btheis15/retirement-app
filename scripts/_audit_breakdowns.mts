/**
 * AUDIT PROBE — the "see the math" pop-ups (lib/breakdown.ts).
 *
 *  1. Every sum and table total in every pop-up adds up, for the household and
 *     for each spouse, for every year of every kind of household.
 *  2. The number a pop-up explains is the number the forecast shows.
 *  3. RMDs: each account = balance ÷ its own owner's divisor; none before the
 *     owner's age; none on Roth/brokerage/cash; accounts add to each person and
 *     the two people add to the household. Never less taken than required.
 *  4. Each account: start − withdrawn + converted + saved + growth = end, and
 *     next year starts where this one ended.
 *  5. The two spouses' views add to the household's.
 *  6. This year's stand-alone plan and the forecast's first year agree by account.
 *  7. The account-by-account schedules (what to roll over, which RMD to take), the
 *     to-do list and "the next few years" name the same accounts and amounts.
 *
 * Run: npx tsx scripts/_audit_breakdowns.mts
 */
import { projectLifetime, yearDetailOf } from "../lib/projection.ts";
import { activeAssumptions, yearPlanFor } from "../lib/planContext.ts";
import { DEFAULT_SETTINGS, type PlannerSettings } from "../lib/defaults.ts";
import { ACCOUNT_KIND_META, type Household, spouseIsReal } from "../lib/accounts.ts";
import { rmdStartAge, uniformLifetimeFactor } from "../lib/tax/constants.ts";
import { jointLifeFactor } from "../lib/tax/jointLife.ts";
import { syncHouseholdDividends } from "../lib/dividends.ts";
import { accountSchedule, breakdownErrors, compareBreakdown, lifeBreakdown, oddsBreakdown, savingsBreakdown, YEAR_TOPICS, yearBreakdown, type LifeTopic, type View } from "../lib/breakdown.ts";
import { rmdPoolText } from "../lib/yearDetail.ts";
import { buildChecklist } from "../lib/checklist.ts";
import { buildActionPlan } from "../lib/actionPlan.ts";
import { archetypes } from "./audit-kit.mts";

let checks = 0;
let fails = 0;
const ok = (label: string, cond: boolean, info = "") => {
  checks++;
  if (!cond && fails++ < 40) console.log(`FAIL ${label} ${info}`);
};
const near = (a: number, b: number, tol = 1.5) => Math.abs(a - b) <= tol;
const Y = new Date().getFullYear();

const many = (self: number, spouse: number, more: Partial<Household> = {}): Household => ({
  self: { label: "Tom", birthYear: self, socialSecurityAnnual: 38000, ssClaimAge: 70 },
  spouse: { label: "Ann", birthYear: spouse, socialSecurityAnnual: 21000, ssClaimAge: 67 },
  pensionAnnual: 12000, annualSpending: 150000, brokerageDividendsAnnual: 9000, ordinaryDividendsAnnual: 2000, taxableInterestAnnual: 3000,
  accounts: [
    { id: "a", label: "Tom IRA", kind: "traditional_ira", owner: "self", balance: 900000 },
    { id: "a2", label: "Old rollover IRA", kind: "rollover_401k", owner: "self", balance: 250000 },
    { id: "a3", label: "Work 401k", kind: "traditional_401k", owner: "self", balance: 600000 },
    { id: "b", label: "Ann IRA", kind: "traditional_ira", owner: "spouse", balance: 400000 },
    { id: "b2", label: "Ann 403b", kind: "traditional_403b", owner: "spouse", balance: 300000 },
    { id: "r", label: "Tom Roth", kind: "roth_ira", owner: "self", balance: 150000 },
    { id: "br", label: "Joint brokerage", kind: "brokerage", owner: "self", balance: 500000, costBasis: 300000 },
    { id: "c", label: "Savings", kind: "cash", owner: "spouse", balance: 120000 },
  ],
  ...more,
} as Household);

const houses: [string, Household][] = [
  ["both-RMD", many(Y - 76, Y - 74)],
  ["one-RMD", many(Y - 74, Y - 62)],
  ["wife-first", many(Y - 66, Y - 73)],
  ["pre-RMD", many(Y - 63, Y - 60)],
  ["under-59", many(Y - 57, Y - 55, { annualSpending: 90000 })],
  ["under-59-roth", many(Y - 56, Y - 54, { annualSpending: 160000, accounts: [{ id: "i", label: "IRA", kind: "traditional_ira", owner: "self", balance: 300000 }, { id: "k", label: "Old 401k", kind: "traditional_401k", owner: "spouse", balance: 200000, noEarlyPenalty: true }, { id: "r1", label: "Roth", kind: "roth_ira", owner: "self", balance: 900000, rothPutIn: 100000 }, { id: "r2", label: "Ann Roth", kind: "roth_ira", owner: "spouse", balance: 400000 }] } as Partial<Household>)],
  ["much-younger", many(Y - 76, Y - 57, { self: { label: "Tom", birthYear: Y - 76, socialSecurityAnnual: 38000, ssClaimAge: 70, spouseOnlyBeneficiary: true }, spouse: { label: "Ann", birthYear: Y - 57, socialSecurityAnnual: 0, ssClaimAge: 62 } } as Partial<Household>)],
  ["no-record-spouse", many(Y - 66, Y - 61, { self: { label: "Tom", birthYear: Y - 66, socialSecurityAnnual: 40000, ssClaimAge: 70 }, spouse: { label: "Ann", birthYear: Y - 61, birthMonth: 9, socialSecurityAnnual: 6000, ssClaimAge: 63 }, pensionSurvivorShare: 0.5 } as Partial<Household>)],
  ["self-employed", many(Y - 63, Y - 62, { self: { label: "Tom", birthYear: Y - 63, socialSecurityAnnual: 40000, ssClaimAge: 62, work: { annualWages: 210000, lastWorkYear: Y + 3, selfEmployed: true } }, spouse: { label: "Ann", birthYear: Y - 62, socialSecurityAnnual: 0, ssClaimAge: 62, work: { annualWages: 90000, lastWorkYear: Y + 1 } } } as Partial<Household>)],
  ["runs-short", many(Y - 70, Y - 68, { annualSpending: 420000 })],
  ["single", many(Y - 74, 1900)],
  ["working", many(Y - 64, Y - 63, { self: { label: "Tom", birthYear: Y - 64, socialSecurityAnnual: 38000, ssClaimAge: 63, work: { annualWages: 90000, lastWorkYear: Y + 2 } }, otherIncome: [{ id: "x", kind: "rental", annual: 14000 }, { id: "y", kind: "annuity", annual: 6000 }] } as Partial<Household>)],
  ...archetypes().map((a: { label: string; hh: Household }) => [a.label, a.hh] as [string, Household]),
].map(([n, h]) => [n as string, syncHouseholdDividends(h as Household)] as [string, Household]);

const base: PlannerSettings = { ...DEFAULT_SETTINGS, useConversions: true };
const variants: [string, PlannerSettings][] = [
  ["recommended", base],
  ["fill+cash", { ...base, convertMode: "fillBracket", conversionTaxSource: "cash" }],
  ["withhold+spend-div", { ...base, convertMode: "fillBracket", conversionTaxSource: "withhold", dividendMode: "spend" }],
  ["none+brokerage-first", { ...base, useConversions: false, strategy: "conventional" }],
];

for (const [hn, h] of houses)
  for (const [vn, s] of variants) {
    const tag = `${hn}/${vn}`;
    const couple = spouseIsReal(h);
    const p = projectLifetime(h, activeAssumptions(s));
    const views: View[] = couple ? ["both", "self", "spouse"] : ["both"];
    const ends = new Map<string, number>();
    for (const r of p.rows) {
      const d = r.detail!;
      const t = `${tag} ${r.year}`;
      ok(`${t} has detail`, !!d);
      const shown = { rmd: r.rmd, withdrawals: r.fromPretax + r.fromTaxable + r.fromRoth, conversion: r.conversion, tax: r.tax, spending: r.spendingTarget, ss: r.socialSecurity, medicare: r.irmaa, accounts: r.endTotal };
      for (const topic of YEAR_TOPICS) {
        const whole = yearBreakdown(topic, d, h);
        ok(`${t} ${topic} = shown`, near(whole.value ?? 0, shown[topic]), `${whole.value} vs ${shown[topic]}`);
        const by: number[] = [];
        for (const v of views) {
          const b = v === "both" ? whole : yearBreakdown(topic, d, h, v);
          const errs = breakdownErrors(b, 1.5);
          ok(`${t} ${topic} ${v} adds up`, errs.length === 0, errs.join(" | "));
          if (v !== "both" && d.deceased !== v) by.push(b.value ?? 0);
        }
        if (couple && ["rmd", "withdrawals", "conversion", "ss", "medicare", "accounts"].includes(topic))
          ok(`${t} ${topic}: spouses add to the household`, near(by.reduce((a, b) => a + b, 0), shown[topic], 2), `${by} vs ${shown[topic]}`);
      }
      for (const a of d.accounts) {
        ok(`${t} ${a.label} rolls forward`, near(a.start - a.withdrawn + a.converted + a.saved + a.growth, a.end));
        ok(`${t} ${a.label} starts where it ended`, near(ends.get(a.id) ?? a.start, a.start));
        ends.set(a.id, a.end);
        const who = d.people[a.owner];
        const age = r.year - who.birthYear;
        const want = ACCOUNT_KIND_META[a.kind].hasRmd && age >= rmdStartAge(who.birthYear) ? a.start / (who.spouseOnlyBeneficiary && !d.deceased ? jointLifeFactor(age, r.year - d.people[a.owner === "self" ? "spouse" : "self"].birthYear) : uniformLifetimeFactor(age)) : 0;
        ok(`${t} ${a.label} RMD`, near(a.rmd, want, 0.5), `${a.rmd} vs ${want}`);
        ok(`${t} ${a.label} takes at least its RMD`, a.withdrawn >= a.rmd - 1, `${a.withdrawn} < ${a.rmd}`);
        if (d.deceased) ok(`${t} ${a.label} belongs to the survivor`, a.owner !== d.deceased);
      }
    }
    const life: [LifeTopic, number][] = [["lifetimeTax", p.lifetimeTax], ["estate", p.endingEstateAfterTax], ["conversionYears", p.totalConverted], ["medicareYears", p.lifetimeIrmaa], ["rmdYears", p.peakRmd]];
    for (const [topic, shown] of life)
      for (const v of views) {
        const b = lifeBreakdown(topic, p, h, s.heirTaxRate, v);
        const errs = breakdownErrors(b, 2);
        ok(`${tag} ${topic} ${v} adds up`, errs.length === 0, errs.join(" | "));
        if (v === "both") ok(`${tag} ${topic} = shown`, near(b.value ?? 0, shown, 2), `${b.value} vs ${shown}`);
      }
    for (const v of views) ok(`${tag} savings ${v}`, breakdownErrors(savingsBreakdown(h, v)).length === 0);
    for (const v of views)
      for (const [f, shown] of [["converted", v === "both" ? p.totalConverted : p.rows.reduce((n, r) => n + r.math.conversionBy[v], 0)], ["rmd", p.rows.reduce((n, r) => n + (v === "both" ? r.rmd : (r.rmdByOwner.find((d) => d.owner === v)?.amount ?? 0)), 0)]] as const) {
        const x = accountSchedule(f, p, h, v);
        const total = (x?.table!.total!.at(-1) as number) ?? 0;
        ok(`${tag} ${f} schedule ${v}`, near(total, shown, 3) && (!x || breakdownErrors({ title: "", parts: [x] }, 1).length === 0), `${total} vs ${shown}`);
        for (const row of x?.table!.rows ?? []) ok(`${tag} ${f} ${row[0]} ${v} across`, near(row.slice(1, -1).reduce<number>((n, c) => n + (c as number), 0), row.at(-1) as number));
      }
    const other = projectLifetime(h, { ...activeAssumptions(s), convert: null });
    ok(`${tag} side by side`, breakdownErrors(compareBreakdown("x", [{ label: "a", proj: p }, { label: "b", proj: other }], s.heirTaxRate), 3).length === 0 || p.endingEstateAfterTax === 0 || other.endingEstateAfterTax === 0, breakdownErrors(compareBreakdown("x", [{ label: "a", proj: p }, { label: "b", proj: other }], s.heirTaxRate), 3).join(" | "));
    for (const y of buildActionPlan(h, p, 8))
      for (const a of y.actions) if (a.accounts) ok(`${tag} next years ${y.year} ${a.kind} by account`, near(a.accounts.reduce((n, x) => n + x.amount, 0), a.amount, 3), `${a.accounts.reduce((n, x) => n + x.amount, 0)} vs ${a.amount}`);
    const plan = yearPlanFor(h, s, Y, { futureRate: p.futureRate });
    const mine = yearDetailOf(h, plan, { dividendsSpent: s.dividendMode === "spend" });
    const todo = buildChecklist(h, plan, { yearTaxTotal: plan.tax.totalTax });
    for (const i of todo) if (i.accounts) {
      ok(`${tag} to-do ${i.kind} accounts add up`, near(i.accounts.reduce((n, x) => n + x.amount, 0), i.amount ?? 0, 3), `${JSON.stringify(i.accounts)} vs ${i.amount}`);
      for (const x of i.accounts) {
        const a = mine.accounts.find((q) => q.label === x.label);
        const want = !a ? NaN : i.kind === "rmd" ? a.rmd : i.kind === "convert" ? -a.converted : a.withdrawn - a.rmd;
        ok(`${tag} to-do ${i.kind} ${x.label} = pop-up`, near(x.amount, want, 3), `${x.amount} vs ${want}`);
      }
    }
    if (plan.rmd > 1) ok(`${tag} to-do lists every RMD`, near(todo.filter((i) => i.kind === "rmd").flatMap((i) => i.accounts ?? []).reduce((n, x) => n + x.amount, 0), plan.rmd, 3));
    for (const a of p.rows[0].detail!.accounts) {
      const b = mine.accounts.find((x) => x.id === a.id);
      ok(`${tag} this year ${a.label}`, !!b && near(a.withdrawn, b.withdrawn) && near(a.converted, b.converted) && near(a.rmd, b.rmd) && near(a.saved, b.saved), JSON.stringify([a, b]));
    }
  }
ok("odds add up", breakdownErrors(oddsBreakdown({ frac: 0.973, runs: 1000, endAge: 95 })).length === 0);

// Which account an RMD can come from.
const own = many(Y - 76, Y - 74).accounts.filter((a) => a.owner === "self");
const pool = (id: string) => rmdPoolText(own.find((a) => a.id === id)!, own, "Tom");
ok("IRA pools with IRAs", pool("a") === "Any of Tom's IRAs", pool("a"));
ok("rollover IRA pools with IRAs", pool("a2") === "Any of Tom's IRAs", pool("a2"));
ok("401(k) pays its own", pool("a3") === "This account only", pool("a3"));

console.log(`${houses.length} households × ${variants.length} plans, ${checks.toLocaleString("en-US")} checks, ${fails} failed`);
if (fails) process.exit(1);
