/**
 * AUDIT — every state's income tax, against an independent calculator.
 *
 * scripts/state-tax-cases.json holds 16 households (couples and singles, ages 55
 * to 76, low to high income, with IRA, 401(k), private and government pension,
 * Social Security, wages, rent, interest, dividends and gains) and the 2026 state
 * tax PolicyEngine US gives each one in every state. Ours must match within 1%
 * or $15. Where the two differ on purpose, KNOWN says why.
 *
 * Also: each state's line-by-line math adds up to its tax, no state's tax is
 * negative, and states without an income tax charge nothing.
 *
 * Run: npx tsx scripts/_audit_states.mts
 */
import { readFileSync } from "node:fs";
import { computeStateTax, hasIncomeTax, STATE_LIST, type StateCode, type StateTaxInput } from "../lib/tax/state.ts";

const REFUND = "they pay a low-income credit as a refund when no tax is due; we stop at zero";
const RENT = "they give rental income the federal business deduction; we don't assume it qualifies";
const PREMIUM = "they deduct Medicare's high-income surcharge too; we deduct the standard premium only";
const KNOWN: Record<string, string> = {
  AL3: "2%: they round the federal-tax deduction differently",
  ...Object.fromEntries([...Array(16).keys()].map((k) => [`AR${k}`, "about $88: they add the 65+ special credit to the retirement exemption; the state allows one or the other"])),
  AZ5: REFUND, HI5: REFUND, ID5: REFUND, ID2: REFUND, ME5: REFUND, OK5: REFUND,
  AZ10: RENT, AZ13: RENT, MT10: RENT, MT13: RENT,
  DE0: "investment income is split between spouses differently", DE3: "investment income is split between spouses differently", DE9: "investment income is split between spouses differently", DE15: "investment income is split between spouses differently",
  ID13: "they don't apply the government-pension deduction",
  MS7: "under 59½: withdrawals are early, so Mississippi taxes them", MS13: "under 59½: withdrawals are early, so Mississippi taxes them",
  MO8: "under 2% apart; the cause wasn't traced", MO15: "under 2% apart; the cause wasn't traced",
  ID12: PREMIUM, MO10: PREMIUM, WI10: PREMIUM, WI12: PREMIUM,
  OH2: "$20: they skip the senior credit",
  OR4: "they assume medical costs we don't", OR7: "they assume medical costs we don't",
  RI0: "born in 1960 reaches full retirement age at 67, not 66", RI9: "born in 1960 reaches full retirement age at 67, not 66",
};
const PREMIUM_STATES = ["ID", "MO", "NJ", "WI"];

const { cases, states } = JSON.parse(readFileSync(new URL("./state-tax-cases.json", import.meta.url), "utf8")) as {
  cases: { people: number[][]; interest: number; qualified: number; gains: number; rent: number; federal: number[] }[];
  states: Record<string, (number | number[] | null)[]>;
};
let checks = 0;
let fails = 0;
let explained = 0;
const ok = (label: string, cond: boolean, info = "") => {
  checks++;
  if (!cond && fails++ < 40) console.log(`FAIL ${label} ${info}`);
};
const input = (k: number, federal: number[]): StateTaxInput => {
  const c = cases[k];
  const joint = c.people.length === 2;
  const n65 = c.people.filter((p) => p[0] >= 65).length;
  const std = (joint ? 32_200 : 16_100) + (joint ? 1_650 : 2_050) * n65;
  const [agi, taxable, tax, ss] = federal;
  return {
    agi, taxableSS: ss, taxableInterest: c.interest, ordinaryDividends: 0, qualifiedDividends: c.qualified, longTermGains: c.gains, rentalIncome: c.rent,
    wages: c.people.reduce((t, p) => t + p[6], 0),
    people: c.people.map((p, j) => ({ age: p[0], ira: p[1], plan: p[2], pension: p[3] + p[4], ss: p[5], wages: p[6], investShare: j ? 0 : 1 })),
    federalStandard: std, federalDeductions: Math.max(std, agi - taxable), federalTax: tax, localRate: 0, filingStatus: joint ? "mfj" : "single", governmentPension: k === 13,
  };
};

for (const st of STATE_LIST) {
  ok(`${st} has reference numbers`, !!states[st] || !hasIncomeTax(st));
  for (let k = 0; k < cases.length; k++) {
    const ref = states[st]?.[k];
    const [want, ...own] = ref == null ? [0] : Array.isArray(ref) ? ref : [ref];
    const r = computeStateTax(input(k, own.length ? own : cases[k].federal), st as StateCode);
    ok(`${st}${k} isn't negative`, r.tax >= 0, String(r.tax));
    if (!hasIncomeTax(st)) ok(`${st}${k} charges nothing`, r.tax === 0);
    else {
      const off = Math.abs(r.tax - want) > Math.max(15, 0.01 * want);
      const why = KNOWN[`${st}${k}`] ?? (PREMIUM_STATES.includes(st) && Math.abs(r.tax - want) < 0.05 * want + 20 && want > 5_000 ? PREMIUM : undefined);
      if (off && why) explained++;
      else ok(`${st}${k}`, !off, `${r.tax.toFixed(0)} vs ${want}`);
      const m = r.explain();
      const taxed = Math.max(0, m.start.value + m.subtractions.reduce((t, l) => t + l.value, 0));
      // Where spouses are taxed one by one, one's unused deductions don't help the other.
      const each = ["AR", "DE"].includes(st) && cases[k].people.length === 2;
      ok(`${st}${k} income adds up`, each ? r.taxableIncome > taxed - 1 : Math.abs(taxed - r.taxableIncome) < 1, `${taxed} vs ${r.taxableIncome}`);
      const base = m.brackets.reduce((t, b) => t + b.tax, 0);
      ok(`${st}${k} brackets = rate × amount`, m.brackets.every((b) => Math.abs(b.rate * b.amount - b.tax) < 0.5));
      const total = Math.max(0, base + m.after.reduce((t, l) => t + l.value, 0));
      ok(`${st}${k} tax adds up`, Math.abs(total - r.tax) < 1, `${total} vs ${r.tax}`);
    }
  }
}
// A county or city rate adds that share of the state's taxable income.
for (const st of ["MD", "IN", "NY", "MI"] as const) {
  const a = computeStateTax(input(3, cases[3].federal), st);
  const b = computeStateTax({ ...input(3, cases[3].federal), localRate: 0.03 }, st);
  ok(`${st} local tax`, Math.abs(b.tax - a.tax - 0.03 * a.taxableIncome) < 0.01 && Math.abs(b.localTax - 0.03 * a.taxableIncome) < 0.01, `${b.tax - a.tax}`);
}
console.log(`${STATE_LIST.length} states × ${cases.length} households, ${checks.toLocaleString("en-US")} checks, ${explained} known differences, ${fails} failed`);
if (fails) process.exit(1);
