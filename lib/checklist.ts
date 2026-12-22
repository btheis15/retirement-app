/**
 * "Do this in January" — the year's plan as custodian-ready instructions.
 *
 * The walkthrough ends knowing WHAT to do (withdraw $X, convert $Y, set aside
 * $Z); this turns it into the artifact a professional would hand over: which
 * named account each dollar comes from, the words to use on the phone, the
 * deadline, and how the tax actually gets paid. Per-account splits mirror the
 * engine's draw order exactly (cash first within taxable, otherwise pro-rata
 * by balance; each person's RMD from their OWN accounts) so the checklist and
 * the projection are the same plan, not two approximations.
 *
 * ⚠️ Educational estimates only — not tax advice.
 */

import { Account, Household, bucketOf, pretaxOrderChosen, pretaxOrderFor, splitTaxableDraw, taxableOrderChosen, taxableOrderFor, taxableOrderPhrase } from "./accounts";
import { YearPlan, pretaxTakes } from "./optimizer";
import { money } from "./format";
import { TAX_SOURCE_META, conversionSteps } from "./conversionTaxText";
import { rmdPool, rmdPoolText } from "./yearDetail";

export interface ChecklistItem {
  /** Emoji-ish grouping for tone/icon. */
  kind: "rmd" | "withdraw" | "sell" | "roth" | "convert" | "tax" | "irmaa";
  /** The instruction, custodian-ready. */
  title: string;
  /** One supporting line (why / mechanics). */
  detail?: string;
  amount?: number;
  deadline?: string;
  /** Tax item only: the withholding % that would cover what's left (undefined
   *  when the pre-tax withdrawals still to come are too small), and the
   *  estimated-payment dates and amount each. */
  withholdPct?: number;
  /** Whose item it is, when it belongs to one spouse. */
  who?: "self" | "spouse";
  /** Exactly which accounts, whose, and how much each (adds to `amount`). */
  accounts?: { label: string; owner: string; amount: number; note?: string }[];
  estimates?: { due: string[]; each: number };
}

const acctName = (household: Household, a: Account) => {
  const owner = a.owner === "spouse" ? household.spouse.label || "Spouse" : household.self.label || "You";
  return `${a.label || a.kind} (${owner})`;
};

/** Split `amount` across `accounts` pro-rata by balance, dropping dust. */
function proRata(accounts: Account[], amount: number): { account: Account; take: number }[] {
  const total = accounts.reduce((s, a) => s + Math.max(0, a.balance), 0);
  if (total <= 0 || amount <= 0) return [];
  return accounts
    .map((account) => ({ account, take: (Math.max(0, account.balance) / total) * amount }))
    .filter((x) => x.take > 100);
}

const list = (parts: string[]) => parts.join(" · ");

const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export function buildChecklist(
  household: Household,
  plan: YearPlan,
  opts: {
    /** Total tax to reserve this year INCLUDING the conversion's (the all-in number). */
    yearTaxTotal: number;
    /** This-year IRMAA framing line (null → omit). */
    irmaaLine?: string | null;
    /** Whether the user chose how to pay the conversion tax for this year
     *  (false → the steps say they're using a carried-over/default choice). */
    taxSourceChosen?: boolean;
    /** How the user chose to pay this year's tax; undefined = not chosen (both
     *  ways are shown, neither preferred). */
    taxPayment?: "withhold" | "estimates";
    /** Today (defaults to the real date) — the tax step only lists IRS dates still ahead. */
    now?: Date;
    /** The month the user says it is (1–12); unset → `now`'s month. */
    asOfMonth?: number;
    /** Tax already paid this year (withholding + estimates), if the user said. */
    taxPaid?: number;
    /** Already withdrawn from savings this year, if the user said. */
    withdrawn?: number;
  },
): ChecklistItem[] {
  const spouseIsReal = household.spouse.birthYear > 1900;
  const items: ChecklistItem[] = [];
  const accounts = household.accounts;
  const pretax = accounts.filter((a) => bucketOf(a.kind) === "pretax" && a.balance > 0);
  const cash = accounts.filter((a) => bucketOf(a.kind) === "taxable" && a.kind === "cash" && a.balance > 0);
  const brokerage = accounts.filter((a) => bucketOf(a.kind) === "taxable" && a.kind !== "cash" && a.balance > 0);
  const roth = accounts.filter((a) => bucketOf(a.kind) === "roth" && a.balance > 0);

  // 1) RMDs — per person, from that person's OWN accounts (legal requirement).
  for (const d of plan.rmdDetails.filter((x) => x.amount > 0.5)) {
    const name = d.owner === "spouse" ? household.spouse.label || "Spouse" : household.self.label || "You";
    // A single person's accounts can still be marked as the placeholder spouse's.
    const own = pretax.filter((a) => a.owner === d.owner || (!spouseIsReal && d.owner === "self"));
    const split = own.map((account) => ({ account, take: d.factor > 0 ? account.balance / d.factor : 0 })).filter((x) => x.take > 0.5);
    const their = name === "You" ? "your" : "their";
    const iras = split.filter((x) => rmdPool(x.account) === "ira").length;
    const alone = split.filter((x) => rmdPool(x.account) === "own").length;
    items.push({
      kind: "rmd",
      amount: d.amount,
      deadline: "Dec 31",
      title: `Take ${name === "You" ? "your" : `${name}'s`} required RMD: ${money(d.amount)}`,
      who: spouseIsReal ? d.owner : undefined,
      accounts: split.map((x) => ({ label: x.account.label || x.account.kind, owner: name, amount: x.take, note: split.length > 1 ? rmdPoolText(x.account, own, name) : undefined })),
      detail:
        (split.length > 1
          ? `From ${their} own pre-tax accounts: ${list(
              split.map((s) => `${money(Math.round(s.take))} from ${acctName(household, s.account)}`),
            )}. ${iras > 1 ? "The IRAs' amounts can all come from any one of those IRAs. " : ""}${alone ? `A 401(k), 457(b) or TSP has to pay out its own amount. ` : ""}`
          : split.length === 1
            ? `From ${acctName(household, split[0].account)}. `
            : "") +
        `Ask the custodian for a "required minimum distribution." It's taxed as ordinary income.`,
    });
  }

  // Pre-tax money beyond the RMDs (a voluntary withdrawal, then the conversion)
  // comes from the same accounts the forecast uses: in the order the user chose.
  const less = (accts: Account[], takes: { account: Account; take: number }[]) =>
    accts.map((a) => ({ ...a, balance: a.balance - (takes.find((t) => t.account.id === a.id)?.take ?? 0) }));
  const afterRmd = less(
    accounts,
    pretaxTakes(household, accounts, plan.rmd, plan.rmdDetails, plan.year),
  );
  const nameOf = (w: "self" | "spouse") => (w === "spouse" ? household.spouse.label || "Your spouse" : household.self.label || "You");
  const listed = (takes: { account: Account; take: number }[]) =>
    takes.map((x) => ({ label: x.account.label || x.account.kind, owner: x.account.owner === "spouse" && spouseIsReal ? nameOf("spouse") : nameOf("self"), amount: x.take }));
  const voluntaryPretax = Math.max(0, plan.withdrawals.pretax - plan.rmd);
  const voluntaryTakes = pretaxTakes(household, afterRmd, voluntaryPretax, [], plan.year);
  const afterWithdraw = less(afterRmd, voluntaryTakes);
  // Why those accounts: the user's own choice for the year (or, until they
  // make one, that it's split by balance and where to choose).
  const owners = new Set(pretax.map((a) => (a.owner === "spouse" && spouseIsReal ? "spouse" : "self")));
  const order = pretaxOrderFor(household, plan.year);
  const orderChosen = pretaxOrderChosen(household, plan.year);
  const whyOrder = (takes: { account: Account; take: number }[]) => {
    if (!spouseIsReal || owners.size < 2) return "";
    if (order === "split")
      return orderChosen
        ? ` It comes from both of your pre-tax accounts in proportion to their balances, as you chose for ${plan.year}.`
        : ` You haven't chosen whose pre-tax accounts go first for ${plan.year}, so for now it comes from both in proportion to their balances. Choose in the walkthrough (Conversion & taxes → whose accounts first).`;
    const other = order === "self" ? "spouse" : "self";
    const usesOther = takes.some((t) => (t.account.owner === "spouse" ? "spouse" : "self") === other);
    return ` It comes from ${nameOf(order)}'s accounts first because ${
      orderChosen ? `you chose that for ${plan.year}` : `that's your earlier choice (confirm or change it for ${plan.year} in the walkthrough)`
    }${usesOther ? `. ${nameOf(order)}'s pre-tax money doesn't cover all of it, so the rest comes from ${nameOf(other)}'s` : ""}.`;
  };

  // 2) Voluntary pre-tax withdrawal (beyond RMDs).
  if (voluntaryPretax > 100) {
    const split = voluntaryTakes.filter((x) => x.take > 100);
    items.push({
      kind: "withdraw",
      amount: voluntaryPretax,
      accounts: listed(voluntaryTakes),
      title: `Withdraw ${money(voluntaryPretax)} ${items.some((i) => i.kind === "rmd") ? "more " : ""}from pre-tax (IRA / 401k)`,
      detail:
        (split.length
          ? `${list(split.map((s) => `${money(Math.round(s.take))} from ${acctName(household, s.account)}`))}. `
          : "") + (plan.early && plan.early.pretaxBy.self + plan.early.pretaxBy.spouse > 0.5
            ? `Part of it comes out before age 59½, so the IRS adds a 10% penalty (${money(0.1 * (plan.early.pretaxBy.self + plan.early.pretaxBy.spouse))}), counted in your tax.${whyOrder(split)}`
            : `This fills your low tax brackets on purpose — cheap dollars now instead of forced ones later.${whyOrder(split)}`),
    });
  }

  // 3) Taxable: cash and brokerage in the order the user chose for the year
  // (cash first until they choose).
  const taxableDraw = plan.withdrawals.taxable;
  if (taxableDraw > 100) {
    const cashTotal = cash.reduce((s, a) => s + a.balance, 0);
    const brkTotal = brokerage.reduce((s, a) => s + a.balance, 0);
    const tOrder = taxableOrderFor(household, plan.year);
    const tChosen = taxableOrderChosen(household, plan.year);
    const tParts = splitTaxableDraw(tOrder, taxableDraw, cashTotal, brkTotal);
    const fromCash = tParts.cash;
    const fromBrokerage = taxableDraw - fromCash;
    const parts: string[] = [];
    if (fromCash > 100) parts.push(`${money(Math.round(fromCash))} from ${cash.length === 1 ? acctName(household, cash[0]) : "cash/savings"} (no tax)`);
    if (fromBrokerage > 100) {
      const split = proRata(brokerage, fromBrokerage);
      parts.push(
        `sell ${money(Math.round(fromBrokerage))}${
          split.length === 1
            ? ` from ${acctName(household, split[0].account)}`
            : split.length > 1
              ? ` — ${list(split.map((s) => `${money(Math.round(s.take))} ${acctName(household, s.account)}`))}`
            : ""
        } (only the gain is taxed)`,
      );
    }
    if (tOrder === "brokerage") parts.reverse();
    items.push({
      kind: "sell",
      amount: taxableDraw,
      title: `Cover ${money(taxableDraw)} from taxable savings`,
      detail:
        (parts.length ? `${parts.join(tOrder === "split" ? ", and " : ", then ")}. ` : "") +
        (cashTotal > 0.5 && brkTotal > 0.5
          ? tChosen
            ? `Order: ${taxableOrderPhrase(tOrder)}, as you chose for ${plan.year}.`
            : `You haven't chosen cash or brokerage first for ${plan.year}; until you do, this assumes ${taxableOrderPhrase(tOrder)}. Choose in the walkthrough (Conversion & taxes → cash or brokerage first).`
          : ""),
    });
  }

  // 4) Roth (rare — last resort by design).
  if (plan.withdrawals.roth > 100) {
    const split = proRata(roth, plan.withdrawals.roth);
    items.push({
      kind: "roth",
      amount: plan.withdrawals.roth,
      title: `Withdraw ${money(plan.withdrawals.roth)} from Roth (tax-free)`,
      detail: split.length ? `${list(split.map((s) => `${money(Math.round(s.take))} from ${acctName(household, s.account)}`))}.` : undefined,
    });
  }

  // 5) The conversion — the one transaction where the exact word matters. The
  // steps spell out the user's own tax-payment choice (withhold or not, what to
  // pay from savings, what to sell), so this item never relies on them
  // remembering a choice made in the walkthrough.
  const f = plan.conversionFunding;
  const withheld = plan.conversion > 100 && f ? f.withheld : 0;
  if (plan.conversion > 100) {
    const split = pretaxTakes(household, afterWithdraw, plan.conversion, [], plan.year, true).filter((x) => x.take > 100);
    const steps = conversionSteps(plan.conversion, f);
    items.push({
      kind: "convert",
      amount: plan.conversion,
      accounts: listed(pretaxTakes(household, afterWithdraw, plan.conversion, [], plan.year, true)),
      deadline: "Dec 31",
      title: `Convert ${money(plan.conversion)} from pre-tax to Roth${
        f ? (f.withheld > 0.5 ? ` — have ${money(f.withheld)} of it sent to the IRS for tax (withholding)` : " — choose no tax withholding") : ""
      }`,
      detail:
        `Ask for a "Roth conversion" (not a rollover): ${
          split.length ? list(split.map((s) => `${money(Math.round(s.take))} from ${acctName(household, s.account)}`)) : "from your largest IRA"
        }. Each person's conversion goes into their own Roth IRA.${whyOrder(split)} ${
          f
            ? opts.taxSourceChosen === false
              ? `You haven't chosen how to pay its tax for ${plan.year} yet; these steps use ${TAX_SOURCE_META[f.source].phrase} until you do. `
              : `How you chose to pay its tax: ${TAX_SOURCE_META[f.source].phrase}. `
            : ""
        }${steps.slice(f ? 0 : 1).join(" ")}${
          f ? " (Change how the tax is paid in the walkthrough's tax step.)" : ""
        }`,
    });
  }

  // 6) Paying the IRS — the mechanics, not just the amount. Tax already withheld
  // from the conversion is paid by the custodian, so it's left out of what YOU set
  // aside (and named, so the totals still reconcile).
  const setAside = Math.max(0, opts.yearTaxTotal - withheld);
  // Where in the year the user is: only what's still ahead is asked of them —
  // nothing has to have been paid on income before they knew about it.
  const now = opts.now ?? new Date();
  const calYear = now.getFullYear();
  const realMonth = now.getMonth() + 1;
  const asOfMonth = Math.min(12, Math.max(1, Math.round(opts.asOfMonth ?? realMonth)));
  const asOf = asOfMonth === realMonth ? now : new Date(calYear, asOfMonth - 1, 1);
  const monthName = MONTH_NAMES[asOfMonth - 1];
  const paid = Math.max(0, opts.taxPaid ?? 0);
  const still = Math.max(0, setAside - paid);
  const dueDates = [new Date(calYear, 3, 15), new Date(calYear, 5, 15), new Date(calYear, 8, 15), new Date(calYear + 1, 0, 15)].filter(
    (d) => d >= asOf,
  );
  const fmtDue = (d: Date) => `${MONTH_NAMES[d.getMonth()].slice(0, 3)} ${d.getDate()}`;
  if (setAside > 100 && still <= 100 && paid > 0) {
    items.push({
      kind: "tax",
      amount: 0,
      title: "Tax: paid for the year",
      detail: `You've paid ${money(paid)} this year (withholding and estimates) against about ${money(setAside)} due — nothing more to set aside.`,
    });
  } else if (setAside > 100) {
    const pretaxGross = plan.withdrawals.pretax;
    const totalDraw = plan.withdrawals.pretax + plan.withdrawals.taxable + plan.withdrawals.roth;
    // Pre-tax withdrawals still to come (what's already been taken can't be withheld from).
    const pretaxLeft = totalDraw > 0 ? pretaxGross * Math.max(0, 1 - Math.max(0, opts.withdrawn ?? 0) / totalDraw) : 0;
    // Withholding is deemed paid evenly through the year — the cleanest retiree
    // mechanism. Suggest it when the pre-tax withdrawals left can carry the bill.
    const pct = pretaxLeft > 0 ? Math.ceil((still / pretaxLeft) * 100) : Infinity;
    const each = dueDates.length ? still / dueDates.length : still;
    const estimates =
      dueDates.length === 1
        ? `pay ${money(Math.round(each))} by ${fmtDue(dueDates[0])} (IRS 1040-ES)`
        : `pay ${dueDates.length} estimates of about ${money(Math.round(each))} — by ${dueDates.map(fmtDue).join(", ")} (IRS 1040-ES)`;
    const convOut = f && plan.conversion > 100 ? f.fromCash + f.brokerageSale : 0;
    const breakdown =
      plan.conversion > 100 && f
        ? `This year's total tax is about ${money(opts.yearTaxTotal)}${
            withheld > 0.5 ? `; ${money(withheld)} of it comes out of the converted money (the custodian sends it to the IRS), so you set aside the other ${money(setAside)}` : ""
          }. ${convOut > 0.5 ? `Of what you set aside, ${money(convOut)} is the conversion's tax, paid ${f.brokerageSale > 0.5 ? (f.fromCash > 0.5 ? "from savings and a brokerage sale" : "from a brokerage sale") : "from savings"}, ${opts.taxSourceChosen === false ? "the plan's assumption until you choose for this year" : "as you chose"}. ` : ""}`
        : "";
    const paidNote = paid > 0 ? `You've already paid ${money(paid)} this year, so ${money(still)} is left. ` : "";
    const late =
      asOfMonth > 4 || plan.conversion > 100
        ? ` You aren't expected to have paid on income before you had it: if ${plan.conversion > 100 ? "the conversion or other income" : "most of the income"} came later in the year, the "annualized income" method (Form 2210 Schedule AI, done by your tax software or CPA) matches each payment to when the income arrived, and tax withheld from an IRA withdrawal — even in December — counts as paid evenly all year.`
        : "";
    const safe = " Safe harbor: match 100% of last year's total tax (110% if income was over $150k) and no penalty applies regardless.";
    const canWithhold = pct <= 90;
    const method = opts.taxPayment;
    const withholdTxt = `have the custodian withhold ${pct}% on your remaining pre-tax withdrawals (the IRS treats withholding as paid evenly through the year, so no dates to track; each withdrawal pays you that much less)`;
    const estTxt = `${estimates} (you keep the money until each date; a late or short payment can owe a small penalty)`;
    const howTo = !canWithhold
      ? `${method === "withhold" ? "You chose withholding, but your" : "Your"} pre-tax withdrawals still to come are too small to carry it by withholding, so: ${estimates}.`
      : method === "withhold"
        ? `How you chose to pay: ${withholdTxt}.`
        : method === "estimates"
          ? `How you chose to pay: ${estTxt}.`
          : `You haven't chosen how to pay it for ${calYear}. Either way works: ${withholdTxt}; or ${estTxt}. Choose in the walkthrough (Conversion & taxes → paying the year's tax).`;
    items.push({
      kind: "tax",
      amount: still,
      deadline: canWithhold && method === "withhold" ? "with each withdrawal" : dueDates.map(fmtDue).join(" · "),
      withholdPct: canWithhold ? pct : undefined,
      estimates: { due: dueDates.map(fmtDue), each: Math.round(each) },
      title:
        paid > 0
          ? `Set aside ${money(still)} more for tax${asOfMonth > 1 ? ` from ${monthName} on` : ""}`
          : `Set aside ${money(still)} for tax${asOfMonth > 1 ? ` from ${monthName} on` : ""} — and pay it as you go`,
      detail:
        breakdown +
        paidNote +
        howTo +
        late +
        safe,
    });
  }

  // 7) IRMAA — what this year's income already decided.
  if (opts.irmaaLine) {
    items.push({ kind: "irmaa", title: "Medicare check", detail: opts.irmaaLine });
  }

  return items;
}
