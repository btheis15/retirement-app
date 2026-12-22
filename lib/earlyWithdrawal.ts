/**
 * Money taken from retirement accounts before 59½.
 *
 *  - Pre-tax accounts: the IRS adds 10% on top of the income tax. It doesn't
 *    apply to a government 457(b), or to an account the user marked as exempt
 *    (left that job in or after the year they turned 55, disability, a set
 *    72(t) payment schedule).
 *  - Roth: what you put in comes out first, free. Next come converted amounts,
 *    oldest first: no tax, but 10% if the conversion is under five years old.
 *    Growth comes last, and is taxed as income plus 10%.
 *
 * The birthday decides: 59½ falls six months after the birth month (June is
 * assumed until it's entered). In the year it's reached, withdrawals are taken
 * as spread evenly, so only the months before it count.
 */
import { Account, bucketOf, Household, Person, pretaxOrderFor, spouseIsReal } from "./accounts";

export const EARLY_PENALTY_RATE = 0.1;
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
  /** Roth dollars the 10% applies to, by person (growth, and conversions under five years old). */
  rothBy: Record<Who, number>;
  /** Roth growth that's also taxed as income, in total and by person. */
  rothTaxable: number;
  rothGrowthBy: Record<Who, number>;
  penalty: number;
}

/**
 * What a year's withdrawals would cost for being early, as a function of the
 * amounts drawn. Null when nobody is under 59½ with a retirement account, which
 * keeps the ordinary case free. `rmd` is each person's own RMD (taken first).
 */
export function earlyCostOf(
  h: Household,
  year: number,
  rmd: { owner: Who; amount: number }[],
): ((pretaxDraw: number, rothDraw: number) => EarlyCost) | null {
  const real = spouseIsReal(h);
  const share = { self: earlyShare(h.self, year), spouse: real ? earlyShare(h.spouse, year) : 0 };
  if (share.self <= 0 && share.spouse <= 0) return null;
  const ownerOf = ownerIn(h);
  const bal = { self: 0, spouse: 0 };
  const free = { self: 0, spouse: 0 };
  const roth = { self: 0, spouse: 0 };
  for (const a of h.accounts) {
    if (a.balance <= 0) continue;
    const w = ownerOf(a);
    const b = bucketOf(a.kind);
    if (b === "pretax") {
      bal[w] += a.balance;
      if (penaltyFree(a)) free[w] += a.balance;
    } else if (b === "roth") roth[w] += a.balance;
  }
  if (!WHO.some((w) => share[w] > 0 && (bal[w] > 0 || roth[w] > 0))) return null;
  const layers = { self: rothLayers(h, "self", year), spouse: rothLayers(h, "spouse", year) };
  const order = real ? pretaxOrderFor(h, year) : "split";
  return (pretaxDraw, rothDraw) => {
    // Whose pre-tax money goes out: the same order pretaxTakes uses.
    const take = { self: 0, spouse: 0 };
    let rem = Math.max(0, pretaxDraw);
    const pull = (w: Who, want: number) => {
      const t = Math.min(bal[w] - take[w], want, rem);
      if (t > 0) {
        take[w] += t;
        rem -= t;
      }
    };
    for (const r of rmd) pull(r.owner, r.amount);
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
    const out: EarlyCost = { pretaxBy: { self: 0, spouse: 0 }, rothBy: { self: 0, spouse: 0 }, rothTaxable: 0, rothGrowthBy: { self: 0, spouse: 0 }, penalty: 0 };
    const rothTotal = roth.self + roth.spouse;
    for (const w of WHO) {
      if (share[w] <= 0) continue;
      out.pretaxBy[w] = Math.max(0, take[w] - free[w]) * share[w];
      if (rothDraw > 0 && roth[w] > 0) {
        const r = splitRothTake(layers[w], Math.min(roth[w], (rothDraw * roth[w]) / rothTotal));
        out.rothBy[w] = (r.newConversions + r.growth) * share[w];
        out.rothGrowthBy[w] = r.growth * share[w];
        out.rothTaxable += out.rothGrowthBy[w];
      }
      out.penalty += EARLY_PENALTY_RATE * (out.pretaxBy[w] + out.rothBy[w]);
    }
    return out;
  };
}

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
