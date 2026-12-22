/**
 * Money taken from retirement accounts before 59½.
 *
 *  - Pre-tax accounts: the IRS adds 10% on top of the income tax. It doesn't
 *    apply to a government 457(b), or to an account the user marked as exempt
 *    (left that job in or after the year they turned 55, disability, a set
 *    72(t) payment schedule). A SIMPLE IRA costs 25% in its first two years.
 *  - Roth: what you put in comes out first, free. Next come converted amounts,
 *    oldest first: no tax, but 10% if the conversion is under five years old.
 *    Growth comes last, and is taxed as income plus 10%. Even after 59½, growth
 *    is taxed (without the 10%) until the fifth year after the first Roth money
 *    went in.
 *
 * The birthday decides: 59½ falls six months after the birth month (June is
 * assumed until it's entered). In the year it's reached, withdrawals are taken
 * as spread evenly, so only the months before it count.
 */
import { Account, bucketOf, Household, Person, pretaxOrderFor, spouseIsReal } from "./accounts";
import { rmdPool } from "./yearDetail";

export const EARLY_PENALTY_RATE = 0.1;
/** A SIMPLE IRA in its first two years. */
export const SIMPLE_PENALTY_RATE = 0.25;
export type Who = "self" | "spouse";
const WHO: Who[] = ["self", "spouse"];

/** The part of `year` (0–1) before this person reaches 59½. */
export function earlyShare(p: Pick<Person, "birthYear" | "birthMonth">, year: number): number {
  const bm = Math.min(12, Math.max(1, p.birthMonth ?? 6));
  return Math.min(1, Math.max(0, (bm + 6 - 12 * (year - (p.birthYear + 59))) / 12));
}

/** Calendar month and year someone reaches 59½. */
export function reaches59Half(p: Pick<Person, "birthYear" | "birthMonth">): { year: number; month: number } {
  const m = Math.min(12, Math.max(1, p.birthMonth ?? 6)) + 6;
  return m > 12 ? { year: p.birthYear + 60, month: m - 12 } : { year: p.birthYear + 59, month: m };
}

export const penaltyFree = (a: Pick<Account, "kind" | "noEarlyPenalty">) => a.kind === "govt_457b" || !!a.noEarlyPenalty;
/** Workplace plans that the "left the job at 55 or later" rule can cover. */
export const ruleOf55Kind = (a: Pick<Account, "kind">) =>
  a.kind === "traditional_401k" || a.kind === "traditional_403b" || a.kind === "tsp_traditional" || a.kind === "solo_401k";

const ownerIn = (h: Household) => {
  const real = spouseIsReal(h);
  return (a: Account): Who => (a.owner === "spouse" && real ? "spouse" : "self");
};

export interface EarlyCost {
  /** Pre-tax dollars the 10% applies to, by person. */
  pretaxBy: Record<Who, number>;
  /** …and the ones that cost 25% (a SIMPLE IRA in its first two years), inside pretaxBy. */
  simpleBy: Record<Who, number>;
  /** Roth dollars the 10% applies to, by person (growth, and conversions under five years old). */
  rothBy: Record<Who, number>;
  /** Roth growth that's taxed as income, in total and by person. */
  rothTaxable: number;
  rothGrowthBy: Record<Who, number>;
  penalty: number;
}

/** Whose pre-tax money a year's withdrawal and conversion come out of. */
export interface PretaxSplit {
  /** Out of IRAs and out of workplace plans, by person (after-tax money included). */
  ira: Record<Who, number>;
  plan: Record<Who, number>;
  /** The part of `ira` that is after-tax money, so not taxed. */
  afterTax: Record<Who, number>;
}

const isIra = (a: Pick<Account, "kind" | "label">) => rmdPool(a) === "ira";
/** The year this person's five-year Roth clock started (−∞ = long ago). */
export function rothClockStart(accounts: Account[]): number {
  let start = Infinity;
  for (const a of accounts) start = Math.min(start, a.rothSince ?? -Infinity);
  return start;
}

const pair = (): Record<Who, number> => ({ self: 0, spouse: 0 });

/**
 * A year's retirement-account rules as one function of the amounts drawn:
 * whose accounts the money comes from (the same order pretaxTakes uses), how
 * much of it is after-tax, and what taking it early costs. `rmd` is each
 * person's own RMD (taken first).
 */
export function moneyOutOf(
  h: Household,
  year: number,
  rmd: { owner: Who; amount: number }[],
): (withdrawn: number, roth: number, converted?: number) => { split: PretaxSplit; early: EarlyCost | null } {
  const real = spouseIsReal(h);
  const share = { self: earlyShare(h.self, year), spouse: real ? earlyShare(h.spouse, year) : 0 };
  const ownerOf = ownerIn(h);
  const bal = pair();
  const iraBal = pair();
  const afterTax = pair();
  // Penalty-free accounts go first before 59½, so they're counted apart.
  const free = pair();
  const freeIra = pair();
  const simple = pair();
  const roth = pair();
  const roths: Record<Who, Account[]> = { self: [], spouse: [] };
  for (const a of h.accounts) {
    if (a.balance <= 0) continue;
    const w = ownerOf(a);
    const b = bucketOf(a.kind);
    if (b === "roth") {
      roth[w] += a.balance;
      roths[w].push(a);
    }
    if (b !== "pretax") continue;
    const ira = isIra(a);
    bal[w] += a.balance;
    if (ira) {
      iraBal[w] += a.balance;
      afterTax[w] += Math.min(a.balance, Math.max(0, a.afterTax ?? 0));
    }
    if (share[w] <= 0) continue;
    if (penaltyFree(a)) {
      free[w] += a.balance;
      if (ira) freeIra[w] += a.balance;
    } else if (a.kind === "simple_ira" && a.simpleSince != null && year - a.simpleSince < 2) simple[w] += a.balance;
  }
  const clockOpen = { self: false, spouse: false };
  for (const w of WHO) clockOpen[w] = roths[w].length > 0 && year - rothClockStart(roths[w]) < 5;
  const matters = WHO.some((w) => (share[w] > 0 && (bal[w] > 0 || roth[w] > 0)) || clockOpen[w]);
  const layers = matters ? { self: rothLayers(h, "self", year), spouse: rothLayers(h, "spouse", year) } : null;
  const order = real ? pretaxOrderFor(h, year) : "split";

  const pullAll = (take: Record<Who, number>, amount: number, dueFirst: { owner: Who; amount: number }[]) => {
    let rem = Math.max(0, amount);
    const pull = (w: Who, want: number) => {
      const t = Math.min(bal[w] - take[w], want, rem);
      if (t > 0) {
        take[w] += t;
        rem -= t;
      }
    };
    for (const r of dueFirst) pull(r.owner, r.amount);
    if (order !== "split") {
      pull(order, rem);
      pull(order === "self" ? "spouse" : "self", rem);
    } else {
      const left = bal.self - take.self + bal.spouse - take.spouse;
      if (left > 0) {
        const r = Math.min(1, rem / left);
        for (const w of WHO) take[w] += (bal[w] - take[w]) * r;
      }
    }
  };

  return (withdrawn, rothDraw, converted = 0) => {
    const take = pair();
    pullAll(take, withdrawn, rmd);
    const split: PretaxSplit = { ira: pair(), plan: pair(), afterTax: pair() };
    const out: EarlyCost | null = matters ? { pretaxBy: pair(), simpleBy: pair(), rothBy: pair(), rothTaxable: 0, rothGrowthBy: pair(), penalty: 0 } : null;
    const taxedShare = pair();
    for (const w of WHO) {
      if (bal[w] <= 0) continue;
      const basisShare = iraBal[w] > 0 ? afterTax[w] / iraBal[w] : 0;
      const fromFree = Math.min(take[w], free[w]);
      const rest = take[w] - fromFree;
      const restBal = bal[w] - free[w];
      const restIra = restBal > 0 ? (iraBal[w] - freeIra[w]) / restBal : 0;
      split.ira[w] = (free[w] > 0 ? (fromFree * freeIra[w]) / free[w] : 0) + rest * restIra;
      split.plan[w] = take[w] - split.ira[w];
      taxedShare[w] = 1 - restIra * basisShare;
      if (out && share[w] > 0) {
        out.pretaxBy[w] = rest * share[w] * taxedShare[w];
        out.simpleBy[w] = restBal > 0 ? (rest * share[w] * simple[w]) / restBal : 0;
      }
    }
    if (converted > 0) {
      const after = { ...take };
      pullAll(after, converted, []);
      for (const w of WHO) {
        const more = after[w] - take[w];
        const left = bal[w] - take[w];
        if (more <= 0 || left <= 0) continue;
        const ira = (more * Math.max(0, iraBal[w] - split.ira[w])) / left;
        split.ira[w] += ira;
        split.plan[w] += more - ira;
      }
    }
    for (const w of WHO) if (afterTax[w] > 0) split.afterTax[w] = (split.ira[w] * afterTax[w]) / iraBal[w];
    if (out && layers) {
      const rothTotal = roth.self + roth.spouse;
      for (const w of WHO) {
        if (rothDraw > 0 && roth[w] > 0 && (share[w] > 0 || clockOpen[w])) {
          const r = splitRothTake(layers[w], Math.min(roth[w], (rothDraw * roth[w]) / rothTotal));
          out.rothBy[w] = (r.newConversions + r.growth) * share[w];
          out.rothGrowthBy[w] = r.growth * (clockOpen[w] ? 1 : share[w]);
          out.rothTaxable += out.rothGrowthBy[w];
        }
        out.penalty += EARLY_PENALTY_RATE * (out.pretaxBy[w] + out.rothBy[w]) + (SIMPLE_PENALTY_RATE - EARLY_PENALTY_RATE) * out.simpleBy[w];
      }
    }
    return { split, early: out };
  };
}

/** Just the cost of taking money early (null when that can't apply this year). */
export function earlyCostOf(h: Household, year: number, rmd: { owner: Who; amount: number }[]): ((pretaxDraw: number, rothDraw: number) => EarlyCost) | null {
  const f = moneyOutOf(h, year, rmd);
  return f(0, 0).early ? (p, r) => f(p, r).early! : null;
}

/** After money leaves IRAs, their after-tax part shrinks in the same
 *  proportion, across all of one person's IRAs. Call BEFORE the balances move. */
export function useUpAfterTax(h: Household, takes: { account: Account; take: number }[]) {
  const ownerOf = ownerIn(h);
  for (const w of WHO) {
    const iras = h.accounts.filter((a) => a.balance > 0 && bucketOf(a.kind) === "pretax" && ownerOf(a) === w && isIra(a));
    if (!iras.some((a) => (a.afterTax ?? 0) > 0)) continue;
    const total = iras.reduce((t, a) => t + a.balance, 0);
    const out = takes.filter((t) => iras.includes(t.account)).reduce((t, x) => t + x.take, 0);
    const keep = Math.max(0, 1 - out / total);
    for (const a of iras) if (a.afterTax) a.afterTax = Math.min(a.balance, a.afterTax) * keep;
  }
}
/** After-tax money still inside someone's IRAs. */
export const afterTaxLeft = (accounts: Account[]) =>
  accounts.reduce((t, a) => t + (bucketOf(a.kind) === "pretax" && isIra(a) ? Math.min(a.balance, Math.max(0, a.afterTax ?? 0)) : 0), 0);

// ─── Roth ordering ───────────────────────────────────────────────────────────

interface RothLayers {
  putIn: number;
  conversions: { amount: number; young: boolean }[];
}
function rothLayers(h: Household, who: Who, year: number): RothLayers {
  const ownerOf = ownerIn(h);
  const mine = h.accounts.filter((a) => bucketOf(a.kind) === "roth" && ownerOf(a) === who);
  return {
    putIn: mine.reduce((t, a) => t + Math.max(0, a.rothPutIn ?? 0), 0),
    conversions: mine
      .flatMap((a) => a.rothConversions ?? [])
      .sort((a, b) => a.year - b.year)
      .map((c) => ({ amount: c.amount, young: year - c.year < 5 })),
  };
}
function splitRothTake(l: RothLayers, amount: number) {
  let rem = Math.max(0, amount - l.putIn);
  let newConversions = 0;
  for (const c of l.conversions) {
    const t = Math.min(rem, c.amount);
    if (c.young) newConversions += t;
    rem -= t;
  }
  return { newConversions, growth: rem };
}

/** After a Roth withdrawal, use up what was put in, then conversions, oldest
 *  first. Call BEFORE the balances move (it splits by balance, like the draw). */
export function useUpRothLayers(h: Household, rothDraw: number) {
  if (rothDraw <= 0) return;
  const ownerOf = ownerIn(h);
  const roths = h.accounts.filter((a) => bucketOf(a.kind) === "roth" && a.balance > 0);
  const total = roths.reduce((t, a) => t + a.balance, 0);
  if (total <= 0) return;
  for (const w of WHO) {
    const mine = roths.filter((a) => ownerOf(a) === w);
    let rem = Math.min(1, rothDraw / total) * mine.reduce((t, a) => t + a.balance, 0);
    for (const a of mine) {
      const t = Math.min(rem, a.rothPutIn ?? 0);
      if (t > 0) a.rothPutIn = a.rothPutIn! - t;
      rem -= t;
    }
    const conv = mine.flatMap((a) => (a.rothConversions ?? []).map((c) => ({ a, c }))).sort((x, y) => x.c.year - y.c.year);
    for (const { a, c } of conv) {
      if (rem <= 0) break;
      const t = Math.min(rem, c.amount);
      rem -= t;
      a.rothConversions = (a.rothConversions ?? []).map((x) => (x === c ? { ...x, amount: x.amount - t } : x)).filter((x) => x.amount > 0.005);
    }
  }
}
