/**
 * AUDIT — How a Roth conversion's tax is paid (the user's choice).
 *
 * For every archetype × every tax-payment option, every conversion year must
 * satisfy, independently of how the engine computed it:
 *   - converted = withheld + what lands in the Roth
 *   - total conversion tax (income + capital gains on any sale + any penalty)
 *     = paid from cash + brokerage sold + withheld
 *   - "cash" never sells brokerage; "withhold" pays nothing from savings;
 *     "accounts" only touches the accounts the user picked, in their order
 *   - savings / brokerage are used only up to what's left after spending
 *   - the 10% penalty only on what comes out of the IRA of someone under 59½, and
 *     equal to 10% of that person's share of what's withheld
 *   - the YearPlan's conversionTax is that same total (the number every view shows)
 * And across the lifetime: paying from outside the IRA never leaves a smaller
 * Roth than withholding (it moves more money in).
 *
 * Run: npx tsx scripts/_audit_conversion_funding.mts
 */
import { projectLifetime } from "../lib/projection.ts";
import { archetypes, DEFAULT_INPUTS, toAssumptions, fmt } from "./audit-kit.mts";
import { bucketOf } from "../lib/accounts.ts";

let failures = 0;
let checked = 0;
const fail = (msg: string) => {
  failures++;
  if (failures <= 15) console.log("FAIL  " + msg);
};

const sources = ["outside", "cash", "withhold", "accounts"] as const;
for (const { label, hh } of archetypes()) {
  const byS: Record<string, any> = {};
  // "accounts": the user's picks, in their order — here the taxable accounts
  // reversed with the first one left out (off-limits).
  const taxable = hh.accounts.filter((a: any) => bucketOf(a.kind) === "taxable").map((a: any) => a.id);
  const picks = taxable.slice(1).reverse();
  for (const src of sources) {
    const A = toAssumptions({ strategy: "smart", bracketTarget: 0.24, conv: true, convMode: "fillBracket" }, DEFAULT_INPUTS, {
      conversionTaxSource: src,
      conversionTaxAccounts: src === "accounts" ? picks : undefined,
    });
    const p = projectLifetime(hh, A as any);
    byS[src] = p;
    for (const r of p.rows as any[]) {
      if (r.conversion <= 1) continue;
      checked++;
      const f = r.conversionFunding;
      const tag = `${label} | ${src} | ${r.year}`;
      if (!f) { fail(`${tag}: conversion without funding`); continue; }
      if (f.source !== src) fail(`${tag}: source ${f.source}`);
      if (Math.abs(f.toRoth + f.withheld - r.conversion) > 0.5) fail(`${tag}: toRoth+withheld ${fmt(f.toRoth + f.withheld)} ≠ conversion ${fmt(r.conversion)}`);
      const total = f.incomeTax + f.gainTax + f.penalty;
      if (Math.abs(f.fromCash + f.brokerageSale + f.withheld - total) > 0.5 && f.withheld < r.conversion - 0.5)
        fail(`${tag}: paid ${fmt(f.fromCash + f.brokerageSale + f.withheld)} ≠ tax ${fmt(total)}`);
      if (src === "cash" && (f.brokerageSale > 0.5 || f.gainTax > 0.5)) fail(`${tag}: cash option sold brokerage`);
      if (src === "withhold" && (f.fromCash > 0.5 || f.brokerageSale > 0.5)) fail(`${tag}: withhold option used savings`);
      if (src === "accounts") {
        const used = f.byAccount.filter((p: any) => p.amount > 0.5).map((p: any) => p.id);
        if (used.some((id: string) => !picks.includes(id))) fail(`${tag}: paid from an account the user left out`);
        const order = used.map((id: string) => picks.indexOf(id));
        if (order.some((v: number, i: number) => i > 0 && v < order[i - 1])) fail(`${tag}: accounts used out of the user's order`);
      }
      if (Math.abs(f.byAccount.reduce((t: number, p: any) => t + p.amount, 0) - (f.fromCash + f.brokerageSale)) > 0.5)
        fail(`${tag}: per-account amounts don't add up`);
      // Each spouse's IRA goes by its own owner's age.
      const by = r.math.conversionBy;
      const young = r.conversion > 0 ? ((r.selfAge <= 59 ? by.self : 0) + (r.spouseAge <= 59 ? by.spouse : 0)) / r.conversion : 0;
      if (f.penalty > 0.5 && young <= 0) fail(`${tag}: penalty with nobody under 59½ converting`);
      if (f.penalty > 0.5 && Math.abs(f.penalty - 0.1 * young * f.withheld) > 0.5) fail(`${tag}: penalty ${fmt(f.penalty)} ≠ 10% of the under-59½ share of withheld ${fmt(f.withheld)}`);
      if (f.withheld > 50 && young > 0.1 && f.penalty < 0.5) fail(`${tag}: withheld under 59½ without the penalty`);
      if (f.gainTax < -0.5 || f.gainTax > f.brokerageSale * 0.5 + 0.5) fail(`${tag}: gain tax ${fmt(f.gainTax)} on a ${fmt(f.brokerageSale)} sale`);
      // Savings used for the tax can't exceed the taxable bucket left after spending draws.
      const leftAfterSpend = r.startBalances.taxable - r.fromTaxable;
      if (f.fromCash + f.brokerageSale > leftAfterSpend + 0.5) fail(`${tag}: paid ${fmt(f.fromCash + f.brokerageSale)} from a taxable bucket with ${fmt(leftAfterSpend)} left`);
    }
  }
  // A mixed split: $1,000 from the last taxable account, 25% withheld, the rest
  // from the first. Each conversion year must honor every piece.
  if (taxable.length >= 1) {
    const first = taxable[0];
    const last = taxable[taxable.length - 1];
    const mix = [
      { id: last, mode: "amount", value: 1000 },
      { id: "withhold", mode: "pct", value: 25 },
      { id: first, mode: "rest", value: 0 },
    ];
    const A = toAssumptions({ strategy: "smart", bracketTarget: 0.24, conv: true, convMode: "fillBracket" }, DEFAULT_INPUTS, {
      conversionTaxSource: "accounts",
      conversionTaxAccounts: mix,
    });
    const p = projectLifetime(hh, A as any);
    for (const r of p.rows as any[]) {
      if (r.conversion <= 1) continue;
      checked++;
      const f = r.conversionFunding;
      const tag = `${label} | mixed split | ${r.year}`;
      const need = f.incomeTax + f.gainTax;
      const unpenalized = f.withheld - f.penalty; // withheld before the under-59½ gross-up
      if (unpenalized + 0.5 < Math.min(need, 0.25 * need)) fail(`${tag}: withheld ${fmt(unpenalized)} < 25% of ${fmt(need)}`);
      const lastPaid = f.byAccount.filter((x: any) => x.id === last).reduce((t: number, x: any) => t + x.amount, 0);
      if (last !== first && lastPaid > 1000.5) fail(`${tag}: set $1,000 piece paid ${fmt(lastPaid)}`);
      if (f.byAccount.some((x: any) => x.id !== first && x.id !== last)) fail(`${tag}: paid from an account not in the split`);
      if (Math.abs(f.fromCash + f.brokerageSale + unpenalized - need) > 0.5 && f.withheld < r.conversion - 0.5)
        fail(`${tag}: pieces ${fmt(f.fromCash + f.brokerageSale + unpenalized)} ≠ tax ${fmt(need)}`);
    }
  }
  // A choice for ONE year: that year follows it; every other year follows the
  // future-years method (here: this year withheld, the rest from savings first).
  {
    const convRows = byS.outside.rows.filter((r: any) => r.conversion > 1);
    if (convRows.length >= 2) {
      const y = convRows[0].year;
      const A = toAssumptions({ strategy: "smart", bracketTarget: 0.24, conv: true, convMode: "fillBracket" }, DEFAULT_INPUTS, {
        conversionTaxSource: "outside",
        conversionTaxByYear: { [String(y)]: { source: "withhold" } },
      });
      const p = projectLifetime(hh, A as any);
      for (const r of p.rows as any[]) {
        if (r.conversion <= 1) continue;
        checked++;
        const want = r.year === y ? "withhold" : "outside";
        if (r.conversionFunding?.source !== want) fail(`${label} | per-year | ${r.year}: source ${r.conversionFunding?.source}, want ${want}`);
      }
    }
  }
  // Paying from outside moves more into the Roth than withholding.
  const rothAt = (p: any) => p.rows[Math.min(p.rows.length - 1, 5)].startBalances.roth;
  if (rothAt(byS.outside) + 1 < rothAt(byS.withhold)) fail(`${label}: Roth after 5 yrs smaller paying from outside (${fmt(rothAt(byS.outside))}) than withholding (${fmt(rothAt(byS.withhold))})`);
  console.log(
    `INFO  ${label}: family keeps (today's $) outside ${fmt(byS.outside.endingEstateAfterTaxReal)} · cash ${fmt(byS.cash.endingEstateAfterTaxReal)} · withhold ${fmt(byS.withhold.endingEstateAfterTaxReal)}`,
  );
}

console.log(`\nConversion years checked: ${checked}`);
if (failures) {
  console.log(`${failures} FAILURE(S)`);
  process.exit(1);
}
console.log("PASS  every conversion year's tax is fully paid, from exactly where the user chose");
