/**
 * AUDIT — every choice reaches every screen, and every screen agrees.
 *
 * For each decision the user can make, set a non-default value and check:
 *
 *   1. REACHES: the lifetime forecast (or, for this-year-only choices, this
 *      year's plan / to-do list) changes from the baseline — the choice is not
 *      silently dropped anywhere along the way.
 *   2. AGREES: every consumer computes the SAME numbers from it:
 *        - the forecast built from activeAssumptions (Forecast tab, walkthrough)
 *        - buildPlanContext (Plan tab, report)
 *        - the client report (lib/report)
 *        - the recommender's scoring of the same plan (goals.evaluateConfig with
 *          recommendationInputs — Goal step, Plan tab, Compare tab)
 *        - the Compare tab / scenario lab (scenarioLab.planAssumptions)
 *        - the "safe to spend" / confidence Monte Carlo (spendingOdds), checked
 *          by capturing the assumptions it hands to the simulator
 *   3. RECORDED: the open-decisions list marks it chosen once decided.
 *
 * Plus stale-state checks: a choice made in one year carries into the next as
 * an assumption (labeled), and a past year's one-off choice doesn't apply later.
 *
 * Run: npx tsx scripts/_audit_choice_flow.mts
 */
import { hasYearEdits, setConversionYears, setPretaxYears } from "../lib/yearEdits";
import { readFileSync } from "node:fs";
import { activeAssumptions, baseAssumptions, buildPlanContext, yearPlanFor } from "../lib/planContext.ts";
import { projectLifetime, type ProjectionResult } from "../lib/projection.ts";
import { buildReport } from "../lib/report.ts";
import { evaluateConfig } from "../lib/goals.ts";
import { planAssumptions } from "../lib/scenarioLab.ts";
import { recommendationInputs } from "../components/useRecommendation.ts";
import { safeSpendWith } from "../components/spendingOdds.ts";
import { decisionList } from "../lib/decisions.ts";
import { DEFAULT_SETTINGS, decide, type PlannerSettings } from "../lib/defaults.ts";
import type { Household } from "../lib/accounts.ts";
import { buildChecklist } from "../lib/checklist.ts";

let fails = 0;
const check = (name: string, cond: boolean, extra = "") => {
  if (!cond) fails++;
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${extra ? ` (${extra})` : ""}`);
};

const NOW = new Date(2026, 6, 1); // mid-year, so the to-do has dates ahead
const Y = NOW.getFullYear();

// A couple with money in every bucket and in both names, so every choice can bite.
const HH: Household = {
  self: { label: "Lee", birthYear: 1958, birthMonth: 5, socialSecurityAnnual: 42_000, ssClaimAge: 67 },
  spouse: { label: "Cindy", birthYear: 1956, socialSecurityAnnual: 26_000, ssClaimAge: 67 },
  pensionAnnual: 0,
  annualSpending: 150_000,
  brokerageDividendsAnnual: 15_000,
  state: "IL",
  retirementYear: 2024,
  accounts: [
    { id: "li", label: "Lee IRA", kind: "traditional_ira", owner: "self", balance: 1_600_000 },
    { id: "ci", label: "Cindy IRA", kind: "traditional_ira", owner: "spouse", balance: 900_000 },
    { id: "lr", label: "Lee Roth", kind: "roth_ira", owner: "self", balance: 300_000 },
    { id: "cr", label: "Cindy Roth", kind: "roth_ira", owner: "spouse", balance: 100_000 },
    { id: "b", label: "Brokerage", kind: "brokerage", owner: "self", balance: 900_000, costBasis: 450_000 },
    { id: "c", label: "Savings", kind: "cash", owner: "self", balance: 150_000, costBasis: 150_000 },
  ],
} as Household;

const BASE: PlannerSettings = { ...DEFAULT_SETTINGS, useConversions: true, convertMode: "recommended" };

const fp = (p: ProjectionResult) =>
  JSON.stringify([
    p.rows.map((r) => [r.year, Math.round(r.tax), Math.round(r.endTotal), Math.round(r.conversion), Math.round(r.rmd)]),
    Math.round(p.endingEstateAfterTax ?? 0),
  ]);
const near = (a: number, b: number, tol = 1) => Math.abs(a - b) <= tol;

/** Every consumer's view of (household, settings). */
async function consumers(h: Household, s: PlannerSettings) {
  const a = activeAssumptions(s);
  const proj = projectLifetime(h, a);
  const ctx = buildPlanContext(h, s, Y);
  const report = buildReport(h, s, NOW);
  // The recommender scoring the user's own plan config at the user's window.
  const recIn = { ...recommendationInputs(s, h), convertUntilAge: s.convertUntilAge };
  const cfg = { strategy: s.strategy, bracketTarget: s.bracketTarget, useConversions: s.useConversions, convertMode: s.convertMode };
  const recScored = evaluateConfig(h, recIn, { config: cfg, label: "yours" }).projection;
  // The Compare tab / scenario lab with the user's base.
  const labProj = projectLifetime(h, planAssumptions({ ...baseAssumptions(s), convertUntilAge: s.convertUntilAge, survivor: a.survivor ?? null, heirTaxRate: s.heirTaxRate }, cfg));
  // What the safe-spending / confidence simulator is handed (captured, not run).
  let mcAssumptions: unknown = null;
  await safeSpendWith(
    (async (req: { assumptions: unknown }) => {
      mcAssumptions = req.assumptions;
      return { successPct: 1 } as never;
    }) as never,
    h,
    s,
  ).catch(() => {});
  return { a, proj, ctx, report, recScored, labProj, mcAssumptions };
}

const hasYearPick = (s: PlannerSettings) => hasYearEdits(s);

async function testChoice(
  name: string,
  apply: (h: Household, s: PlannerSettings) => { h: Household; s: PlannerSettings },
  opts: {
    reaches: "forecast" | "todo" | "both";
    todoMatch?: RegExp;
    decisionId?: string;
    decisionTarget?: (h: Household, s: PlannerSettings) => { h: Household; s: PlannerSettings };
    /** Start from this household instead (a choice that only bites in some households). */
    baseHH?: Household;
  } = { reaches: "forecast" },
) {
  const HH0 = opts.baseHH ?? HH;
  const base = await consumers(HH0, BASE);
  const { h, s } = apply(structuredClone(HH0), structuredClone(BASE));
  const c = await consumers(h, s);

  // 1. Reaches
  if (opts.reaches !== "todo") check(`${name}: changes the forecast`, fp(c.proj) !== fp(base.proj));
  if (opts.reaches !== "forecast") {
    const todo = c.report.todo.map((t) => `${t.title} ${t.detail ?? ""}`).join(" | ");
    check(`${name}: shows in the to-do list`, opts.todoMatch ? opts.todoMatch.test(todo) : todo !== base.report.todo.map((t) => `${t.title} ${t.detail ?? ""}`).join(" | "), opts.todoMatch ? String(opts.todoMatch) : "");
  }
  // 2. Agrees
  check(`${name}: Plan tab = forecast`, fp(c.ctx.activeProj) === fp(c.proj));
  check(`${name}: report = forecast`, fp(c.report.ctx.activeProj) === fp(c.proj) && JSON.stringify(c.report.rows) === JSON.stringify(c.proj.rows));
  if (!hasYearPick(s)) {
    // (The recommender and Compare cards score plans, not this year's own amount.)
    check(`${name}: recommender scores your plan the same`, near(c.recScored.endingEstateAfterTaxReal, c.proj.endingEstateAfterTaxReal), `${Math.round(c.recScored.endingEstateAfterTaxReal)} vs ${Math.round(c.proj.endingEstateAfterTaxReal)}`);
    check(`${name}: Compare tab scores your plan the same`, near(c.labProj.endingEstateAfterTaxReal, c.proj.endingEstateAfterTaxReal));
  }
  check(`${name}: safe-spending simulator gets the same assumptions`, JSON.stringify(c.mcAssumptions) === JSON.stringify(c.a));
  // To-do (Plan tab) and report to-do come from the same plan.
  const planTodo = buildChecklist(h, c.ctx.planConv, { yearTaxTotal: c.ctx.yearTaxTotal, now: NOW, taxPayment: s.taxPayment?.[String(Y)] });
  check(`${name}: Plan tab to-do = report to-do`, JSON.stringify(planTodo.filter((i) => i.kind !== "irmaa").map((i) => i.title)) === JSON.stringify(c.report.todo.filter((i) => i.kind !== "irmaa").map((i) => i.title)));
  // 3. Recorded
  if (opts.decisionId) {
    // Before: the household as it was, with nothing decided (state unset too).
    const h0 = { ...structuredClone(HH0), state: undefined } as Household;
    const before = decisionList(h0, BASE, Y).find((d) => d.id === opts.decisionId);
    const t = (opts.decisionTarget ?? ((hh, ss) => ({ h: hh, s: { ...ss, ...decide(ss, opts.decisionId!) } })))(h, s);
    const after = decisionList(t.h, t.s, Y).find((d) => d.id === opts.decisionId);
    check(`${name}: open-decisions list records it`, !!before && !before.chosen && !!after && after.chosen, `${before?.chosen} → ${after?.chosen}`);
  }
}

const S = (patch: Partial<PlannerSettings>) => (h: Household, s: PlannerSettings) => ({ h, s: { ...s, ...patch } });
const H = (patch: Partial<Household>) => (h: Household, s: PlannerSettings) => ({ h: { ...h, ...patch } as Household, s });

// ── Settings-level choices ──
await testChoice("Withdrawal order (strategy)", S({ strategy: "proportional" }), { reaches: "forecast", decisionId: "plan" });
await testChoice("Bracket", S({ bracketTarget: 0.32, convertMode: "fillBracket" }), { reaches: "forecast" });
await testChoice("No conversions", S({ useConversions: false }), { reaches: "forecast" });
await testChoice("Conversion window", S({ convertUntilAge: 72 }), { reaches: "forecast" });
await testChoice("This year's own conversion amount", (h, s) => ({ h, s: { ...s, ...setConversionYears(s, { [Y]: 12_345 }) } }), {
  reaches: "both",
  todoMatch: /Convert \$12,345/,
  decisionId: `conversion:${Y}`,
});
await testChoice("This year's amount (saved by an older version)", S({ conversionPick: { year: Y, amount: 12_345 } }), {
  reaches: "both",
  todoMatch: /Convert \$12,345/,
  decisionId: `conversion:${Y}`,
});
await testChoice("Own conversion amounts for several years", (h, s) => ({ h, s: { ...s, ...setConversionYears(s, { [Y + 1]: 200_000, [Y + 2]: 150_000, [Y + 4]: 0 }) } }), { reaches: "forecast" });
await testChoice("Own IRA withdrawal for this year", (h, s) => ({ h, s: { ...s, ...setPretaxYears(s, { [Y]: 130_000 }) } }), { reaches: "both" });
await testChoice("Own IRA withdrawals for later years", (h, s) => ({ h, s: { ...s, ...setPretaxYears(s, { [Y + 3]: 20_000, [Y + 4]: 300_000 }) } }), { reaches: "forecast" });
await testChoice("Returns", S({ returnRate: 0.07 }), { reaches: "forecast", decisionId: "returns" });
await testChoice("Inflation", S({ inflationRate: 0.035 }), { reaches: "forecast", decisionId: "inflation" });
await testChoice("Plan length", S({ endAge: 100 }), { reaches: "forecast", decisionId: "endAge" });
await testChoice("Survivor years off", S({ survivorModel: false }), { reaches: "forecast", decisionId: "survivor" });
await testChoice("Survivor: first passing age", S({ firstDeathAge: 80 }), { reaches: "forecast" });
await testChoice("Survivor: who passes first", S({ firstToDie: "self" }), { reaches: "forecast" });
await testChoice("Survivor: survivor's spending", S({ survivorSpendingFactor: 0.6 }), { reaches: "forecast" });
await testChoice("Heirs' tax rate", S({ heirTaxRate: 0.32 }), { reaches: "forecast", decisionId: "heirTaxRate" });
await testChoice("Spending strategy", S({ spendingStrategy: "flatNominal" }), { reaches: "forecast", decisionId: "spendingStrategy" });
await testChoice("Dividends spent", S({ dividendMode: "spend" }), { reaches: "forecast", decisionId: "dividendMode" });
await testChoice("Conversion tax: withhold (this year + later)", S({ conversionTaxSource: "withhold", conversionTaxPlans: { [Y]: { source: "withhold" } } }), {
  reaches: "both",
  todoMatch: /withhold/i,
});
await testChoice("Paying the year's tax: estimates", S({ taxPayment: { [Y]: "estimates" } }), {
  reaches: "todo",
  todoMatch: /How you chose to pay: pay/,
  decisionId: `taxPayment:${Y}`,
  decisionTarget: (h, s) => ({ h, s: { ...s, taxPayment: { [Y]: "estimates" } } }),
});

// ── Household-level choices ──
await testChoice("Spending amount", H({ annualSpending: 110_000 }), { reaches: "forecast" });
await testChoice("Claim ages", (h, s) => ({ h: { ...h, self: { ...h.self, ssClaimAge: 70 } } as Household, s }), { reaches: "forecast", decisionId: "ssClaim" });
await testChoice("Whose pre-tax first: Cindy", H({ pretaxOrder: { byYear: { [Y]: "spouse" }, future: "spouse" } }), {
  reaches: "both",
  todoMatch: /Cindy's accounts first because you chose that for 2026/,
  decisionId: `pretaxOrder:${Y}`,
  decisionTarget: (h, s) => ({ h: { ...h, pretaxOrder: { byYear: { [Y]: "spouse" }, future: "spouse" } } as Household, s }),
});
await testChoice("Cash or brokerage: brokerage first", H({ taxableOrder: { byYear: { [Y]: "brokerage" }, future: "brokerage" } }), {
  reaches: "forecast",
  decisionId: `taxableOrder:${Y}`,
  decisionTarget: (h, s) => ({ h: { ...h, taxableOrder: { byYear: { [Y]: "brokerage" }, future: "brokerage" } } as Household, s }),
});
await testChoice("Leftover RMD money: cash", H({ surplusTo: "cash" }), {
  reaches: "forecast",
  // Spending well under the RMDs, so there IS leftover money to place.
  baseHH: { ...HH, annualSpending: 50_000 } as Household,
  decisionId: "surplusTo",
  decisionTarget: (h, s) => ({ h: { ...h, surplusTo: "cash" } as Household, s }),
});
await testChoice("State: another state", H({ state: "none" }), {
  reaches: "forecast",
  decisionId: "state",
  decisionTarget: (h, s) => ({ h: { ...h, state: "none" } as Household, s }),
});
const self = (patch: Partial<Household["self"]>) => (h: Household, s: PlannerSettings) => ({ h: { ...h, self: { ...h.self, ...patch } } as Household, s });
await testChoice("State: California", H({ state: "CA" }), { reaches: "forecast" });
await testChoice("County tax rate", H({ localTaxRate: 0.01 }), { reaches: "forecast", baseHH: { ...HH, state: "MD" } as Household });
await testChoice("Whose pension", H({ pensionOwner: "self" }), { reaches: "forecast", baseHH: { ...HH, pensionAnnual: 60_000, pensionSurvivorShare: 0.5 } as Household, decisionId: "pensionOwner", decisionTarget: (h, s) => ({ h, s }) });
await testChoice("Government pension", H({ pensionGov: true }), { reaches: "forecast", baseHH: { ...HH, state: "NY", pensionAnnual: 60_000 } as Household });
await testChoice("Home", H({ home: { value: 800_000 } }), { reaches: "forecast", decisionId: "home" });
await testChoice("Selling the home", H({ home: { value: 800_000, basis: 100_000, saleYear: Y } }), { reaches: "forecast" });
await testChoice("Long-term care", self({ care: { annual: 80_000, startAge: 80, years: 3 } }), { reaches: "forecast", decisionId: "care" });
await testChoice("Marketplace insurance", self({ marketplaceMonthly: 1_100 }), {
  reaches: "forecast",
  baseHH: { ...HH, self: { ...HH.self, birthYear: Y - 61, ssClaimAge: 67 } } as Household,
  decisionId: "marketplace",
});
await testChoice("Former spouse's record", self({ former: { kind: "divorced", annual: 40_000, birthYear: Y - 70 } }), {
  reaches: "forecast",
  baseHH: { ...HH, self: { ...HH.self, socialSecurityAnnual: 6_000 }, spouse: { label: "", birthYear: 1900, socialSecurityAnnual: 0, ssClaimAge: 67 }, accounts: HH.accounts.map((a) => ({ ...a, owner: "self" })) } as Household,
});
await testChoice("After-tax IRA money", (h, s) => ({ h: { ...h, accounts: h.accounts.map((a) => (a.id === "li" ? { ...a, afterTax: 200_000 } : a)) } as Household, s }), { reaches: "forecast" });
await testChoice("Law test", S({ law: { ssCut: 0.22, ssFrom: Y, taxUp: 0.15, taxFrom: Y } }), { reaches: "forecast" });

// ── Stale-state / carry-over ──
{
  // A choice made LAST year carries into this year as an assumption (not a choice).
  const h = { ...HH, pretaxOrder: { byYear: { [Y - 1]: "spouse" as const }, future: "spouse" as const } } as Household;
  const d = decisionList(h, BASE, Y).find((x) => x.id === `pretaxOrder:${Y}`);
  check("last year's 'whose first' carries into this year", d?.value === "Cindy's first", d?.value);
  check("…but this year still reads 'not chosen'", d?.chosen === false);
  const t = buildReport(h, BASE, NOW).todo.map((i) => i.detail ?? "").join(" ");
  check("…and the to-do says it's the earlier choice", /that's your earlier choice/.test(t));
}
{
  // Last year's one-off conversion amount does NOT apply this year.
  const s = { ...BASE, conversionPick: { year: Y - 1, amount: 12_345 } };
  const p = yearPlanFor(HH, s, Y, { futureRate: buildPlanContext(HH, s, Y).activeProj.futureRate });
  check("last year's own conversion amount doesn't carry over", !near(p.conversion, 12_345, 1));
  const p2 = yearPlanFor(HH, BASE, Y, { futureRate: buildPlanContext(HH, BASE, Y).activeProj.futureRate });
  check("…this year uses the plan's amount instead", near(p.conversion, p2.conversion, 1));
}
{
  // Last year's tax-payment choice doesn't silently decide this year.
  const s = { ...BASE, taxPayment: { [Y - 1]: "estimates" as const } };
  const t = buildReport(HH, s, NOW).todo.map((i) => i.detail ?? "").join(" ");
  check("last year's tax-payment choice isn't applied to this year", /haven't chosen how to pay it for 2026/.test(t));
}
{
  // A decision made on the example household is not the user's (store keeps them apart).
  const src = readFileSync(new URL("../components/HouseholdProvider.tsx", import.meta.url), "utf8");
  check("the example's settings (and decisions) are stored apart from the user's plans", /mode === "demo" \? withWindow\(demoSettings, .*: withWindow\(active\.settings, active\.household\)/.test(src) && /decided: undefined/.test(src));
}
{
  // No screen builds its own partial assumptions any more: every projection /
  // simulation input comes from planContext (activeAssumptions/baseAssumptions/yearPlanParams).
  const files = ["app/projection/page.tsx", "app/plan/page.tsx", "components/GuidedPlan.tsx", "components/useRecommendation.ts", "components/SpendingPowerCard.tsx"];
  for (const f of files) {
    const src = readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
    const handBuilt = /survivor:\s*survivorFromSettings\(|returnRate:\s*settings\.returnRate,/.test(src);
    check(`${f}: no hand-built assumptions`, !handBuilt);
  }
}

console.log(fails ? `\n${fails} FAILURE(S)` : "\nall passed");
process.exit(fails ? 1 : 0);
