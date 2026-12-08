/**
 * "Why is this recommended when that one shows more?" — one plain-English note for
 * every plan shown NEXT TO the recommended one that beats it on a number shown
 * there (after-tax money left, lifetime tax). The recommendation is never allowed
 * to sit beside better-looking numbers without saying why.
 *
 * The reasons are the real ones the recommender used, and each is checked against
 * the numbers before it's claimed:
 *  - the goal: a lower-tax plan that leaves less money (most-money goal), a
 *    richer plan that pays more tax (smallest-tax goal), a plan with a higher
 *    lifetime tax RATE (low-rate goal);
 *  - simulated markets: for "most money", the pick is the plan that does best
 *    across the same simulated markets, not on the one steady-return projection;
 *  - the step-up tie-break: within ~2%, we prefer the plan that keeps more if the
 *    heirs' step-up in basis on brokerage gains doesn't fully apply.
 * If none of those holds, the note says plainly that the other plan shows more.
 */

import { GoalId } from "./defaults";
import { PlanMetrics } from "./goals";
import { MostMoneyMetric } from "./recommendMonteCarlo";
import { money, percent } from "./format";

export interface PlanFigures {
  label: string;
  m: PlanMetrics;
}

export interface WhyContext {
  goal: GoalId;
  /** "markets" when the simulated-markets run chose the plan (most-money goal). */
  basis: "single" | "markets";
  /** The recommended plan's share of simulated markets it came out ahead in. */
  winShare: number | null;
  metric: MostMoneyMetric;
  /** How many simulated markets the most-money pick ran. */
  runs: number;
}

export interface WhyNote {
  /** The other plan this note is about. */
  label: string;
  /** True when one of the known reasons explains it. */
  explained: boolean;
  kind: "goal" | "markets" | "stepUp" | "rate" | "irmaa" | "runsShort" | "unexplained";
  text: string;
}

const NEAR_TIE = 0.025; // the recommender's band is 2% of the top plan; allow rounding

function marketsReason(ctx: WhyContext): string {
  const top = `the other top plans we ran through the same ${ctx.runs} simulated markets`;
  switch (ctx.metric) {
    case "winRate":
      return ctx.winShare != null
        ? `it ended with the most money in ${percent(ctx.winShare, 0)} of them, more often than ${top}`
        : `it ended with the most money more often than ${top}`;
    case "median":
      return `its typical (middle) result was higher than ${top}`;
    case "mean":
      return `its average result was higher than ${top}`;
  }
}

/** Notes for every plan in `others` that beats `rec` on money left or lifetime tax. */
export function whyRecommended(rec: PlanFigures, others: PlanFigures[], ctx: WhyContext): WhyNote[] {
  const out: WhyNote[] = [];
  const r = rec.m;
  for (const p of others) {
    const o = p.m;
    if (o.depleted) continue; // it doesn't fund the spending ("Runs short" says so)
    const moreMoney = o.netWealth - r.netWealth;
    const lessTax = r.lifetimeTax - o.lifetimeTax;
    const winsMoney = moreMoney >= 1;
    const winsTax = lessTax >= 1;
    if (!winsMoney && !winsTax) continue;
    if (r.depleted) {
      out.push({
        label: p.label,
        explained: false,
        kind: "runsShort",
        text: `${p.label} shows ${winsMoney ? `${money(moreMoney)} more money` : `${money(lessTax)} less tax`} and lasts the whole plan, which the recommended plan doesn't.`,
      });
      continue;
    }
    const shows = [
      winsMoney ? `${money(moreMoney)} more money left` : null,
      winsTax ? `${money(lessTax)} less lifetime tax` : null,
    ]
      .filter(Boolean)
      .join(" and ");

    switch (ctx.goal) {
      case "maxCapital": {
        if (!winsMoney) {
          out.push({
            label: p.label,
            explained: true,
            kind: "goal",
            text: `${p.label} pays ${money(lessTax)} less lifetime tax but leaves ${money(-moreMoney)} less money. Your goal is the most money kept, and the recommended plan's extra tax buys more than it costs.`,
          });
          break;
        }
        if (ctx.basis === "markets") {
          out.push({
            label: p.label,
            explained: true,
            kind: "markets",
            text: `${p.label} shows ${shows} on this one projection, which assumes the same steady return every year. Real markets swing, so for "most money" we ran the top plans through ${ctx.runs} simulated markets, and the recommended plan came out best: ${marketsReason(ctx)}.`,
          });
          break;
        }
        const gap = moreMoney / Math.max(1, o.netWealth);
        const robustEdge = r.netWealthRobust - o.netWealthRobust;
        if (gap <= NEAR_TIE && robustEdge >= 1) {
          out.push({
            label: p.label,
            explained: true,
            kind: "stepUp",
            text: `${p.label} shows ${shows}, a near-tie (${percent(gap, 1)} more money). Part of its lead depends on your heirs getting a full step-up in basis on brokerage gains. If that tax break doesn't fully apply, the recommended plan keeps ${money(robustEdge)} more, so on a near-tie we pick the plan that holds up either way.`,
          });
          break;
        }
        out.push({ label: p.label, explained: false, kind: "unexplained", text: `${p.label} shows ${shows} on this projection than the recommended plan.` });
        break;
      }
      case "lowestTax": {
        if (!winsTax) {
          out.push({
            label: p.label,
            explained: true,
            kind: "goal",
            text: `${p.label} leaves ${money(moreMoney)} more money but pays ${money(-lessTax)} more lifetime tax. Your goal is the smallest tax bill. If keeping the most money matters more to you, change your goal to "Most money left".`,
          });
          break;
        }
        out.push({ label: p.label, explained: false, kind: "unexplained", text: `${p.label} shows ${shows} on this projection than the recommended plan.` });
        break;
      }
      case "lowestRate": {
        const rateGap = o.taxPct - r.taxPct;
        const sameRate = Math.abs(rateGap) < 0.0005;
        if (rateGap > 0 && !sameRate) {
          out.push({
            label: p.label,
            explained: true,
            kind: "rate",
            text: `${p.label} shows ${shows}, but its lifetime tax rate is ${percent(o.taxPct, 1)} vs ${percent(r.taxPct, 1)} for the recommended plan. Your goal is a low, steady tax rate, not the most money or the smallest total bill.`,
          });
          break;
        }
        if (sameRate && o.lifetimeIrmaa > r.lifetimeIrmaa + 1) {
          out.push({
            label: p.label,
            explained: true,
            kind: "irmaa",
            text: `${p.label} shows ${shows} at about the same tax rate, but it pays ${money(o.lifetimeIrmaa - r.lifetimeIrmaa)} more in Medicare surcharges (IRMAA). Your goal is a low, steady rate with no surcharge spikes.`,
          });
          break;
        }
        out.push({ label: p.label, explained: false, kind: "unexplained", text: `${p.label} shows ${shows} on this projection than the recommended plan.` });
        break;
      }
    }
  }
  return out;
}

/** One short line for the recommended plan itself, summing up the notes. */
export function whySummary(notes: WhyNote[], goal: GoalId): string {
  const kinds = new Set(notes.map((n) => n.kind));
  const parts: string[] = [];
  if (kinds.has("goal"))
    parts.push(
      goal === "lowestTax"
        ? "Options that leave more money pay more tax, and your goal is the smallest tax bill."
        : "Options that pay less tax leave you less money, and your goal is the most money kept.",
    );
  if (kinds.has("markets")) parts.push("It did best across simulated markets, not just on one steady-return projection.");
  if (kinds.has("stepUp")) parts.push("On a near-tie, it keeps more if heirs don't get the full step-up in basis.");
  if (kinds.has("rate") || kinds.has("irmaa"))
    parts.push("It keeps your lifetime tax rate lowest, which is the goal you picked.");
  return parts.join(" ");
}

/**
 * The with/without-conversions trade-off in words, checked against the numbers,
 * plus WHY the active plan does what it does when that costs money on the
 * one-projection view. `active` is the user's plan; `flipped` is the same plan with
 * conversions toggled the other way.
 */
export function conversionTradeoff(
  active: PlanMetrics,
  flipped: PlanMetrics,
  ctx: { useConversions: boolean; planCustomized: boolean; goal: GoalId },
): { verdict: "more" | "same" | "less"; text: string; why: string | null } {
  const withM = ctx.useConversions ? active : flipped;
  const noM = ctx.useConversions ? flipped : active;
  const gain = withM.netWealth - noM.netWealth;
  const taxDelta = withM.lifetimeTax - noM.lifetimeTax;
  const rmdCut = noM.peakRmd - withM.peakRmd;
  const verdict: "more" | "same" | "less" = gain > 1000 ? "more" : gain < -1000 ? "less" : "same";
  const money1 =
    verdict === "more"
      ? `Converting leaves about ${money(gain)} more after tax`
      : verdict === "less"
        ? `Converting leaves about ${money(-gain)} less after tax on this projection`
        : "Converting leaves about the same after-tax money";
  const tax1 =
    taxDelta > 1000
      ? `pays ${money(taxDelta)} more lifetime tax`
      : taxDelta < -1000
        ? `pays ${money(-taxDelta)} less lifetime tax`
        : "pays about the same lifetime tax";
  const rmd1 = rmdCut > 1000 ? `, and cuts the worst-year required withdrawal by ${money(rmdCut)}` : "";
  const text = `${money1}, ${tax1}${rmd1}.`;

  // Does the active plan give up money vs the flipped one? Then say why.
  const activeGivesUp = active.netWealth < flipped.netWealth - 1000 && !active.depleted;
  if (flipped.depleted && !active.depleted) {
    return { verdict, text, why: `${ctx.useConversions ? "Without" : "With"} conversions the plan would run short, so your plan ${ctx.useConversions ? "converts" : "doesn't convert"}.` };
  }
  if (!activeGivesUp) return { verdict, text, why: null };
  const doing = ctx.useConversions ? "converts" : "skips conversions";
  if (ctx.planCustomized)
    return { verdict, text, why: `Your plan isn't the one recommended for your goal (you chose another, or haven't chosen yet). Compare shows the options side by side.` };
  switch (ctx.goal) {
    case "lowestTax":
      if (active.lifetimeTax < flipped.lifetimeTax - 1)
        return { verdict, text, why: `Your plan ${doing} because your goal is the smallest lifetime tax bill, and that's the lower-tax choice.` };
      break;
    case "lowestRate":
      if (active.taxPct < flipped.taxPct - 0.0005)
        return {
          verdict,
          text,
          why: `Your plan ${doing} because your goal is a low, steady tax rate: your lifetime tax rate is ${percent(active.taxPct, 1)} this way vs ${percent(flipped.taxPct, 1)} the other way.`,
        };
      if (Math.abs(active.taxPct - flipped.taxPct) < 0.0005 && active.lifetimeIrmaa < flipped.lifetimeIrmaa - 1)
        return { verdict, text, why: `Your plan ${doing} because your goal is a low, steady rate, and this way pays ${money(flipped.lifetimeIrmaa - active.lifetimeIrmaa)} less in Medicare surcharges (IRMAA).` };
      break;
    case "maxCapital": {
      const gap = (flipped.netWealth - active.netWealth) / Math.max(1, flipped.netWealth);
      if (gap <= NEAR_TIE && active.netWealthRobust > flipped.netWealthRobust + 1)
        return {
          verdict,
          text,
          why: `Your plan ${doing} anyway: the gap is a near-tie (${percent(gap, 1)}), and this way keeps ${money(active.netWealthRobust - flipped.netWealthRobust)} more if your heirs don't get the full step-up in basis on brokerage gains.`,
        };
      return {
        verdict,
        text,
        why: `Your plan ${doing} anyway because it did better across simulated markets than on this one steady-return projection. Compare shows the details.`,
      };
    }
  }
  return { verdict, text, why: null };
}
