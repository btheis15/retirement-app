/**
 * AUDIT — which pre-tax accounts a withdrawal or conversion comes from.
 *
 *   - each person's RMD comes from their OWN pre-tax accounts;
 *   - anything more comes from the person whose RMDs start first, then the
 *     other (so a younger spouse's IRAs aren't touched while the older
 *     spouse's pre-tax money can cover it);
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

// Lee born 1958 (RMDs at 73 → 2031), Cindy born 1962 (RMDs at 75 → 2037).
{
  const h = hh(1958, 1962);
  const t = pretaxTakes(h, h.accounts, 90_000);
  check("conversion within Lee's balance: none from Cindy", by(t, "c1") === 0);
  check("…Lee's accounts pro rata (2:1)", near(by(t, "l1"), 60_000) && near(by(t, "l2"), 30_000));
  const t2 = pretaxTakes(h, h.accounts, 400_000);
  check("bigger than Lee's balance: Lee's all, rest from Cindy", near(by(t2, "l1") + by(t2, "l2"), 300_000) && near(by(t2, "c1"), 100_000));
  const t3 = pretaxTakes(h, h.accounts, 60_000, [
    { owner: "self", amount: 10_000 },
    { owner: "spouse", amount: 5_000 },
  ]);
  check("each RMD from its owner, the rest from Lee", near(by(t3, "c1"), 5_000) && near(by(t3, "l1") + by(t3, "l2"), 55_000));
  const t4 = pretaxTakes(h, h.accounts, 2_000_000);
  check("asking for more than exists takes everything, no more", near(t4.reduce((s, x) => s + x.take, 0), 500_000));
}
// Cindy's RMDs start first → Cindy first.
{
  const h = hh(1962, 1957);
  const t = pretaxTakes(h, h.accounts, 90_000);
  check("spouse with the earlier RMDs goes first", near(by(t, "c1"), 90_000) && by(t, "l1") === 0);
}
// Single (sentinel spouse): spouse-owned accounts are just more of "self".
{
  const h = hh(1958, 1900);
  const t = pretaxTakes(h, h.accounts, 250_000);
  check("single: all pre-tax pooled pro rata", near(by(t, "l1"), 100_000) && near(by(t, "l2"), 50_000) && near(by(t, "c1"), 100_000));
}
// The to-do list names Lee's accounts, not Cindy's, and says why.
{
  const h = hh(1958, 1962);
  const year = 2026;
  const plan = planYear(h, { strategy: "smart", bracketTarget: 0.22, year, conversion: { mode: "fixed", amount: 100_000 } } as any);
  const item = buildChecklist(h, plan, { yearTaxTotal: plan.tax.totalTax }).find((i) => i.kind === "convert");
  const d = item?.detail ?? "";
  check("to-do conversion step skips Cindy's IRA", !d.includes("Vanguard Cindy"), d.slice(0, 160));
  check("…and explains the order", d.includes("RMDs) start in 2031") && d.includes("Cindy's in 2037"));
}

if (fails) {
  console.log(`${fails} FAILURE(S)`);
  process.exit(1);
}
console.log("ALL PASS");
