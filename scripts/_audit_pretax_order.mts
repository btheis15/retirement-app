/**
 * AUDIT — which pre-tax accounts a withdrawal or conversion comes from.
 *
 *   - each person's RMD comes from their OWN pre-tax accounts;
 *   - anything more follows the order the USER chose for that year: one
 *     person's accounts first (then the other's once those run out), or both in
 *     proportion to their balances; nothing is picked by a rule;
 *   - with no choice yet it's split by balance and the to-do list says so;
 *   - a year's choice applies to that year, the future-years one to later years;
 *   - within one person, accounts share pro rata; the takes add up;
 *   - the to-do list's conversion step names the same accounts and says why.
 *
 * Run: npx tsx scripts/_audit_pretax_order.mts
 */
import { pretaxTakes, planYear } from "../lib/optimizer.ts";
import { buildChecklist } from "../lib/checklist.ts";
import type { Household } from "../lib/accounts.ts";

let fails = 0;
const check = (name: string, cond: boolean, extra = "") => {
  if (!cond) fails++;
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${extra ? ` (${extra})` : ""}`);
};
const near = (a: number, b: number) => Math.abs(a - b) < 0.5;

const hh = (selfBirth: number, spouseBirth: number): Household =>
  ({
    self: { label: "Lee", birthYear: selfBirth, socialSecurityAnnual: 0, ssClaimAge: 67 },
    spouse: { label: "Cindy", birthYear: spouseBirth, socialSecurityAnnual: 0, ssClaimAge: 67 },
    pensionAnnual: 0, annualSpending: 60_000, brokerageDividendsAnnual: 0, state: "IL",
    accounts: [
      { id: "l1", label: "Fidelity", kind: "traditional_ira", owner: "self", balance: 200_000 },
      { id: "l2", label: "Vanguard", kind: "rollover_401k", owner: "self", balance: 100_000 },
      { id: "c1", label: "Vanguard Cindy", kind: "traditional_ira", owner: "spouse", balance: 200_000 },
      { id: "b", label: "Brokerage", kind: "brokerage", owner: "self", balance: 500_000, costBasis: 400_000 },
    ],
  }) as unknown as Household;
const by = (t: { account: { id: string }; take: number }[], id: string) => t.find((x) => x.account.id === id)?.take ?? 0;

const choose = (h: Household, byYear: Record<string, "self" | "spouse" | "split">, future?: "self" | "spouse" | "split"): Household => ({ ...h, pretaxOrder: { byYear, future } });
const Y = 2026;

// No choice yet: split by balance (Lee 300k, Cindy 200k → 3:2), whatever the ages.
{
  const h = hh(1958, 1962);
  const t = pretaxTakes(h, h.accounts, 100_000, [], Y);
  check("no choice: split by balance (3:2)", near(by(t, "l1") + by(t, "l2"), 60_000) && near(by(t, "c1"), 40_000));
}
// Lee first (chosen).
{
  const h = choose(hh(1958, 1962), { [Y]: "self" });
  const t = pretaxTakes(h, h.accounts, 90_000, [], Y);
  check("Lee first: none from Cindy", by(t, "c1") === 0);
  check("…Lee's accounts pro rata (2:1)", near(by(t, "l1"), 60_000) && near(by(t, "l2"), 30_000));
  const t2 = pretaxTakes(h, h.accounts, 400_000, [], Y);
  check("more than Lee has: Lee's all, rest from Cindy", near(by(t2, "l1") + by(t2, "l2"), 300_000) && near(by(t2, "c1"), 100_000));
  const t3 = pretaxTakes(h, h.accounts, 60_000, [
    { owner: "self", amount: 10_000 },
    { owner: "spouse", amount: 5_000 },
  ], Y);
  check("each RMD from its owner, the rest from Lee", near(by(t3, "c1"), 5_000) && near(by(t3, "l1") + by(t3, "l2"), 55_000));
  const t4 = pretaxTakes(h, h.accounts, 2_000_000, [], Y);
  check("asking for more than exists takes everything, no more", near(t4.reduce((s, x) => s + x.take, 0), 500_000));
}
// Cindy first (chosen) — even though Lee's RMDs start first: the user decides.
{
  const h = choose(hh(1958, 1962), { [Y]: "spouse" });
  const t = pretaxTakes(h, h.accounts, 90_000, [], Y);
  check("Cindy first when chosen, regardless of ages", near(by(t, "c1"), 90_000) && by(t, "l1") === 0);
}
// A year's choice vs the future-years one.
{
  const h = choose(hh(1958, 1962), { [Y]: "spouse" }, "self");
  check("this year uses this year's choice", near(by(pretaxTakes(h, h.accounts, 50_000, [], Y), "c1"), 50_000));
  check("later years use the future-years choice", by(pretaxTakes(h, h.accounts, 50_000, [], Y + 1), "c1") === 0);
}
// Single (sentinel spouse): spouse-owned accounts are just more of "self".
{
  const h = choose(hh(1958, 1900), { [Y]: "spouse" });
  const t = pretaxTakes(h, h.accounts, 250_000, [], Y);
  check("single: all pre-tax pooled pro rata (choice ignored)", near(by(t, "l1"), 100_000) && near(by(t, "l2"), 50_000) && near(by(t, "c1"), 100_000));
}
// The to-do list follows the choice and says it's the user's.
{
  const plan = planYear(hh(1958, 1962), { strategy: "smart", bracketTarget: 0.22, year: Y, conversion: { mode: "fixed", amount: 100_000 } } as any);
  const lee = choose(hh(1958, 1962), { [Y]: "self" });
  const d = buildChecklist(lee, plan, { yearTaxTotal: plan.tax.totalTax }).find((i) => i.kind === "convert")?.detail ?? "";
  check("to-do (Lee first): skips Cindy's IRA", !d.includes("Vanguard Cindy"), d.slice(0, 160));
  check("…and says it's the user's choice", d.includes("because you chose that for 2026"));
  const none = hh(1958, 1962);
  const d2 = buildChecklist(none, plan, { yearTaxTotal: plan.tax.totalTax }).find((i) => i.kind === "convert")?.detail ?? "";
  check("to-do (no choice): says it isn't chosen yet", d2.includes("haven't chosen whose pre-tax accounts go first for 2026"));
}

if (fails) {
  console.log(`${fails} FAILURE(S)`);
  process.exit(1);
}
console.log("ALL PASS");
