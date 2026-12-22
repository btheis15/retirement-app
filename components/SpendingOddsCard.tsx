"use client";

import { useEffect, useState } from "react";
import { KeepBalanceBlock } from "@/components/KeepBalance";
import { Info, AdjustLink } from "@/components/ui";
import { M } from "@/components/MathPopup";
import { oddsBreakdown } from "@/lib/breakdown";
import { activeAssumptions } from "@/lib/planContext";
import { computeMonteCarlo } from "@/lib/mcClient";
import { returnModel } from "@/lib/returns";
import { money, moneyCompact, of100, oddsText } from "@/lib/format";
import type { Household } from "@/lib/accounts";
import type { PlannerSettings } from "@/lib/defaults";
import type { MonteCarloResult } from "@/lib/monteCarlo";
import {
  safeSpendFor,
  keepBalanceFor,
  recordLevels,
  ladderAmounts,
  LADDER_FACTORS,
  ON_TRACK,
  SafeSpendResult,
  KeepBalanceResult,
  LevelCache,
} from "@/components/spendingOdds";

/** 100-square icon array (10 × 10): filled = the money lasts, hollow = it runs short.
 *  Shape + fill, not color alone. */
function DotArray({ n }: { n: number }) {
  return (
    <span role="img" aria-label={`${n} of 100 squares filled (${n}%)`} className="inline-grid shrink-0 grid-cols-10 gap-[2px]">
      {Array.from({ length: 100 }, (_, i) => (
        <span
          key={i}
          aria-hidden
          className={`inline-block h-[5px] w-[5px] rounded-[1px] border border-primary ${i < n ? "bg-primary" : "bg-transparent"}`}
        />
      ))}
    </span>
  );
}

const tone = (pct: number) => (pct >= ON_TRACK ? "On track" : pct >= 0.7 ? "Worth watching" : "Needs a look");

/** "How much you can safely spend" — shown right under the plan summary, not collapsed.
 *  Safe = highest spending whose paired Monte-Carlo odds are at least 90% (SAFE_LINE; PlanHero's
 *  "On track" line). Read-only: spending is edited in the walkthrough, never here. */
export function SpendingOddsCard({
  household,
  settings,
  confidence,
}: {
  household: Household;
  settings: PlannerSettings;
  confidence: MonteCarloResult | null;
}) {
  const base = household.annualSpending;
  const couple = !!household.spouse && household.spouse.birthYear > 1900;
  const who = couple ? "both of you" : "you";
  const [res, setRes] = useState<SafeSpendResult | null>(null);
  const [atPlan, setAtPlan] = useState<MonteCarloResult | null>(null);
  const [failed, setFailed] = useState(false);
  // "Keep your balance" runs lazily AFTER the safe result (so the headline is never slowed) and reuses
  // every level the safe search already simulated. undefined = still working; null = could not run.
  const [keep, setKeep] = useState<KeepBalanceResult | null | undefined>(undefined);
  const ready = confidence != null;

  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    setRes(null);
    setKeep(undefined);
    setFailed(false);
    // Same function, inputs, run count and DEFAULT fixed seed as the Plan tab's confidence
    // number, so every level sees the same market paths. Only spending varies.
    (async () => {
      let current: MonteCarloResult | null = null;
      const levels: LevelCache = new Map();
      const out = await safeSpendFor(
        household,
        settings,
        recordLevels(levels, (yearly, r) => {
          if (yearly === base) current = r;
        }),
      );
      if (cancelled) return;
      setAtPlan(current);
      setRes(out);
      try {
        const k = await keepBalanceFor(household, settings, levels);
        if (!cancelled) setKeep(k);
      } catch {
        if (!cancelled) setKeep(null);
      }
    })().catch(() => {
      if (!cancelled) setFailed(true);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, household, settings, base]);

  if (failed) return null;
  if (!res) {
    return (
      <section className="mt-3 rounded-2xl border border-border bg-card px-4 py-3 text-[15px] text-foreground/75" aria-live="polite">
        Working out your safe spending…
      </section>
    );
  }

  const { safe, atLeast } = res;
  const pctAt = new Map(res.levels.map((l) => [l.yearly, l.pct]));
  const gap = safe != null ? safe - base : 0;
  const startTotal = household.accounts.reduce((s, a) => s + a.balance, 0);
  const endReal = atPlan?.endingWealthReal.p50;
  const oddsAt = (yearly: number) => () =>
    oddsBreakdown({ frac: pctAt.get(yearly) ?? 0, runs: 1000, endAge: settings.endAge, spending: yearly });
  const upTo = atLeast ? "at least" : "up to";

  return (
    <section className="mt-3 rounded-2xl border border-primary/30 bg-primary/[0.05] px-4 py-3.5 text-foreground/85">
      {safe != null ? (
        <>
          <h2 className="text-[19px] font-semibold leading-snug text-foreground">
            You can safely spend {upTo} <M b={oddsAt(safe)}>{money(safe)} a year</M> ({money(safe / 12)} a month), {who}
          </h2>
          <p className="mt-1 text-[15px] leading-snug">
            &ldquo;Safely&rdquo; means your money still lasts to age {settings.endAge}{" "}in at least 900 of 1,000 simulated markets (90%)
            &mdash; the same bar as the Forecast tab&apos;s safe-spending range.
          </p>
        </>
      ) : (
        <h2 className="text-[19px] font-semibold leading-snug text-foreground">
          Even the lower spending levels we tried are below our &ldquo;on track&rdquo; line
        </h2>
      )}

      {keep === undefined ? (
        <p className="mt-3 text-[15px] text-foreground/75" aria-live="polite">
          Working out what keeps your balance…
        </p>
      ) : (
        <KeepBalanceBlock safe={safe} safeAtLeast={atLeast} keep={keep} endAge={settings.endAge} who={who} />
      )}

      {safe != null && gap >= 3000 && (
        <p className="mt-2.5 text-[16px] leading-snug">
          <strong>You could give yourselves a raise of about {money(Math.round(gap / 12 / 10) * 10)} a month</strong> and
          still be safe.
          {endReal != null && endReal > 0 && (
            <>
              {" "}
              At today&apos;s spending, in a typical (middle) market your savings are projected to{" "}
              {endReal > startTotal ? "grow to" : "be about"} {moneyCompact(endReal)} by age {settings.endAge}{" "}
              (today&apos;s dollars)
              {endReal > startTotal ? `, more than the ${moneyCompact(startTotal)} you have now` : ""}. A weaker market
              would leave less; this is a projection, not a promise.
            </>
          )}
        </p>
      )}
      {safe != null && gap < 3000 && gap > -3000 && (
        <p className="mt-2.5 text-[15px] leading-snug">Your plan already spends close to the safe amount.</p>
      )}
      {safe != null && gap <= -3000 && (
        <p className="mt-2.5 text-[15px] leading-snug">
          Your plan spends more than this. That is not a failure, but expect to trim in bad market years.
        </p>
      )}

      <Info q="See the odds at other spending levels" className="mt-3">
        <div className="text-[15px] leading-snug text-foreground/85">
          <p>Spending for {who} each year, in today&apos;s dollars. Same markets for every row.</p>
          <ul className="mt-3 space-y-2.5">
            {ladderAmounts(base).map((yearly, i) => {
              const pct = pctAt.get(yearly) ?? 0;
              const n = of100(pct);
              const mine = LADDER_FACTORS[i] === 1;
              return (
                <li
                  key={yearly}
                  className={`rounded-xl border px-3 py-2.5 ${mine ? "border-primary/50 bg-primary/[0.06]" : "border-border bg-card"}`}
                >
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                    <span className="font-semibold">
                      {money(yearly / 12)}/month · {money(yearly)}/year{" "}
                      <span className="font-normal text-foreground/65">({who})</span>
                    </span>
                    {mine && <span className="text-[13px] font-semibold text-primary">Your plan</span>}
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
                    <DotArray n={n} />
                    <span>
                      Lasts to age {settings.endAge} in <strong><M b={oddsAt(yearly)}>{oddsText(pct)}</M></strong>
                      <span className="text-foreground/65"> — {tone(pct)}</span>
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
          <p className="mt-3 text-[13px] text-foreground/70">
            These odds assume you never change your spending. Real retirees trim spending in bad years, so a lower number
            means &ldquo;you&apos;d likely need to adjust,&rdquo; not &ldquo;you&apos;d go broke.&rdquo; Each square stands for 10 of the
            1,000 simulated markets; filled squares are where your money lasts; the odds are an estimate, not a promise.
          </p>
        </div>
      </Info>
      <div className="mt-2">
        <AdjustLink step="spend" label="Change your spending" className="min-h-[44px] text-[13px]" />
      </div>
    </section>
  );
}
