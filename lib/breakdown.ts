/**
 * The math behind a number, as data: titled parts holding sums and tables that
 * add up. The "see the math" pop-up (components/MathPopup) draws them, and
 * scripts/_audit_breakdowns checks every sum and ties it to the number shown.
 * Pure: no React. ⚠️ Educational estimates only — not tax advice.
 */
import { ACCOUNT_KIND_META, bucketOf, Household, spouseIsReal, taxableOrderFor, taxableOrderPhrase, TaxBucket } from "./accounts";
import { money, percent } from "./format";
import type { ProjectionResult } from "./projection";
import { FormerBenefit, formerBenefit, formerInYear, fullRetirementAge, spousalChecksInYear, spousalTopUp, SpousalTopUp, ssBenefitFactor, ssChecksInYear } from "./socialSecurity";
import { EARLY_PENALTY_RATE, earlyShare, penaltyFree, SIMPLE_PENALTY_RATE } from "./earlyWithdrawal";
import { SELLING_COST } from "./home";
import { ESTATE_RULES, FEDERAL_ESTATE_RATE } from "./tax/estate";
import { hasIncomeTax, StateMath, STATE_TAX } from "./tax/state";
import { payrollTax } from "./tax/payroll";
import { FILING_CONSTANTS, rmdStartAge } from "./tax/constants";
import { AccountYear, rmdPoolText, Who, YearDetail } from "./yearDetail";

export type Cell = number | string | null;
/** One line of a sum. "×" and "÷" lines carry the plain number in `by`. */
export interface Line {
  sign?: "+" | "−" | "×" | "÷";
  label: string;
  value: Cell;
  by?: number;
}
export interface Part {
  title?: string;
  text?: string;
  lines?: Line[];
  /** The line under the sum. */
  result?: { label: string; value: number };
  table?: { head: string[]; rows: Cell[][]; total?: Cell[] };
  note?: string;
}
/** The whole household, or one person's part of it. */
export type View = "both" | Who;
export interface Breakdown {
  title: string;
  /** The number being explained. */
  value?: number;
  parts: Part[];
}

export type YearTopic = "rmd" | "withdrawals" | "conversion" | "tax" | "spending" | "ss" | "medicare" | "accounts";
export type LifeTopic = "rmdYears" | "lifetimeTax" | "estate" | "conversionYears" | "medicareYears";
export type Topic = YearTopic | LifeTopic | "savings";

export const TOPIC_LABEL: Record<Topic, string> = {
  rmd: "RMDs",
  withdrawals: "Withdrawals",
  conversion: "Roth conversion",
  tax: "Tax",
  spending: "Spending money",
  ss: "Social Security",
  medicare: "Medicare",
  accounts: "Every account",
  rmdYears: "RMDs, year by year",
  lifetimeTax: "Lifetime tax",
  estate: "What's left at the end",
  conversionYears: "Roth conversions, year by year",
  medicareYears: "Medicare surcharges, year by year",
  savings: "Your savings",
};
export const YEAR_TOPICS: YearTopic[] = ["rmd", "withdrawals", "conversion", "tax", "spending", "ss", "medicare", "accounts"];

const some = (n: number) => Math.abs(n) > 0.5;
const sum = <T,>(xs: T[], f: (x: T) => number) => xs.reduce((t, x) => t + f(x), 0);
const nameIn = (h: Pick<Household, "self" | "spouse">) => (w: Who) => h[w].label || (w === "self" ? "You" : "Your spouse");
const possessive = (n: string) => (n === "You" ? "Your" : /s$/.test(n) ? `${n}'` : `${n}'s`);
const kindText = (a: Pick<AccountYear, "kind" | "label">) => {
  const k = ACCOUNT_KIND_META[a.kind].label;
  return a.label && a.label.toLowerCase() !== k.toLowerCase() ? `${a.label} (${k})` : k;
};
const alive = (d: YearDetail): Who[] => (["self", "spouse"] as const).filter((w) => (w === "self" || d.couple) && d.deceased !== w);
const age = (d: YearDetail, w: Who) => d.year - d.people[w].birthYear;

// ─── RMDs ────────────────────────────────────────────────────────────────────

function rmdBreakdown(d: YearDetail, view: View): Breakdown {
  const name = nameIn(d.people);
  const people = alive(d).filter((w) => view === "both" || w === view);
  const due = sum(d.accounts.filter((a) => people.includes(a.owner)), (a) => a.rmd);
  const owing = people.filter((w) => d.accounts.some((a) => a.owner === w && a.rmd > 0.5));
  const parts: Part[] = [];
  const who =
    owing.length === 0
      ? view === "both" ? `Nobody has a required withdrawal in ${d.year}.` : ""
      : owing.length === 2
        ? `Both ${name("self")} and ${name("spouse")} have required withdrawals in ${d.year}.`
        : d.couple && !d.deceased && view === "both"
          ? `Only ${name(owing[0])} has a required withdrawal in ${d.year}.`
          : "";
  parts.push({
    text: `${who} A required minimum distribution (RMD) is figured on each pre-tax account separately: its balance at the end of last year ÷ an IRS number for the owner's age.${
      d.couple ? " It is never figured on a couple's combined savings, and one spouse can't take the other's." : ""
    } Roth, brokerage and cash accounts have none.`.trim(),
  });
  if (owing.length > 1)
    parts.push({
      title: "Together",
      lines: owing.map((w, i) => ({ sign: i ? "+" : undefined, label: `${possessive(name(w))} RMD, from ${name(w) === "You" ? "your" : "their"} own accounts`, value: sum(d.accounts.filter((a) => a.owner === w), (a) => a.rmd) })),
      result: { label: `Must come out in ${d.year}`, value: d.plan.rmd },
    });
  for (const w of people) {
    const mine = d.accounts.filter((a) => a.owner === w && a.bucket === "pretax" && (a.start > 0.5 || a.rmd > 0.5));
    const born = d.people[w].birthYear;
    const startAge = rmdStartAge(born);
    const n = name(w);
    if (!mine.length) {
      parts.push({ title: `${n}, age ${age(d, w)}: no RMD`, text: `${possessive(n)} name isn't on any pre-tax account (IRA, 401(k) and the like), so there is nothing to figure one on.` });
      continue;
    }
    if (mine[0].factor <= 0) {
      parts.push({
        title: `${n}, age ${age(d, w)}: none until ${born + startAge}`,
        text: `Born in ${born}, so RMDs start the year of turning ${startAge}.`,
        table: { head: ["Account", "Balance", "RMD"], rows: mine.map((a) => [kindText(a), a.start, "none yet"]) },
      });
      continue;
    }
    const total = sum(mine, (a) => a.rmd);
    const began = born + startAge;
    parts.push({
      title: `${n}, age ${age(d, w)}: ${money(total)}`,
      text: `${began < d.year ? `RMDs began at ${startAge}, in ${began}.` : `${d.year} is the first RMD year (born in ${born}, so they start at ${startAge}).`} At ${age(d, w)} the IRS divisor is ${mine[0].factor.toFixed(1)}${
        d.plan.rmdDetails.find((x) => x.owner === w)?.joint ? `, from the joint-life table: ${name(w === "self" ? "spouse" : "self")} is more than 10 years younger and the only beneficiary, so the divisor is larger and the RMD smaller` : ""
      }.${
        d.deceased ? ` ${name(d.deceased)} has passed away in this plan, so ${possessive(name(d.deceased))} accounts are ${possessive(n).replace(/^Your$/, "yours")} now.` : ""
      }`,
      table: {
        head: ["Account", "Balance", "÷ divisor", "= RMD", "May be taken from"],
        rows: mine.map((a) => [kindText(a), a.start, a.factor.toFixed(1), a.rmd, rmdPoolText(a, mine, n)]),
        total: ["Total", sum(mine, (a) => a.start), "", total, ""],
      },
    });
  }
  if (owing.length) {
    const accts = d.accounts.filter((a) => a.rmd > 0.5 && owing.includes(a.owner));
    const firsts = owing.filter((w) => d.people[w].birthYear + rmdStartAge(d.people[w].birthYear) === d.year);
    parts.push({
      title: "Splitting it through the year",
      text: `Any schedule works as long as each amount is out by December 31. Taken evenly, that is:`,
      table: {
        head: ["Account", ...(d.couple ? ["Whose"] : []), "Whole year", "Each quarter", "Each month"],
        rows: accts.map((a) => [kindText(a), ...(d.couple ? [name(a.owner)] : []), a.rmd, a.rmd / 4, a.rmd / 12]),
        total: ["Total", ...(d.couple ? [""] : []), due, due / 4, due / 12],
      },
      note: firsts.length
        ? `${firsts.map(name).join(" and ")}: a first RMD may wait until April 1, ${d.year + 1}, but then two are taxed in ${d.year + 1}. The plan takes it in ${d.year}.`
        : undefined,
    });
    parts.push({
      title: "The rule on which account",
      text: "One person's IRAs may be added up and the total taken from any of them, and the same goes for their 403(b)s. A 401(k), 457(b) or TSP must each pay out its own RMD. Missing one costs a 25% tax on the shortfall (10% if fixed quickly).",
      note: d.grown ? "Balances are the forecast's year-end balances from the year before." : "Balances are the ones you entered. The IRS uses last December 31's, which is on your year-end statement, so use that for the exact amount.",
    });
  }
  return { title: `${d.year} required withdrawals`, value: due, parts };
}

// ─── Withdrawals ─────────────────────────────────────────────────────────────

const BUCKET_LABEL: Record<TaxBucket, string> = { pretax: "Pre-tax (IRA, 401(k))", taxable: "Cash and brokerage", roth: "Roth" };
const BUCKET_TAX: Record<TaxBucket, string> = { pretax: "taxed as income", taxable: "only the gain on a sale is taxed", roth: "tax-free" };

function withdrawalsBreakdown(d: YearDetail, h: Household, view: View): Breakdown {
  const name = nameIn(d.people);
  const out = d.accounts.filter((a) => some(a.withdrawn) && (view === "both" || a.owner === view));
  const inB = (b: TaxBucket) => sum(out.filter((a) => a.bucket === b), (a) => a.withdrawn);
  const w = view === "both" ? d.plan.withdrawals : { pretax: inB("pretax"), taxable: inB("taxable"), roth: inB("roth") };
  const rmd = view === "both" ? d.plan.rmd : sum(d.accounts.filter((a) => a.owner === view), (a) => a.rmd);
  const total = w.pretax + w.taxable + w.roth;
  const early = d.plan.early;
  const taxText = (a: AccountYear) => {
    if (a.kind === "cash") return "none";
    const acct = h.accounts.find((x) => x.id === a.id);
    if (early && a.bucket === "pretax" && early.pretaxBy[a.owner] > 0.5 && !penaltyFree(acct ?? a)) return "taxed as income, plus 10% before 59½";
    if (early && a.bucket === "roth" && early.rothBy[a.owner] > 0.5) return early.rothGrowthBy[a.owner] > 0.5 ? "growth is taxed, plus 10%, before 59½" : "10% on recent conversions";
    if (early && a.bucket === "roth" && early.rothGrowthBy[a.owner] > 0.5) return "growth is taxed: this Roth is under five years old";
    return BUCKET_TAX[a.bucket];
  };
  const parts: Part[] = [
    {
      title: "By type of account",
      lines: [
        { label: "Required from pre-tax accounts (RMDs)", value: Math.min(rmd, w.pretax) },
        { sign: "+", label: "More from pre-tax accounts", value: Math.max(0, w.pretax - rmd) },
        { sign: "+", label: "Cash and brokerage", value: w.taxable },
        { sign: "+", label: "Roth", value: w.roth },
      ],
      result: { label: `Taken out in ${d.year}`, value: total },
    },
  ];
  if (out.length)
    parts.push({
      title: "By account",
      table: {
        head: ["Account", ...(d.couple ? ["Whose"] : []), "Required", "Beyond required", "Total", "Tax"],
        rows: out.map((a) => [kindText(a), ...(d.couple ? [name(a.owner)] : []), Math.min(a.rmd, a.withdrawn), a.withdrawn - Math.min(a.rmd, a.withdrawn), a.withdrawn, taxText(a)]),
        total: ["Total", ...(d.couple ? [""] : []), sum(out, (a) => Math.min(a.rmd, a.withdrawn)), sum(out, (a) => a.withdrawn - Math.min(a.rmd, a.withdrawn)), sum(out, (a) => a.withdrawn), ""],
      },
      note: out.some((a) => a.bucket === "taxable") ? `Cash and brokerage: ${taxableOrderPhrase(taxableOrderFor(h, d.year))}.` : undefined,
    });
  if (view === "both" && d.couple && !d.deceased && w.pretax > 0.5)
    parts.push({
      title: "Pre-tax withdrawals by person",
      table: {
        head: ["Person", "Required", "Beyond required", "Total"],
        rows: alive(d).map((p) => {
          const mine = out.filter((a) => a.owner === p && a.bucket === "pretax");
          return [name(p), sum(mine, (a) => Math.min(a.rmd, a.withdrawn)), sum(mine, (a) => a.withdrawn - Math.min(a.rmd, a.withdrawn)), sum(mine, (a) => a.withdrawn)];
        }),
        total: ["Together", Math.min(d.plan.rmd, w.pretax), Math.max(0, w.pretax - d.plan.rmd), w.pretax],
      },
    });
  if (view === "both" && d.plan.conversion > 0.5) parts.push({ text: `The ${money(d.plan.conversion)} Roth conversion isn't here: that money moves to your Roth instead of being spent. See "Roth conversion".` });
  return { title: `${d.year} withdrawals`, value: total, parts };
}

// ─── Roth conversion ─────────────────────────────────────────────────────────

function conversionBreakdown(d: YearDetail, view: View): Breakdown {
  if (view !== "both") return conversionOf(d, view);
  const name = nameIn(d.people);
  const { conversion, conversionFunding: f } = d.plan;
  if (conversion <= 0.5) return { title: `${d.year} Roth conversion`, value: 0, parts: [{ text: `The plan moves nothing from pre-tax to Roth in ${d.year}.` }] };
  const whose = (a: AccountYear) => (d.couple ? [name(a.owner)] : []);
  const from = d.accounts.filter((a) => a.bucket === "pretax" && some(a.converted));
  const to = d.accounts.filter((a) => a.bucket === "roth" && some(a.converted));
  const toRoth = f ? f.toRoth : conversion;
  const parts: Part[] = [
    {
      title: "Comes out of",
      table: {
        head: ["Pre-tax account", ...(d.couple ? ["Whose"] : []), "Before", "Converted"],
        rows: from.map((a) => [kindText(a), ...whose(a), a.start - a.withdrawn, -a.converted]),
        total: ["Total", ...(d.couple ? [""] : []), sum(from, (a) => a.start - a.withdrawn), conversion],
      },
      note: "“Before” is the balance after the year's withdrawals. An RMD can't be converted, so it always comes out first.",
    },
  ];
  if (f)
    parts.push({
      title: "The tax it adds",
      lines: [
        { label: "Income tax on the converted amount", value: f.incomeTax },
        { sign: "+", label: "Capital-gains tax on investments sold to pay it", value: f.gainTax },
        { sign: "+", label: "10% early-withdrawal penalty on money withheld", value: f.penalty },
      ],
      result: { label: "Tax caused by the conversion", value: d.plan.conversionTax },
      note: "Figured as the year's whole tax with the conversion, less the tax without it.",
    });
  if (f)
    parts.push({
      title: "Who pays that tax",
      lines: [
        ...f.byAccount.map((p, i): Line => ({ sign: i ? "+" : undefined, label: `${p.label}${p.gain > 0.5 ? ` (sale, ${money(p.gain)} of it gain)` : ""}`, value: p.amount })),
        { sign: f.byAccount.length ? "+" : undefined, label: "Withheld from the converted money", value: f.withheld },
      ],
      result: { label: "Tax paid", value: d.plan.conversionTax },
    });
  parts.push({
    title: "Lands in",
    lines: [
      { label: "Converted", value: conversion },
      { sign: "−", label: "Withheld for tax", value: conversion - toRoth },
    ],
    result: { label: "Into Roth", value: toRoth },
    table: { head: ["Roth account", ...(d.couple ? ["Whose"] : []), "Added"], rows: to.map((a) => [kindText(a), ...whose(a), a.converted]), total: ["Total", ...(d.couple ? [""] : []), toRoth] },
    note: d.couple ? "Each person's conversion can only go into their own Roth." : undefined,
  });
  return { title: `${d.year} Roth conversion`, value: conversion, parts };
}

function conversionOf(d: YearDetail, who: Who): Breakdown {
  const n = nameIn(d.people)(who);
  const all = d.plan.conversion;
  const from = d.accounts.filter((a) => a.owner === who && a.bucket === "pretax" && some(a.converted));
  const to = d.accounts.filter((a) => a.owner === who && a.bucket === "roth" && some(a.converted));
  const mine = -sum(from, (a) => a.converted);
  const title = `${d.year} Roth conversion`;
  if (mine <= 0.5) return { title, value: 0, parts: [{ text: `Nothing is converted from ${possessive(n)} accounts in ${d.year}.` }] };
  const share = mine / all;
  const landed = sum(to, (a) => a.converted);
  return {
    title,
    value: mine,
    parts: [
      { title: "Comes out of", table: { head: ["Pre-tax account", "Before", "Converted"], rows: from.map((a) => [kindText(a), a.start - a.withdrawn, -a.converted]), total: ["Total", sum(from, (a) => a.start - a.withdrawn), mine] } },
      { title: "Lands in", lines: [{ label: "Converted", value: mine }, { sign: "−", label: "Withheld for tax", value: mine - landed }], result: { label: `Into ${possessive(n)} own Roth`, value: landed } },
      {
        title: "Its part of the tax",
        lines: [{ label: "Tax caused by the whole conversion", value: d.plan.conversionTax }, { sign: "×", label: `${possessive(n)} part of the conversion`, value: percent(share), by: share }],
        result: { label: "In proportion", value: d.plan.conversionTax * share },
        note: d.couple && !d.deceased ? "You file one return, so this split is only for information." : undefined,
      },
    ],
  };
}

// ─── Tax ─────────────────────────────────────────────────────────────────────

function bracketRows(bands: { rate: number; upTo: number }[], f: number, from: number, to: number): { rows: Cell[][]; tax: number } {
  let prev = 0;
  let tax = 0;
  const rows: Cell[][] = [];
  for (const b of bands) {
    const top = b.upTo * f;
    const slice = Math.max(0, Math.min(to, top) - Math.max(from, prev));
    if (slice > 0.005) {
      rows.push([percent(b.rate, Number.isInteger(Math.round(b.rate * 1e6) / 1e4) ? 0 : 1), Number.isFinite(top) ? `${money(prev)} – ${money(top)}` : `over ${money(prev)}`, slice, slice * b.rate]);
      tax += slice * b.rate;
    }
    prev = top;
  }
  return { rows, tax };
}

/** Whose income is whose. Pensions, rentals and investment income aren't kept by
 *  person in the plan, so they're listed as shared. */
function incomeBy(d: YearDetail) {
  const p = d.plan;
  const ssAll = p.income.socialSecurity;
  const of = (w: Who, field: "withdrawn" | "converted") => Math.abs(sum(d.accounts.filter((a) => a.owner === w && a.bucket === "pretax"), (a) => a[field]));
  const person = (w: Who) => {
    const ss = ssAll > 0.5 ? (p.tax.taxableSocialSecurity * p.fixed.socialSecurityBy[w]) / ssAll : 0;
    const se = payrollTax([{ wages: p.fixed.wagesBy[w], selfEmployed: d.people[w].work?.selfEmployed }], p.filingStatus, p.inflationFactor).seDeduction;
    const x = { withdrawals: of(w, "withdrawn"), conversion: of(w, "converted"), afterTax: p.split.afterTax[w], ss, wages: p.fixed.wagesBy[w], rothGrowth: p.early?.rothGrowthBy[w] ?? 0, se };
    return { ...x, total: x.withdrawals + x.conversion - x.afterTax + x.ss + x.wages + x.rothGrowth - x.se };
  };
  const self = person("self");
  const spouse = person("spouse");
  return { self, spouse, shared: p.tax.agi - self.total - spouse.total };
}

function taxOf(d: YearDetail, who: Who): Breakdown {
  const name = nameIn(d.people);
  const n = name(who);
  const by = incomeBy(d);
  const me = by[who];
  const agi = d.plan.tax.agi;
  // The 10% for early withdrawals belongs to whoever took them; the rest is shared out by income.
  const early = d.plan.early;
  const penaltyOf = (w: Who) => (early ? EARLY_PENALTY_RATE * (early.pretaxBy[w] + early.rothBy[w]) + (SIMPLE_PENALTY_RATE - EARLY_PENALTY_RATE) * early.simpleBy[w] : 0);
  const tax = d.plan.tax.totalTax - (early?.penalty ?? 0);
  const people = alive(d);
  const part = (x: number): Cell[] => [x, agi > 0.5 ? percent(x / agi) : "—", agi > 0.5 ? (tax * x) / agi : 0];
  const rows: Cell[][] = [...people.map((w) => [name(w), ...part(by[w].total)]), ...(some(by.shared) ? [["Shared", ...part(by.shared)]] : [])];
  return {
    title: `${d.year} income tax`,
    value: (agi > 0.5 ? (tax * me.total) / agi : 0) + penaltyOf(who),
    parts: [
      { text: people.length > 1 ? `You file one joint return, so the law gives you one tax bill (${money(d.plan.tax.totalTax)}), not one each. This shows the income ${n} brings to it, and a share of the bill in proportion. Choose “Together” for how the bill itself is figured.` : undefined },
      {
        title: `${possessive(n)} income on the return`,
        lines: [
          { label: `Withdrawals from ${possessive(n)} IRA/401(k)s`, value: me.withdrawals },
          { sign: "+", label: `Conversions from ${possessive(n)} accounts`, value: me.conversion },
          { sign: "+", label: `Taxable part of ${possessive(n)} Social Security`, value: me.ss },
          { sign: "+", label: `${possessive(n)} wages`, value: me.wages },
          { sign: "−", label: AFTER_TAX, value: me.afterTax },
          { sign: "+", label: ROTH_GROWTH, value: me.rothGrowth },
          { sign: "−", label: "Half of self-employment tax", value: me.se },
        ],
        result: { label: `${n}, in total`, value: me.total },
      },
      {
        title: "The one bill, split in proportion to income",
        table: { head: ["", "Income", "Share", "Tax"], rows, total: ["Total", agi, "", agi > 0.5 ? tax : 0] },
        note: some(by.shared) ? "Shared: pension, rental, dividends, interest and gains, which the plan doesn't keep by person." : undefined,
      },
      ...(early && early.penalty > 0.5
        ? [
            {
              title: "Plus the penalty for money taken before 59½",
              lines: [
                { label: `${possessive(n)} share from above`, value: agi > 0.5 ? (tax * me.total) / agi : 0 },
                { sign: "+" as const, label: `${early.simpleBy[who] > 0.5 ? "10% (25% from a new SIMPLE IRA)" : "10%"} of ${money(early.pretaxBy[who] + early.rothBy[who])} ${n} took early`, value: penaltyOf(who) },
              ],
              result: { label: `${n}, in total`, value: (agi > 0.5 ? (tax * me.total) / agi : 0) + penaltyOf(who) },
            },
          ]
        : []),
    ],
  };
}

/** What a state's subtractions take off beyond zero. */
const taxableGap = (m: StateMath, taxable: number) => taxable - m.start.value - sum(m.subtractions, (l) => l.value);

function taxBreakdown(d: YearDetail, view: View): Breakdown {
  if (view !== "both") return taxOf(d, view);
  const p = d.plan;
  const t = p.tax;
  const i = p.income;
  const c = FILING_CONSTANTS[p.filingStatus];
  const f = p.inflationFactor;
  const name = nameIn(d.people);
  const by = (field: "withdrawn" | "converted") =>
    alive(d).map((w) => [w, Math.abs(sum(d.accounts.filter((a) => a.owner === w && a.bucket === "pretax"), (a) => a[field]))] as const).filter(([, n]) => n > 0.5);
  const split = (field: "withdrawn" | "converted") => {
    const xs = by(field);
    return xs.length > 1 ? ` (${xs.map(([w, n]) => `${name(w)} ${money(n)}`).join(", ")})` : "";
  };
  const penalty = (p.conversionFunding?.penalty ?? 0) + (p.early?.penalty ?? 0);
  const parts: Part[] = [
    {
      title: "1. Income the IRS counts (AGI)",
      lines: [
        { label: `IRA/401(k) withdrawals${split("withdrawn")}`, value: i.pretaxWithdrawals },
        { sign: "+", label: `Roth conversion${split("converted")}`, value: i.conversion },
        { sign: "+", label: "Taxable part of Social Security", value: t.taxableSocialSecurity },
        { sign: "+", label: "Pension", value: i.pension },
        { sign: "+", label: "Wages", value: i.wages },
        { sign: "+", label: "Rental, annuity and other income", value: i.otherIncome },
        { sign: "+", label: "Dividends and fund distributions", value: i.qualifiedDividends + i.ordinaryDividends + i.capGainDistributions },
        { sign: "+", label: "Taxable interest", value: i.taxableInterest },
        { sign: "+", label: "Gains on investments sold", value: i.saleGains },
        { sign: "+", label: "Gain on selling the home, above the federal exclusion", value: i.homeGain },
        { sign: "−", label: AFTER_TAX, value: i.afterTaxIra },
        { sign: "+", label: ROTH_GROWTH, value: i.rothGrowth },
        { sign: "−", label: "Half of self-employment tax", value: i.seDeduction },
      ],
      result: { label: "Adjusted gross income", value: t.agi },
      note: `${i.rothGrowth > 0.5 ? "Other Roth" : "Roth"} withdrawals, cash, and what you originally paid for investments aren't income.`,
    },
  ];
  if (i.socialSecurity > 0.5) {
    const other = t.agi - t.taxableSocialSecurity + i.taxExemptInterest;
    const cap = 0.85 * i.socialSecurity;
    parts.push({
      title: "How much Social Security is taxed",
      lines: [
        { label: "Your other income", value: other },
        { sign: "+", label: "Half of Social Security", value: i.socialSecurity / 2 },
      ],
      result: { label: "The IRS's test amount", value: other + i.socialSecurity / 2 },
      note:
        t.taxableSocialSecurity < 0.5
          ? `Under ${money(c.ssBase)}, so none of it is taxed.`
          : Math.abs(t.taxableSocialSecurity - cap) < 1
            ? `Well over ${money(c.ssSecond)}, so the most the law allows is taxed: 85% of ${money(i.socialSecurity)} = ${money(cap)}.`
            : `Over ${money(c.ssBase)}, so part is taxed (50% of each dollar over that, 85% over ${money(c.ssSecond)}): ${money(t.taxableSocialSecurity)} of ${money(i.socialSecurity)}.`,
    });
  }
  if (i.afterTaxIra > 0.5) {
    const out = p.split.ira.self + p.split.ira.spouse;
    parts.push({
      title: "The after-tax part of the IRA money",
      lines: [{ label: "Taken or converted from IRAs", value: out }, { sign: "×", label: "Share that was put in after tax", value: percent(i.afterTaxIra / out, 2), by: i.afterTaxIra / out }],
      result: { label: "Not taxed again", value: i.afterTaxIra },
      note: `The IRS spreads after-tax money evenly across all of one person's IRAs (Form 8606), so you can't take out just that part.${d.couple ? " It's figured separately for each spouse." : ""}`,
    });
  }
  const medical = t.medicalDeduction;
  const std = medical > 0 ? 0 : c.stdDeduction * f;
  const extra = medical > 0 ? 0 : c.addlStd65 * f * p.num65Plus;
  parts.push({
    title: "2. Less deductions",
    lines: [
      { label: "Adjusted gross income", value: t.agi },
      { sign: "−", label: `Standard deduction (${p.filingStatus === "mfj" ? "married, filing jointly" : "single"})`, value: std },
      { sign: "−", label: `Extra for ${p.num65Plus === 2 ? "two people" : "being"} 65 or older`, value: extra },
      { sign: "−", label: `Medical costs above 7.5% of income (${money(p.health.medical)} of care, less ${money(0.075 * t.agi)})`, value: medical },
      { sign: "−", label: "Senior deduction (2025–2028)", value: Math.max(0, t.deductions - std - extra - medical) },
      { sign: "+", label: "Deductions you can't use", value: Math.max(0, t.deductions - t.agi) },
    ],
    result: { label: "Taxable income", value: t.taxableIncome },
    note: `Deductions come to ${money(t.deductions)}.${medical > 0 ? " Itemizing the medical costs beats the standard deduction this year." : ""}`,
  });
  const raised = (bands: { rate: number; upTo: number }[]) => (t.rateFactor === 1 ? bands : bands.map((b) => ({ ...b, rate: b.rate * t.rateFactor })));
  if (t.rateFactor !== 1) parts.push({ text: `Your “What if?” test raises federal rates ${percent(t.rateFactor - 1, 0)} this year, so each rate below is today's × ${t.rateFactor.toFixed(2)}.` });
  const ord = bracketRows(raised(c.ordinary), f, 0, t.ordinaryTaxableIncome);
  if (ord.rows.length)
    parts.push({
      title: "3. Federal tax, bracket by bracket",
      text: t.preferentialIncome > 0.5 ? `${money(t.preferentialIncome)} of taxable income is long-term gains and qualified dividends, taxed at their own rates below. The other ${money(t.ordinaryTaxableIncome)}:` : undefined,
      table: { head: ["Rate", "Bracket", "Your income in it", "Tax"], rows: ord.rows, total: ["Total", "", t.ordinaryTaxableIncome, t.ordinaryTax] },
    });
  const pref = bracketRows(raised(c.ltcg), f, t.ordinaryTaxableIncome, t.ordinaryTaxableIncome + t.preferentialIncome);
  if (pref.rows.length)
    parts.push({
      title: "Gains and qualified dividends",
      text: "These sit on top of your other taxable income, which decides their rate.",
      table: { head: ["Rate", "Range", "Your amount in it", "Tax"], rows: pref.rows, total: ["Total", "", t.preferentialIncome, t.capitalGainsTax] },
    });
  const st = t.state;
  if (hasIncomeTax(st.state)) {
    const m = st.explain();
    parts.push({
      title: `4. ${st.stateName} tax`,
      text: st.note,
      lines: [m.start, ...m.subtractions.map((l): Line => (l.value < 0 ? { sign: "−", label: l.label, value: -l.value } : { sign: "+", label: l.label, value: l.value })), ...(taxableGap(m, st.taxableIncome) > 0.5 ? [{ sign: "+", label: "Deductions you can't use", value: taxableGap(m, st.taxableIncome) } as Line] : [])],
      result: { label: `Income ${st.stateName} taxes`, value: st.taxableIncome },
    });
    if (st.taxableIncome > 0.5) {
      const base = sum(m.brackets, (b) => b.tax);
      parts.push({
        table: { head: ["State rate", "Your income in it", "Tax"], rows: m.brackets.map((b) => [percent(b.rate, 2).replace(/\.?0+%$/, "%"), b.amount, b.tax]), total: ["Total", sum(m.brackets, (b) => b.amount), base] },
        ...(m.after.length
          ? {
              lines: [{ label: "From the rates", value: base }, ...m.after.map((l): Line => (l.value < 0 ? { sign: "−", label: l.label, value: -l.value } : { sign: "+", label: l.label, value: l.value }))],
              result: { label: `${st.stateName} tax`, value: t.stateTax },
            }
          : {}),
      });
    }
  } else if (st.state !== "none") parts.push({ title: `4. ${st.stateName} tax: none`, text: st.note });
  const aca = t.aca;
  if (aca)
    parts.push(
      aca.credit > 0.5
        ? {
            title: "Health-insurance credit",
            lines: [
              { label: "Full price of marketplace insurance", value: p.health.marketplaceBy.self + p.health.marketplaceBy.spouse },
              { sign: "−", label: `What your income says you can pay: ${percent(aca.share, 2)} of ${money(aca.income)}`, value: aca.share * aca.income },
            ],
            result: { label: "Credit that lowers the federal tax", value: aca.credit },
            note: `The income here also counts untaxed Social Security and muni interest. Above ${money(aca.cutoff)} (four times the poverty guideline of ${money(aca.poverty)}) the whole credit is lost. Most people have it sent straight to the insurer each month.`,
          }
        : { title: "No health-insurance credit", text: aca.income > aca.cutoff ? `Income for the credit is ${money(aca.income)}, over the ${money(aca.cutoff)} cutoff (four times the poverty guideline), so marketplace insurance is at full price this year.` : `At ${money(aca.income)} of income, your expected share is already more than the insurance costs.` },
    );
  if (p.early && p.early.penalty > 0.5) {
    const e = p.early;
    parts.push({
      title: "The penalty for money taken before 59½",
      lines: [
        ...alive(d).filter((w) => e.pretaxBy[w] > 0.5).map((w): Line => ({ sign: "+", label: `${possessive(name(w))} IRA/401(k) withdrawals before 59½`, value: e.pretaxBy[w] })),
        ...alive(d).filter((w) => e.rothBy[w] > 0.5).map((w): Line => ({ sign: "+", label: `${possessive(name(w))} Roth growth and conversions under five years old`, value: e.rothBy[w] })),
        { sign: "×", label: "IRS penalty", value: "10%", by: EARLY_PENALTY_RATE },
        ...(e.simpleBy.self + e.simpleBy.spouse > 0.5 ? [{ sign: "+", label: `15% more on ${money(e.simpleBy.self + e.simpleBy.spouse)} from a SIMPLE IRA in its first two years`, value: (SIMPLE_PENALTY_RATE - EARLY_PENALTY_RATE) * (e.simpleBy.self + e.simpleBy.spouse) } as Line] : []),
      ],
      result: { label: "Added to the federal tax", value: e.penalty },
      note: alive(d).some((w) => { const s = earlyShare(d.people[w], d.year); return s > 0 && s < 1; }) ? "In the year someone reaches 59½, withdrawals are taken as spread evenly, so only the months before it count." : "Roth conversions aren't penalized.",
    });
  }
  parts.push({
    title: "The whole bill",
    lines: [
      { label: "Federal income tax", value: t.ordinaryTax },
      { sign: "+", label: "Federal tax on gains and dividends", value: t.capitalGainsTax },
      { sign: "+", label: "3.8% tax on investment income", value: t.niit },
      { sign: "+", label: "Penalty on money taken before 59½", value: penalty },
      { sign: "−", label: "Health-insurance credit", value: aca?.credit ?? 0 },
      { sign: "+", label: t.state.localTax > 0.5 ? "State and local tax" : "State tax", value: t.stateTax },
    ],
    result: { label: `Total ${d.year} tax`, value: t.totalTax },
    note: `Federal ${money(t.federalTax)}, state ${money(t.stateTax)}. ${
      (p.conversionFunding?.withheld ?? 0) > 0.5 ? `${money(p.conversionFunding!.withheld)} is withheld from the conversion, which leaves ${money(t.totalTax - p.conversionFunding!.withheld)} for you to set aside. ` : ""
    }Top bracket: ${percent(t.marginalOrdinaryRate, 0)}. ${p.ficaTax > 0.5 ? `Payroll tax on wages (${money(p.ficaTax)}) is separate; see “Spending money”.` : ""}`.trim(),
  });
  if (p.conversionTax > 0.5)
    parts.push({
      title: "What causes it",
      lines: [
        { label: "Your income and spending", value: t.totalTax - p.conversionTax },
        { sign: "+", label: "The Roth conversion", value: p.conversionTax },
      ],
      result: { label: `Total ${d.year} tax`, value: t.totalTax },
    });
  return { title: `${d.year} income tax`, value: t.totalTax, parts };
}

// ─── Spending money ──────────────────────────────────────────────────────────

function spendingOf(d: YearDetail, who: Who): Breakdown {
  const name = nameIn(d.people);
  const n = name(who);
  const p = d.plan;
  const out = (w: Who, b: TaxBucket) => sum(d.accounts.filter((a) => a.owner === w && a.bucket === b), (a) => a.withdrawn);
  const total = (w: Who) => p.fixed.socialSecurityBy[w] + p.fixed.wagesBy[w] + out(w, "pretax") + out(w, "taxable") + out(w, "roth");
  const people = alive(d);
  const invest = d.dividendsSpent ? p.income.qualifiedDividends + p.income.ordinaryDividends + p.income.capGainDistributions + p.income.taxableInterest + p.income.taxExemptInterest : 0;
  const shared = p.fixed.pension + p.fixed.otherIncome + invest;
  const taxes = p.tax.totalTax - p.conversionTax + p.ficaTax;
  return {
    title: `${d.year} spending money`,
    value: total(who),
    parts: [
      {
        title: `What ${n} brings in, before tax`,
        lines: [
          { label: "Social Security", value: p.fixed.socialSecurityBy[who] },
          { sign: "+", label: "Wages", value: p.fixed.wagesBy[who] },
          { sign: "+", label: "From pre-tax accounts (IRA, 401(k)), RMDs included", value: out(who, "pretax") },
          { sign: "+", label: "From cash and brokerage", value: out(who, "taxable") },
          { sign: "+", label: "From Roth", value: out(who, "roth") },
        ],
        result: { label: `${n}, in total`, value: total(who) },
        note: "A joint account counts under whoever it's listed for on the Accounts tab.",
      },
      {
        title: "How that fits the household",
        lines: [
          ...people.map((w, i): Line => ({ sign: i ? "+" : undefined, label: name(w), value: total(w) })),
          { sign: "+", label: "Shared (pension, other income, dividends you spend)", value: shared },
          { sign: "−", label: "Taxes (one bill for the household)", value: taxes },
        ],
        result: { label: "Cash in hand after tax", value: p.netCash },
      },
    ],
  };
}

/** What the year's spending is made of: everyday spending, plus insurance, care
 *  and a next home when there are any. */
function spendLines(d: YearDetail): Line[] {
  const p = d.plan;
  const name = nameIn(d.people);
  const h = p.health;
  const extra: Line[] = [
    ...alive(d).flatMap((w): Line[] => [
      { sign: "+", label: `${possessive(name(w))} health insurance before 65, full price`, value: h.marketplaceBy[w] },
      { sign: "+", label: `${possessive(name(w))} long-term care`, value: h.careBy[w] },
      { sign: "−", label: `Paid by ${possessive(name(w)).replace(/^Your$/, "your")} care insurance`, value: h.careInsuranceBy[w] },
    ]),
    { sign: "+", label: "Next home, beyond what the sale brings in", value: p.homeShort },
  ];
  return [{ label: extra.some((l) => some(l.value as number)) ? "Everyday spending" : "Your spending for the year", value: p.spendingTarget - h.total - p.homeShort }, ...extra];
}

function spendingBreakdown(d: YearDetail, view: View): Breakdown {
  if (view !== "both") return spendingOf(d, view);
  const p = d.plan;
  const name = nameIn(d.people);
  const invest = p.income.qualifiedDividends + p.income.ordinaryDividends + p.income.capGainDistributions + p.income.taxableInterest + p.income.taxExemptInterest;
  const aca = p.tax.aca && p.tax.aca.credit > 0.5;
  const spendTax = p.tax.totalTax - p.conversionTax;
  const left = p.netCash - p.spendingTarget;
  const premium = p.tax.irmaa.householdAnnual;
  const own = p.fixed.socialSecurity + p.fixed.pension + p.fixed.wages + p.fixed.otherIncome + (d.dividendsSpent ? invest : 0);
  const drawn = p.withdrawals.pretax + p.withdrawals.taxable + p.withdrawals.roth;
  const parts: Part[] = [
    {
      title: "Income that arrives on its own",
      lines: [
        ...alive(d).map((w, i): Line => ({ sign: i ? "+" : undefined, label: `${possessive(name(w))} Social Security`, value: p.fixed.socialSecurityBy[w] })),
        { sign: "+", label: "Pension", value: p.fixed.pension },
        { sign: "+", label: "Wages", value: p.fixed.wages },
        { sign: "+", label: "Rental, annuity and other income", value: p.fixed.otherIncome },
        { sign: "+", label: "Dividends and interest you spend", value: d.dividendsSpent ? invest : 0 },
      ],
      result: { label: "Income", value: own },
      note: `${own > 0.5 ? `About ${money((own - p.ficaTax) / 12)} a month${p.ficaTax > 0.5 ? `, or ${money(own - p.ficaTax)} for the year, after payroll tax (your pay is ${money(p.fixed.wages - p.ficaTax)} after it)` : " over the year"}. ` : ""}${
        !d.dividendsSpent && invest > 0.5 ? `Dividends and interest (${money(invest)}) stay invested, so they aren't counted.` : ""
      }`.trim() || undefined,
    },
    {
      title: "Plus what you take from your accounts",
      lines: [
        { label: "Income", value: own },
        { sign: "+", label: "Required withdrawals (RMDs)", value: Math.min(p.rmd, p.withdrawals.pretax) },
        { sign: "+", label: "More from IRA/401(k)", value: Math.max(0, p.withdrawals.pretax - p.rmd) },
        { sign: "+", label: "From cash and brokerage", value: p.withdrawals.taxable },
        { sign: "+", label: "From Roth", value: p.withdrawals.roth },
      ],
      result: { label: "Money in, before tax", value: own + drawn },
      note: drawn > 0.5 ? `${money(drawn)} of it comes from your accounts.` : undefined,
    },
    {
      title: "Less tax",
      lines: [
        { label: "Money in, before tax", value: own + drawn },
        { sign: "−", label: p.conversionTax > 0.5 ? "Income tax (the conversion's is paid separately)" : (p.early?.penalty ?? 0) > 0.5 ? "Income tax, with the penalty for money taken before 59½" : aca ? "Income tax, less the health-insurance credit" : "Income tax", value: spendTax },
        { sign: "−", label: "Payroll tax on wages", value: p.ficaTax },
      ],
      result: { label: "Cash in hand after tax", value: p.netCash },
      note: p.ficaTax > 0.5 ? "Payroll tax: 6.2% for Social Security, up to a yearly wage limit, plus 1.45% for Medicare. Self-employed people pay both halves, 15.3%, on 92.35% of earnings. High earners pay 0.9% more." : undefined,
    },
  ];
  parts.push(
    left < -1
      ? { title: "Short of the target", lines: [...spendLines(d), { sign: "−", label: "Cash in hand", value: p.netCash }], result: { label: "Not covered", value: -left } }
      : {
          title: "What it covers",
          lines: [
            ...spendLines(d),
            { sign: "+", label: "Left over", value: left },
          ],
          result: { label: "Cash in hand after tax", value: p.netCash },
          note: left > 1 ? `The required withdrawals bring in more than you spend. ${premium > 0.5 ? `${money(Math.min(left, premium))} of it pays Medicare's surcharge; the` : "The"} rest is saved for you.` : undefined,
        },
    { title: "Per month", lines: [{ label: "Spending for the year", value: p.spendingTarget }, { sign: "÷", label: "months", value: "12", by: 12 }], result: { label: "A month, after tax", value: p.spendingTarget / 12 } },
  );
  return { title: `${d.year} spending money`, value: p.spendingTarget, parts };
}

// ─── Social Security ─────────────────────────────────────────────────────────

const AFTER_TAX = "The after-tax part of IRA money (already taxed once)";
const ROTH_GROWTH = "Roth growth taken too early to be tax-free";

/** How a benefit on a former or late spouse's record is figured. */
function formerPart(b: FormerBenefit, inYear: number, year: number): Part {
  const started = year >= b.startYear;
  const at = Number.isInteger(b.startAge) ? `${b.startAge}` : b.startAge.toFixed(1);
  const cut: Line = { sign: "×", label: b.factor < 1 ? `For starting it at ${at}` : "No cut: started at full retirement age or later", value: percent(b.factor, 1), by: b.factor };
  const when = started ? `${money(inYear)} of it arrives in ${year}.` : `It starts in ${b.startYear}.`;
  return b.kind === "divorced"
    ? {
        title: "On your former spouse's record",
        text: "After a marriage of 10 years or more, Social Security tops you up to half of your former spouse's full-retirement amount. It doesn't lower theirs, and they aren't told. It stops if you remarry.",
        lines: [{ label: "Half of their full-retirement amount", value: b.base }, { sign: "−", label: "Your own benefit", value: b.own }, cut],
        result: { label: "Added to your own check, a full year", value: b.annual },
        note: when,
      }
    : {
        title: "Survivor benefit on your late spouse's record",
        text: "You're paid the larger of the two checks, never both. A survivor's check can start at 60, separately from your own.",
        lines: [{ label: "Their full-retirement amount", value: b.base }, cut],
        result: { label: "Survivor benefit, a full year", value: b.whole },
        note: `${b.own > 0.5 ? `Your own benefit is ${money(b.own)}. ` : ""}${when}`,
      };
}

/** How a spousal benefit is figured. `checks` is how many arrive this year (0 = not started). */
function spousalPart(t: SpousalTopUp, checks: number, name: (w: Who) => string, own: number, held = 0, got?: number): Part {
  const n = name(t.who);
  const ages = `${Number.isInteger(t.startAge) ? t.startAge : t.startAge.toFixed(1)}`;
  return {
    title: checks > 0 ? `${possessive(n)} spousal benefit` : `${possessive(n)} spousal benefit, once both have claimed`,
    text: `Social Security tops up the lower earner to half of the other spouse's full-retirement amount. It starts once both have claimed, and ends if either passes away.`,
    lines: [
      { label: `Half of ${possessive(name(t.worker)).replace(/^Your$/, "your")} full-retirement amount`, value: t.half },
      { sign: "−", label: `${possessive(n)} own benefit`, value: t.own },
      { sign: "×", label: t.factor < 1 ? `For starting it at ${ages}` : "No cut: started at full retirement age or later", value: percent(t.factor, 1), by: t.factor },
      ...(checks > 0 && checks < 12 ? [{ sign: "×", label: `${checks} of 12 checks arrive this year`, value: `${checks}/12`, by: checks / 12 } as Line] : []),
      ...(held > 0.5 ? [{ sign: "−", label: "Held back because of wages (paid back later)", value: held } as Line] : []),
    ],
    result: { label: checks > 0 ? "Spousal benefit this year" : "A year once it starts (this year's dollars)", value: got ?? (t.annual * (checks || 12)) / 12 },
    note: `${money(t.annual / 12)} a month${own > 0.5 ? `, or ${money((t.annual + own) / 12)} together with ${possessive(n).replace(/^Your$/, "your")} own benefit` : ""}.`,
  };
}

function ssBreakdown(d: YearDetail, view: View): Breakdown {
  const name = nameIn(d.people);
  const parts: Part[] = [];
  const people = alive(d).filter((w) => view === "both" || w === view);
  if (people.length > 1 && people.every((w) => d.plan.fixed.socialSecurityBy[w] > 0.5))
    parts.push({
      title: "Together",
      lines: people.map((w, i) => ({ sign: i ? "+" : undefined, label: name(w), value: d.plan.fixed.socialSecurityBy[w] })),
      result: { label: `Received in ${d.year}`, value: d.plan.fixed.socialSecurity },
    });
  const topUp = d.plan.filingStatus === "single" ? null : spousalTopUp(d.people);
  const cutBy = d.plan.ssFactor;
  if (cutBy !== 1) parts.push({ text: `Your “What if?” test pays ${percent(cutBy, 0)} of every check from this year on.` });
  for (const w of people) {
    const s = d.people[w];
    const n = name(w);
    const a = age(d, w);
    const got = d.plan.fixed.socialSecurityBy[w];
    const top = topUp?.who === w ? topUp : null;
    const topChecks = top ? spousalChecksInYear(d.people, top, d.year) : 0;
    const former = w === "self" && !d.couple ? formerBenefit(d.people) : null;
    const fromFormer = former ? formerInYear(d.people, d.year) : 0;
    if (former && (s.socialSecurityAnnual <= 0.5 || a < s.ssClaimAge)) {
      parts.push({ ...formerPart(former, fromFormer, d.year), ...(got > 0.5 ? {} : {}) });
      if (s.socialSecurityAnnual <= 0.5) continue;
    }
    if (s.socialSecurityAnnual <= 0.5) {
      if (!top) parts.push({ title: `${n}: none entered` });
      else {
        const lost = d.plan.earningsTest.find((e) => e.who === w)?.withheld ?? 0;
        parts.push({ ...spousalPart(top, topChecks, name, 0, lost, topChecks > 0 ? got : undefined), title: topChecks > 0 ? `${n}, age ${a}: ${money(got)}` : `${n}, age ${a}: a spousal benefit starts in ${Math.max(top.startYear, d.year + 1)}` });
      }
      continue;
    }
    const checks = ssChecksInYear(s, d.year);
    const factor = ssBenefitFactor(s.birthYear, s.ssClaimAge);
    const fra = fullRetirementAge(s.birthYear);
    const fraText = Number.isInteger(fra) ? `${fra}` : `${Math.floor(fra)} and ${Math.round((fra % 1) * 12)} months`;
    const claim = Number.isInteger(s.ssClaimAge) ? `${s.ssClaimAge}` : s.ssClaimAge.toFixed(1);
    const yearly = s.socialSecurityAnnual * factor;
    if (a < s.ssClaimAge) {
      parts.push({
        title: `${n}, age ${a}: starts at ${claim}, in ${s.birthYear + Math.ceil(s.ssClaimAge)}`,
        lines: [
          { label: `Yearly benefit at full retirement age (${fraText})`, value: s.socialSecurityAnnual },
          { sign: "×", label: `For claiming at ${claim}`, value: percent(factor, 1), by: factor },
        ],
        result: { label: "A year once it starts (this year's dollars)", value: yearly },
        note: `${money(yearly / 12)} a month.`,
      });
      if (top) parts.push(spousalPart(top, 0, name, yearly));
      continue;
    }
    const held = d.plan.earningsTest.find((e) => e.who === w)?.withheld ?? 0;
    parts.push({
      title: `${n}, age ${a}: ${money(got)}`,
      text: d.deceased ? `${name(d.deceased)} has passed away in this plan: the larger of the two checks continues and the smaller one stops.` : undefined,
      lines: [
        { label: `Yearly benefit at full retirement age (${fraText})`, value: s.socialSecurityAnnual },
        { sign: "×", label: factor === 1 ? "Claimed at full retirement age" : `For claiming at ${claim}`, value: percent(factor, 1), by: factor },
        ...(checks < 12 ? [{ sign: "×", label: `${checks} of 12 checks arrive the year it starts`, value: `${checks}/12`, by: checks / 12 } as Line] : []),
        ...(topChecks > 0 ? [{ sign: "+", label: "Spousal benefit (figured below)", value: (top!.annual * topChecks) / 12 } as Line] : []),
        ...(fromFormer > 0.5 ? [{ sign: "+", label: former!.kind === "died" ? "More on your late spouse's record (figured below)" : "Your former spouse's record (figured below)", value: fromFormer } as Line] : []),
        ...(cutBy !== 1 ? [{ sign: "×", label: "Cut in your “What if?” test", value: percent(cutBy, 0), by: cutBy } as Line] : []),
        ...(held > 0.5 ? [{ sign: "−", label: "Held back because of wages (paid back later)", value: held } as Line] : []),
      ],
      result: { label: `Received in ${d.year}`, value: got },
      note: `${checks === 12 ? `${money(got / 12)} a month. ` : ""}${d.grown ? "Raised each year for inflation." : ""}`.trim() || undefined,
    });
    if (top) parts.push(spousalPart(top, topChecks, name, yearly));
    if (former) parts.push(formerPart(former, fromFormer, d.year));
  }
  return { title: `${d.year} Social Security`, value: sum(people, (w) => d.plan.fixed.socialSecurityBy[w]), parts };
}

// ─── Medicare ────────────────────────────────────────────────────────────────

function medicareBreakdown(d: YearDetail, view: View): Breakdown {
  const whole = medicareAll(d);
  if (view === "both") return whole;
  const n = nameIn(d.people)(view);
  const on = age(d, view) >= 65;
  const each = d.plan.tax.irmaa.perPerson;
  return {
    title: whole.title,
    value: on ? each * 12 : 0,
    parts: [
      on
        ? { title: `${possessive(n)} surcharge`, lines: [{ label: "Extra a month for one person", value: each }, { sign: "×", label: "months", value: "12", by: 12 }], result: { label: `${n}, in ${d.year}`, value: each * 12 }, note: d.couple && !d.deceased ? "It's charged per person, but by your joint income. Each spouse 65 or older pays the same amount." : undefined }
        : { text: `${n} is ${age(d, view)} and not on Medicare yet (it starts at 65), so no surcharge.` },
      ...whole.parts.filter((x) => x.table),
    ],
  };
}

function medicareAll(d: YearDetail): Breakdown {
  const p = d.plan;
  const c = FILING_CONSTANTS[p.filingStatus];
  const f = p.inflationFactor;
  const n = p.num65Plus;
  const known = d.magiTwoYearsAgo != null;
  const tier = p.tax.irmaa.tierIndex;
  const parts: Part[] = [
    {
      text:
        n === 0
          ? "Nobody is on Medicare yet (it starts at 65), so there is no surcharge."
          : `Medicare charges higher premiums above certain incomes (IRMAA). ${d.year}'s premium goes by ${d.year - 2}'s income. ${
              known ? "" : `We don't have ${d.year - 2}'s, so this uses ${d.year}'s${p.conversion > 0.5 || p.income.homeGain > 0.5 ? ` without ${[p.conversion > 0.5 ? "the conversion" : "", p.income.homeGain > 0.5 ? "the home sale" : ""].filter(Boolean).join(" or ")}` : ""} as a stand-in.`
            }`.trim(),
    },
  ];
  if (n > 0) {
    parts.push({
      title: "Where that income falls",
      table: {
        head: ["Income up to", "Extra a month, each", ""],
        rows: c.irmaaTiers.map((t, i) => [Number.isFinite(t.upTo) ? money(t.upTo * f) : "above that", money(t.monthlyPerPerson * f), i === tier ? `◀ yours: ${money(p.irmaaIncome)}` : ""]),
      },
    });
    parts.push({
      title: "The surcharge",
      lines: [
        { label: "Extra a month for one person", value: p.tax.irmaa.perPerson },
        { sign: "×", label: "months", value: "12", by: 12 },
        { sign: "×", label: n === 1 ? "person on Medicare" : "people on Medicare", value: String(n), by: n },
      ],
      result: { label: `Extra premiums in ${d.year}`, value: p.tax.irmaa.householdAnnual },
      note: "On top of the standard premium everyone pays. It isn't part of the income tax.",
    });
  }
  const muni = p.income.taxExemptInterest;
  parts.push({
    title: `${d.year}'s own income sets ${d.year + 2}'s premium`,
    lines: [
      { label: "Adjusted gross income", value: p.tax.agi },
      { sign: "+", label: "Tax-exempt interest", value: muni },
    ],
    result: { label: "Income Medicare looks at (MAGI)", value: p.tax.magi },
  });
  return { title: `${d.year} Medicare surcharge`, value: p.tax.irmaa.householdAnnual, parts };
}

// ─── Every account ───────────────────────────────────────────────────────────

function accountsBreakdown(d: YearDetail, view: View): Breakdown {
  const name = nameIn(d.people);
  const used = d.accounts.filter((a) => (some(a.start) || some(a.end)) && (view === "both" || a.owner === view));
  const cols = [
    { head: "Withdrawn", f: (a: AccountYear) => -a.withdrawn },
    { head: "Converted", f: (a: AccountYear) => a.converted },
    { head: "Saved / premiums", f: (a: AccountYear) => a.saved },
    { head: "Growth", f: (a: AccountYear) => a.growth },
  ].filter((c) => used.some((a) => some(c.f(a))));
  const table = (rows: AccountYear[]) => ({
    head: ["Account", "Start", ...cols.map((c) => c.head), "End"],
    rows: rows.map((a) => [kindText(a), a.start, ...cols.map((c) => c.f(a)), a.end] as Cell[]),
    total: ["Total", sum(rows, (a) => a.start), ...cols.map((c) => sum(rows, c.f)), sum(rows, (a) => a.end)] as Cell[],
  });
  const people = alive(d).filter((w) => used.some((a) => a.owner === w));
  const parts: Part[] = people.map((w) => ({ title: people.length > 1 ? `In ${possessive(name(w)).replace(/^Your$/, "your")} name` : undefined, table: table(used.filter((a) => a.owner === w)) }));
  if (people.length > 1)
    parts.push({
      title: "Together",
      table: {
        head: ["", "Start", ...cols.map((c) => c.head), "End"],
        rows: people.map((w) => { const m = used.filter((a) => a.owner === w); return [name(w), sum(m, (a) => a.start), ...cols.map((c) => sum(m, c.f)), sum(m, (a) => a.end)]; }),
        total: ["Total", sum(used, (a) => a.start), ...cols.map((c) => sum(used, c.f)), sum(used, (a) => a.end)],
      },
    });
  const kinds = ([["pretax", "Pre-tax, still to be taxed"], ["taxable", "Cash and brokerage"], ["roth", "Roth, tax-free"]] as const)
    .map(([b, label]) => ({ label, value: sum(used.filter((a) => a.bucket === b), (a) => a.end) }))
    .filter((x) => some(x.value));
  if (kinds.length > 1) parts.push({ title: "What's left, by how it's taxed", lines: kinds, result: { label: "Total at the end", value: sum(kinds, (x) => x.value) } });
  if (d.homeSale && view === "both") {
    const s = d.homeSale;
    parts.push({
      title: "Selling the home",
      lines: [
        { label: "Sale price", value: s.price },
        { sign: "−", label: `Selling costs (${percent(SELLING_COST, 0)})`, value: s.costs },
        { sign: "−", label: "Loan paid off", value: s.owed },
        { sign: "−", label: "Next home", value: s.nextHome },
      ],
      result: { label: s.toSavings < 0 ? "Needed from savings" : "Added to your savings", value: s.toSavings },
      note:
        s.basis == null
          ? "No tax on the gain is counted, because what you paid for the home isn't entered."
          : `Gain: ${money(s.price - s.costs)} less the ${money(s.basis)} you paid is ${money(s.gain)}. The first ${money(s.exclusion)} isn't taxed${s.taxableGain > 0.5 ? `, so ${money(s.taxableGain)} is taxed as a long-term gain` : ", so none of it is"}.`,
    });
  }
  parts.push({
    text: `Read across: start, plus or minus each column, is the end.${cols.some((c) => c.head === "Converted") ? " A cash or brokerage account shows a minus under Converted when it pays the conversion's tax." : ""}${
      d.grown ? " Cash earns only its interest; everything else grows at your assumed return." : " Growth isn't included for a single year's plan; the forecast adds it."
    }`,
  });
  return { title: `${d.year}, account by account`, value: sum(used, (a) => a.end), parts };
}

/** `view` narrows it to one person's part. */
export function yearBreakdown(topic: YearTopic, d: YearDetail, h: Household, view: View = "both"): Breakdown {
  if (view !== "both" && (!d.couple || d.deceased === view)) {
    if (!d.couple) return yearBreakdown(topic, d, h);
    return { title: `${d.year}`, parts: [{ text: `${nameIn(d.people)(view)} has passed away by ${d.year} in this plan. Everything is in ${possessive(nameIn(d.people)(view === "self" ? "spouse" : "self"))} name.` }] };
  }
  switch (topic) {
    case "rmd": return rmdBreakdown(d, view);
    case "withdrawals": return withdrawalsBreakdown(d, h, view);
    case "conversion": return conversionBreakdown(d, view);
    case "tax": return taxBreakdown(d, view);
    case "spending": return spendingBreakdown(d, view);
    case "ss": return ssBreakdown(d, view);
    case "medicare": return medicareBreakdown(d, view);
    case "accounts": return accountsBreakdown(d, view);
  }
}

// ─── Across the years ────────────────────────────────────────────────────────

/** Every year's amount for each pre-tax account: what to roll over (or the RMD
 *  to take), from which account, whose, and when. */
export function accountSchedule(field: "converted" | "rmd", proj: Pick<ProjectionResult, "rows">, h: Household, view: View): Part | null {
  const name = nameIn(h);
  const couple = spouseIsReal(h);
  const amount = (a: AccountYear) => (field === "converted" ? Math.max(0, -a.converted) : a.rmd);
  const rows = proj.rows.filter((r) => r.detail);
  const found = new Map<string, { label: string; owner: Who }>();
  const get = (r: (typeof rows)[number]) => r.detail!.accounts.filter((a) => a.bucket === "pretax" && amount(a) > 0.5 && (view === "both" || a.owner === view));
  for (const r of rows) for (const a of get(r)) if (!found.has(a.id)) found.set(a.id, { label: a.label || ACCOUNT_KIND_META[a.kind].label, owner: h.accounts.find((x) => x.id === a.id)?.owner ?? a.owner });
  const cols = [...found].sort((a, b) => (a[1].owner === b[1].owner ? 0 : a[1].owner === "self" ? -1 : 1));
  const due = rows.filter((r) => get(r).length);
  if (!cols.length) return null;
  const at = (r: (typeof rows)[number], id: string) => { const a = get(r).find((x) => x.id === id); return a ? amount(a) : 0; };
  return {
    title: field === "converted" ? "How much to roll over from each account" : "Each account's RMD",
    table: {
      head: ["Year", ...cols.map(([, c]) => (couple ? `${c.label} (${name(c.owner)})` : c.label)), "Total"],
      rows: due.map((r) => [String(r.year), ...cols.map(([id]) => at(r, id)), sum(get(r), amount)]),
      total: ["Total", ...cols.map(([id]) => sum(due, (r) => at(r, id))), sum(due, (r) => sum(get(r), amount))],
    },
    note:
      field === "converted"
        ? "Future dollars. Each amount goes into the owner's own Roth, after that year's RMD is out. You can take one person's share from a different mix of their own accounts."
        : "Future dollars. One person's IRAs can share their total; a 401(k), 457(b) or TSP must pay its own.",
  };
}

/** One person's yearly math across the forecast. */
function personYears(topic: "rmdYears" | "conversionYears" | "lifetimeTax" | "medicareYears" | "estate", proj: ProjectionResult, h: Household, who: Who): Breakdown {
  const n = nameIn(h)(who);
  const rows = proj.rows.filter((r) => r.detail && r.math.deceased !== who);
  const ageIn = (year: number) => String(year - h[who].birthYear);
  const mine = (r: (typeof rows)[number]) => r.detail!.accounts.filter((a) => a.owner === who);
  if (topic === "rmdYears") {
    const due = rows.map((r) => ({ r, x: r.math.rmd.find((q) => q.owner === who) })).filter((y) => (y.x?.amount ?? 0) > 0.5);
    const y0 = h[who].birthYear + rmdStartAge(h[who].birthYear);
    return {
      title: "Required withdrawals, year by year",
      value: Math.max(0, ...due.map((y) => y.x!.amount)),
      parts: [
        due.length
          ? {
              text: `${n}: RMDs ${y0 < proj.rows[0].year ? "have already started" : `start in ${y0}, at ${rmdStartAge(h[who].birthYear)}`}. Each year is ${possessive(n)} own pre-tax balance ÷ the IRS divisor for ${possessive(n)} age. The largest is ${money(Math.max(...due.map((y) => y.x!.amount)))}.`,
              table: {
                head: ["Year", "Age", "Balance", "÷ divisor", "= RMD"],
                rows: due.map(({ r, x }) => [String(r.year), String(x!.age), x!.pretaxBalance, x!.factor.toFixed(1), x!.amount]),
                total: ["Total", "", "", "", sum(due, (y) => y.x!.amount)],
              },
              note: "Future dollars. The balance is all of this person's pre-tax accounts together.",
            }
          : { text: `${n} has no required withdrawals in this forecast.` },
        ...[accountSchedule("rmd", proj, h, who)].filter((x) => x != null),
      ],
    };
  }
  if (topic === "conversionYears") {
    const due = rows.filter((r) => r.math.conversionBy[who] > 0.5);
    const total = sum(due, (r) => r.math.conversionBy[who]);
    return {
      title: "Roth conversions, year by year",
      value: total,
      parts: [...[accountSchedule("converted", proj, h, who)].filter((x) => x != null), due.length ? { title: "In total", table: { head: ["Year", "Age", "Converted"], rows: due.map((r) => [String(r.year), ageIn(r.year), r.math.conversionBy[who]]), total: ["Total", "", total] }, note: "Future dollars." } : { text: `Nothing is converted from ${possessive(n)} accounts.` }],
    };
  }
  if (topic === "lifetimeTax") {
    const share = (r: (typeof rows)[number]) => (r.math.agi > 0.5 ? incomeBy(r.detail!)[who].total / r.math.agi : 0);
    const total = sum(rows, (r) => r.tax * share(r));
    return {
      title: "Lifetime income tax",
      value: total,
      parts: [
        {
          text: `While you're both here you file one return with one bill. This gives ${n} a share of each year's in proportion to the income ${n === "You" ? "you bring" : "they bring"} to it, for information only.`,
          table: { head: ["Year", "Income on the return", "Share", "Part of the tax"], rows: rows.map((r) => [String(r.year), incomeBy(r.detail!)[who].total, percent(share(r)), r.tax * share(r)]), total: ["Total", "", "", total] },
          note: "Pension, rental and investment income is shared and isn't in either person's part.",
        },
      ],
    };
  }
  if (topic === "medicareYears") {
    const of = (r: (typeof rows)[number]) => (r.year - h[who].birthYear >= 65 ? r.detail!.plan.tax.irmaa.perPerson * 12 : 0);
    const due = rows.filter((r) => of(r) > 0.5);
    const total = sum(due, of);
    return {
      title: "Medicare surcharges, year by year",
      value: total,
      parts: [due.length ? { table: { head: ["Year", "Age", "Surcharge"], rows: due.map((r) => [String(r.year), ageIn(r.year), of(r)]), total: ["Total", "", total] }, note: "Charged per person, by the household's income two years before." } : { text: `${n} pays no Medicare surcharge in this forecast.` }],
    };
  }
  const end = rows[rows.length - 1];
  return {
    title: `${possessive(n)} accounts, year by year`,
    value: end ? sum(mine(end), (a) => a.end) : 0,
    parts: [
      {
        table: {
          head: ["Year", "Age", "Start", "Withdrawn", "Converted", "Saved / premiums", "Growth", "End"],
          rows: rows.map((r) => { const m = mine(r); return [String(r.year), ageIn(r.year), sum(m, (a) => a.start), -sum(m, (a) => a.withdrawn), sum(m, (a) => a.converted), sum(m, (a) => a.saved), sum(m, (a) => a.growth), sum(m, (a) => a.end)]; }),
        },
        note: "Future dollars. A survivor's accounts include what they inherit. Under Converted, a minus is money leaving for a Roth or paying the conversion's tax.",
      },
    ],
  };
}

export function lifeBreakdown(topic: LifeTopic, proj: ProjectionResult, h: Household, heirTaxRate: number, view: View = "both"): Breakdown {
  if (view !== "both" && spouseIsReal(h) && proj.rows.some((r) => r.detail)) return personYears(topic, proj, h, view);
  const name = nameIn(h);
  const rows = proj.rows;
  const couple = spouseIsReal(h);
  const last = rows[rows.length - 1];
  const both = "“Today's dollars” takes inflation out, so years can be compared.";
  if (topic === "rmdYears") {
    const of = (r: (typeof rows)[number], w: Who) => r.rmdByOwner.find((x) => x.owner === w)?.amount ?? 0;
    const people: Who[] = couple ? ["self", "spouse"] : ["self"];
    const starts = people.map((w) => {
      const y = h[w].birthYear + rmdStartAge(h[w].birthYear);
      const has = h.accounts.some((a) => bucketOf(a.kind) === "pretax" && (a.owner === w || (!couple && w === "self")));
      return !has ? `${name(w)}: no pre-tax accounts of ${name(w) === "You" ? "your" : "their"} own.` : y < rows[0].year ? `${name(w)}: already started (in ${y}).` : `${name(w)}: starts in ${y}, at ${rmdStartAge(h[w].birthYear)}.`;
    });
    const due = rows.filter((r) => r.rmd > 0.5);
    return {
      title: "Required withdrawals, year by year",
      value: proj.peakRmd,
      parts: [
        { text: `${starts.join(" ")} Each person's is figured on their own accounts at their own age. The largest year is ${money(proj.peakRmd)}.` },
        due.length
          ? {
              table: {
                head: ["Year", ...people.flatMap((w) => [couple ? name(w) : "Age", ...(couple ? [] : ["RMD"])]), ...(couple ? ["Together"] : [])],
                rows: due.map((r) => couple
                  ? [String(r.year), ...people.map((w): Cell => (of(r, w) > 0.5 ? of(r, w) : r.math.deceased === w ? "passed" : "—")), r.rmd]
                  : [String(r.year), String(r.selfAge), r.rmd]),
                total: couple ? ["Total", ...people.map((w) => sum(due, (r) => of(r, w))), sum(due, (r) => r.rmd)] : ["Total", "", sum(due, (r) => r.rmd)],
              },
              note: "Future dollars.",
            }
          : { text: "The forecast never reaches a required withdrawal." },
        ...[accountSchedule("rmd", proj, h, "both")].filter((x) => x != null),
      ],
    };
  }
  if (topic === "lifetimeTax")
    return {
      title: "Lifetime income tax",
      value: proj.lifetimeTax,
      parts: [
        {
          text: "Every year's federal and state income tax in the forecast, added up. Pick a year under “Tax” to see how that year's is figured.",
          table: {
            head: ["Year", "Federal", "State", "Tax", "In today's dollars"],
            rows: rows.map((r) => [String(r.year), r.math.federalTax, r.math.stateTax, r.tax, r.tax / r.inflationFactor]),
            total: ["Total", sum(rows, (r) => r.math.federalTax), sum(rows, (r) => r.math.stateTax), proj.lifetimeTax, proj.lifetimeTaxReal],
          },
          note: `${both} Medicare surcharges aren't tax and are listed separately.`,
        },
      ],
    };
  if (topic === "medicareYears") {
    const due = rows.filter((r) => r.irmaa > 0.5);
    return {
      title: "Medicare surcharges, year by year",
      value: proj.lifetimeIrmaa,
      parts: [
        due.length
          ? { table: { head: ["Year", "Set by income in", "Surcharge", "In today's dollars"], rows: due.map((r) => [String(r.year), String(r.year - 2), r.irmaa, r.irmaa / r.inflationFactor]), total: ["Total", "", proj.lifetimeIrmaa, proj.lifetimeIrmaaReal] }, note: both }
          : { text: "No year of the forecast reaches a Medicare surcharge." },
      ],
    };
  }
  if (topic === "conversionYears") {
    const due = rows.filter((r) => r.conversion > 0.5);
    return {
      title: "Roth conversions, year by year",
      value: proj.totalConverted,
      parts: [
        ...[accountSchedule("converted", proj, h, "both")].filter((x) => x != null),
        due.length
          ? {
              title: couple ? "By person, and the tax" : "The tax it adds",
              table: {
                head: ["Year", ...(couple ? [`From ${name("self")}`, `From ${name("spouse")}`] : []), "Converted", "Tax it adds"],
                rows: due.map((r) => [String(r.year), ...(couple ? [r.math.conversionBy.self, r.math.conversionBy.spouse] : []), r.conversion, r.math.conversionTax]),
                total: ["Total", ...(couple ? [sum(due, (r) => r.math.conversionBy.self), sum(due, (r) => r.math.conversionBy.spouse)] : []), proj.totalConverted, sum(due, (r) => r.math.conversionTax)],
              },
              note: "Future dollars. The tax is already inside the lifetime tax.",
            }
          : { text: "The plan never converts." },
        ...(due.length > 1
          ? [{ title: "On average", lines: [{ label: "Converted in all", value: proj.totalConverted }, { sign: "÷", label: "years with a conversion", value: `${due.length}`, by: due.length }], result: { label: "A year", value: proj.totalConverted / due.length } } as Part]
          : []),
      ],
    };
  }
  // estate
  const e = proj.endingBuckets;
  const et = proj.endingEstateTax;
  const free = proj.endingAfterTaxIra;
  const short = proj.endingEstateAfterTax - (e.pretax - (e.pretax - free) * heirTaxRate + e.roth + e.taxable + proj.endingHome - et.total);
  const rule = ESTATE_RULES[h.state ?? "IL"];
  const stateName = STATE_TAX[h.state ?? "IL"].name;
  const kind = et.stateKind === "inheritance" ? "inheritance tax" : "estate tax";
  const parts: Part[] = [
    {
      title: `At the end of ${last?.year ?? ""}`,
      lines: [
        { label: "Pre-tax accounts", value: e.pretax },
        { sign: "−", label: `Income tax your heirs would owe on ${free > 0.5 ? `them, except ${money(free)} of after-tax money` : "them"} (${percent(heirTaxRate, 0)})`, value: (e.pretax - free) * heirTaxRate },
        { sign: "+", label: "Roth (tax-free to heirs)", value: e.roth },
        { sign: "+", label: "Cash and brokerage (gains are forgiven at death)", value: e.taxable },
        { sign: "+", label: "Your home, less anything owed on it", value: proj.endingHome },
        { sign: "−", label: `${stateName} ${kind}`, value: et.state },
        { sign: "−", label: "Federal estate tax", value: et.federal },
        { sign: "+", label: "Taxes beyond what's left", value: short },
      ],
      result: { label: "Left after tax", value: proj.endingEstateAfterTax },
    },
    {
      title: et.total > 0.5 ? "The estate tax" : "Estate tax: none",
      lines: [
        { label: "All accounts, before heirs' income tax", value: proj.endingEstate },
        { sign: "+", label: "Home", value: proj.endingHome },
      ],
      result: { label: "The estate", value: et.estate },
      note: [
        rule
          ? `${rule.note} The ${stateName} amount used here is ${money(et.stateExemption)}${rule.indexed ? ", raised for inflation" : ""}: ${et.state > 0.5 ? `${money(et.state)} is due.` : "nothing is due."}`
          : `${stateName === "No state" ? "No state" : stateName} estate tax${stateName === "No state" ? " is counted" : ": there isn't one"}.`,
        `Federal estate tax starts above ${money(et.federalExemption)}${couple ? " for a couple" : ""} by then${et.federal > 0.5 ? `: ${percent(FEDERAL_ESTATE_RATE, 0)} of ${money(et.federal / FEDERAL_ESTATE_RATE)}, after the state's tax, is ${money(et.federal)}.` : ", so none is due."}`,
        couple ? "Assumes everything passes to the surviving spouse first, with no tax." : "",
      ].filter(Boolean).join(" "),
    },
    {
      title: "In today's dollars",
      lines: [
        { label: "Left after tax", value: proj.endingEstateAfterTax },
        { sign: "÷", label: "prices then compared with now", value: proj.endDeflator.toFixed(3), by: proj.endDeflator },
      ],
      result: { label: "Left after tax, today's dollars", value: proj.endingEstateAfterTaxReal },
    },
  ];
  const accts = last?.detail?.accounts.filter((a) => some(a.end)) ?? [];
  if (accts.length)
    parts.push({
      title: "Which accounts it's in",
      table: { head: ["Account", "Type", "Balance"], rows: accts.map((a) => [kindText(a), BUCKET_LABEL[a.bucket], a.end]), total: ["Total before heirs' tax", "", proj.endingEstate] },
    });
  parts.push({
    title: "How it gets there",
    table: {
      head: ["Year", "Start", "Taken out and paid", "Growth", "End"],
      rows: rows.map((r) => [String(r.year), r.startBalances.total, r.endTotal - r.startBalances.total - r.math.growth, r.math.growth, r.endTotal]),
    },
    note: "One steady return every year. Real markets vary; the simulated markets on the Forecast tab show how much.",
  });
  return { title: "What's left at the end", value: proj.endingEstateAfterTax, parts };
}

/** Forecasts side by side (two or more): what differs, and the years behind it. */
export function compareBreakdown(title: string, items: { label: string; proj: ProjectionResult }[], heirTaxRate: number): Breakdown {
  const two = items.length === 2;
  const line = (label: string, f: (p: ProjectionResult) => number): Cell[] => {
    const v = items.map((x) => f(x.proj));
    return [label, ...v, ...(two ? [v[0] - v[1]] : [])];
  };
  const head = ["", ...items.map((x) => x.label), ...(two ? ["Difference"] : [])];
  const end = (p: ProjectionResult) => p.endingBuckets;
  const cols = [
    { label: "tax", f: (p: ProjectionResult, i: number) => p.rows[i]?.tax ?? 0 },
    { label: "RMD", f: (p: ProjectionResult, i: number) => p.rows[i]?.rmd ?? 0 },
  ];
  const years = items.reduce((m, x) => (x.proj.rows.length > m.length ? x.proj.rows : m), items[0].proj.rows);
  return {
    title,
    parts: [
      {
        title: "Over the whole forecast",
        table: {
          head,
          rows: [
            line("Largest RMD in any year", (p) => p.peakRmd),
            line("Moved to Roth", (p) => p.totalConverted),
            line("Lifetime Medicare surcharges", (p) => p.lifetimeIrmaa),
            line("Lifetime income tax", (p) => p.lifetimeTax),
            line("Lifetime income tax, in today's dollars", (p) => p.lifetimeTaxReal),
          ],
        },
      },
      {
        title: "What's left at the end",
        table: {
          head,
          rows: [
            line("Pre-tax", (p) => end(p).pretax),
            line(`Less heirs' tax on it (${percent(heirTaxRate, 0)})`, (p) => -(end(p).pretax - p.endingAfterTaxIra) * heirTaxRate),
            line("Roth", (p) => end(p).roth),
            line("Cash and brokerage", (p) => end(p).taxable),
            ...(items.some((x) => x.proj.endingHome > 0.5) ? [line("Home", (p) => p.endingHome)] : []),
            ...(items.some((x) => x.proj.endingEstateTax.total > 0.5) ? [line("Less estate tax", (p) => -Math.min(p.endingEstateTax.total, p.endingEstateAfterTax + p.endingEstateTax.total))] : []),
          ],
          total: line("Left after tax", (p) => p.endingEstateAfterTax),
        },
      },
      { table: { head, rows: [line("Left after tax, in today's dollars", (p) => p.endingEstateAfterTaxReal)] } },
      {
        title: "Year by year",
        table: {
          head: ["Year", ...items.flatMap((x) => cols.map((c) => `${x.label}: ${c.label}`))],
          rows: years.map((r, i) => [String(r.year), ...items.flatMap((x) => cols.map((c) => c.f(x.proj, i)))]),
          total: ["Total", ...items.flatMap((x) => cols.map((c) => sum(x.proj.rows, (r) => c.f(x.proj, x.proj.rows.indexOf(r)))))],
        },
        note: "In each year's own dollars. Everything else (spending, return, inflation, ages) is the same.",
      },
    ],
  };
}

// ─── Savings ─────────────────────────────────────────────────────────────────

export function savingsBreakdown(all: Household, view: View = "both"): Breakdown {
  const h = view === "both" || !spouseIsReal(all) ? all : { ...all, accounts: all.accounts.filter((a) => a.owner === view) };
  const name = nameIn(h);
  const couple = spouseIsReal(h);
  const ownerOf = (a: { owner: Who }): Who => (couple ? a.owner : "self");
  const people = (["self", "spouse"] as const).filter((w) => h.accounts.some((a) => ownerOf(a) === w));
  const total = sum(h.accounts, (a) => a.balance);
  const buckets: TaxBucket[] = ["pretax", "taxable", "roth"];
  const inB = (b: TaxBucket, w?: Who) => sum(h.accounts.filter((a) => bucketOf(a.kind) === b && (!w || ownerOf(a) === w)), (a) => a.balance);
  return {
    title: "Your savings",
    value: total,
    parts: [
      ...people.map((w): Part => {
        const mine = h.accounts.filter((a) => ownerOf(a) === w);
        return {
          title: people.length > 1 ? `In ${possessive(name(w)).replace(/^Your$/, "your")} name` : "Every account",
          table: {
            head: ["Account", "Taxed how", "Balance"],
            rows: mine.map((a) => [kindText(a), a.kind === "cash" ? "cash, already taxed" : { pretax: "as income when withdrawn", roth: "tax-free", taxable: "on gains when sold" }[bucketOf(a.kind)], a.balance]),
            total: ["Total", "", sum(mine, (a) => a.balance)],
          },
        };
      }),
      {
        title: "By type",
        table: {
          head: ["Type", ...(people.length > 1 ? people.map(name) : []), "Total"],
          rows: buckets.filter((b) => inB(b) > 0.5).map((b) => [BUCKET_LABEL[b], ...(people.length > 1 ? people.map((w) => inB(b, w)) : []), inB(b)]),
          total: ["Total", ...(people.length > 1 ? people.map((w) => sum(buckets, (b) => inB(b, w))) : []), total],
        },
      },
    ],
  };
}

/** Odds from simulated markets: what was run and what counted as lasting. */
export function oddsBreakdown(o: { frac: number; runs: number; endAge: number; spending?: number }): Breakdown {
  const ok = Math.round(o.frac * o.runs);
  return {
    title: "How the odds are figured",
    parts: [
      {
        title: "The count",
        lines: [
          { label: "Simulated markets run", value: o.runs.toLocaleString("en-US"), by: o.runs },
          { sign: "−", label: "Ran out of money too early", value: (o.runs - ok).toLocaleString("en-US"), by: o.runs - ok },
        ],
        note: `${ok.toLocaleString("en-US")} of ${o.runs.toLocaleString("en-US")} lasted to age ${o.endAge}: ${ok >= o.runs ? 100 : Math.min(99, Math.round((ok / o.runs) * 100))}%.`,
      },
      {
        title: "What one simulated market is",
        text: `Your whole plan, year by year to age ${o.endAge}, with a different random run of market returns and inflation each time: good stretches, crashes, and crashes early in retirement.${
          o.spending ? ` Each one pays you ${money(o.spending)} a year (raised for prices the way you chose), every RMD, and all the tax.` : " Each one pays your spending, every RMD, and all the tax."
        } It counts as lasting only if no year falls short.`,
      },
      { text: "The same set of random markets is used every time, so a different result comes from a change in your plan, not from luck. It is an estimate built from past market behavior, not a promise." },
    ],
  };
}

/** Every sum and table total in a breakdown that doesn't add up (for the audit). */
export function breakdownErrors(b: Breakdown, tolerance = 1): string[] {
  const bad: string[] = [];
  for (const p of b.parts) {
    if (p.lines && p.result) {
      let t = 0;
      for (const l of p.lines) {
        const n = l.by ?? (typeof l.value === "number" ? l.value : NaN);
        t = l.sign === "×" ? t * n : l.sign === "÷" ? t / n : l.sign === "−" ? t - n : t + n;
      }
      if (!(Math.abs(t - p.result.value) <= tolerance)) bad.push(`${b.title} / ${p.title}: ${t} ≠ ${p.result.value}`);
    }
    if (p.table?.total)
      p.table.total.forEach((c, i) => {
        if (typeof c !== "number") return;
        const s = sum(p.table!.rows, (r) => (typeof r[i] === "number" ? (r[i] as number) : 0));
        if (!(Math.abs(s - c) <= tolerance)) bad.push(`${b.title} / ${p.title ?? ""} / ${p.table!.head[i]}: ${s} ≠ ${c}`);
      });
  }
  return bad;
}
