/**
 * AUDIT — account-level rules and choices.
 *
 *   - a Roth conversion lands in the CONVERTING person's own Roth (the law: an
 *     IRA can't be converted into a spouse's Roth), withholding shared in
 *     proportion; a person with no Roth gets a new Roth IRA in their name;
 *   - taxable withdrawals follow the user's cash/brokerage order for the year
 *     (cash first until they choose), and the engine's realized gain matches;
 *   - leftover RMD money goes where the user chose (brokerage or cash);
 *   - the to-do list says which order applies and whether it was chosen.
 *
 * Run: npx tsx scripts/_audit_account_choices.mts
 */
import { applyConversion, drawFromBucket, reinvestSurplus, projectLifetime } from "../lib/projection.ts";
import { brokerageShareOfDraw, planYear } from "../lib/optimizer.ts";
import { buildChecklist } from "../lib/checklist.ts";
import { activeAssumptions } from "../lib/planContext.ts";
import { DEFAULT_SETTINGS } from "../lib/defaults.ts";
import type { Account, Household } from "../lib/accounts.ts";

let fails = 0;
const check = (name: string, cond: boolean, extra = "") => {
  if (!cond) fails++;
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${extra ? ` (${extra})` : ""}`);
};
const near = (a: number, b: number) => Math.abs(a - b) < 0.5;
const Y = 2026;

const base = (accounts: Account[]): Household =>
  ({
    self: { label: "Lee", birthYear: 1958, socialSecurityAnnual: 0, ssClaimAge: 67 },
    spouse: { label: "Cindy", birthYear: 1960, socialSecurityAnnual: 0, ssClaimAge: 67 },
    pensionAnnual: 0, annualSpending: 60_000, brokerageDividendsAnnual: 0, state: "IL",
    accounts,
  }) as unknown as Household;
const bal = (h: Household, id: string) => h.accounts.find((a) => a.id === id)?.balance ?? 0;

// 1) Conversion lands in each owner's own Roth.
{
  const h = base([
    { id: "l", label: "Lee IRA", kind: "traditional_ira", owner: "self", balance: 300_000 },
    { id: "c", label: "Cindy IRA", kind: "traditional_ira", owner: "spouse", balance: 200_000 },
    { id: "lr", label: "Lee Roth", kind: "roth_ira", owner: "self", balance: 500_000 },
    { id: "cr", label: "Cindy Roth", kind: "roth_ira", owner: "spouse", balance: 10_000 },
  ]);
  const plan = { year: Y, conversion: 50_000, conversionFunding: { toRoth: 40_000, withheld: 10_000, byAccount: [] } } as never;
  applyConversion(h, plan); // no choice → split 3:2
  check("Lee's share lands in Lee's Roth", near(bal(h, "lr"), 524_000), String(bal(h, "lr")));
  check("Cindy's share lands in Cindy's Roth (not the larger one)", near(bal(h, "cr"), 26_000), String(bal(h, "cr")));
  check("pre-tax drawn 30k / 20k", near(bal(h, "l"), 270_000) && near(bal(h, "c"), 180_000));
}
{
  const h = base([
    { id: "c", label: "Cindy IRA", kind: "traditional_ira", owner: "spouse", balance: 200_000 },
    { id: "lr", label: "Lee Roth", kind: "roth_ira", owner: "self", balance: 500_000 },
  ]);
  applyConversion(h, { year: Y, conversion: 20_000, conversionFunding: null } as never);
  const opened = h.accounts.find((a) => a.kind === "roth_ira" && a.owner === "spouse");
  check("no Roth for Cindy: a new Roth IRA in her name", !!opened && near(opened.balance, 20_000));
  check("…and nothing lands in Lee's Roth", near(bal(h, "lr"), 500_000));
}

// 2) Cash / brokerage order.
const taxableHH = (order?: "cash" | "brokerage" | "split") => {
  const h = base([
    { id: "cash", label: "Savings", kind: "cash", owner: "self", balance: 40_000, costBasis: 40_000 },
    { id: "brk", label: "Brokerage", kind: "brokerage", owner: "self", balance: 160_000, costBasis: 80_000 },
  ]);
  if (order) h.taxableOrder = { byYear: { [Y]: order }, future: order };
  return h;
};
for (const [order, cashOut, brkOut] of [
  [undefined, 40_000, 10_000],
  ["cash", 40_000, 10_000],
  ["brokerage", 0, 50_000],
  ["split", 10_000, 40_000],
] as const) {
  const h = taxableHH(order);
  drawFromBucket(h.accounts, "taxable", 50_000, order ?? "cash");
  check(`${order ?? "no choice (cash first)"}: 50k → cash ${cashOut}, brokerage ${brkOut}`, near(40_000 - bal(h, "cash"), cashOut) && near(160_000 - bal(h, "brk"), brkOut));
  check(`${order ?? "no choice"}: engine's brokerage share matches`, near(brokerageShareOfDraw(order ?? "cash", 50_000, 40_000, 160_000), brkOut));
}
{
  // The engine's realized gain follows the order (50% of brokerage is gain).
  const gains = (o?: "cash" | "brokerage") => planYear(taxableHH(o), { strategy: "conventional", bracketTarget: 0.12, year: Y, filingStatus: "mfj" } as never).tax;
  const g1 = gains("cash"), g2 = gains("brokerage");
  check("brokerage first realizes more gain than cash first", (g2.longTermGains ?? 0) > (g1.longTermGains ?? 0) || g2.totalTax >= g1.totalTax, `${g1.totalTax} vs ${g2.totalTax}`);
  const cl = (o?: "cash" | "brokerage") => {
    const h = taxableHH(o);
    const plan = planYear(h, { strategy: "conventional", bracketTarget: 0.12, year: Y, filingStatus: "mfj" } as never);
    return buildChecklist(h, plan, { yearTaxTotal: plan.tax.totalTax } as never).find((i) => i.kind === "sell")?.detail ?? "";
  };
  check("to-do (no choice) says it's assumed", /haven't chosen cash or brokerage first for 2026/.test(cl()), cl());
  check("to-do (chosen) names the order", /brokerage first, then cash, as you chose for 2026/.test(cl("brokerage")), cl("brokerage"));
}

// 3) Leftover RMD money.
{
  const acc = (): Account[] => [
    { id: "cash", label: "Savings", kind: "cash", owner: "self", balance: 1_000, costBasis: 1_000 },
    { id: "brk", label: "Brokerage", kind: "brokerage", owner: "self", balance: 10_000, costBasis: 10_000 },
  ];
  const a1 = acc(); reinvestSurplus(a1, 5_000, "brokerage");
  check("leftover → brokerage", near(a1[1].balance, 15_000) && near(a1[0].balance, 1_000));
  const a2 = acc(); reinvestSurplus(a2, 5_000, "cash");
  check("leftover → cash", near(a2[0].balance, 6_000) && near(a2[1].balance, 10_000));
  // Over a lifetime: a big IRA, small spending → leftovers each year.
  const h = base([
    { id: "ira", label: "IRA", kind: "traditional_ira", owner: "self", balance: 3_000_000 },
    { id: "cash", label: "Savings", kind: "cash", owner: "self", balance: 20_000, costBasis: 20_000 },
  ]);
  (h as { annualSpending: number }).annualSpending = 40_000;
  const asm = activeAssumptions(DEFAULT_SETTINGS);
  const pb = projectLifetime({ ...h, surplusTo: "brokerage" }, asm);
  const pc = projectLifetime({ ...h, surplusTo: "cash" }, asm);
  const left = pb.rows.reduce((t, r) => t + r.leftoverSaved, 0);
  check("forecast has leftover RMD money", left > 100_000, String(Math.round(left)));
  check("kept in cash, it doesn't grow (family keeps less)", pc.endingEstateAfterTaxReal < pb.endingEstateAfterTaxReal);
}

console.log(fails ? `\n${fails} FAILURE(S)` : "\nall passed");
process.exit(fails ? 1 : 0);
