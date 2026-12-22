/**
 * AUDIT — the "see the math" pop-ups for states, insurance, care, homes and the
 * rest. Same checks as _audit_breakdowns (every sum adds up, for the household
 * and each spouse, in every year, and equals what the forecast shows).
 *
 * Run: npx tsx scripts/_audit_breakdowns_more.mts
 */
import { DEFAULT_SETTINGS, type PlannerSettings } from "../lib/defaults.ts";
import type { Household } from "../lib/accounts.ts";
import { STATE_LIST } from "../lib/tax/state.ts";
import { checkBreakdowns, done, many } from "./breakdown-checks.mts";

const Y = new Date().getFullYear();
const one = (age: number, more: Partial<Household>) => many(Y - age, 1900, more);
const base = many(Y - 66, Y - 63);
const care = { annual: 129_575, startAge: 84, years: 3, insuranceAnnual: 40_000 };
const houses: [string, Household][] = [
  ["everything NY", many(Y - 68, Y - 62, {
    state: "NY", localTaxRate: 0.038, pensionOwner: "spouse", pensionGov: true, pensionAnnual: 60_000, pensionSurvivorShare: 0.5,
    home: { value: 1_400_000, owed: 200_000, paidOffYear: Y + 8, basis: 300_000, saleYear: Y + 5, nextHome: 500_000 },
    self: { ...base.self, birthYear: Y - 68, care }, spouse: { ...base.spouse, birthYear: Y - 62, marketplaceMonthly: 1_100, care: { ...care, startAge: 88 } },
    accounts: base.accounts.map((a) => (a.id === "a" ? { ...a, afterTax: 120_000 } : a.id === "b" ? { ...a, afterTax: 30_000 } : a)),
  })],
  ["early couple CA", many(Y - 57, Y - 56, {
    state: "CA", annualSpending: 95_000, home: { value: 900_000 },
    self: { ...base.self, birthYear: Y - 57, marketplaceMonthly: 950 }, spouse: { ...base.spouse, birthYear: Y - 56, marketplaceMonthly: 900 },
    accounts: [
      { id: "s", label: "SIMPLE", kind: "simple_ira", owner: "self", balance: 400_000, simpleSince: Y },
      { id: "i", label: "Ann IRA", kind: "traditional_ira", owner: "spouse", balance: 700_000, afterTax: 50_000 },
      { id: "r", label: "New Roth", kind: "roth_ira", owner: "self", balance: 60_000, rothPutIn: 20_000, rothSince: Y - 1 },
      { id: "c", label: "Savings", kind: "cash", owner: "self", balance: 150_000 },
    ],
  })],
  ["next home costs more", many(Y - 70, Y - 69, { state: "OR", home: { value: 300_000, basis: 280_000, saleYear: Y + 2, nextHome: 600_000 } })],
  ["divorced NJ", one(64, { state: "NJ", self: { ...base.self, birthYear: Y - 64, ssClaimAge: 67, socialSecurityAnnual: 9_000, former: { kind: "divorced", annual: 40_000, birthYear: Y - 66 }, marketplaceMonthly: 1_000 } })],
  ["divorced, no record", one(66, { state: "MA", self: { ...base.self, birthYear: Y - 66, ssClaimAge: 67, socialSecurityAnnual: 0, former: { kind: "divorced", annual: 38_000, birthYear: Y - 68 } } })],
  ["widowed, starts at 60", one(59, { state: "PA", self: { ...base.self, birthYear: Y - 59, ssClaimAge: 70, socialSecurityAnnual: 30_000, former: { kind: "died", annual: 34_000, birthYear: Y - 62, startAge: 60 } } })],
  ["new Roth after 59½", one(63, { state: "TX", annualSpending: 120_000, accounts: [
    { id: "r", label: "Roth", kind: "roth_ira", owner: "self", balance: 900_000, rothPutIn: 100_000, rothSince: Y - 2 },
    { id: "i", label: "IRA", kind: "traditional_ira", owner: "self", balance: 80_000 },
  ] })],
  ["large estate WA", many(Y - 74, Y - 72, { state: "WA", home: { value: 6_000_000, basis: 1_000_000 }, accounts: base.accounts.map((a) => ({ ...a, balance: a.balance * 12, costBasis: a.costBasis && a.costBasis * 12 })) })],
  // The same couple in every state.
  ...STATE_LIST.map((s) => [`in ${s}`, many(Y - 73, Y - 71, { state: s, pensionAnnual: 40_000 })] as [string, Household]),
];
const s: PlannerSettings = { ...DEFAULT_SETTINGS, useConversions: true };
const variants: [string, PlannerSettings][] = [
  ["recommended", s],
  ["fill+cash", { ...s, convertMode: "fillBracket", conversionTaxSource: "cash", law: { taxUp: 0.15, taxFrom: Y + 4, ssCut: 0.22, ssFrom: Y + 7 } }],
];
checkBreakdowns(houses.slice(0, 8), [...variants, ["none", { ...s, useConversions: false, strategy: "conventional" }], ["withhold", { ...s, convertMode: "fillBracket", conversionTaxSource: "withhold", dividendMode: "spend" }]]);
checkBreakdowns(houses.slice(8), variants.slice(0, 1));
done(houses.length, variants.length);
