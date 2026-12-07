"use client";

/**
 * The ONE recommended plan, shared by every surface that shows or applies it (the
 * Start walkthrough, the Plan tab, the Compare tab). Before this existed each page
 * ran its own recommender with different inputs — a reference spending on one, the
 * actual spending on another, a Monte-Carlo pick on Start but not elsewhere — so
 * "Recommended" could point at a different plan on each page, and two pages could
 * keep overwriting each other's choice.
 *
 * How the recommendation is made (identically everywhere):
 *  1. Score every withdrawal order × bracket × conversion setting on one projection
 *     at the household's ACTUAL spending (lib/goals recommendPlan). The search
 *     starts from the default conversion window, so the answer never depends on
 *     whatever window a previous run happened to write back.
 *  2. For the "most money" goal, run the top distinct plans through the SAME
 *     simulated markets and pick by the user's chosen metric (win rate / median /
 *     mean). Until that finishes, `pending` is true and callers should not apply.
 *
 * `claimAdvice: false` skips the Social Security claim-age search (it only fills
 * rec.claimAdvice). `spend` lets the walkthrough hold the spending fixed while the user is dragging
 * the spending slider, so the plan doesn't re-optimize on every drag.
 */

import { useDeferredValue, useEffect, useMemo, useState } from "react";
import { Household } from "@/lib/accounts";
import { DEFAULT_SETTINGS, PlannerSettings, survivorFromSettings } from "@/lib/defaults";
import { Candidate, PlanInputs, recommendPlan, Recommendation } from "@/lib/goals";
import { computeMostMoney } from "@/lib/mcClient";
import { argmaxByMetric, MostMoneyStat } from "@/lib/recommendMonteCarlo";
import { returnModel } from "@/lib/returns";
import { WhyContext } from "@/lib/recommendationWhy";
import { LabAssumptions, planAssumptions, PlanConfig } from "@/lib/scenarioLab";

/** The recommender's inputs from settings — the same everywhere. */
export function recommendationInputs(s: PlannerSettings): PlanInputs {
  return {
    returnRate: s.returnRate,
    inflationRate: s.inflationRate,
    endAge: s.endAge,
    // A fixed starting window (the recommender then searches around it), so the
    // pick is a pure function of the household and assumptions.
    convertUntilAge: DEFAULT_SETTINGS.convertUntilAge,
    survivor: survivorFromSettings(s),
    heirTaxRate: s.heirTaxRate,
    dividendMode: s.dividendMode,
    conversionTaxSource: s.conversionTaxSource,
    conversionTaxAccounts: s.conversionTaxAccounts,
    conversionTaxByYear: s.conversionTaxPlans,
    spendingStrategy: s.spendingStrategy,
  };
}

/** Simulated markets the "most money" pick runs (fixed seed, so it's reproducible). */
export const MOST_MONEY_RUNS = 400;

export const configSig = (c: PlanConfig) => `${c.strategy}|${c.bracketTarget}|${c.useConversions ? c.convertMode : "none"}`;

export interface RecommendationState {
  inputs: PlanInputs;
  /** The household at the spending the recommendation was made for. */
  recHousehold: Household;
  rec: Recommendation;
  /** "Most money" finalists run through simulated markets (maxCapital only). */
  finalists: Candidate[];
  mostMoney: MostMoneyStat[] | null;
  mmFresh: boolean;
  /** The recommended plan. */
  target: Candidate;
  targetConfig: PlanConfig;
  /** Conversion window to use with the recommended plan. Every plan in rec.ranked
   *  (and so every finalist) was scored at this same window. */
  targetWindow: number;
  /** Base assumptions the finalists / scenarios are projected with. */
  labBase: LabAssumptions;
  /** True while the simulated-markets pick is still running (don't apply yet). */
  pending: boolean;
  /** Why the pick isn't simply the top plan on a single projection, if it isn't. */
  basis: "single" | "markets";
  /** The winning plan's share of simulated markets, when `basis` is "markets". */
  winShare: number | null;
  /** True when, for maxCapital, a near-tie was broken toward the plan that holds
   *  up better if heirs don't get the full step-up in basis. */
  stepUpTiebreak: boolean;
  /** Context for lib/recommendationWhy, to explain the pick next to other plans. */
  why: WhyContext;
}

export function useRecommendation(
  household: Household,
  settings: PlannerSettings,
  opts: { spend?: number; claimAdvice?: boolean } = {},
): RecommendationState {
  const spend = opts.spend ?? household.annualSpending;
  const recHousehold = useMemo(() => ({ ...household, annualSpending: spend }), [household, spend]);
  const inputs = useMemo(
    () => recommendationInputs(settings),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [settings.returnRate, settings.inflationRate, settings.endAge, settings.survivorModel, settings.firstDeathAge, settings.heirTaxRate, settings.dividendMode, settings.conversionTaxSource, settings.conversionTaxAccounts, settings.conversionTaxPlans, settings.spendingStrategy],
  );
  // The claim-age search only feeds rec.claimAdvice (never the plan pick), so pages
  // that don't show that advice can skip it.
  const claimAdvice = opts.claimAdvice ?? true;
  const rec = useMemo(
    () => recommendPlan(recHousehold, inputs, settings.goal, { optimizeClaimAge: claimAdvice }),
    [recHousehold, inputs, settings.goal, claimAdvice],
  );

  // Distinct finalists for the simulated-markets "most money" pick.
  const finalists = useMemo(() => {
    if (settings.goal !== "maxCapital") return [];
    const seen = new Set<string>();
    const out: Candidate[] = [];
    for (const c of rec.ranked) {
      if (c.metrics.depleted) continue;
      const sig = configSig(c.config);
      if (seen.has(sig)) continue;
      // Drop plans with effectively the SAME outcome as one already kept.
      if (out.some((k) => Math.abs(k.metrics.netWealth - c.metrics.netWealth) < 2000)) continue;
      seen.add(sig);
      out.push(c);
      if (out.length >= 4) break;
    }
    return out;
  }, [rec, settings.goal]);
  const finalistSig = finalists.map((f) => f.label).join("|");

  const labBase: LabAssumptions = useMemo(
    () => ({
      returnRate: inputs.returnRate,
      inflationRate: inputs.inflationRate,
      endAge: inputs.endAge,
      convertUntilAge: rec.chosenConvertUntilAge,
      survivor: inputs.survivor ?? null,
      heirTaxRate: inputs.heirTaxRate ?? DEFAULT_SETTINGS.heirTaxRate,
      spendingStrategy: inputs.spendingStrategy,
      dividendMode: inputs.dividendMode,
      conversionTaxSource: inputs.conversionTaxSource,
      conversionTaxAccounts: inputs.conversionTaxAccounts,
      conversionTaxByYear: inputs.conversionTaxByYear,
    }),
    [inputs, rec.chosenConvertUntilAge],
  );

  const dHousehold = useDeferredValue(recHousehold);
  const [mostMoney, setMostMoney] = useState<MostMoneyStat[] | null>(null);
  const [mostMoneyFor, setMostMoneyFor] = useState<string | null>(null);
  useEffect(() => {
    if (settings.goal !== "maxCapital" || finalists.length < 2) {
      setMostMoney(null);
      setMostMoneyFor(null);
      return;
    }
    let cancelled = false;
    const candidates = finalists.map((f) => planAssumptions(labBase, f.config));
    const forSig = finalistSig;
    computeMostMoney({
      kind: "mostMoney",
      household: dHousehold,
      candidates,
      model: returnModel(dHousehold.accounts),
      runs: MOST_MONEY_RUNS,
      seed: 424242,
    })
      .then((stats) => {
        if (!cancelled) {
          setMostMoney(stats);
          setMostMoneyFor(forSig);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setMostMoney(null);
          setMostMoneyFor(forSig); // failed: fall back to the single-projection pick
        }
      });
    return () => {
      cancelled = true;
    };
  }, [finalistSig, dHousehold, labBase, settings.goal]); // eslint-disable-line react-hooks/exhaustive-deps

  const needsMarkets = settings.goal === "maxCapital" && finalists.length >= 2;
  const mmFresh = !!mostMoney && mostMoneyFor === finalistSig && mostMoney.length === finalists.length;
  const winnerIdx = mmFresh ? argmaxByMetric(mostMoney!, settings.mostMoneyMetric) : -1;
  const probWinner = winnerIdx >= 0 ? finalists[winnerIdx] : null;
  const pending = needsMarkets && mostMoneyFor !== finalistSig;

  const target = probWinner ?? rec.best;
  const basis: "single" | "markets" = probWinner && configSig(probWinner.config) !== configSig(rec.best.config) ? "markets" : "single";
  const winShare = probWinner && mmFresh ? mostMoney![winnerIdx].winRate : null;
  const stepUpTiebreak =
    settings.goal === "maxCapital" &&
    basis === "single" &&
    rec.ranked.some((c) => !c.metrics.depleted && c.metrics.netWealth > rec.best.metrics.netWealth + 1);

  return {
    inputs,
    recHousehold,
    rec,
    finalists,
    mostMoney: mmFresh ? mostMoney : null,
    mmFresh,
    target,
    targetConfig: target.config,
    targetWindow: rec.chosenConvertUntilAge,
    labBase,
    pending,
    basis,
    winShare,
    stepUpTiebreak,
    why: { goal: settings.goal, basis, winShare, metric: settings.mostMoneyMetric, runs: MOST_MONEY_RUNS },
  };
}

/**
 * Keep the active plan on the recommendation while the user hasn't customized it.
 * Every page that shows "Recommended" mounts this, so a user who lands on any of
 * them sees the recommendation actually active. It waits for the simulated-markets
 * pick, so the plan is written once, not first one pick and then another.
 */
export function useApplyRecommendation(
  state: RecommendationState,
  settings: PlannerSettings,
  updateSettings: (patch: Partial<PlannerSettings>) => void,
  enabled = true,
): void {
  const rc = state.targetConfig;
  const win = state.targetWindow;
  const differs =
    settings.strategy !== rc.strategy ||
    settings.bracketTarget !== rc.bracketTarget ||
    settings.useConversions !== rc.useConversions ||
    settings.convertMode !== rc.convertMode ||
    (rc.useConversions && settings.convertUntilAge !== win);
  const apply = enabled && !settings.planCustomized && !state.pending && differs;
  useEffect(() => {
    if (!apply) return;
    updateSettings({
      strategy: rc.strategy,
      bracketTarget: rc.bracketTarget,
      useConversions: rc.useConversions,
      convertMode: rc.convertMode,
      ...(rc.useConversions ? { convertUntilAge: win } : {}),
    });
  }, [apply, rc.strategy, rc.bracketTarget, rc.useConversions, rc.convertMode, win, updateSettings]);
}
