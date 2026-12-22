"use client";

import { useMemo, useState, useEffect, ReactNode } from "react";
import Link from "next/link";
import { useStore } from "@/components/HouseholdProvider";
import { YearTable } from "@/components/YearTable";
import { AccountAmounts, M, MathBar, MathScope } from "@/components/MathPopup";
import { compareBreakdown, oddsBreakdown } from "@/lib/breakdown";
import { Card, PageTitle, SectionTitle, Pill, Stat, Disclaimer, Callout, Explainer, Info, StackedBar, PageSkeleton, Collapsible, AdjustLink } from "@/components/ui";
import { Donut, Legend, AnimatedNumber } from "@/components/charts";
import { STRATEGY_META, StrategyId, BracketTarget } from "@/lib/optimizer";
import { buildYearPace } from "@/lib/pace";
import { DecisionsCard } from "@/components/DecisionsCard";
import { PaceCard } from "@/components/PaceCard";
import { SpendingOddsCard } from "@/components/SpendingOddsCard";
import { MarketCheck } from "@/components/MarketCheck";
import { SinceLastVisit } from "@/components/SinceLastVisit";
import { ordinaryBracketCeiling } from "@/lib/tax/engine";
import { detectOpportunities } from "@/lib/opportunities";
import { projectLifetime } from "@/lib/projection";
import { recommendPlan, describePlan, planGist, configMatches, GOAL_META } from "@/lib/goals";
import { MOST_MONEY_RUNS, recommendedPlanPatch, useRecommendation } from "@/components/useRecommendation";
import { planChosen } from "@/lib/decisions";
import { buildActionPlan, PlanAction } from "@/lib/actionPlan";
import { buildChecklist } from "@/lib/checklist";
import { activeAssumptions, yearPlanFor, yearTaxAllIn, conversionImpact, filingStatusOf, ConversionImpact } from "@/lib/planContext";
import { PlanHero, TodoList, ComingUp, WhyCard, YourAnswers, QuarterlyReviewCard, buildTimeline, buildAnswers, doneStepOf, DoneStep } from "@/components/PlanHome";
import { buildIrmaaStatus, irmaaRoomPhrase } from "@/lib/irmaaStatus";
import { quarterOf, nextQuarter, ReviewSnapshot } from "@/lib/quarterly";
import { loadReviews } from "@/components/reviewHistory";
import {
  adjustedAnnualBenefit,
  ssBenefitFactor,
  fullRetirementAge,
  breakevenAge,
  earningsTestWithholding,
  CLAIM_MIN,
  CLAIM_MAX,
  ssChecksInYear,
  ssFirstCheckMonth, fullBenefit, ssPlanFor } from "@/lib/socialSecurity";
import { ageInYear, bucketOf, Household, spouseIsReal, wageForYear, monthsWorkedInYear, taxableOrderFor } from "@/lib/accounts";
import { conversionPickFor, convertFromSettings, GoalId, PlannerSettings, progressFor, survivorFromSettings, taxFutureSame, taxPlanFor, taxSourceChosenFor, taxPaymentFor, YearDecision } from "@/lib/defaults";
import { NO_CONVERSION_EDITS } from "@/lib/yearEdits";
import { MonteCarloResult } from "@/lib/monteCarlo";
import { computeMonteCarlo } from "@/lib/mcClient";
import { returnModel } from "@/lib/returns";
import { money, moneyCompact, percent, oddsText } from "@/lib/format";
import { TAX_SOURCE_META, fundingSummary, accountList, describePicks } from "@/lib/conversionTaxText";
import { normalizeTaxPicks } from "@/lib/optimizer";
import { HEX } from "@/lib/palette";
import { SOURCES } from "@/lib/sources";
import { AdjustSheet } from "@/components/AdjustSheet";
import { YearCheckIn, lastCheckInYear } from "@/components/YearCheckIn";

const STRATEGIES: StrategyId[] = ["smart", "conventional", "proportional"];
const BRACKETS: BracketTarget[] = [0.12, 0.22, 0.24, 0.32];

const STRATEGY_SHORT: Record<StrategyId, string> = {
  smart: "Fills low brackets early to cut lifetime tax. Often best — compare on the Compare tab to be sure.",
  conventional: "The common rule of thumb. Simple, and sometimes hard to beat.",
  proportional: "A little from everything. Simplest, rarely tax-optimal.",
};

export default function PlanPage() {
  const { ready, mode, planKey, household, settings, updateSettings, meta, markReviewed, markBalancesCurrent } = useStore();
  const [showAdvanced, setShowAdvanced] = useState(false);
  // "Mark done" → prefilled AdjustSheet (the keep-in-sync loop): applying the
  // real-life transaction is what marks the step done.
  const [markingDone, setMarkingDone] = useState<{ step: DoneStep; doneKey: string; label: string; amount: number } | null>(null);
  const year = useMemo(() => new Date().getFullYear(), []);
  const taxScopeLabel = (household.state ?? "IL") === "IL" ? "federal + Illinois" : "federal";
  // "The plan ages": the calendar rolled past the last confirmation, or manually
  // entered balances (accounts without ticker holdings) haven't been touched in
  // 6+ months. Ticker holdings reprice automatically and don't go stale.
  const planIsFromLastYear = meta.touchedAt != null && new Date(meta.touchedAt).getFullYear() < year;
  // The yearly check-in: once the calendar passes the last year the user
  // confirmed (or set up) the plan, the Plan tab opens with a new-year event to
  // keep the plan or customize it.
  const checkedInYear = lastCheckInYear(settings.checkInYear, settings.walkthroughDone?.own);
  const checkInDue = mode === "own" && checkedInYear != null && checkedInYear < year;
  // What the plan decided last time (normally last year), for reference in the check-in.
  const prevDecisionYear = useMemo(() => {
    const ys = Object.keys(settings.yearDecisions ?? {}).map(Number).filter((y) => y < year);
    return ys.length ? Math.max(...ys) : null;
  }, [settings.yearDecisions, year]);
  const prevDecision = prevDecisionYear != null ? settings.yearDecisions![String(prevDecisionYear)] : null;
  const hasManualBalances = household.accounts.some((a) => !a.holdings || a.holdings.length === 0);
  const balancesAreStale =
    hasManualBalances && meta.balancesAt != null && Date.now() - meta.balancesAt > 183 * 24 * 3600 * 1000;

  // A genuinely single household (sentinel spouse, birthYear ≤ 1900) must be taxed
  // on the SINGLE curve — defaulting to mfj would count the sentinel as a 65+
  // spouse and grant double deductions/brackets and 2 IRMAA enrollees.
  const filingStatus = filingStatusOf(household);
  const plan = useMemo(() => yearPlanFor(household, settings, year, null), [household, settings, year]);
  // Active lifetime plan (respects the conversion mode) — its first row is this year.
  const activeProj = useMemo(() => projectLifetime(household, activeAssumptions(settings)), [household, settings]);
  const thisYearConversion = activeProj.rows[0]?.conversion ?? 0;
  const thisYearFunding = activeProj.rows[0]?.conversionFunding ?? null;
  // This year's recommended conversion — only differs from thisYearConversion
  // when the user picked their own amount (or skipped) for this year.
  const thisYearPick = conversionPickFor(settings, year);
  const recommendedConversion = useMemo(() => {
    if (!settings.useConversions) return 0;
    if (!thisYearPick) return thisYearConversion;
    return yearPlanFor(household, { ...settings, ...NO_CONVERSION_EDITS }, year, { futureRate: activeProj.futureRate }).conversion;
  }, [household, settings, thisYearPick, thisYearConversion, year, activeProj.futureRate]);
  const pretaxShareForCheckIn = useMemo(() => {
    const total = household.accounts.reduce((t, a) => t + a.balance, 0);
    const pre = household.accounts.filter((a) => bucketOf(a.kind) === "pretax").reduce((t, a) => t + a.balance, 0);
    return total > 0 ? pre / total : 0;
  }, [household]);
  // Keep a record of what the plan decided THIS year (latest state wins), so next
  // year's check-in can show it for reference. Saved quietly: bookkeeping, not an edit.
  useEffect(() => {
    if (!ready || mode !== "own" || !settings.walkthroughDone?.own) return;
    const key = String(year);
    const prev = settings.yearDecisions?.[key];
    const conversionChoice: YearDecision["conversionChoice"] = !settings.useConversions
      ? "off"
      : thisYearPick?.skipped
        ? "skipped"
        : thisYearPick
          ? "custom"
          : "recommended";
    const next: YearDecision = {
      spending: Math.round(plan.spendingTarget),
      conversion: Math.round(thisYearConversion),
      recommendedConversion: Math.round(recommendedConversion),
      conversionChoice,
      rmd: Math.round(plan.rmd),
      startBalance: prev?.startBalance ?? Math.round(household.accounts.reduce((t, a) => t + a.balance, 0)),
      // How this year's conversion tax gets paid — shown next year for reference.
      ...(thisYearFunding && thisYearConversion > 0.5
        ? {
            taxSource: thisYearFunding.source,
            taxSourceChosen: taxSourceChosenFor(settings, year),
            taxWithheld: Math.round(thisYearFunding.withheld),
            taxFromCash: Math.round(thisYearFunding.fromCash),
            taxBrokerageSale: Math.round(thisYearFunding.brokerageSale),
            toRoth: Math.round(thisYearFunding.toRoth),
            taxPaidFrom: accountList(thisYearFunding) || undefined,
          }
        : {}),
    };
    if (
      prev &&
      (Object.keys(next) as (keyof YearDecision)[]).every((k) => prev[k] === next[k]) &&
      (Object.keys(prev) as (keyof YearDecision)[]).every((k) => prev[k] === next[k])
    )
      return;
    const kept = Object.fromEntries(
      Object.entries({ ...settings.yearDecisions, [key]: next }).filter(([y]) => Number(y) >= year - 5),
    );
    updateSettings({ yearDecisions: kept }, { quiet: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, mode, year, plan.spendingTarget, plan.rmd, thisYearConversion, recommendedConversion, settings.useConversions, thisYearPick, settings.walkthroughDone?.own, thisYearFunding, settings.conversionTaxPlans]);

  // The year's FULL tax bill includes the Roth conversion's tax — quoting only
  // the spending tax next to a step list that orders a six-figure conversion
  // understated the set-aside by ~an order of magnitude.
  const yearTaxTotal = yearTaxAllIn(plan, activeProj);
  const thisYearConversionTax = yearTaxTotal - plan.tax.totalTax;
  // Medicare meter runs on the WITH-conversion MAGI (the projection row) — the
  // conversion is precisely the income most likely to cross an IRMAA line.
  const irmaaStatus = buildIrmaaStatus(
    household,
    activeProj.rows[0]?.magi ?? plan.tax.magi,
    filingStatus,
    year,
  );

  // Today's pace: the year plan spread across the calendar + upcoming real dates.
  const pace = useMemo(() => {
    const spouseReal = household.spouse && household.spouse.birthYear > 1900;
    const medicareEligible = plan.selfAge >= 65 || (spouseReal && plan.spouseAge >= 65);
    // Tax withheld from the conversion is paid by the custodian, not set aside.
    const withheld = activeProj.rows[0]?.conversionFunding?.withheld ?? 0;
    const prog = progressFor(settings, year);
    return buildYearPace(plan, household, {
      now: new Date(),
      asOfMonth: prog.asOfMonth,
      taxPaid: prog.taxPaid,
      withdrawn: prog.withdrawn,
      medicareEligible,
      extraTax: Math.max(0, thisYearConversionTax - withheld),
      conversion: activeProj.rows[0]?.conversion ?? plan.conversion,
    });
  }, [plan, household, settings, year, thisYearConversionTax, activeProj]);

  // This year WITH the active conversion — the same YearPlan the walkthrough's
  // finale previews, so the to-do list (named accounts, conversion, tax) matches
  // it line for line. `plan` above stays spending-only for the funding table.
  const planConv = useMemo(
    () => yearPlanFor(household, settings, year, { futureRate: activeProj.futureRate }),
    [household, settings, activeProj.futureRate, year],
  );
  const convImpact = useMemo(() => conversionImpact(household, settings, activeProj), [household, settings, activeProj]);
  // "More ways to save" reads this year's income WITH the planned conversion, so it
  // never suggests converting room the plan (or the user's own amount) already uses.
  const opportunities = useMemo(
    () => detectOpportunities(household, planConv, settings.bracketTarget),
    [household, planConv, settings.bracketTarget],
  );

  // How well the ACTIVE plan holds up (1,000 runs, fixed seed — the same read as
  // the Forecast tab). Off the main thread; keyed only on inputs that move it.
  // Quarterly review history (on-device) — drives the review card and the
  // new-quarter nudge.
  const quarter = useMemo(() => quarterOf(new Date()), []);
  const [lastReview, setLastReview] = useState<ReviewSnapshot | null>(null);
  useEffect(() => {
    if (!ready) return;
    const list = loadReviews(planKey);
    setLastReview(list.length ? list[list.length - 1] : null);
  }, [ready, planKey]);

  const [confidence, setConfidence] = useState<MonteCarloResult | null>(null);
  // Keyed on every assumption (not a hand-kept list), so any choice re-runs it.
  const confKey = JSON.stringify(activeAssumptions(settings));
  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    setConfidence(null);
    computeMonteCarlo({
      kind: "mc",
      household,
      assumptions: activeAssumptions(settings),
      model: returnModel(household.accounts),
      runs: 1000,
    }).then((res) => {
      if (!cancelled) setConfidence(res);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, household, confKey]);

  if (!ready) return <PageSkeleton />;

  const w = plan.withdrawals;
  const totalDraw = w.pretax + w.taxable + w.roth;
  // Cash/savings on hand, and the leftover when a required withdrawal (RMD) or a
  // minimum draw forces out MORE than you spend. Surfacing the leftover is what
  // makes the funding math tie out to the penny — otherwise "= yours to spend"
  // silently drops the difference between after-tax cash and the spending target.
  const cashBalance = household.accounts.filter((a) => a.kind === "cash").reduce((s2, a) => s2 + a.balance, 0);
  const afterTaxCash = plan.netCash;
  const leftover = Math.max(0, afterTaxCash - plan.spendingTarget);

  // What funds this year's spending (Social Security shown explicitly). In the
  // default "reinvest" mode, dividends & interest are NOT taken as cash — they
  // compound in the account and don't cover spending (the engine withdraws a little
  // more to cover their yearly tax), so they aren't a funding source here. They only
  // count as income to spend when the user has opted into that.
  const ssNow = plan.fixed.socialSecurity;
  const spendInvestmentIncome = settings.dividendMode === "spend";
  const interestIncome = spendInvestmentIncome ? plan.fixed.taxableInterest + plan.fixed.taxExemptInterest : 0;
  const allDividends = spendInvestmentIncome ? plan.fixed.dividends + plan.fixed.ordinaryDividends : 0;
  // Work income arrives NET of payroll tax (FICA/SE) — that's the cash that
  // actually lands and can fund spending.
  const workNet = Math.max(0, plan.fixed.wages - plan.ficaTax);
  const otherStreams = plan.fixed.otherIncome;
  const guaranteed = ssNow + plan.fixed.pension + workNet + otherStreams + allDividends + interestIncome;
  const fundingSegs = [
    { value: workNet, className: "bg-gain", label: "Work income" },
    { value: ssNow, className: "bg-ss", label: "Social Security" },
    { value: plan.fixed.pension, className: "bg-primary", label: "Pension" },
    { value: otherStreams, className: "bg-primary", label: "Other income" },
    { value: allDividends, className: "bg-gain", label: "Dividends" },
    { value: interestIncome, className: "bg-roth", label: "Interest" },
    { value: totalDraw, className: "bg-taxable", label: "Withdrawals" },
  ].filter((s) => s.value > 0.5);
  const ssPending = (["self", "spouse"] as const)
    .map((who) => {
      const p = household[who];
      if (who === "spouse" && !spouseIsReal(household)) return null;
      const ss = ssPlanFor(household, who);
      if (ss.any && ss.startYear > year) return `${p.label}'s Social Security (${money(ss.total)}/yr) starts at age ${ss.startAge}`;
      if (ss.spousalLater && ss.spousalLater > year) return `${p.label}'s spousal benefit (${money(ss.spousal)}/yr more) starts in ${ss.spousalLater}`;
      return null;
    })
    .filter(Boolean) as string[];
  // Someone whose checks start partway through THIS year: only those months count.
  const ssStarting = (["self", "spouse"] as const)
    .map((who) => {
      const p = household[who];
      if (p.socialSecurityAnnual <= 0 || p.birthYear + p.ssClaimAge !== year) return null;
      const n = ssChecksInYear(p, year);
      if (n >= 12) return null;
      const annual = adjustedAnnualBenefit(p.socialSecurityAnnual, p.birthYear, p.ssClaimAge);
      const fm = ssFirstCheckMonth(p);
      const names = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
      return n > 0
        ? `${p.label}'s Social Security starts this year: ${n} of 12 checks (first in ${names[fm - 1]}), about ${money((annual * n) / 12)} of the ${money(annual)}/yr`
        : `${p.label}'s first Social Security check comes in January ${year + 1}, so none this year`;
    })
    .filter(Boolean) as string[];

  const sourceSegments = [
    { label: "Pre-tax (IRA/401k)", value: w.pretax, color: HEX.deferred },
    { label: "Brokerage", value: w.taxable, color: HEX.taxable },
    { label: "Roth (tax-free)", value: w.roth, color: HEX.roth },
  ].filter((s) => s.value > 0.5);

  // The full income picture: everything the IRS counts as income this year,
  // WITH this year's conversion, whether or not it funds spending (reinvested
  // dividends and interest are taxed all the same). Work pay is gross.
  const inc = planConv.income;
  const incomeSegments = [
    { label: "Work income (before payroll tax)", value: inc.wages, color: HEX.gain },
    { label: "Social Security", value: inc.socialSecurity, color: HEX.ss },
    { label: "Pension & other income", value: inc.pension + inc.otherIncome, color: HEX.primary },
    { label: "Dividends", value: inc.qualifiedDividends + inc.ordinaryDividends, color: HEX.accent },
    { label: "Interest", value: inc.taxableInterest + inc.taxExemptInterest, color: "#64748b" },
    { label: "Capital gains", value: inc.capGainDistributions + inc.saleGains, color: HEX.taxable },
    { label: "Pre-tax withdrawals (IRA/401k)", value: inc.pretaxWithdrawals, color: HEX.deferred },
    { label: "Roth conversion", value: inc.conversion, color: HEX.roth },
  ].filter((s) => s.value > 0.5);
  const incomeTotal = incomeSegments.reduce((t, x) => t + x.value, 0);
  // Cash that funds spending but isn't income: Roth withdrawals and the cost
  // (already-taxed) part of what's sold from savings and brokerage.
  const notIncome = Math.max(0, planConv.withdrawals.roth + planConv.withdrawals.taxable - (inc.saleGains - (planConv.conversionFunding?.byAccount.reduce((t, x) => t + x.gain, 0) ?? 0)));

  // ---- What to do: the custodian-ready list, in the engine's draw order. A
  // couple's two RMDs get their own "Mark done" records. ----
  const rmdCount = planConv.rmdDetails.filter((d) => d.amount > 0.5).length;
  let rmdSeen = 0;
  const todoItems = buildChecklist(household, planConv, { yearTaxTotal, taxSourceChosen: taxSourceChosenFor(settings, year), taxPayment: taxPaymentFor(settings, year), ...progressFor(settings, year) })
    .filter((i) => i.kind !== "irmaa") // Medicare has its own card under "Why"
    .map((i) => {
      const step = doneStepOf(i.kind);
      if (!step) return i;
      return { ...i, doneKey: step === "rmd" && rmdCount > 1 ? `rmd-${rmdSeen++}` : step };
    });

  // ---- Coming up: dated deadlines + life events ahead ----
  const convRows = activeProj.rows.filter((r) => r.conversion > 0.5);
  const timeline = buildTimeline(household, settings, pace, year, convRows.length ? convRows[convRows.length - 1].year : null);

  // ---- Why: the withdrawal order, in one sentence for THIS strategy ----
  const rmdFirst = plan.rmd > 0.5 ? " Required withdrawals (RMDs) always come out first." : "";
  const orderWhy =
    settings.strategy === "smart"
      ? {
          title: "Why pre-tax money comes out first",
          body: `Pulling IRA/401(k) dollars now — only up to the ${percent(settings.bracketTarget, 0)} bracket — uses low tax brackets that would otherwise go to waste, and shrinks the forced withdrawals that get taxed harder later. Brokerage covers the rest, and tax-free Roth is saved for last.${rmdFirst}`,
        }
      : settings.strategy === "proportional"
        ? {
            title: "Why a little comes from every account",
            body: `Drawing from each account in proportion keeps your tax bill steady and predictable from year to year — your goal picked this for you.${rmdFirst}`,
          }
        : {
            title: "Why cash and brokerage come first",
            body: `Spending from taxable savings costs little tax — cash isn't taxed at all, and on investments you sell only the gain is, at the lower capital-gains rate. That keeps your taxable income low${
              settings.useConversions && thisYearConversion > 0.5 ? ", which leaves room to move pre-tax money into Roth at a low rate" : ""
            }. Tax-free Roth is saved for last.${rmdFirst}`,
          };

  // ---- Why: Social Security, per person ----
  const hasSpouse = !!household.spouse && household.spouse.birthYear > 1900;
  const ssCards = (["self", "spouse"] as const)
    .filter((who) => (who === "self" || hasSpouse) && ssPlanFor(household, who).any)
    .map((who) => {
      const p = household[who];
      const ss = ssPlanFor(household, who);
      return {
        who,
        name: p.label || (who === "self" ? "You" : "Spouse"),
        age: ss.startAge,
        monthly: ss.total / 12,
        year: ss.startYear,
        started: year >= ss.startYear,
      };
    });
  const ssIncomeNote = (() => {
    const pending = ssCards.filter((c) => !c.started).sort((a, b) => a.year - b.year);
    return pending.length ? `First check ${pending[0].year} (${pending[0].name} at ${pending[0].age})` : undefined;
  })();

  const answers = buildAnswers(household, settings, year);

  const convMath = () => compareBreakdown("With and without Roth conversions", [{ label: "With conversions", proj: convImpact!.withConv }, { label: "Without", proj: convImpact!.noConv }], settings.heirTaxRate);

  return (
    <MathScope household={household} projection={activeProj} plan={planConv}>
    <div>
      <PageTitle title={`What to do in ${year}`} subtitle="Your plan, step by step — then the why, and the detail if you want it." />

      {mode === "own" && lastReview && lastReview.quarter < quarter.key && (
        <div className="mt-3 flex items-center justify-between gap-3 rounded-2xl border border-primary/25 bg-primary/[0.05] px-3.5 py-2.5 text-[13px] text-foreground/75">
          <span>📄 New quarter — your <strong>{quarter.label} review</strong> is ready.</span>
          <Link href="/report" className="press shrink-0 rounded-full bg-primary px-3 py-1 text-[12px] font-semibold text-white">
            Open →
          </Link>
        </div>
      )}
      {mode === "demo" && (
        <div className="mt-3 flex items-center justify-between gap-3 rounded-2xl border border-ss/25 bg-ss/[0.06] px-3.5 py-2.5 text-[13px] text-foreground/75">
          <span>📊 This is the <strong>example household</strong> — not your money.</span>
          <Link href="/?step=start" className="press shrink-0 rounded-full bg-card px-3 py-1 text-[12px] font-semibold text-primary ring-1 ring-primary/25">
            Use my numbers →
          </Link>
        </div>
      )}
      {mode === "own" && !settings.walkthroughDone?.own && (
        <div className="mt-3 flex items-center justify-between gap-3 rounded-2xl border border-accent/30 bg-accent/[0.07] px-3.5 py-2.5 text-[13px] text-foreground/75">
          <span>✏️ Haven&apos;t finished setup? The plan below fills any unanswered questions with defaults.</span>
          <Link href="/" className="press shrink-0 rounded-full bg-card px-3 py-1 text-[12px] font-semibold text-primary ring-1 ring-primary/25">
            Finish →
          </Link>
        </div>
      )}

      <SinceLastVisit
        key={planKey}
        planKey={planKey}
        ready={ready}
        balance={household.accounts.reduce((t, a) => t + a.balance, 0)}
        withdrawal={planConv.withdrawals.pretax + planConv.withdrawals.taxable + planConv.withdrawals.roth}
        tax={yearTaxTotal}
        successPct={confidence?.successPct ?? null}
        spending={plan.spendingTarget}
      />

      <div className="mt-3">
        <PlanHero
          year={year}
          spending={plan.spendingTarget}
          totalDraw={planConv.withdrawals.pretax + planConv.withdrawals.taxable + planConv.withdrawals.roth}
          yearTax={yearTaxTotal}
          conversion={settings.useConversions ? thisYearConversion : 0}
          confidence={confidence}
          endAge={settings.endAge}
          isDemo={mode === "demo"}
        />
      </div>
      <SpendingOddsCard household={household} settings={settings} confidence={confidence} />

      <DecisionsCard year={year} className="mt-3" />

      {/* ---------- The plan ages: nudge when the calendar rolled or balances
           went stale. One banner at a time; new-tax-year wins (it has a real
           deadline behind it — new constants, a re-sized conversion). ---------- */}
      {checkInDue && (
        <YearCheckIn
          year={year}
          lastYear={checkedInYear!}
          spending={plan.spendingTarget}
          conversion={thisYearConversion}
          conversionsOn={settings.useConversions}
          showConversion={pretaxShareForCheckIn > 0.2}
          rmd={plan.rmd}
          balancesAt={meta.balancesAt}
          balanceNow={household.accounts.reduce((t, a) => t + a.balance, 0)}
          prev={prevDecision && prevDecisionYear != null ? { year: prevDecisionYear, ...prevDecision } : null}
          prevConversionDone={prevDecisionYear != null ? settings.doneActions?.[`${prevDecisionYear}:conversion`]?.amount ?? null : null}
          taxSourceLabel={TAX_SOURCE_META[taxPlanFor(settings, year).source].label}
          taxSourceChosen={taxSourceChosenFor(settings, year)}
          onKeep={() => {
            updateSettings({ checkInYear: year });
            markReviewed();
          }}
        />
      )}
      {mode === "own" && !checkInDue && planIsFromLastYear && (
        <Callout tone="info" icon="🗓️" title={`New tax year — re-check your ${year} plan`} className="mt-3">
          The numbers on this page already use {year}{" "}rules, but your decisions (spending, this year&apos;s conversion,
          claim ages) were last confirmed in {new Date(meta.touchedAt!).getFullYear()}. Two minutes in the{" "}
          <Link href="/" className="font-semibold underline">walkthrough</Link>{" "}re-confirms them against the new
          brackets, this year&apos;s RMD, and a freshly sized conversion.{" "}
          <button className="font-semibold text-primary underline" onClick={markReviewed}>
            I&apos;ve re-checked it
          </button>
        </Callout>
      )}
      {mode === "own" && !checkInDue && !planIsFromLastYear && balancesAreStale && (
        <Callout tone="info" icon="🔄" title="Your balances may be out of date" className="mt-3">
          Account balances were last updated{" "}
          {new Date(meta.balancesAt!).toLocaleDateString(undefined, { month: "long", year: "numeric" })}. Holdings with
          tickers reprice automatically, but manually-entered balances don&apos;t move — markets did.{" "}
          <Link href="/accounts" className="font-semibold underline">Refresh them</Link> so this plan matches reality, or{" "}
          <button className="font-semibold text-primary underline" onClick={markBalancesCurrent}>
            confirm they&apos;re current
          </button>
          .
        </Callout>
      )}

      {/* ---------- Year-end mode: from October, the two deadlines that actually
           burn retirees (RMD not finished, conversion not executed) get their own
           banner, plus the re-size reminder — conversions are sized on projected
           year-end numbers, so December is when to true them up. ---------- */}
      {mode === "own" && new Date().getMonth() >= 9 && (plan.rmd > 0.5 || thisYearConversion > 0.5) && (
        <Callout tone="warn" icon="🍂" title={`Year-end check — due December 31`} className="mt-3">
          {plan.rmd > 0.5 && (
            <>{spouseIsReal(household) ? "Your household's RMDs" : "Your RMD"} of <strong><M t="rmd">{money(plan.rmd)}</M></strong> must be fully withdrawn by Dec 31 (a 25% excise
            tax applies to any shortfall). </>
          )}
          {thisYearConversion > 0.5 && (
            <>The <strong><M t="conversion">{money(thisYearConversion)}</M></strong> Roth conversion counts for {year}{" "}only if it&apos;s done by Dec 31. It was sized on
            estimated income, so check the amount against your actual income first.{" "}
            <AdjustLink step="rollconfirm" label="Check the amount" />{" "}</>
          )}
        </Callout>
      )}

      {/* Today's market, translated into what it means for THIS plan. Renders
          nothing on an unremarkable market — silence beats noise. */}
      <MarketCheck
        ctx={{
          conversion: thisYearConversion,
          totalDraw,
          cashBalance,
          cashFirst: taxableOrderFor(household, new Date().getFullYear()) === "cash",
          guardrails: settings.spendingStrategy === "guardrails",
          gainsAtZero: plan.tax.capitalGainsRate === 0,
          hasBrokerageGain: household.accounts.some(
            (a) => a.kind === "brokerage" && a.balance - (a.costBasis ?? a.balance) > 1000,
          ),
          hasLossHoldings: household.accounts.some((a) =>
            (a.holdings ?? []).some((h) => h.costPerShare != null && h.shares * h.price < h.shares * h.costPerShare - 500),
          ),
        }}
      />

      {/* ---------- 1. WHAT TO DO — the custodian-ready list (lib/checklist):
           named accounts, amounts, deadlines, in the engine's exact draw order. ---------- */}
      <SectionTitle hint="in this order">What to do</SectionTitle>
      <MathBar topics={["withdrawals", ...(planConv.rmd > 0.5 ? (["rmd"] as const) : []), ...(planConv.conversion > 0.5 ? (["conversion"] as const) : []), "tax", "accounts", "conversionYears"]} className="mb-2" />
      <TodoList
        items={todoItems}
        year={year}
        pace={pace}
        canMarkDone={mode === "own"}
        doneRecords={settings.doneActions}
        onMarkDone={(it) => setMarkingDone({ step: doneStepOf(it.kind)!, doneKey: it.doneKey, label: it.title, amount: it.amount ?? 0 })}
      />

      {markingDone && (() => {
        // Prefill the kind and amount from the step. The accounts are left for
        // the user to pick: they record what they actually did.
        return (
          <AdjustSheet
            prefill={{
              kind: markingDone.step === "conversion" ? "transfer" : "withdraw",
              amount: markingDone.amount,
              reason: `Marking done: ${markingDone.label}`,
            }}
            onClose={() => setMarkingDone(null)}
            onApplied={({ applied }) => {
              updateSettings({
                doneActions: { ...settings.doneActions, [`${year}:${markingDone.doneKey}`]: { at: Date.now(), amount: applied } },
              });
            }}
          />
        );
      })()}

      {/* ---------- 2. COMING UP — dated deadlines + the life events ahead ---------- */}
      <SectionTitle>Coming up</SectionTitle>
      <ComingUp entries={timeline} />

      {/* ---------- 3. WHY — one short reason per decision, detail one tap away ---------- */}
      <SectionTitle>Why this plan</SectionTitle>
      <div className="space-y-2.5 lg:grid lg:grid-cols-2 lg:gap-3 lg:space-y-0">
        <WhyCard
          icon="🧭"
          title={orderWhy.title}
          more={
            <>
        <p className="mb-1.5">Your accounts fall into three tax &quot;buckets,&quot; and the bucket — not the brand — sets the order:</p>
              <ul className="space-y-1">
                <li><strong className="text-deferred">Pre-tax</strong>{" "}(Traditional IRA / 401k): never taxed yet, so every dollar out is ordinary income. The IRS forces minimum withdrawals (RMDs) starting at 73–75.</li>
                <li><strong className="text-taxable">Brokerage</strong>{" "}(taxable): only the <em>gain</em>{" "}is taxed, usually at the lower capital-gains rate. No forced withdrawals.</li>
                <li><strong className="text-roth">Roth</strong>: already taxed, so it comes out tax-free and is <em>never</em>{" "}forced out — which is why it&apos;s spent last.</li>
              </ul>
              {plan.notes.length > 0 && (
                <ul className="mt-2 space-y-1 border-t border-border/60 pt-2">
                  {plan.notes.map((n, i) => (
                    <li key={i} className="flex gap-2">
                      <span className="text-primary">•</span>
                      <span>{n}</span>
                    </li>
                  ))}
                </ul>
              )}
            </>
          }
        >
          {orderWhy.body}
        </WhyCard>

        {convImpact && settings.useConversions && (
          <WhyCard
            icon="🔁"
            title="Why move money to Roth now"
            action={<AdjustLink step="rollconfirm" label="Change" />}
            more={
              <>
                A big pre-tax balance carries a deferred IRS bill. From age 73–75 the IRS forces out a rising share every
                year (RMDs), taxed as ordinary income whether you need it or not. Converting in your low-bracket years pays
                that tax at a known, lower rate, and the Roth then grows tax-free with no forced withdrawals ever.
                {(household.state ?? "IL") === "IL" && " Illinois doesn't tax the conversion at all."}
              </>
            }
          >
            Moving about <strong><M t="conversionYears">{moneyCompact(convImpact.avgAnnualConversion)}/yr</M></strong> through{" "}
            {convImpact.windowEndYear} shrinks your biggest future required withdrawal from{" "}
            <strong className="text-tax"><M b={convMath}>{moneyCompact(convImpact.peakRmdBaseline)}</M></strong> to{" "}
            <strong className="text-gain"><M b={convMath}>{moneyCompact(convImpact.peakRmdWithConversions)}</M></strong>
            {convImpact.estateGain > 0 ? (
              <>
                {" "}— and leaves your family about <strong className="text-gain"><M b={convMath}>{moneyCompact(convImpact.estateGain)}</M></strong>{" "}more after every tax.
              </>
            ) : (
              <>, trading a little lifetime tax for much lower late-life taxable income.</>
            )}
          </WhyCard>
        )}

        {ssCards.length > 0 && (
          <WhyCard
            icon="🏦"
            title="When Social Security starts"
            action={<AdjustLink step="ssclaim" label="See what waiting is worth" />}
          >
            {ssCards.map((c, i) => (
              <span key={c.name} className="block">
                <strong>{c.name}</strong> claims at {c.age} — about <strong><M t="ss" who={spouseIsReal(household) ? c.who : "both"}>{money(Math.round(c.monthly))}/mo</M></strong>
                {c.started ? " (already started)" : `, from ${c.year}`}
                {i === ssCards.length - 1 ? "." : ";"}
              </span>
            ))}
            {ssCards.some((c) => !c.started) && (
              <span className="mt-1 block text-foreground/65">
                Until then your savings carry more of the load — these are your heaviest withdrawal years.
              </span>
            )}
          </WhyCard>
        )}

        {irmaaStatus && (
          <WhyCard
            icon="🏥"
            title={`Medicare premiums: ${irmaaStatus.inSurcharge ? irmaaStatus.label : "no surcharge"}`}
            more={
              <>
                <p>
                  Medicare sets each year&apos;s premium from your income <strong>two years earlier</strong>{" "}— so a
                  first bill in retirement is often based on old <em>working</em> income. File Social Security&apos;s{" "}
                  <strong>Form SSA-44</strong>{" "}(&ldquo;work stoppage&rdquo;) to have it re-figured on retirement income.
                </p>
                <p className="mt-2">
                  The surcharge isn&apos;t a separate bill: it comes out of the Social Security check (or Medicare invoices
                  you if you haven&apos;t claimed yet).
                </p>
              </>
            }
          >
            This year&apos;s income (MAGI) of <strong><M t="medicare">{moneyCompact(irmaaStatus.magi)}</M></strong> sets your{" "}
            {irmaaStatus.billingYear} premium{irmaaStatus.enrolleesAtBilling > 1 ? "s" : ""}
            {irmaaStatus.inSurcharge ? (
              <>
                {" "}— about <strong>{money(Math.round(irmaaStatus.perPersonMonthly))}/mo per person</strong> extra.
              </>
            ) : (
              <> with no surcharge.</>
            )}
            {!irmaaStatus.atTop && (
              <span
                className={`mt-1 block font-medium ${
                  irmaaStatus.headroom < 10_000 ? "text-tax" : irmaaStatus.headroom < 25_000 ? "text-accent" : "text-gain"
                }`}
              >
                {irmaaStatus.headroom < 10_000 ? "⚠️ " : ""}
                {irmaaRoomPhrase(irmaaStatus).replace(/^./, (c) => c.toUpperCase())} — check here before any extra withdrawal.
              </span>
            )}
            {irmaaStatus.inWindow && (
              <span className="mt-1 block text-foreground/65">
                Not on Medicare yet — but this year&apos;s income already sets your first premium at 65.
              </span>
            )}
          </WhyCard>
        )}
      </div>

      {/* ---------- The quarterly review: the full plan as an advisor-style PDF ---------- */}
      <SectionTitle>Your full report</SectionTitle>
      <QuarterlyReviewCard quarter={quarter} nextLabel={nextQuarter(quarter).label} last={lastReview} />

      {/* ---------- 4. YOUR ANSWERS — every decision, one tap from its step ---------- */}
      <SectionTitle>Your answers</SectionTitle>
      <YourAnswers rows={answers} />

      {/* ---------- 5. THE DETAILS — everything else, collapsed ---------- */}
      <SectionTitle>The details</SectionTitle>
      <div className="space-y-2">
        <Collapsible title="What's left this year & how to pay the tax" summary="Pick the month it is: what's still ahead, Social Security checks to come, and the tax due dates left" defaultOpenDesktop={false}>
          <PaceCard pace={pace} incomeNote={ssIncomeNote} bare />
        </Collapsible>

        <Collapsible title="Where this year's money comes from" summary={`Income + withdrawals − tax = ${money(plan.spendingTarget)} to spend`} defaultOpenDesktop={false}>
      <MathScope household={household} plan={plan} note={thisYearConversion > 0.5 ? "Spending only, before the Roth conversion and its tax." : undefined}>
      <div>
        {fundingSegs.length > 0 ? (
          <>
            <StackedBar segments={fundingSegs} />
            <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[11px]">
              {fundingSegs.map((s) => (
                <span key={s.label} className="inline-flex items-center gap-1 text-foreground/65">
                  <span className={`h-2 w-2 rounded-full ${s.className}`} />
                  {s.label} {money(s.value)}
                </span>
              ))}
            </div>
          </>
        ) : (
          <p className="text-sm text-foreground/70">No income or withdrawals yet — add accounts and benefits to see the breakdown.</p>
        )}
        <div className="mt-3 space-y-1 border-t border-border pt-3 text-[13px]">
          <div className="flex justify-between">
            <span className="text-foreground/65">Guaranteed income (SS, pension, dividends, interest)</span>
            <span className="tabular font-medium text-ss"><M t="spending">{money(guaranteed)}</M></span>
          </div>
          <div className="flex justify-between">
            <span className="text-foreground/65">Withdrawals from accounts</span>
            <span className="tabular font-medium text-taxable"><M t="withdrawals">{money(totalDraw)}</M></span>
          </div>
          <div className="flex justify-between border-t border-border/60 pt-1">
            <span className="text-foreground/65">Total income</span>
            <span className="tabular"><M t="spending">{money(plan.grossInflow)}</M></span>
          </div>
          <div className="flex justify-between">
            <span className="text-foreground/65">− Tax (federal + {plan.tax.state.state === "IL" ? "Illinois" : "state"})</span>
            <span className="tabular text-tax">− <M t="tax">{money(plan.tax.totalTax)}</M></span>
          </div>
          {leftover > 0.5 ? (
            <>
              {/* RMD/minimum draw forced out more than the spending target — show the
                  leftover explicitly so income − tax = spending + leftover ties out. */}
              <div className="flex justify-between border-t border-border/60 pt-1 font-semibold">
                <span>= After-tax cash</span>
                <span className="tabular"><M t="spending">{money(afterTaxCash)}</M></span>
              </div>
              <div className="flex justify-between pl-3">
                <span className="text-foreground/65">→ Your spending</span>
                <span className="tabular"><M t="spending">{money(plan.spendingTarget)}</M></span>
              </div>
              <div className="flex justify-between pl-3">
                <span className="text-foreground/65">→ Left over — stays in your accounts</span>
                <span className="tabular text-gain"><M t="spending">{money(leftover)}</M></span>
              </div>
            </>
          ) : (
            <div className="flex justify-between font-semibold">
              <span>= Yours to spend</span>
              <span className="tabular"><M t="spending">{money(plan.spendingTarget)}</M></span>
            </div>
          )}
        </div>
        {leftover > 0.5 && (
          <p className="mt-2 text-[11px] leading-snug text-foreground/65">
            {plan.rmd > 0.5 && totalDraw > 0.5 ? (
              <>
                You&apos;re pulling <strong>{money(leftover)}</strong>{" "}more than you spend this year because a
                required withdrawal (RMD) forces it out.
              </>
            ) : (
              <>
                Your income this year is <strong>{money(leftover)}</strong>{" "}more than your spending and its tax.
              </>
            )}{" "}
            It isn&apos;t lost — it stays yours, reinvested in your brokerage (or parked in cash if you prefer), and
            still shows up in your balances next year.
          </p>
        )}
        {thisYearConversionTax > 0.5 && (
          <p className="mt-2 text-[11px] leading-snug text-foreground/65">
            The Roth conversion adds <strong><MathScope household={household} projection={activeProj} plan={planConv}><M t="conversion">{money(thisYearConversionTax)}</M></MathScope></strong>{" "}of tax on top of this table. It
            isn&apos;t paid from the spending money above.{" "}
            {fundingSummary(planConv.conversion, planConv.conversionFunding, taxSourceChosenFor(settings, year))}{" "}
            <Link href="/?step=convtax" className="font-semibold text-primary underline-offset-2 hover:underline">
              Change how it&apos;s paid →
            </Link>
          </p>
        )}
        {ssStarting.length > 0 && (
          <p className="mt-3 rounded-xl bg-ss/5 px-3 py-2 text-[12px] text-foreground/65">
            📅 {ssStarting.join("; ")}. Next year counts all 12. Set the exact month on the{" "}
            <Link href="/?step=ssclaim" className="font-semibold text-primary underline-offset-2 hover:underline">
              Social Security step
            </Link>
            .
          </p>
        )}
        {ssPending.length > 0 && (
          <p className="mt-3 rounded-xl bg-ss/5 px-3 py-2 text-[12px] text-foreground/65">
            ⏳ {ssPending.join("; ")}{" "}— until then, withdrawals cover more (see &quot;when to claim&quot; below).
          </p>
        )}
      </div>
      </MathScope>
        </Collapsible>

        <div id="years" className="scroll-mt-4">
          <Collapsible title="Year by year: all the math, and set your own amounts" summary="Roth conversions, RMDs, withdrawals and tax for every year. Change any year, or several at once" defaultOpenDesktop={false}>
            <YearTable household={household} projection={activeProj} />
          </Collapsible>
        </div>

        <Collapsible title="Your next few years" summary="What to do each year, as the plan unfolds" defaultOpenDesktop={false}>
          <LookingAhead />
        </Collapsible>

        {convImpact && (
          <Collapsible title="Roth conversion plan" summary="How much, for how long, and what it's worth" defaultOpenDesktop={false}>
            <MathScope household={household} projection={convImpact.withConv}><RolloverPlanCard conv={convImpact} /></MathScope>
          </Collapsible>
        )}

        <Collapsible title="Social Security: when to claim" summary="Your check at every claim age, breakeven, and the survivor angle" defaultOpenDesktop={false}>
          <SsTiming household={household} year={year} />
        </Collapsible>

      <Collapsible
        eyebrow="under the hood"
        title="Your plan and the one recommended for your goal"
        summary="Your goal, your plan, the recommended plan, and the odds"
        defaultOpenDesktop={false}
        className=""
      >
        <GoalAndRecommendation />
      </Collapsible>

      {/* ---------- Opportunities (collapsed detail) ---------- */}
      {opportunities.length > 0 && (
        <Collapsible
          title="More ways to save"
          summary={`${opportunities.length} optional move${opportunities.length > 1 ? "s" : ""} that could lower your tax`}
          defaultOpenDesktop={false}
          className=""
        >
          <div className="space-y-2 lg:grid lg:grid-cols-2 lg:gap-3 lg:space-y-0">
            {opportunities.map((o) => (
              <Card as="div" key={o.id} className={`border-l-4 ${oppBorder(o.tone)}`}>
                <div className="flex items-start gap-2">
                  <span className="text-lg">{o.icon}</span>
                  <div className="min-w-0 flex-1">
                    <div className="font-semibold">{o.title}</div>
                    {o.impact && (
                      <div className="mt-0.5">
                        <Pill tone={o.tone === "warn" ? "tax" : "gain"}>{o.impact}</Pill>
                      </div>
                    )}
                    <p className="mt-1.5 text-[13px] text-foreground/70">{o.detail}</p>
                    <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1">
                      {o.sources.map((s, i) => (
                        <a
                          key={i}
                          href={s.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-[11px] text-primary underline decoration-primary/30 underline-offset-2"
                        >
                          {s.label} ↗
                        </a>
                      ))}
                    </div>
                  </div>
                </div>
              </Card>
            ))}
          </div>
        </Collapsible>
      )}


        <Collapsible title="The full tax math" summary="Income, deductions, and every line of this year's tax" defaultOpenDesktop={false}>
            <Explainer>Where each dollar comes from, your full income picture, and the line-by-line tax bill — the complete detail behind the numbers above.</Explainer>
      {/* ---------- Source donut ---------- */}
      <p className="mb-2 mt-4 text-[13px] font-semibold text-foreground/70">Where the money comes from</p>
      <Explainer>Each slice is an account we&apos;d draw on to fund your spending this year.</Explainer>
      <Card>
        {totalDraw > 0.5 ? (
          <>
            <Donut
              segments={sourceSegments}
              centerTop="Withdrawn"
              centerMain={moneyCompact(totalDraw)}
              centerSub="this year"
            />
            <Legend segments={sourceSegments} total={totalDraw} />
          </>
        ) : (
          <p className="text-sm text-foreground/70">
            Your Social Security, pension, dividends{plan.rmd > 0 ? " and required RMD" : ""}{" "}already cover
            this year&apos;s spending — no extra withdrawals needed.
          </p>
        )}
      </Card>

      {/* ---------- Tax bill ---------- */}
      <SectionTitle>What you&apos;ll owe in tax</SectionTitle>
      <Explainer>
        Your <em>effective</em>{" "}rate is your average across all income. Your <em>marginal</em>{" "}rate is what
        the very next dollar would be taxed at.
      </Explainer>
      <MathScope household={household} plan={plan} note={thisYearConversion > 0.5 ? "Spending only, before the Roth conversion and its tax." : undefined}>
      <Card>
        <div className="grid grid-cols-2 gap-y-4">
          <Stat label="After-tax spending" value={<M t="spending">{money(plan.spendingTarget)}</M>} />
          <Stat label="Est. tax (fed + IL)" tone="tax" value={<M t="tax"><AnimatedNumber value={plan.tax.totalTax} /></M>} />
          <Stat label="Effective rate" value={percent(plan.tax.effectiveRate)} />
          <Stat label="Marginal rate" value={percent(plan.tax.marginalOrdinaryRate, 0)} />
        </div>
        <div className="mt-4 flex flex-wrap gap-2">
          {plan.rmd > 0 && <Pill tone="deferred">RMD <M t="rmd">{money(plan.rmd)}</M></Pill>}
          <Pill tone="ss">
            SS taxable {plan.fixed.socialSecurity > 0 ? percent(plan.tax.taxableSocialSecurity / plan.fixed.socialSecurity, 0) : "0%"}
          </Pill>
          <Pill tone="taxable">Investment-gains tax {percent(plan.tax.capitalGainsRate, 0)}</Pill>
          {plan.tax.niit > 0 && <Pill tone="tax">Extra 3.8% tax <M t="tax">{money(plan.tax.niit)}</M></Pill>}
          <Pill tone={plan.tax.irmaa.perPerson > 0 ? "tax" : "gain"}>{plan.tax.irmaa.label}</Pill>
        </div>
        <Info q="Effective vs. marginal rate — what's the difference?" sources={[SOURCES.brackets2026]}>
          Tax brackets are tiers, so not every dollar is taxed the same. Your <strong>effective rate</strong>{" "}is
          the average across <em>all</em>{" "}your income ({percent(plan.tax.effectiveRate)} here) — the most honest
          measure of your tax burden. Your <strong>marginal rate</strong>{" "}({percent(plan.tax.marginalOrdinaryRate, 0)})
          is what only the <em>next</em>{" "}dollar of ordinary income would be taxed at. Aiming for a low effective
          rate over your lifetime is the real goal.
        </Info>
        <Info q="What do these colored tags mean?" sources={[SOURCES.ssTax, SOURCES.capGains, SOURCES.niit, SOURCES.irmaa]}>
          <ul className="space-y-1">
            <li><strong>SS taxable</strong>: the share of your Social Security that counts as taxable income (0–85%).</li>
            <li><strong>Investment-gains tax</strong>: the rate on your long-term investment gains (0%, 15%, or 20%).</li>
            <li><strong>Extra 3.8% tax</strong> (NIIT): an extra 3.8% on investment income once income tops $250k (joint).</li>
            <li><strong>IRMAA</strong>: which Medicare premium tier this income lands in — higher income = higher Part B/D premiums two years later.</li>
          </ul>
        </Info>
        {plan.tax.irmaa.perPerson > 0 && (
          <Info q="Should I be afraid of this IRMAA surcharge?" sources={[SOURCES.irmaa]}>
            You&apos;re in an IRMAA tier — about <strong><M t="medicare">{money(plan.tax.irmaa.householdAnnual)}/yr</M></strong>{" "}in extra
            Medicare premiums for the couple, two years out. It feels scary because it&apos;s a cliff, but it&apos;s a
            relatively small, fixed cost. Avoiding it is only worth it if dodging income now doesn&apos;t cost you more
            in growth or bigger forced taxes later. If your goal is the biggest nest egg, check the{" "}
            <strong>Compare</strong>{" "}tab — if the higher-income plan still ends with more after-tax money, the surcharge
            is worth paying and you shouldn&apos;t contort your plan to avoid it.
          </Info>
        )}
      </Card>
      </MathScope>

      {/* ---------- Full income picture ---------- */}
      <SectionTitle>Full income picture</SectionTitle>
      <Explainer>Everything the IRS counts as income this year, and how it turns into your tax bill, line by line.</Explainer>
      <Card>
        <Donut
          segments={incomeSegments}
          size={168}
          thickness={20}
          centerTop="Total income"
          centerMain={moneyCompact(incomeTotal)}
        />
        <Legend segments={incomeSegments} total={incomeTotal} />
        <p className="mt-2 text-[11px] leading-snug text-foreground/65">
          Dividends and interest count every year, even when they&apos;re reinvested instead of spent. &ldquo;Capital
          gains&rdquo; is the gain on investments sold{inc.capGainDistributions > 0.5 ? " plus your funds' capital-gain distributions" : ""}, not
          the whole sale.
          {notIncome > 0.5 && (
            <>
              {" "}Not income, so not shown: <strong>{money(notIncome)}</strong>{" "}from Roth withdrawals and the
              already-taxed cost of what you sell.
            </>
          )}
          {inc.conversion > 0.5 && (
            <>
              {" "}This includes the {money(inc.conversion)}{" "}Roth conversion, so the tax below is the year&apos;s full
              bill (the funding table above covers only the spending side).
            </>
          )}
        </p>
        <div className="mt-4 space-y-1.5 border-t border-border pt-3 text-[13px]">
          <Row label="Adjusted gross income (AGI)" value={<M t="tax">{money(planConv.tax.agi)}</M>} />
          <Row label="Taxable Social Security" value={<M t="tax">{money(planConv.tax.taxableSocialSecurity)}</M>} />
          <Row label="Deductions" value={<>− <M t="tax">{money(planConv.tax.deductions)}</M></>} />
          <Row label="Taxable income" value={<M t="tax">{money(planConv.tax.taxableIncome)}</M>} bold />
          <Row label="Ordinary income tax" value={<M t="tax">{money(planConv.tax.ordinaryTax)}</M>} />
          <Row label="Capital gains tax" value={<M t="tax">{money(planConv.tax.capitalGainsTax)}</M>} />
          {planConv.tax.niit > 0 && <Row label="Net investment income tax" value={money(planConv.tax.niit)} />}
          {(planConv.conversionFunding?.penalty ?? 0) + (planConv.early?.penalty ?? 0) > 0.5 && (
            <Row label="10% penalty on money taken before 59½" value={<M t="tax">{money((planConv.conversionFunding?.penalty ?? 0) + (planConv.early?.penalty ?? 0))}</M>} />
          )}
          <Row label="Federal tax" value={<M t="tax">{money(planConv.tax.federalTax)}</M>} />
          <Row label={`${planConv.tax.state.stateName} state tax (${percent(planConv.tax.state.rate, 2)})`} value={<M t="tax">{money(planConv.tax.stateTax)}</M>} />
          <Row label="Total tax (federal + state)" value={<M t="tax">{money(planConv.tax.totalTax)}</M>} bold tone="tax" />
        </div>
        {planConv.tax.state.state === "IL" && (
          <p className="mt-3 rounded-xl bg-gain/5 px-3 py-2 text-[12px] text-foreground/65">
            🟢 Illinois taxes only your investment income (interest, dividends, capital gains) at a flat 4.95% — your
            IRA/401(k) withdrawals, RMDs, Roth conversions, pension, and Social Security are all <strong>state-tax-free</strong>.
          </p>
        )}
      </Card>
        </Collapsible>
      </div>

      {/* ---------- Go deeper ---------- */}
      <SectionTitle>Go deeper</SectionTitle>
      <div className="grid grid-cols-2 gap-2">
        {[
          { href: "/projection", icon: "📊", title: "Forecast", sub: "Every year to age " + settings.endAge },
          { href: "/scenarios", icon: "⚖️", title: "Compare", sub: "Try other strategies" },
          { href: "/accounts", icon: "💼", title: "Accounts", sub: "Balances & holdings" },
          { href: "/learn", icon: "📖", title: "Learn", sub: "The rules, in plain English" },
        ].map((c) => (
          <Link key={c.href} href={c.href} className="press rounded-2xl border border-border bg-card p-3.5" style={{ boxShadow: "var(--shadow-card)" }}>
            <div className="text-xl">{c.icon}</div>
            <div className="mt-1 text-[14px] font-semibold">{c.title} →</div>
            <div className="text-[12px] text-foreground/65">{c.sub}</div>
          </Link>
        ))}
      </div>

      {/* ---------- Advanced: tune the strategy yourself (collapsed by default) ---------- */}
      <button
        onClick={() => setShowAdvanced((v) => !v)}
        aria-expanded={showAdvanced}
        className="press mt-6 flex w-full items-center justify-between rounded-xl border border-border bg-card px-4 py-3 text-sm font-semibold text-foreground/70"
      >
        <span>⚙️ Advanced: how the withdrawal method works</span>
        <span className={`transition-transform ${showAdvanced ? "rotate-180" : ""}`}>⌄</span>
      </button>
      {showAdvanced && (
      <div className="rise mt-2">
      <Explainer>
        A &quot;strategy&quot; is just the <em>order</em>{" "}we pull money from your accounts — it&apos;s a method, not a
        dollar amount or a tax rate. The robo-advisor already picks this for your goal; you can override it on the
        walkthrough&apos;s goal step.
      </Explainer>
      <Card>
        <div className="flex items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            {STRATEGIES.map((s) => (
              <span
                key={s}
                className={`whitespace-nowrap rounded-full px-3 py-1.5 text-[13px] font-medium ${
                  settings.strategy === s ? "bg-primary text-white" : "border border-border bg-card text-foreground/65"
                }`}
              >
                {settings.strategy === s ? "✓ " : ""}
                {STRATEGY_META[s].label}
              </span>
            ))}
          </div>
          <AdjustLink step="goal" />
        </div>
        <p className="mt-2 text-[13px] font-medium text-foreground/70">{STRATEGY_SHORT[settings.strategy]}</p>
        <p className="mt-1 text-[12px] text-foreground/65">{STRATEGY_META[settings.strategy].blurb}</p>

        <Info q="What does &quot;Pre-tax first (bracket-fill)&quot; actually mean?" sources={[SOURCES.brackets2026, SOURCES.rmd, SOURCES.rothConversion]}>
          <p className="mb-1.5">
            It&apos;s a <strong>method for choosing which accounts to draw from</strong>{" "}— not a number, a total,
            or a tax rate. Each year it:
          </p>
          <ol className="ml-4 list-decimal space-y-1">
            <li>Takes any <strong>required</strong>{" "}withdrawal (RMD) first.</li>
            <li>Then <strong>tops up</strong>{" "}with pre-tax dollars only until you reach the top of a low tax bracket you choose (e.g. 22%).</li>
            <li>Covers the rest from your brokerage.</li>
            <li>Leaves tax-free Roth for last.</li>
          </ol>
          <p className="mt-1.5">
            The point: deliberately pay a little tax now at a <em>low</em>{" "}rate so you don&apos;t get hit with
            large, highly-taxed forced withdrawals later. It usually produces the lowest <em>lifetime</em>{" "}tax —
            which the Scenarios page lets you verify against the alternatives.
          </p>
        </Info>

        {settings.strategy === "smart" && (
          <div className="mt-4 rounded-xl border border-border bg-background/50 p-3">
            <div className="text-[13px] font-semibold">Fill pre-tax up to this tax bracket</div>
            <p className="mt-1 text-[12px] leading-relaxed text-foreground/65">
              Your income is taxed in tiers called brackets. This control sets the <strong>highest rate
              you&apos;re willing to pay</strong>{" "}to voluntarily pull extra pre-tax money now. We add pre-tax
              withdrawals until your taxable income reaches the top of the bracket you pick, then stop and use
              other accounts. Pick a higher bracket to move more out now (more tax today, smaller forced
              withdrawals later). <strong>This is not your overall tax rate.</strong>
            </p>
            <div className="mt-2.5 grid grid-cols-4 gap-2">
              {BRACKETS.map((b) => (
                <span
                  key={b}
                  className={`rounded-xl border py-2 text-center ${
                    settings.bracketTarget === b
                      ? "border-primary bg-primary/10 text-primary"
                      : "border-border text-foreground/65"
                  }`}
                >
                  <div className="text-sm font-bold">{settings.bracketTarget === b ? "✓ " : ""}{Math.round(b * 100)}%</div>
                  <div className="text-[9px] leading-tight text-foreground/65">
                    to {moneyCompact(ordinaryBracketCeiling(b))}
                  </div>
                </span>
              ))}
            </div>
            <div className="mt-2 text-right">
              <AdjustLink step="goal" label="Change bracket" />
            </div>
            <p className="mt-2 text-[11px] text-foreground/65">
              Filling to <strong>{percent(settings.bracketTarget, 0)}</strong>{" "}means we keep pulling pre-tax
              dollars until your taxable income reaches about{" "}
              <strong>{money(ordinaryBracketCeiling(settings.bracketTarget))}</strong>, then switch to other
              accounts.
            </p>
            <Info q="Show me an example of what this does" sources={[SOURCES.brackets2026, SOURCES.rothConversion]}>
              <p className="mb-1.5">
                Say your other income leaves room in the 12% bracket. Picking <strong>12%</strong>{" "}tells the
                planner: &quot;pull pre-tax money until I&apos;ve used up the 12% bracket, then stop.&quot; Those
                dollars are taxed at just 12%.
              </p>
              <p>
                Pick <strong>24%</strong>{" "}instead and it pulls more pre-tax now — taxed up to 24% today, but it
                shrinks the pre-tax balance that would later be force-withdrawn (RMDs) and possibly taxed even
                higher. So the cards aren&apos;t your tax rate — they&apos;re the <em>ceiling</em>{" "}you let
                voluntary pre-tax withdrawals reach. Higher = more out now, less forced out later.
              </p>
            </Info>
          </div>
        )}

        <Link
          href="/scenarios"
          className="press mt-4 block rounded-xl border border-primary/30 bg-primary/5 px-4 py-3 text-center text-sm font-semibold text-primary"
        >
          Compare strategies over your whole life →
        </Link>
      </Card>
      </div>
      )}

      <div className="mt-6">
        <Disclaimer />
      </div>
    </div>
    </MathScope>
  );
}

function oppBorder(tone: "good" | "warn" | "info"): string {
  return tone === "warn" ? "border-l-tax" : tone === "good" ? "border-l-gain" : "border-l-ss";
}

function Row({ label, value, bold, tone }: { label: string; value: ReactNode; bold?: boolean; tone?: "tax" }) {
  return (
    <div className="flex items-center justify-between">
      <span className={`${bold ? "font-semibold" : "text-foreground/65"}`}>{label}</span>
      <span className={`tabular ${bold ? "font-semibold" : ""} ${tone === "tax" ? "text-tax" : ""}`}>{value}</span>
    </div>
  );
}

/** Friendly age label, e.g. 67 → "67", 66.833 → "66 yr 10 mo". */
function fmtAgePlan(years: number): string {
  const whole = Math.floor(years);
  const months = Math.round((years - whole) * 12);
  return months === 0 ? `${whole}` : `${whole} yr ${months} mo`;
}

const clampClaim = (a: number) => Math.min(CLAIM_MAX, Math.max(CLAIM_MIN, Math.round(a)));

/** Social Security claim-timing: per-spouse benefit by claim age, the early-death
 *  breakeven, and the couple's survivor-benefit angle. */
function SsTiming({
  household,
  year,
}: {
  household: Household;
  year: number;
}) {
  const { settings } = useStore();
  const couple = spouseIsReal(household);
  const anyBenefit = household.self.socialSecurityAnnual > 0 || (couple && household.spouse.socialSecurityAnnual > 0);
  const higher =
    !couple || household.self.socialSecurityAnnual >= household.spouse.socialSecurityAnnual ? household.self : household.spouse;

  return (
    <>
      <Explainer>
        Claiming later means a bigger check for life (about +8%/yr after full retirement, up to age 70) — but you
        collect nothing while you wait. Here&apos;s the trade-off for each of you. You pick the claim ages in the walkthrough.
      </Explainer>
      <div className="mb-2 flex justify-end">
        <AdjustLink step="ssclaim" label="Adjust claim ages" />
      </div>

      {(["self", "spouse"] as const).filter((w) => w === "self" || couple).map((who) => {
        const p = household[who];
        const fra = fullRetirementAge(p.birthYear);
        const claim = clampClaim(p.ssClaimAge);
        const at = (a: number) => fullBenefit({ ...household, [who]: { ...p, ssClaimAge: a } }, who);
        const now = at(claim);

        if (now.total <= 0.5) {
          return (
            <Card key={who} className="mb-2">
              <div className="font-semibold">{p.label}</div>
              <p className="mt-1 text-[12px] text-foreground/65">
                Add {p.label}&apos;s full-retirement benefit on the Accounts tab to compare claim ages.
              </p>
            </Card>
          );
        }

        const benefit = now.own;
        const pct = ssBenefitFactor(p.birthYear, claim);
        const fraInt = Math.round(fra);
        // All nine claim ages — the old 62/FRA/70 trio had no active tile at
        // all when the chosen age was 63–66 or 68–69.
        const opts = [62, 63, 64, 65, 66, 67, 68, 69, 70];

        return (
          <Card key={who} className="mb-2">
            <div className="flex items-center justify-between">
              <span className="font-semibold">{p.label}</span>
              <span className="text-[11px] text-foreground/65">full retirement age {fmtAgePlan(fra)}</span>
            </div>

            <div className="mt-2 flex items-baseline justify-between rounded-xl border border-border bg-background/60 px-3 py-2">
              <span className="text-[12px] font-medium text-foreground/65">
                Claiming at age <strong className="text-foreground">{claim}</strong>
              </span>
              <span className="tabular text-xl font-bold text-ss">{money(Math.round(now.total / 12))}/mo</span>
            </div>
            <div className="mt-1 text-right text-[12px] text-foreground/65">
              {money(now.total)}/yr{now.own > 0.5 && now.spousal < 0.5 ? <> · {percent(pct, 0)} of full</> : null}
            </div>
            {now.topUp && (
              <p className="mt-2 rounded-xl bg-ss/5 px-3 py-2 text-[12px] leading-snug text-foreground/75">
                <M t="ss">{money(Math.round(now.spousal / 12))}</M> of it a month is a <strong>spousal benefit</strong>{" "}from {household[now.topUp.worker].label}&apos;s
                record{now.topUp.startYear > year ? <>, starting in {now.topUp.startYear}, once both have claimed</> : null}.
              </p>
            )}
            {(() => {
              // Earnings-test heads-up — same helper as the engine and the
              // walkthrough warning (one number, one source).
              const claimYear = p.birthYear + claim;
              const wage = wageForYear(p, household, claimYear);
              if (claim >= fra || wage <= 0) return null;
              const et = earningsTestWithholding({
                grossBenefit: benefit,
                earnings: wage,
                birthYear: p.birthYear,
                year: claimYear,
                monthsWorked: monthsWorkedInYear(p, household, claimYear) || 12,
              });
              if (et.withheld < 100) return null;
              return (
                <div className="mt-2 rounded-xl border border-tax/30 bg-tax/5 px-3 py-2 text-[13px] leading-snug text-foreground/75">
                  <span aria-hidden>⚠️</span> Still working at {claim}: the <em>earnings test</em> would hold back
                  about <strong>{money(Math.round(et.withheld))}</strong>/yr of this benefit until full retirement age
                  (repaid afterward as a permanently larger check). The forecast prices this in.{" "}
                  <a href={SOURCES.ssEarningsTest.url} target="_blank" rel="noreferrer" className="font-medium text-primary underline">
                    How it works ↗
                  </a>
                </div>
              );
            })()}

            <div className="mt-3 grid grid-cols-3 gap-2">
              {opts.map((a) => {
                const b = at(a).total;
                const active = a === claim;
                return (
                  <div
                    key={a}
                    className={`rounded-xl border py-2 text-center ${
                      active ? "border-primary bg-primary/10 text-primary" : "border-border text-foreground/65"
                    }`}
                  >
                    <div className="text-[12px] font-semibold">Age {a}{a === fraInt ? "*" : ""}</div>
                    <div className="tabular text-[13px] font-bold">{money(Math.round(b / 12))}</div>
                    <div className="text-[9px] text-foreground/65">/mo</div>
                  </div>
                );
              })}
            </div>
            <p className="mt-1 text-[10px] text-foreground/65">* full retirement age</p>
          </Card>
        );
      })}

      {anyBenefit && (
        <Callout tone="info" icon="⏳" title="Is waiting worth it? (the 'die early' risk)">
          {(() => {
            const be = breakevenAge(higher.socialSecurityAnnual, higher.birthYear, 62, 70);
            return (
              <>
                Waiting trades smaller checks now for bigger checks later. For {higher.label}, claiming at 70 instead of
                62{" "}
                {be ? (
                  <>
                    breaks even around <strong>age {Math.round(be)}</strong>
                  </>
                ) : (
                  <>doesn&apos;t change the benefit</>
                )}
                . Live past that and waiting wins; pass away earlier and claiming early collected more total cash. (Nominal
                dollars, no COLA or investment growth modeled — so treat it as a rule of thumb.)
              </>
            );
          })()}
        </Callout>
      )}

      {anyBenefit && (
        <Callout tone="good" icon="❤️" title="The couple angle: survivor benefit">
          When one of you passes, the survivor keeps only the <strong>larger</strong>{" "}of your two Social Security checks —
          the smaller one stops. So delaying the higher earner&apos;s claim ({higher.label}) permanently raises the
          benefit that lasts as long as <em>either</em>{" "}of you lives. With both of you near the same age, that survivor
          protection is often the strongest reason for the higher earner to wait.
          {settings.survivorModel && (
            <span className="mt-2 block rounded-lg bg-tax/5 px-2.5 py-1.5 text-[12px] text-foreground/75">
              🕊️ The tax side bites too: the survivor files <strong>single</strong> — brackets and the standard deduction
              roughly halve — so the same RMDs are taxed harder. Your forecast models this from age {settings.firstDeathAge},
              which is a big reason converting to Roth while you&apos;re both alive (wide joint brackets) pays off.
            </span>
          )}
          <div className="mt-2">
            <a
              href={SOURCES.ssSurvivor.url}
              target="_blank"
              rel="noopener noreferrer"
              className="text-[11px] text-primary underline decoration-primary/30 underline-offset-2"
            >
              {SOURCES.ssSurvivor.label} ↗
            </a>
          </div>
        </Callout>
      )}

      <Info q="How claim age changes your check (the SSA rules)" sources={[SOURCES.ssClaimEarly, SOURCES.ssDelayed]}>
        Your full benefit is set at your Full Retirement Age (~67, a bit earlier if born before 1960). Claim as early as
        62 and it&apos;s permanently reduced — roughly 25–30% less. Wait past full retirement and you earn delayed-retirement
        credits of about 8% per year up to age 70 (no benefit to waiting beyond 70). The amount you enter on the Accounts
        tab is your full-retirement benefit; this control adjusts it.
      </Info>
    </>
  );
}

/** Small metric tile used inside the robo-advisor callouts. */
function MiniStat({ label, value, tone }: { label: string; value: ReactNode; tone?: "gain" | "tax" | "deferred" }) {
  const color =
    tone === "gain" ? "text-gain" : tone === "tax" ? "text-tax" : tone === "deferred" ? "text-deferred" : "text-foreground";
  return (
    <div className="rounded-xl border border-border bg-card/60 p-2 text-center">
      <div className="text-[10px] uppercase tracking-wide text-foreground/65">{label}</div>
      <div className={`tabular text-sm font-bold ${color}`}>{value}</div>
    </div>
  );
}

/** Goal picker (robo-advisor) + the plan it recommends for that goal. */
function GoalAndRecommendation() {
  const { household, settings, updateSettings } = useStore();
  // The same recommendation Start and Compare show (components/useRecommendation).
  const recState = useRecommendation(household, settings);
  const { rec, inputs } = recState;
  const best = recState.target;
  const recWindow = recState.targetWindow;
  // When the simulated-markets run picked a different plan than the single
  // projection would, say so — rec.rationale describes the single-projection pick.
  const rationale =
    recState.basis === "markets"
      ? `Of the top plans run through the same ${MOST_MONEY_RUNS} simulated markets, this one came out best${
          recState.winShare != null && settings.mostMoneyMetric === "winRate"
            ? `, ending with the most money in ${Math.round(recState.winShare * 100)}% of them`
            : settings.mostMoneyMetric === "median"
              ? " on the typical (middle) result"
              : settings.mostMoneyMetric === "mean"
                ? " on the average result"
                : ""
        }. On one steady-return projection another plan shows ${moneyCompact(
          Math.max(0, rec.best.metrics.netWealth - best.metrics.netWealth),
        )} more, but real markets swing, so we go by the simulated markets.`
      : rec.rationale;
  // Monte-Carlo "plan confidence" for the recommended plan. Run ASYNCHRONOUSLY
  // (off the render path) so the ~1s, 600-run simulation never freezes the UI;
  // keyed on only the inputs that change the math, so display-only toggles (e.g.
  // today's-dollars) don't retrigger it.
  // The recommended plan's config on top of ALL of the user's other choices
  // (one builder, so a new choice can't be left out of this check).
  const recAssumptions = {
    ...activeAssumptions(settings),
    strategy: best.config.strategy,
    bracketTarget: best.config.bracketTarget,
    convert: best.config.useConversions ? { untilAge: recWindow, mode: best.config.convertMode } : null,
  };
  const confKey = JSON.stringify(recAssumptions);
  const [confidence, setConfidence] = useState<MonteCarloResult | null>(null);
  useEffect(() => {
    let cancelled = false;
    computeMonteCarlo({
      kind: "mc",
      household,
      assumptions: recAssumptions,
      model: returnModel(household.accounts),
      // 1,000 runs + fixed seed → matches the Forecast tab's confidence number
      // exactly for the same plan (no visually-disagreeing percentages).
      runs: 1000,
    }).then((res) => {
      if (!cancelled) setConfidence(res);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [household, confKey]);
  const matches =
    configMatches(
      {
        strategy: settings.strategy,
        bracketTarget: settings.bracketTarget,
        useConversions: settings.useConversions,
        convertMode: settings.convertMode,
      },
      best.config,
    ) &&
    // The conversion WINDOW isn't part of PlanConfig, so compare it here: a rollover
    // through 75 is a different plan than through 80. Only then is "✓ active
    // everywhere" truthful. The plan's metrics are computed at this window.
    (!settings.useConversions || settings.convertUntilAge === recWindow);

  // The plan is the user's decision: "Use this plan" records it; nothing is
  // applied for them.
  const chosen = planChosen(settings);
  const useRec = () => updateSettings(recommendedPlanPatch(recState, settings));
  const keepCurrent = () => updateSettings({ decided: { ...settings.decided, plan: Date.now() } });
  const activeConfig = {
    strategy: settings.strategy,
    bracketTarget: settings.bracketTarget,
    useConversions: settings.useConversions,
    convertMode: settings.convertMode,
  };

  return (
    <>
      <SectionTitle>Your goal</SectionTitle>
      <Explainer>
        Tell the planner what matters most. It simulates your options across your whole life and shows which plan does
        best for that goal, and what each one does. You choose the plan; nothing changes until you do.
      </Explainer>
      <Card>
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="text-2xl leading-none">{GOAL_META[settings.goal].icon}</span>
            <div className="min-w-0">
              <div className="text-[13px] font-semibold text-primary">{GOAL_META[settings.goal].short}</div>
              <div className="text-[12px] leading-snug text-foreground/65">{GOAL_META[settings.goal].blurb}</div>
            </div>
          </div>
          <AdjustLink step="goal" />
        </div>
      </Card>

      <Callout tone="good" icon="🤖" title={`Recommended for your goal`} className="mt-2">
        <div className="mb-1 flex flex-wrap items-center gap-2">
          <span className="font-medium text-foreground/85">{planGist(best.config)}</span>
          {confidence ? (
            <Pill tone={confidence.successPct >= 0.8 ? "gain" : confidence.successPct >= 0.6 ? "ss" : "tax"}>
              {Math.round(confidence.successPct * 100)}% confidence
            </Pill>
          ) : (
            <Pill tone="ss">calculating confidence…</Pill>
          )}
        </div>
        <p className="-mt-0.5 mb-1 text-[11px] text-foreground/65">
          Technical version: {describePlan(best.config, recWindow)}.
        </p>
        {confidence && (
          <p className="-mt-0.5 mb-1 text-[12px] text-foreground/65">
            In <strong><M b={() => oddsBreakdown({ frac: confidence.successPct, runs: confidence.runs, endAge: settings.endAge, spending: household.annualSpending })}>{oddsText(confidence.successPct, confidence.runs)}</M></strong>, this plan holds for life.
          </p>
        )}
        <p className="mt-1">{rationale}</p>
        {rec.claimAdvice && (
          <p className="mt-2 rounded-xl bg-gain/10 px-3 py-2 text-[12px] leading-relaxed text-gain">
            📈 Bigger lever: claiming Social Security at{" "}
            <strong>
              {rec.claimAdvice.self}
              {rec.claimAdvice.delayWho === "both" ? ` / ${rec.claimAdvice.spouse}` : ""}
            </strong>{" "}
            (vs {rec.claimAdvice.currentSelf}
            {rec.claimAdvice.delayWho === "both" ? ` / ${rec.claimAdvice.currentSpouse}` : ""}) is projected to leave about{" "}
            <strong>{moneyCompact(rec.claimAdvice.lift)}</strong>{" "}more over your lifetime — set claim ages in the &ldquo;Social Security: when to claim&rdquo; section above.
          </p>
        )}
        <div className="mt-3 grid grid-cols-2 gap-2">
          <MiniStat label="After-tax wealth" value={moneyCompact(best.metrics.netWealth)} tone="gain" />
          <MiniStat label="Lifetime tax" value={moneyCompact(best.metrics.lifetimeTax)} tone="tax" />
          <MiniStat label="Lifetime Medicare (IRMAA)" value={moneyCompact(best.metrics.lifetimeIrmaa)} tone="tax" />
          <MiniStat label="Peak RMD" value={moneyCompact(best.metrics.peakRmd)} tone="deferred" />
        </div>
        <Info q="What does “confidence” mean?">
          {confidence ? (
            <>
              In {confidence.runs.toLocaleString()} simulations of randomized market returns (about {percent(returnModel(household.accounts).volatility, 0)} volatility for your
              mix), this plan funded your full spending to age {settings.endAge} in <strong>{Math.round(confidence.successPct * 100)}%</strong> of
              them — give or take a couple of points ({Math.round(confidence.successCI[0] * 100)}–
              {Math.round(confidence.successCI[1] * 100)}%), since it&apos;s based on a limited sample of runs. Median money left:{" "}
              {moneyCompact(confidence.endingWealth.p50)}; an unlucky run (10th percentile) leaves{" "}
              {moneyCompact(confidence.endingWealth.p10)}. Returns are modeled as independent draws — directional, not a guarantee.
            </>
          ) : (
            <>Running the market-risk simulation…</>
          )}
        </Info>
        {matches && chosen ? (
          <p className="mt-3 text-[12px] font-medium text-gain">✓ This is your plan — you chose it.</p>
        ) : (
          <div className="mt-3 text-[12px] leading-relaxed text-foreground/70">
            {!chosen ? (
              <>
                <strong>You haven&apos;t chosen a plan yet.</strong>{" "}
                {matches ? (
                  <>The numbers in the app use this one as an assumption until you do.</>
                ) : (
                  <>
                    The numbers in the app use <strong>{planGist(activeConfig).toLowerCase()}</strong>{" "}as an assumption
                    until you do.
                  </>
                )}
              </>
            ) : (
              <>
                Your plan is different: <strong>{planGist(activeConfig).toLowerCase()}</strong>, your choice.
              </>
            )}
            <span className="mt-1.5 flex flex-wrap gap-2">
              <button onClick={useRec} className="press rounded-full bg-primary px-3 py-1 text-[12px] font-semibold text-white">
                {matches ? "Use this plan" : "Use the recommended plan"}
              </button>
              {!chosen && !matches && (
                <button onClick={keepCurrent} className="press rounded-full border border-primary px-3 py-1 text-[12px] font-semibold text-primary">
                  Keep the current one
                </button>
              )}
            </span>
          </div>
        )}
      </Callout>
    </>
  );
}

function actionColor(kind: PlanAction["kind"]): string {
  switch (kind) {
    case "rmd":
    case "pretax":
      return HEX.deferred;
    case "convert":
    case "roth":
      return HEX.roth;
    case "taxable":
      return HEX.taxable;
    default:
      return HEX.gain;
  }
}

/** "Looking ahead" — the next several years of concrete actions. */
function LookingAhead() {
  const { household, settings } = useStore();
  const proj = useMemo(
    () =>
      projectLifetime(household, activeAssumptions(settings)),
    // Every choice that changes the math is in activeAssumptions; key on all of it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [household, JSON.stringify(activeAssumptions(settings))],
  );
  const years = useMemo(() => buildActionPlan(household, proj, 6), [household, proj]);
  if (years.length === 0) return null;

  return (
    <MathScope household={household} projection={proj}>
      <Explainer>
        What to actually do each year, so you can plan around it{settings.useConversions ? ", including the Roth conversions" : ""}.
        It re-runs whenever you change your goal, spending, or assumptions.
      </Explainer>
      <div className="space-y-2 lg:grid lg:grid-cols-2 lg:gap-3 lg:space-y-0">
        {years.map((y, i) => (
          <Card as="div" key={y.year} className={i === 0 ? "border-primary/40" : ""}>
            <div className="flex items-center justify-between">
              <span className="font-semibold">
                {y.year} <span className="text-foreground/65">· age {y.selfAge}{y.spouseAge != null ? `/${y.spouseAge}` : ""}</span>
              </span>
              <span className="tabular text-[12px] text-foreground/65">est. tax <M t="tax" year={y.year}>{moneyCompact(y.tax)}</M></span>
            </div>
            {y.events.length > 0 && (
              <div className="mt-1.5 flex flex-wrap gap-1">
                {y.events.map((e, j) => (
                  <Pill key={j} tone="ss">
                    🔔 {e}
                  </Pill>
                ))}
              </div>
            )}
            <ul className="mt-2 space-y-1">
              {y.actions.map((a, j) => (
                <li key={j} className="flex items-start gap-2 text-[13px]">
                  <span
                    className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full"
                    style={{ background: actionColor(a.kind) }}
                  />
                  <span className="min-w-0 flex-1 text-foreground/75">
                    {a.text}
                    {(a.accounts?.length ?? 0) > 0 && <AccountAmounts rows={a.accounts!} />}
                  </span>
                </li>
              ))}
            </ul>
          </Card>
        ))}
      </div>
      <Link
        href="/projection#years"
        className="press mt-3 block rounded-xl border border-primary/30 bg-primary/5 px-4 py-3 text-center text-sm font-semibold text-primary"
      >
        See every year in the Forecast tab →
      </Link>
    </MathScope>
  );
}

/** Through-age control for the rollover window. */
function ConvertUntilControl({
  settings,
  updateSettings,
}: {
  settings: PlannerSettings;
  updateSettings: (p: Partial<PlannerSettings>) => void;
}) {
  const opts = [70, 73, 75, 80];
  return (
    <div>
      <div className="text-[11px] font-medium text-foreground/65">Keep rolling through age</div>
      <div className="mt-1 grid grid-cols-4 gap-2">
        {opts.map((a) => (
          <button
            key={a}
            onClick={() => updateSettings({ convertUntilAge: a, planCustomized: true, decided: { ...settings.decided, plan: Date.now() } })}
            className={`press rounded-lg border py-1.5 text-center text-[13px] font-semibold ${
              settings.convertUntilAge === a ? "border-primary bg-primary/10 text-primary" : "border-border text-foreground/70"
            }`}
          >
            {a}
          </button>
        ))}
      </div>
    </div>
  );
}

/** The RMD tax-bomb explainer + the Roth-conversion plan that defuses it. */
function RolloverPlanCard({ conv }: { conv: ConversionImpact }) {
  const { household, settings } = useStore();
  const helps = conv.estateGain > 0;
  const year = new Date().getFullYear();
  const thisYearPick = conversionPickFor(settings, year);

  const convMath = () => compareBreakdown("With and without Roth conversions", [{ label: "With conversions", proj: conv.withConv }, { label: "Without", proj: conv.noConv }], settings.heirTaxRate);
  return (
    <>
      <Explainer>
        {Math.round(conv.pretaxShare * 100)}% of your money is pre-tax, so big required withdrawals later can push you into a
        higher bracket. One fix: move a little to Roth now, while you&apos;re in a low bracket. That smooths your income and
        can lower your <em>lifetime</em> tax. The numbers below show whether it pays off for you.
      </Explainer>
      <Callout
        tone={settings.useConversions === (conv.tradeoff.verdict !== "less") ? "good" : "info"}
        icon="🧭"
        title={
          settings.useConversions
            ? "Your plan: smooth some into Roth each year"
            : conv.tradeoff.verdict === "more"
              ? "Smoothing some into Roth would leave more"
              : "Smoothing some into Roth: the trade-off"
        }
      >
        <p>
          Rolling about <strong><M t="conversionYears">{money(conv.avgAnnualConversion)}/yr</M></strong> across {conv.windowYears} year
          {conv.windowYears === 1 ? "" : "s"} (through <strong>{conv.windowEndYear}</strong>, ≈<M t="conversionYears">{money(conv.totalConverted)}</M>{" "}in
          total — this year&apos;s amount is in the step list above) cuts your worst-year RMD from{" "}
          <strong className="text-tax"><M b={convMath}>{money(conv.peakRmdBaseline)}</M></strong> down to{" "}
          <strong className="text-gain"><M b={convMath}>{money(conv.peakRmdWithConversions)}</M></strong>.
        </p>
        {(household.state ?? "IL") === "IL" && (
          <p className="mt-2 rounded-lg bg-gain/10 px-2.5 py-1.5 text-[12px] text-gain">
            🟢 In Illinois the conversion itself is <strong>state-tax-free</strong> — you only owe federal tax to convert,
            which makes converting more attractive here than in most states.
          </p>
        )}
        <div className="mt-3 grid grid-cols-3 gap-2">
          <MiniStat label="Peak RMD cut" value={<M b={convMath}>{moneyCompact(conv.peakRmdReduction)}</M>} tone="gain" />
          <MiniStat
            label={helps ? "After-tax gain" : "After-tax change"}
            value={<M b={convMath}>{(helps ? "+" : "") + moneyCompact(conv.estateGain)}</M>}
            tone={helps ? "gain" : "tax"}
          />
          <MiniStat
            label="Lifetime tax"
            value={<M b={convMath}>{(conv.lifetimeTaxDelta >= 0 ? "+" : "−") + moneyCompact(Math.abs(conv.lifetimeTaxDelta))}</M>}
            tone={conv.lifetimeTaxDelta <= 0 ? "gain" : "tax"}
          />
        </div>
        <p className="mt-3 text-[12px] text-foreground/65">
          {conv.tradeoff.text}
          {conv.tradeoff.why && <> <strong className="font-semibold text-foreground/80">Why:</strong> {conv.tradeoff.why}</>}
        </p>
        <div className="mt-3 rounded-xl border border-border bg-background/60 px-3 py-2.5">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-[13px] font-semibold">
                {settings.useConversions ? (
                  <span className="text-gain">✓ Conversion plan is on</span>
                ) : (
                  <span className="text-foreground/65">Conversion plan is off</span>
                )}
              </div>
              <div className="mt-0.5 text-[12px] leading-snug text-foreground/65">
                {settings.useConversions
                  ? `${
                      thisYearPick?.skipped
                        ? `Skipped for ${year} · `
                        : thisYearPick
                          ? `Your amount for ${year}: ${money(thisYearPick.amount)} · `
                          : ""
                    }${settings.convertMode === "recommended" ? "Recommended sizing" : `Fill the ${percent(settings.bracketTarget, 0)} bracket`}${thisYearPick ? " in later years" : ""} · through age ${settings.convertUntilAge}`
                  : "You decide whether to roll pre-tax money to Roth in the walkthrough."}{" "}
                Set your own amounts for any years in the year-by-year table above.
              </div>
            </div>
            <AdjustLink step="rollconfirm" />
          </div>
        </div>
        {settings.useConversions && (
          <div className="mt-2 rounded-xl border border-border bg-background/60 px-3 py-2.5">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-[13px] font-semibold">
                  Tax on {year}&apos;s conversion: {TAX_SOURCE_META[taxPlanFor(settings, year).source].phrase}
                </div>
                <div className="mt-0.5 text-[12px] leading-snug text-foreground/65">
                  {taxSourceChosenFor(settings, year)
                    ? `Your choice for ${year}. `
                    : `Not confirmed for ${year} yet, so the plan assumes this until you choose. `}
                  {TAX_SOURCE_META[taxPlanFor(settings, year).source].how}
                  {taxPlanFor(settings, year).source === "accounts" && (
                    <>
                      {" "}Your split:{" "}
                      {describePicks(normalizeTaxPicks(taxPlanFor(settings, year).accounts), household.accounts)}.
                    </>
                  )}
                  {" "}
                  {settings.conversionTaxSource === taxPlanFor(settings, year).source && taxFutureSame(settings)
                    ? "The forecast assumes the same way in later years"
                    : `The forecast assumes ${settings.conversionTaxSource === "accounts" ? `your own split (${describePicks(normalizeTaxPicks(settings.conversionTaxAccounts), household.accounts)})` : TAX_SOURCE_META[settings.conversionTaxSource].phrase} in later years`}
                  ; you choose again each year.
                </div>
              </div>
              <AdjustLink step="convtax" label="Choose" />
            </div>
          </div>
        )}
        <div className="mt-3 flex flex-wrap gap-x-3 gap-y-1">
          {[SOURCES.rothConversion, SOURCES.rmd, SOURCES.rothNoRmd].map((s, i) => (
            <a
              key={i}
              href={s.url}
              target="_blank"
              rel="noopener noreferrer"
              className="text-[11px] text-primary underline decoration-primary/30 underline-offset-2"
            >
              {s.label} ↗
            </a>
          ))}
        </div>
      </Callout>
      <Info q="Why pay tax now to save later? (the tax-bomb logic)" sources={[SOURCES.rothConversion, SOURCES.rmd, SOURCES.rothNoRmd]}>
        <p className="mb-1.5">
          A big pre-tax balance isn&apos;t really &quot;yours&quot; — a chunk is a deferred IRS bill. Starting at age
          73–75 the IRS forces you to withdraw a rising percentage every year (RMDs), all taxed as ordinary income,
          whether you need the cash or not. Stacked on Social Security, those forced withdrawals can push you into higher
          brackets and trigger Medicare (IRMAA) surcharges.
        </p>
        <p>
          Rolling money to Roth in your low-bracket years pays tax now at a <em>known, low</em> rate, permanently shrinks
          those future forced withdrawals, and the Roth then grows tax-free with <strong>no RMDs ever</strong>. The
          numbers above are run on your actual accounts — if rolling didn&apos;t help, this card would say so.
        </p>
      </Info>
    </>
  );
}
