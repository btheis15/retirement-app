/**
 * AUDIT PROBE — hand-set years, and the math shown in the year-by-year table.
 *
 *  1. Every row's shown math adds up exactly (cash in = cash out, start → end
 *     balance, conversion → Roth, tax lines → total), for every kind of household,
 *     with and without hand-set years.
 *  2. RMDs are figured per person: own balance ÷ own divisor, from their own age.
 *  3. Amounts set for several years land in exactly those years, the forecast and
 *     this year's plan agree, and years not set follow the plan (or nothing).
 *  4. A withdrawal set below the RMD is raised to it; a larger one is honored and
 *     the extra is saved.
 *  5. Clearing the edits gives back the original plan exactly.
 *  6. Spouses: whoever dies first, a survivor's Social Security, a single person.
 *
 * Run: npx tsx scripts/_audit_year_edits.mts
 */
import { projectLifetime, type ProjectionResult } from "../lib/projection.ts";
import { activeAssumptions, yearPlanFor } from "../lib/planContext.ts";
import { DEFAULT_SETTINGS, type PlannerSettings } from "../lib/defaults.ts";
import { clearYearEdits, hasYearEdits, setConversionOthers, setConversionYears, setPretaxYears } from "../lib/yearEdits.ts";
import { bucketOf, spouseIsReal, type Household } from "../lib/accounts.ts";
import { rmdStartAge, uniformLifetimeFactor } from "../lib/tax/constants.ts";
import { survivorBenefitFactor } from "../lib/socialSecurity.ts";
import { syncHouseholdDividends } from "../lib/dividends.ts";
import { demoHousehold } from "../lib/demo.ts";
import { archetypes } from "./audit-kit.mts";

let checks = 0;
let fails = 0;
const ok = (label: string, cond: boolean, info = "") => {
  checks++;
  if (!cond && fails++ < 40) console.log(`FAIL ${label} ${info}`);
};
const near = (a: number, b: number, tol = 1) => Math.abs(a - b) <= tol;
const Y = new Date().getFullYear();
const run = (h: Household, s: PlannerSettings) => projectLifetime(h, activeAssumptions(s));
const at = (p: ProjectionResult, y: number) => p.rows.find((r) => r.year === y)!;

/** 1 + 2: the numbers the table shows add up. */
function tieOut(tag: string, h: Household, p: ProjectionResult) {
  let prevEnd: number | null = null;
  for (const r of p.rows) {
    const m = r.math;
    const t = `${tag} ${r.year}`;
    const cashIn = r.socialSecurity + m.pension + r.wages + r.otherIncome + (m.investmentIncomeSpent ? m.dividends + m.interest : 0) + r.fromPretax + r.fromTaxable + r.fromRoth;
    ok(`${t}: cash in − tax = cash in hand`, near(cashIn - (r.tax - m.conversionTax) - m.ficaTax, r.netCash, 2), `${cashIn - (r.tax - m.conversionTax) - m.ficaTax} vs ${r.netCash}`);
    const end = r.startBalances.total - r.fromPretax - r.fromTaxable - r.fromRoth - m.conversionTaxPaid - m.premiumFromSavings + r.leftoverSaved + m.growth;
    ok(`${t}: start → end balance`, near(end, r.endTotal, 2), `${end} vs ${r.endTotal}`);
    ok(`${t}: end buckets`, near(m.endBuckets.pretax + m.endBuckets.roth + m.endBuckets.taxable, r.endTotal, 1));
    if (prevEnd != null) ok(`${t}: starts where last year ended`, near(prevEnd, r.startBalances.total, 1));
    prevEnd = r.endTotal;
    ok(`${t}: federal + state = total tax`, near(m.federalTax + m.stateTax, r.tax, 1), `${m.federalTax}+${m.stateTax} vs ${r.tax}`);
    ok(`${t}: AGI − deductions = taxable`, near(Math.max(0, m.agi - m.deductions), m.taxableIncome, 1), `${m.agi}-${m.deductions} vs ${m.taxableIncome}`);
    ok(`${t}: SS by person`, near(m.ssBy.self + m.ssBy.spouse, r.socialSecurity, 1));
    ok(`${t}: withdrawals by person`, near(m.pretaxBy.self + m.pretaxBy.spouse, r.fromPretax, 1));
    ok(`${t}: conversion by person`, near(m.conversionBy.self + m.conversionBy.spouse, r.conversion, 1));
    if (r.conversionFunding) ok(`${t}: conversion = Roth + withheld`, near(r.conversionFunding.toRoth + r.conversionFunding.withheld, r.conversion, 1));
    ok(`${t}: RMDs by person sum`, near(m.rmd.reduce((n, x) => n + x.amount, 0), r.rmd, 1));
    ok(`${t}: never below the RMD`, r.fromPretax >= r.rmd - 1);
    for (const x of m.rmd) {
      const birth = h[x.owner].birthYear;
      ok(`${t}: ${x.owner} age`, x.age === r.year - birth);
      const factor = x.age >= rmdStartAge(birth) ? uniformLifetimeFactor(x.age) : 0;
      ok(`${t}: ${x.owner}'s divisor for their own age`, near(x.factor, factor, 0.001), `${x.factor} vs ${factor}`);
      ok(`${t}: ${x.owner} RMD = own balance ÷ divisor`, near(x.amount, factor > 0 ? x.pretaxBalance / factor : 0, 1));
      ok(`${t}: ${x.owner} takes their own RMD`, m.pretaxBy[x.owner] >= x.amount - 1, `${m.pretaxBy[x.owner]} vs ${x.amount}`);
    }
  }
  const first = p.rows[0];
  for (const w of ["self", "spouse"] as const) {
    const own = h.accounts.filter((a) => (a.owner === w || !spouseIsReal(h)) && bucketOf(a.kind) === "pretax").reduce((n, a) => n + a.balance, 0);
    const x = first.math.rmd.find((q) => q.owner === w);
    if (x) ok(`${tag}: ${w}'s own balance starts the RMD math`, near(x.pretaxBalance, own, 1));
  }
}

const demo = demoHousehold(null);
const single: Household = { ...structuredClone(demo), spouse: { ...demo.spouse, birthYear: 1900 } };
for (const a of single.accounts) a.owner = "self";
const youngerSpouse: Household = { ...structuredClone(demo), spouse: { ...demo.spouse, birthYear: demo.self.birthYear + 12 } };
const homes: [string, Household][] = [["example", demo], ["single", single], ["12-years-younger spouse", youngerSpouse]];
for (const { label, hh } of archetypes() as { label: string; hh: Household }[]) homes.push([label, hh]);
const S = (p: Partial<PlannerSettings>): PlannerSettings => ({ ...DEFAULT_SETTINGS, ...p });
const settings: [string, PlannerSettings][] = [
  ["plan", S({ useConversions: true })],
  ["no conversions", S({ useConversions: false })],
  ["survivor + spend dividends + withhold", S({ useConversions: true, survivorModel: true, dividendMode: "spend", conversionTaxSource: "withhold" })],
  ["guardrails + fill bracket", S({ useConversions: true, convertMode: "fillBracket", spendingStrategy: "guardrails" })],
];
const edit = (s: PlannerSettings): PlannerSettings => {
  const a = { ...s, ...setConversionYears(s, { [Y]: 80_000, [Y + 1]: 200_000, [Y + 2]: 150_000, [Y + 5]: 0 }) };
  return { ...a, ...setPretaxYears(a, { [Y + 1]: 1, [Y + 3]: 260_000 }) };
};
for (const [hl, raw] of homes)
  for (const [sl, s] of settings) {
    const h = syncHouseholdDividends(raw); // as the store hands it to every page
    const tag = `${hl} | ${sl}`;
    const base = run(h, s);
    tieOut(tag, h, base);
    const e = edit(s);
    const p = run(h, e);
    tieOut(`${tag} | edited`, h, p);
    // 3. each amount lands in its own year (or everything that's left).
    for (const [y, amt] of [[Y, 80_000], [Y + 1, 200_000], [Y + 2, 150_000], [Y + 5, 0]]) {
      const r = at(p, y);
      if (!r) continue;
      const room = r.startBalances.pretax - r.fromPretax;
      const full = near(r.conversion, Math.min(amt, room), 1);
      ok(`${tag}: ${y} converts the amount set`, full || (r.shortfall && r.conversion <= amt), `${r.conversion} vs ${amt} (room ${room})`);
    }
    // The forecast's first year and this year's plan are the same year.
    const now = yearPlanFor(h, e, Y, { futureRate: p.rows[0].marginalRate });
    ok(`${tag}: this year's plan = forecast's first year`, near(now.conversion, p.rows[0].conversion) && near(now.withdrawals.pretax, p.rows[0].fromPretax) && near(now.tax.totalTax, p.rows[0].tax), `${now.conversion}/${now.withdrawals.pretax}/${now.tax.totalTax} vs ${p.rows[0].conversion}/${p.rows[0].fromPretax}/${p.rows[0].tax}`);
    // 4. below the RMD → the RMD; above what's needed → honored and saved.
    const lo = at(p, Y + 1);
    if (lo) ok(`${tag}: a $1 withdrawal is raised to at least the RMD`, lo.fromPretax >= lo.rmd - 1);
    const hi = at(p, Y + 3);
    if (hi && hi.startBalances.pretax > 260_000 && hi.rmd < 260_000)
      ok(`${tag}: a $260,000 withdrawal is taken`, hi.fromPretax >= 260_000 - 1, String(hi.fromPretax));
    // 5. clearing gives the plan back.
    const cleared = { ...e, ...clearYearEdits(e) };
    ok(`${tag}: cleared`, !hasYearEdits(cleared));
    const back = run(h, { ...cleared, useConversions: s.useConversions });
    ok(`${tag}: clearing gives back the original plan`, back.rows.every((r, i) => near(r.endTotal, base.rows[i].endTotal, 0.01)));
    // Years not set: none.
    const only = run(h, { ...e, ...setConversionOthers(e, "none") });
    ok(`${tag}: "none" leaves unset years alone`, only.rows.every((r) => [Y, Y + 1, Y + 2].includes(r.year) || r.conversion < 0.5));
  }

// Starting with conversions off, setting one year converts that year only.
{
  const off = S({ useConversions: false });
  const s = { ...off, ...setConversionYears(off, { [Y + 1]: 200_000 }) };
  const p = run(demo, s);
  ok("conversions off + one year set = that year only", near(at(p, Y + 1).conversion, 200_000) && p.rows.every((r) => r.year === Y + 1 || r.conversion < 0.5));
}
// 6. Whoever is older dies first; the survivor keeps the accounts, on their own age.
{
  const s = S({ survivorModel: true, firstDeathAge: 80 });
  for (const [label, h, gone] of [["self older", demo, demo.self.birthYear <= demo.spouse.birthYear ? "self" : "spouse"], ["spouse older", { ...structuredClone(demo), self: demo.spouse, spouse: demo.self }, demo.self.birthYear <= demo.spouse.birthYear ? "spouse" : "self"]] as const) {
    const rows = run(h, s).rows.filter((r) => r.math.deceased);
    ok(`${label}: a survivor period exists`, rows.length > 0);
    ok(`${label}: the older spouse dies first`, rows.every((r) => r.math.deceased === gone));
    ok(`${label}: files single, no SS or RMD in the late spouse's name`, rows.every((r) => r.math.filingStatus === "single" && r.math.ssBy[gone] === 0 && !r.math.rmd.some((x) => x.owner === gone && x.amount > 0)));
  }
  ok("survivor benefit: 71.5% at 60, 100% at full retirement age", near(survivorBenefitFactor(1962, 60), 0.715, 0.0001) && near(survivorBenefitFactor(1962, 67), 1, 0.0001));
  const p = run(single, S({ survivorModel: true }));
  ok("single: nothing is ever counted for a spouse", p.rows.every((r) => r.math.filingStatus === "single" && r.math.deceased == null && r.math.ssBy.spouse === 0 && !r.math.rmd.some((x) => x.owner === "spouse" && x.amount > 0)));
}
console.log(`${homes.length} households, ${checks} checks`);
console.log(fails ? `${fails} FAILURE(S)` : "all passed");
process.exit(fails ? 1 : 0);
