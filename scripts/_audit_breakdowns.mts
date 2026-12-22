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
import { DEFAULT_SETTINGS, type PlannerSettings } from "../lib/defaults.ts";
import type { Household } from "../lib/accounts.ts";
import { breakdownErrors, oddsBreakdown } from "../lib/breakdown.ts";
import { rmdPoolText } from "../lib/yearDetail.ts";
import { archetypes } from "./audit-kit.mts";
import { checkBreakdowns, done, many, ok } from "./breakdown-checks.mts";

const Y = new Date().getFullYear();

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
];

const base: PlannerSettings = { ...DEFAULT_SETTINGS, useConversions: true };
const variants: [string, PlannerSettings][] = [
  ["recommended", base],
  ["fill+cash", { ...base, convertMode: "fillBracket", conversionTaxSource: "cash" }],
  ["withhold+spend-div", { ...base, convertMode: "fillBracket", conversionTaxSource: "withhold", dividendMode: "spend" }],
  ["none+brokerage-first", { ...base, useConversions: false, strategy: "conventional" }],
];

checkBreakdowns(houses, variants);
ok("odds add up", breakdownErrors(oddsBreakdown({ frac: 0.973, runs: 1000, endAge: 95 })).length === 0);

// Which account an RMD can come from.
const own = many(Y - 76, Y - 74).accounts.filter((a) => a.owner === "self");
const pool = (id: string) => rmdPoolText(own.find((a) => a.id === id)!, own, "Tom");
ok("IRA pools with IRAs", pool("a") === "Any of Tom's IRAs", pool("a"));
ok("rollover IRA pools with IRAs", pool("a2") === "Any of Tom's IRAs", pool("a2"));
ok("401(k) pays its own", pool("a3") === "This account only", pool("a3"));

done(houses.length, variants.length);
