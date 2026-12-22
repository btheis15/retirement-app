/**
 * One year, account by account: what the year started with, the required
 * withdrawal figured on it, what was taken, converted, saved and grown, and what
 * it ended with. The projection records this while it moves the money (so it
 * can't disagree with the totals), and every "see the math" pop-up reads it.
 *
 *   start − withdrawn + converted + saved + growth = end   (each account)
 */
import { Account, AccountKind, bucketOf, Household, Person, spouseIsReal, TaxBucket } from "./accounts";
import type { HomeSale } from "./home";
import type { YearPlan } from "./optimizer";

export type Who = "self" | "spouse";

export interface AccountYear {
  id: string;
  label: string;
  kind: AccountKind;
  bucket: TaxBucket;
  /** Whose it is this year (a survivor owns everything once one has passed). */
  owner: Who;
  start: number;
  /** The IRS divisor for its owner's age (0 = no RMD this year). */
  factor: number;
  /** This account's own RMD: start ÷ factor. */
  rmd: number;
  /** Taken out for the year, RMD included. */
  withdrawn: number;
  /** Signed: a conversion leaving (−), landing in a Roth (+), or this account
   *  paying the conversion's tax (−). */
  converted: number;
  /** Signed: leftover money saved here (+), or a Medicare surcharge paid from it (−). */
  saved: number;
  growth: number;
  end: number;
}

export interface YearDetail {
  year: number;
  plan: YearPlan;
  accounts: AccountYear[];
  /** The two people as they stand this year (benefits already raised for inflation). */
  people: { self: Person; spouse: Person };
  couple: boolean;
  deceased: Who | null;
  state: Household["state"];
  /** Cash first, brokerage first, … — and dividends spent or reinvested. */
  dividendsSpent: boolean;
  /** Whether Medicare's surcharge used the income of two years before (else this year's, as a stand-in). */
  magiTwoYearsAgo: number | null;
  /** True for a year of the forecast, where growth is included. */
  grown: boolean;
  /** The home sale that year, if one is planned. */
  homeSale: HomeSale | null;
}

/** Watches the accounts while a year's money moves. */
export function recordAccounts(h: Household) {
  const real = spouseIsReal(h);
  const ownerOf = (a: Account): Who => (a.owner === "spouse" && real ? "spouse" : "self");
  const rows = new Map<string, AccountYear>();
  const last = new Map<string, number>();
  const row = (a: Account) => {
    let r = rows.get(a.id);
    if (!r) {
      r = { id: a.id, label: a.label, kind: a.kind, bucket: bucketOf(a.kind), owner: ownerOf(a), start: 0, factor: 0, rmd: 0, withdrawn: 0, converted: 0, saved: 0, growth: 0, end: 0 };
      rows.set(a.id, r);
      last.set(a.id, 0);
    }
    return r;
  };
  for (const a of h.accounts) {
    row(a).start = a.balance;
    last.set(a.id, a.balance);
  }
  return {
    mark(step: "withdrawn" | "converted" | "saved" | "growth") {
      for (const a of h.accounts) {
        const r = row(a);
        const change = a.balance - last.get(a.id)!;
        r[step] += step === "withdrawn" ? -change : change;
        last.set(a.id, a.balance);
      }
    },
    done(plan: YearPlan): AccountYear[] {
      for (const a of h.accounts) {
        const r = row(a);
        r.end = a.balance;
        r.factor = r.bucket === "pretax" ? (plan.rmdDetails.find((d) => d.owner === r.owner)?.factor ?? 0) : 0;
        r.rmd = r.factor > 0 ? r.start / r.factor : 0;
      }
      return [...rows.values()];
    },
  };
}

/**
 * Which accounts one RMD may be taken from. The amount is always figured account
 * by account; the IRS lets one person add up their IRAs and take the total from
 * any of them (and the same among their 403(b)s), but a 401(k), 457(b) or TSP
 * must pay out its own. Never across spouses.
 */
export type RmdPool = "ira" | "403b" | "own";
type PoolAccount = { id: string; kind: AccountKind; label: string };
export function rmdPool(a: Pick<PoolAccount, "kind" | "label">): RmdPool {
  if (a.kind === "traditional_ira" || a.kind === "sep_ira" || a.kind === "simple_ira") return "ira";
  // Old workplace money rolled into an IRA is an IRA; still in the plan, it isn't.
  if (a.kind === "rollover_401k" && /\bira\b/i.test(a.label)) return "ira";
  if (a.kind === "traditional_403b") return "403b";
  return "own";
}

/** The rule for one account in plain words, given its owner's other accounts. */
export function rmdPoolText(a: PoolAccount, own: PoolAccount[], name: string): string {
  const pool = rmdPool(a);
  const mates = own.filter((x) => x.id !== a.id && rmdPool(x) === pool);
  if (pool === "own") return "This account only";
  if (!mates.length) return "This account";
  return `Any of ${name}'s ${pool === "ira" ? "IRAs" : "403(b)s"}`;
}
