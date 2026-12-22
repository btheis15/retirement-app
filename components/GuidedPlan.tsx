"use client";

/**
 * Guided, step-by-step walkthrough of THIS YEAR's plan — one decision/insight at
 * a time, in plain English, with a gentle animation between steps. It narrates:
 * goal → how much to spend → what already covers it → where to pull the rest →
 * the Roth rollover → the tax bill and exactly why → the next few years →
 * how solid the plan is. The dense dashboard still lives below ("show all the
 * numbers"); this is the calm front door so nobody has to study the page.
 */

import { useCallback, useMemo, useState, useEffect, useRef, useDeferredValue, useTransition, ReactNode } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { BeneficiaryQuestion, EarlyMoneyQuestions, PensionSurvivorQuestion } from "./PlanQuestions";
import { useStore } from "@/components/HouseholdProvider";
import { Card, Pill, Info, Callout, DesktopOnly, Collapsible } from "@/components/ui";
import { SOURCES } from "@/lib/sources";
import { StackedBar } from "@/components/ui";
import { YearTable } from "@/components/YearTable";
import { spendingSweep } from "@/lib/spendingSweep";
import { spendImpact } from "@/lib/spendImpact";
import { dividendBreakdown, dividendIncomeTrajectory } from "@/lib/dividends";
import { AnimatedNumber, FanChart } from "@/components/charts";
import { planYear, STRATEGY_META, ConversionTaxSource, ConversionTaxPick, ConversionFunding, WITHHOLD_PICK, normalizeTaxPicks, taxableLeftAfterDraw, pretaxTakes } from "@/lib/optimizer";
import { TAX_SOURCE_META, conversionSteps, fundingSummary, describePicks } from "@/lib/conversionTaxText";
import { buildChecklist } from "@/lib/checklist";
import { ltcgZeroCeiling, arbitrageCeiling, ordinaryBracketCeiling } from "@/lib/tax/engine";
import { FILING_CONSTANTS, FilingStatus } from "@/lib/tax/constants";
import { projectLifetime, ProjectionAssumptions } from "@/lib/projection";
import { recommendPlan, planGist, configMatches, GOAL_META, metricsOf } from "@/lib/goals";
import { activeAssumptions as activeAssumptionsOf, yearPlanFor, yearPlanParams } from "@/lib/planContext";
import { conversionTradeoff } from "@/lib/recommendationWhy";
import { MonteCarloResult } from "@/lib/monteCarlo";
import { computeMonteCarlo, computeMostMoney } from "@/lib/mcClient";
import { safeSpendFor, keepBalanceFor, recordLevels, type LevelCache, type KeepBalanceResult } from "@/components/spendingOdds";
import { KeepBalanceBlock } from "@/components/KeepBalance";
import { onRecommendedPlan, recommendedPlanPatch, useRecommendation } from "@/components/useRecommendation";
import { conversionChosen } from "@/lib/decisions";
import { MostMoneyStat, MostMoneyMetric, argmaxByMetric } from "@/lib/recommendMonteCarlo";
import { planAssumptions } from "@/lib/scenarioLab";
import { returnModel } from "@/lib/returns";
import { buildReturnOptions, matchReturnChoice, describeMix } from "@/lib/returnOptions";
import { ReturnMethodInfo } from "@/components/ReturnMethodInfo";
import { YearField } from "@/components/inputs";
import { NO_CONVERSION_EDITS, NO_YEAR_EDITS, setConversionYears } from "@/lib/yearEdits";
import { conversionPickFor, convertFromSettings, decide, isDecided, GoalId, survivorFromSettings, SPEND_MAX, taxFutureSame, taxSourceChosenFor, taxPlanFor, taxPlanParams, ConversionTaxPlan, taxPaymentFor, TaxPaymentMethod, progressFor, SURVIVOR_SPENDING_FACTOR } from "@/lib/defaults";
import { adjustedAnnualBenefit, fullRetirementAge, earningsTestWithholding, ssChecksInYear, ssFirstCheckMonth, fullBenefit } from "@/lib/socialSecurity";
import { useMarketPulse } from "@/components/MarketCheck";
import { rmdStartAge } from "@/lib/tax/constants";
import { bucketOf, ACCOUNT_KIND_META, TaxBucket, Household, Account, AccountKind, PretaxOrder, pretaxOrderFor, pretaxOrderChosen, TaxableOrder, taxableOrderFor, taxableOrderChosen, taxableOrderPhrase, splitTaxableDraw, SurplusTo, SURPLUS_TO_UNCHOSEN, defaultRetirementYear, wageForYear, monthsWorkedInYear, otherIncomeForYear, spouseIsReal, WorkIncome, OtherIncomeStream } from "@/lib/accounts";
import { AccountAmounts, M, MathBar, MathScope, SeeMath } from "@/components/MathPopup";
import { compareBreakdown, oddsBreakdown, Topic } from "@/lib/breakdown";
import { money, moneyCompact, percent, oddsText } from "@/lib/format";

const GOALS: GoalId[] = ["maxCapital", "lowestTax", "lowestRate"];

// The walkthrough is organized into ordered "chapters" so a longer, fully-guided
// flow still reads as a coherent journey and the client always knows where they
// are. Steps are tagged with a chapter and stable-sorted into this order; the
// visible chapter list is derived from whichever steps are actually present
// (conditional steps never make the "of N" count lie).
type ChapterId = "opening" | "you" | "money" | "income" | "goal" | "spending" | "markets" | "conversion" | "review";
const CHAPTER_ORDER: ChapterId[] = ["opening", "you", "money", "income", "goal", "markets", "spending", "conversion", "review"];
const CHAPTERS: { id: ChapterId; label: string; icon: string; blurb: string }[] = [
  { id: "you", label: "You", icon: "👤", blurb: "A couple of quick things about you, so the plan fits your life." },
  { id: "money", label: "Your money", icon: "💼", blurb: "Now your savings — just the totals, grouped by type of account." },
  { id: "income", label: "Income", icon: "🏦", blurb: "Money coming in — Social Security, and any pension." },
  { id: "goal", label: "Your goal", icon: "🎯", blurb: "What you want this money to do. We build the whole plan around it." },
  { id: "markets", label: "Markets & taxes", icon: "📈", blurb: "The return and inflation assumptions behind the forecast." },
  { id: "spending", label: "Spending", icon: "💵", blurb: "How much you want to spend, and how it changes over the years." },
  { id: "conversion", label: "Conversion & taxes", icon: "🔁", blurb: "The one big tax move to confirm — and how this year's spending and tax get paid." },
  { id: "review", label: "Review", icon: "✅", blurb: "Your plan at a glance — and how solid it looks." },
];

// Deep-link target → chapter, so an "Adjust →" that points at a step which is
// conditioned out of the current flow can still land on that step's chapter.
const STEP_CHAPTER: Record<string, ChapterId> = {
  longevity: "you",
  survivor: "you",
  accounts: "money",
  work: "income",
  ssclaim: "income",
  otherincome: "income",
  goal: "goal",
  spend: "spending",
  "spend-growth": "spending",
  markets: "markets",
  rollconfirm: "conversion",
  convtax: "conversion",
  pretaxorder: "conversion",
  savingsorder: "conversion",
  taxpay: "conversion",
  roll: "markets",
};

/** Build an href that opens the walkthrough at a specific step (its single home).
 *  Pairs with the `?step=` seeding in GuidedPlan and the `<AdjustLink>` pill. */
export function adjustHref(stepKey: string): string {
  return `/?step=${stepKey}`;
}

// "Simple balances first": four buckets are all the engine needs to run the
// projection. Each maps to ONE synthesized account with a FIXED id, so editing a
// balance is idempotent (upsert replaces by id — no duplicates if you re-walk),
// and a $0 bucket is removed. The rich holdings/ticker editor on /accounts stays
// available as opt-in detail; once a bucket is itemized there, this step shows it
// read-only so that data is never overwritten.
const GUIDED_BUCKETS: {
  key: string;
  id: string;
  kind: AccountKind;
  label: string;
  q: string;
  help: string;
  gains?: boolean;
}[] = [
  {
    key: "bucket-pretax",
    id: "guided-pretax",
    kind: "traditional_ira",
    label: "Pre-tax retirement",
    q: "How much is in pre-tax retirement accounts?",
    help: "Traditional IRA, 401(k), 403(b), or a rollover IRA — money you haven’t paid income tax on yet. Add them all into one total.",
  },
  {
    key: "bucket-roth",
    id: "guided-roth",
    kind: "roth_ira",
    label: "Roth",
    q: "How much is in Roth accounts?",
    help: "Roth IRA and Roth 401(k) — already taxed, so it grows and comes out completely tax-free.",
  },
  {
    key: "bucket-brokerage",
    id: "guided-brokerage",
    kind: "brokerage",
    label: "Brokerage",
    gains: true,
    q: "How much is in a regular brokerage account?",
    help: "An ordinary taxable investment account — not a retirement account. You owe tax on its dividends, and on the gain when you sell.",
  },
  {
    key: "bucket-cash",
    id: "guided-cash",
    kind: "cash",
    label: "Cash & savings",
    q: "How much is in cash, savings, or CDs?",
    help: "Bank savings, money-market, and CDs — money you could spend tomorrow.",
  },
];

/** Debounced dollar entry for a bucket step. Commits ~300ms after typing stops so
 *  the engine doesn't recompute on every keystroke. While the field is focused, an
 *  external value change won't yank what you're typing. */
function BucketInput({ value, onCommit, ariaLabel }: { value: number; onCommit: (n: number) => void; ariaLabel?: string }) {
  const [local, setLocal] = useState(value ? String(value) : "");
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setLocal(value ? String(value) : "");
  }, [value]);
  const n = Math.max(0, Number(local.replace(/[^0-9]/g, "")) || 0);
  const display = local ? Number(local).toLocaleString("en-US") : "";
  useEffect(() => {
    if (n === value) return;
    const t = setTimeout(() => onCommit(n), 300);
    return () => clearTimeout(t);
  }, [n, value, onCommit]);
  return (
    <div>
      <label className="field-focus flex items-center gap-2 rounded-2xl border border-border bg-background/50 px-4 py-3 focus-within:border-primary">
        <span className="text-2xl font-semibold text-foreground/65">$</span>
        <input
          inputMode="numeric"
          value={display}
          placeholder="0"
          aria-label={ariaLabel ?? "Balance"}
          onFocus={() => (focused.current = true)}
          onBlur={() => (focused.current = false)}
          onChange={(e) => setLocal(e.target.value.replace(/[^0-9]/g, ""))}
          className="tabular w-full bg-transparent text-2xl font-bold outline-none"
        />
      </label>
      <div className="mt-1 h-4 text-right text-[12px] text-foreground/65">{n > 0 ? moneyCompact(n) : ""}</div>
    </div>
  );
}

/** Compact labeled dollar field for the income questions — debounced like
 *  BucketInput but small enough to sit several to a step. */
function IncomeField({
  label,
  hint,
  value,
  onCommit,
  readOnly,
}: {
  label: string;
  hint?: string;
  value: number;
  onCommit: (n: number) => void;
  readOnly?: boolean;
}) {
  const [local, setLocal] = useState(value ? String(value) : "");
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setLocal(value ? String(value) : "");
  }, [value]);
  const n = Math.max(0, Number(local.replace(/[^0-9]/g, "")) || 0);
  const display = local ? Number(local).toLocaleString("en-US") : "";
  useEffect(() => {
    if (readOnly || n === value) return;
    const t = setTimeout(() => onCommit(n), 300);
    return () => clearTimeout(t);
  }, [n, value, onCommit, readOnly]);
  return (
    <div>
      <div className="text-[12px] font-medium text-foreground/70">{label}</div>
      <label
        className={`field-focus mt-1 flex items-center gap-1.5 rounded-xl border border-border px-3 py-2 ${readOnly ? "bg-foreground/[0.04]" : "bg-background/50 focus-within:border-primary"}`}
      >
        <span className="text-foreground/65">$</span>
        {readOnly ? (
          <span className="tabular w-full text-[14px] font-semibold text-foreground/70">{value ? value.toLocaleString("en-US") : "0"}</span>
        ) : (
          <input
            inputMode="numeric"
            value={display}
            placeholder="0"
            aria-label={label}
            onFocus={() => (focused.current = true)}
            onBlur={() => (focused.current = false)}
            onChange={(e) => setLocal(e.target.value.replace(/[^0-9]/g, ""))}
            className="tabular w-full bg-transparent text-[14px] font-semibold outline-none"
          />
        )}
        <span className="shrink-0 text-[11px] text-foreground/65">/yr</span>
      </label>
      {hint && <p className="mt-0.5 text-[10px] leading-snug text-foreground/65">{hint}</p>}
    </div>
  );
}

const STREAM_KIND_META: Record<OtherIncomeStream["kind"], { label: string; icon: string; hint: string }> = {
  rental: { label: "Rental property", icon: "🏠", hint: "Net rent after expenses. Taxed as regular income (federal + Illinois) and counts for the 3.8% investment-income tax." },
  annuity: { label: "Annuity", icon: "📜", hint: "Taxed like your pension — Illinois exempts it as retirement income." },
  other: { label: "Other income", icon: "💵", hint: "Royalties, a note someone pays you, misc. — taxed as regular income (federal + Illinois)." },
};

/** Editor for the recurring other-income streams (rental / annuity / other) —
 *  the guided home for income beyond the single pension field. Part-time WORK
 *  belongs on the "Still working?" step, where payroll tax and the Social
 *  Security earnings test apply. */
function StreamsEditor({
  streams,
  onChange,
  readOnly,
  year,
}: {
  streams: OtherIncomeStream[];
  onChange: (next: OtherIncomeStream[]) => void;
  readOnly?: boolean;
  year: number;
}) {
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState<OtherIncomeStream>({ id: "", kind: "rental", annual: 0 });
  const patch = (id: string, p: Partial<OtherIncomeStream>) => onChange(streams.map((s) => (s.id === id ? { ...s, ...p } : s)));
  const untilOptions = [undefined, ...Array.from({ length: 30 }, (_, i) => year + 1 + i)];
  return (
    <div className="rounded-2xl border border-border p-3">
      <div className="text-[13px] font-semibold">Rental, annuity, or other recurring income</div>
      <p className="mt-1 text-[11px] leading-snug text-foreground/65">
        Money that arrives on its own each year. <strong>Part-time work goes on the &ldquo;Still working?&rdquo;
        step</strong> — Social Security treats a paycheck differently.
      </p>
      {streams.length > 0 && (
        <div className="mt-2 space-y-2">
          {streams.map((s) => (
            <div key={s.id} className="rounded-xl border border-border/70 p-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0 text-[13px] font-semibold">
                  <span aria-hidden>{STREAM_KIND_META[s.kind].icon}</span> {s.label || STREAM_KIND_META[s.kind].label}
                  <span className="ml-2 tabular font-bold text-primary">{money(s.annual)}/yr</span>
                </div>
                {!readOnly && (
                  <button onClick={() => onChange(streams.filter((x) => x.id !== s.id))} className="press shrink-0 text-[12px] font-medium text-tax">
                    Remove
                  </button>
                )}
              </div>
              <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-foreground/65">
                {readOnly ? (
                  <span>
                    {s.colaAdjusted ? "grows with inflation" : "flat amount"} · {s.endYear ? `through ${s.endYear}` : "for life"}
                  </span>
                ) : (
                  <>
                    <button
                      onClick={() => patch(s.id, { colaAdjusted: !s.colaAdjusted || undefined })}
                      className={`press rounded-lg border px-2 py-1 ${s.colaAdjusted ? "border-primary bg-primary/10 text-primary" : "border-border text-foreground/65"}`}
                    >
                      {s.colaAdjusted ? "✓ grows with inflation" : "flat (no inflation raises)"}
                    </button>
                    <label className="flex items-center gap-1">
                      until
                      <select
                        value={s.endYear ?? ""}
                        onChange={(e) => patch(s.id, { endYear: e.target.value ? Number(e.target.value) : undefined })}
                        className="field-focus rounded-lg border border-border bg-background px-1.5 py-1 text-[11px]"
                        aria-label={`${s.label || STREAM_KIND_META[s.kind].label} last year`}
                      >
                        {untilOptions.map((y) => (
                          <option key={y ?? "life"} value={y ?? ""}>
                            {y ?? "for life"}
                          </option>
                        ))}
                      </select>
                    </label>
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
      {!readOnly &&
        (adding ? (
          <div className="mt-2 rounded-xl border border-primary/40 p-2.5">
            <div className="grid grid-cols-3 gap-1.5">
              {(Object.keys(STREAM_KIND_META) as OtherIncomeStream["kind"][]).map((k) => (
                <button
                  key={k}
                  onClick={() => setDraft({ ...draft, kind: k })}
                  className={`press rounded-xl border px-2 py-1.5 text-[12px] ${draft.kind === k ? "border-primary bg-primary/10 font-semibold text-primary" : "border-border text-foreground/65"}`}
                >
                  {STREAM_KIND_META[k].icon} {STREAM_KIND_META[k].label}
                </button>
              ))}
            </div>
            <p className="mt-1.5 text-[11px] leading-snug text-foreground/65">{STREAM_KIND_META[draft.kind].hint}</p>
            <div className="mt-2">
              <IncomeField
                label="Amount per year (before tax)"
                value={Math.round(draft.annual)}
                onCommit={(v) => setDraft((d) => ({ ...d, annual: v }))}
              />
            </div>
            <div className="mt-2 flex gap-2">
              <button
                onClick={() => {
                  if (draft.annual > 0) onChange([...streams, { ...draft, id: `oi-${Date.now()}` }]);
                  setDraft({ id: "", kind: "rental", annual: 0 });
                  setAdding(false);
                }}
                disabled={draft.annual <= 0}
                className={`press rounded-xl px-3 py-1.5 text-[12px] font-semibold ${draft.annual > 0 ? "bg-primary text-background" : "bg-foreground/10 text-foreground/65"}`}
              >
                Add it
              </button>
              <button onClick={() => setAdding(false)} className="press rounded-xl border border-border px-3 py-1.5 text-[12px] text-foreground/65">
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <button onClick={() => setAdding(true)} className="press mt-2 w-full rounded-xl border border-dashed border-border py-2 text-[12px] font-medium text-foreground/65">
            ＋ Add rental, annuity, or other income
          </button>
        ))}
    </div>
  );
}

const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/**
 * The per-person cards below (BirthRow / WorkCard / ClaimPicker) are HOISTED to
 * module scope on purpose. GuidedPlan re-renders constantly — Monte-Carlo workers
 * resolving, deferred values catching up — and a component defined inside a step's
 * render closure gets a brand-new function identity every time, so React unmounts
 * and remounts its whole subtree. A text field inside such a subtree loses focus
 * after a single keystroke (the "type one digit and it kicks me out" bug). Stable
 * top-level identities fix that; the household + updater come in as props.
 */

/** Birth-year row for the "About you" step. */
/** "You haven't chosen this yet": the app never decides for the user, so a
 *  step whose value is still the starting assumption says so, with a button
 *  to choose that value (or tap another option above). */
function NotChosen({ assumed, onChoose, className = "mt-3" }: { assumed: ReactNode; onChoose: () => void; className?: string }) {
  return (
    <div className={`${className} rounded-xl border border-accent/40 bg-accent/10 px-3 py-2 text-[12.5px] leading-relaxed text-foreground/80`}>
      You haven&apos;t chosen this yet. Until you do, the numbers assume <strong>{assumed}</strong>, as an assumption, not
      a recommendation.
      <div className="mt-1.5">
        <button onClick={onChoose} className="press rounded-full bg-primary px-3 py-1 text-[12px] font-semibold text-white">
          Choose this
        </button>
        <span className="ml-2 text-[11.5px] text-foreground/60">or pick another option above.</span>
      </div>
    </div>
  );
}

function BirthRow({ who, household, updateHousehold, year }: { who: "self" | "spouse"; household: Household; updateHousehold: (p: Partial<Household>) => void; year: number }) {
  const p = household[who];
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-2xl border border-border p-3">
      <div className="min-w-0">
        <div className="text-[14px] font-semibold">{p.label || (who === "self" ? "You" : "Spouse")}</div>
        <div className="mt-0.5 text-[11px] text-foreground/65">Born {p.birthMonth ? `${MONTH_NAMES[p.birthMonth - 1]} ` : ""}{p.birthYear} · age {year - p.birthYear} this year</div>
      </div>
      <label className="flex shrink-0 items-center gap-2">
        <span className="text-[11px] text-foreground/65">Born</span>
        <select
          value={p.birthMonth ?? ""}
          aria-label={`${p.label || who} birth month`}
          onChange={(e) => updateHousehold({ [who]: { ...p, birthMonth: e.target.value ? Number(e.target.value) : undefined } } as never)}
          className="rounded-lg border border-border bg-transparent px-1.5 py-1 text-[13px]"
        >
          <option value="">Month…</option>
          {MONTH_NAMES.map((m, i) => (
            <option key={m} value={i + 1}>
              {m.slice(0, 3)}
            </option>
          ))}
        </select>
        <YearField
          value={p.birthYear}
          ariaLabel={`${p.label || who} birth year`}
          min={year - 100}
          max={year - 18}
          labelFor={(y) => `${y} — age ${year - y}`}
          onChange={(v) => updateHousehold({ [who]: { ...p, birthYear: v } } as never)}
          className="w-40"
        />
      </label>
    </div>
  );
}

/** Work & earned-income card for the "Still working?" step — covers a mid-year
 *  retirement (stop month + this-year override), W-2 vs self-employed, and the
 *  full-year rate used for later years. */
function WorkCard({ who, household, updateHousehold, year }: { who: "self" | "spouse"; household: Household; updateHousehold: (p: Partial<Household>) => void; year: number }) {
  const p = household[who];
  const w = p.work;
  const setWork = (next: WorkIncome | undefined) => updateHousehold({ [who]: { ...p, work: next } } as never);
  const stopDefault = Math.min(year + 15, Math.max(year, household.retirementYear ?? year));
  const stopYear = Math.min(year + 15, Math.max(year, w?.lastWorkYear ?? stopDefault));
  const stopMonth = Math.min(12, Math.max(1, w?.lastWorkMonth ?? 12));
  const planned = w ? wageForYear(p, household, year) : 0;
  const working = !!w && w.annualWages >= 0;
  return (
    <div className="rounded-2xl border border-border p-3">
      <div className="flex items-center justify-between gap-2">
        <div className="text-[14px] font-semibold">{p.label || (who === "self" ? "You" : "Spouse")}</div>
        <div className="grid grid-cols-2 gap-1.5">
          {[
            { on: !working, label: "Not working" },
            { on: working, label: "Working" },
          ].map((o) => (
            <button
              key={o.label}
              onClick={() =>
                o.label === "Not working"
                  ? setWork(undefined)
                  : !working && setWork({ annualWages: 0, lastWorkYear: stopDefault, lastWorkMonth: 12 })
              }
              className={`press rounded-xl border px-3 py-1.5 text-[12px] ${o.on ? "border-primary bg-primary/10 font-semibold text-primary" : "border-border text-foreground/65"}`}
            >
              {o.label}
            </button>
          ))}
        </div>
      </div>
      {working && w && (
        <div className="mt-3 space-y-3">
          <IncomeField
            label="Gross pay per year (before tax)"
            hint="Your full-year rate — we handle the stop-date math below."
            value={Math.round(w.annualWages || 0)}
            onCommit={(v) => setWork({ ...w, annualWages: v })}
          />
          <div>
            <div className="mb-1 text-[12px] font-medium text-foreground/65">Working until</div>
            <div className="grid grid-cols-2 gap-2">
              <select
                aria-label={`${p.label || who} last month of work`}
                value={stopMonth}
                onChange={(e) => setWork({ ...w, lastWorkMonth: Number(e.target.value) })}
                className="field-focus rounded-xl border border-border bg-background px-2.5 py-2 text-[13px] focus:border-primary"
              >
                {MONTH_NAMES.map((m, i) => (
                  <option key={m} value={i + 1}>
                    end of {m}
                  </option>
                ))}
              </select>
              <select
                aria-label={`${p.label || who} last year of work`}
                value={stopYear}
                onChange={(e) => setWork({ ...w, lastWorkYear: Number(e.target.value) })}
                className="field-focus rounded-xl border border-border bg-background px-2.5 py-2 text-[13px] focus:border-primary"
              >
                {Array.from({ length: 16 }, (_, i) => year + i).map((y) => (
                  <option key={y} value={y}>
                    {y} (age {y - p.birthYear})
                  </option>
                ))}
              </select>
            </div>
            <p className="mt-1 text-[11px] leading-snug text-foreground/65">
              Already retired this year? Pick the month you stopped — the plan counts the pay you{" "}
              <strong>already earned</strong> in {year}{" "}(it&apos;s on this year&apos;s tax return either way).
            </p>
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            {[
              { se: false, label: "W-2 job" },
              { se: true, label: "Self-employed" },
            ].map((o) => (
              <button
                key={o.label}
                onClick={() => setWork({ ...w, selfEmployed: o.se || undefined })}
                className={`press rounded-xl border px-3 py-1.5 text-[12px] ${!!w.selfEmployed === o.se ? "border-primary bg-primary/10 font-semibold text-primary" : "border-border text-foreground/65"}`}
              >
                {o.label}
              </button>
            ))}
          </div>
          <Collapsible title={`Earning a different amount in ${year}? (bonus, severance, partial year)`}>
            <IncomeField
              label={`Total you'll actually earn in ${year}`}
              hint={`Overrides our ${year} estimate only — later years still use your annual pay.`}
              value={Math.round(w.thisYearWages ?? 0)}
              onCommit={(v) => setWork({ ...w, thisYearWages: v > 0 ? v : undefined })}
            />
          </Collapsible>
          {w.annualWages > 0 && (
            <p className="rounded-xl bg-primary/5 px-3 py-2 text-[13px] leading-snug text-foreground/70">
              In the plan: <strong>{money(planned)}</strong> of {year} pay
              {stopYear > year ? (
                <> — continuing through {MONTH_NAMES[stopMonth - 1]} {stopYear}.</>
              ) : (
                <> — stopping {MONTH_NAMES[stopMonth - 1] === "December" ? `at year-end ${year}` : `end of ${MONTH_NAMES[stopMonth - 1]} ${year}`}.</>
              )}{" "}
              It covers spending first, so you draw less from savings — and it&apos;s taxed like a paycheck
              (Illinois included), unlike your retirement income.
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/** The spousal benefit this person gets on the other's record, if any. */
function SpousalNote({ who, household }: { who: "self" | "spouse"; household: Household }) {
  const t = fullBenefit(household, who).topUp;
  if (!t) return null;
  const n = household[who].label || (who === "self" ? "You" : "Your spouse");
  const w = household[t.worker].label || (t.worker === "self" ? "you" : "your spouse");
  return (
    <div className="mt-2 rounded-xl bg-ss/5 px-2.5 py-2 text-[12px] leading-snug text-foreground/75">
      {t.own > 0.5 ? "Includes" : "This is"} a <strong>spousal benefit</strong> of about <strong>{money(Math.round(t.annual / 12))} a month</strong>{" "}
      on {w === "you" ? "your" : `${w}'s`} record, which starts {t.startYear < new Date().getFullYear() ? "once both have claimed" : `in ${t.startYear}, once both have claimed`}.
      <Info q="How is that figured?" sources={[SOURCES.ssSpousal]}>
        Social Security tops {n === "You" ? "you" : n} up to half of the other spouse&apos;s full-retirement amount:{" "}
        {money(Math.round(t.half / 12))} a month{t.own > 0.5 ? <>, less {money(Math.round(t.own / 12))} of their own = {money(Math.round(t.full / 12))}</> : null}.
        {t.factor < 1 ? <> Starting at {t.startAge}, before full retirement age, cuts it to {Math.round(t.factor * 1000) / 10}% of that.</> : <> It doesn&apos;t grow by waiting past full retirement age.</>}{" "}
        Enter only each person&apos;s own benefit above. The plan adds this part.
      </Info>
    </div>
  );
}

/** Social Security claim-age + benefit-amount card for the "when to claim" step. */
function ClaimPicker({ who, household, updateHousehold, onDecide }: { who: "self" | "spouse"; household: Household; updateHousehold: (p: Partial<Household>) => void; onDecide?: () => void }) {
  const p = household[who];
  const fra = Math.round(fullRetirementAge(p.birthYear));
  // Every claim age 62–70 — the old three-preset picker couldn't express "claim
  // at 65" at all. FRA keeps its ★.
  const ages = [62, 63, 64, 65, 66, 67, 68, 69, 70];
  return (
    <div className="rounded-2xl border border-border p-3">
      <div className="flex items-center justify-between gap-2">
        <div>
          <div className="text-[14px] font-semibold">{p.label || (who === "self" ? "You" : "Spouse")}</div>
          <div className="text-[11px] text-foreground/65">Full retirement age {fra}</div>
        </div>
        {/* The user's OWN benefit — we can't know it, so let them enter it. This
            is the full (FRA) monthly amount from their SSA statement; the buttons
            below adjust it for the claim age. */}
        <label className="field-focus flex items-center gap-1 rounded-xl border border-border bg-background/50 px-2.5 py-1.5 focus-within:border-primary">
          <span className="text-foreground/65">$</span>
          <input
            inputMode="numeric"
            aria-label={`${p.label || who} full monthly Social Security benefit at age ${fra}`}
            value={p.socialSecurityAnnual ? String(Math.round(p.socialSecurityAnnual / 12)) : ""}
            placeholder="0"
            onChange={(e) => {
              const v = Math.max(0, Number(e.target.value.replace(/[^0-9]/g, "")) || 0);
              updateHousehold({ [who]: { ...p, socialSecurityAnnual: v * 12 } } as never);
            }}
            className="tabular w-16 bg-transparent text-right text-[14px] font-semibold outline-none"
          />
          <span className="text-[11px] text-foreground/65">/mo</span>
        </label>
      </div>
      <p className="mt-1 text-[10px] leading-snug text-foreground/65">
        Your <strong>full benefit at {fra}</strong> (from your SSA statement). The buttons below adjust it for when you claim.
      </p>
      {p.socialSecurityAnnual / 12 > 5_500 && (
        <p className="mt-1 rounded-lg bg-tax/10 px-2 py-1 text-[13px] leading-snug text-tax">
          That&apos;s above the largest possible Social Security check (~$5,200/mo in 2026) — double-check
          your statement. Enter the <strong>monthly</strong> amount, not yearly.
        </p>
      )}
      <div className="mt-2 grid grid-cols-3 gap-2">
        {ages.map((a) => {
          const on = p.ssClaimAge === a;
          return (
            <button
              key={a}
              onClick={() => {
                updateHousehold({ [who]: { ...p, ssClaimAge: a } } as never);
                onDecide?.();
              }}
              className={`press rounded-xl border py-1.5 ${on ? "border-primary bg-primary/10" : "border-border"}`}
            >
              <div className={`text-[13px] font-bold ${on ? "text-primary" : ""}`}>
                {a}{a === fra ? " ★" : ""}
              </div>
              <div className="text-[10px] text-foreground/65">{moneyCompact(fullBenefit({ ...household, [who]: { ...p, ssClaimAge: a } }, who).total)}/yr</div>
            </button>
          );
        })}
      </div>
      <SpousalNote who={who} household={household} />
      {p.socialSecurityAnnual > 0 &&
        (() => {
          // The claim year only pays from the first check on (see ssChecksInYear).
          const claimYear = p.birthYear + p.ssClaimAge;
          const nowYear = new Date().getFullYear();
          if (claimYear < nowYear) return null;
          const annual = adjustedAnnualBenefit(p.socialSecurityAnnual, p.birthYear, p.ssClaimAge);
          const fm = ssFirstCheckMonth(p);
          const n = ssChecksInYear(p, claimYear);
          const known = p.ssFirstCheck?.year === claimYear;
          const first = fm > 12 ? `January ${claimYear + 1}` : `${MONTH_NAMES[fm - 1]} ${claimYear}`;
          return (
            <div className="mt-2 rounded-xl bg-foreground/[0.03] px-2.5 py-2 text-[12px] leading-snug text-foreground/75">
              First check {known ? "" : "about "}
              <strong>{first}</strong>, so {claimYear} gets <strong>{n} of 12</strong> monthly checks (about{" "}
              {money((annual * n) / 12)}); every year after gets all 12.
              {!known && p.birthMonth == null && (
                <> This assumes a mid-year birthday; add the birth month on the &ldquo;About you&rdquo; step for the exact count.</>
              )}
              {!known && p.birthMonth != null && (
                <> Checks arrive the month after the month they&apos;re for{p.ssClaimAge <= 62 ? ", and at 62 the first one is for the month after your birthday" : ""}.</>
              )}
              <label className="mt-1.5 flex flex-wrap items-center gap-1.5">
                <span>Know exactly when the first check comes?</span>
                <select
                  value={known ? p.ssFirstCheck!.month : ""}
                  aria-label={`${p.label || who} first Social Security check month`}
                  onChange={(e) =>
                    updateHousehold({
                      [who]: { ...p, ssFirstCheck: e.target.value ? { year: claimYear, month: Number(e.target.value) } : undefined },
                    } as never)
                  }
                  className="rounded-lg border border-border bg-transparent px-1.5 py-0.5 text-[12px]"
                >
                  <option value="">Estimate from birthday</option>
                  {MONTH_NAMES.map((m, i) => (
                    <option key={m} value={i + 1}>
                      {m} {claimYear}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          );
        })()}
      {(() => {
        // Earnings-test heads-up: claiming before FRA while this person still has
        // wages in the claim year. Dollars come from the SAME helper the engine
        // uses (one number, one source).
        const fraExact = fullRetirementAge(p.birthYear);
        const claimYear = p.birthYear + p.ssClaimAge;
        const wageAtClaim = wageForYear(p, household, claimYear);
        if (p.ssClaimAge >= fraExact || wageAtClaim <= 0 || p.socialSecurityAnnual <= 0) return null;
        const et = earningsTestWithholding({
          grossBenefit: adjustedAnnualBenefit(p.socialSecurityAnnual, p.birthYear, p.ssClaimAge),
          earnings: wageAtClaim,
          birthYear: p.birthYear,
          year: claimYear,
          monthsWorked: monthsWorkedInYear(p, household, claimYear) || 12,
        });
        if (et.withheld < 100) return null;
        return (
          <div className="mt-2 rounded-xl border border-tax/30 bg-tax/5 p-2.5 text-[13px] leading-snug text-foreground/75">
            <span aria-hidden>⚠️</span> <strong>Still working at {p.ssClaimAge}?</strong> Because{" "}
            {p.label || (who === "self" ? "you" : "your spouse")} would earn about{" "}
            {moneyCompact(wageAtClaim)} that year, Social Security would hold back roughly{" "}
            <strong>{moneyCompact(et.withheld)}</strong> of the {moneyCompact(et.payable + et.withheld)} benefit
            under the <em>earnings test</em>{" "}— every year until full retirement age. It isn&apos;t lost (it
            comes back later as a permanently larger check), but claiming this early while working rarely
            pays. The projection prices all of this in.
            <Info q="How the earnings test works" sources={[SOURCES.ssEarningsTest]}>
              Claim before your full retirement age while earning a paycheck and SSA withholds{" "}
              <strong>$1 of benefits for every $2</strong>{" "}you earn over an annual allowance (about $24,480 in
              2026). In the calendar year you reach full retirement age the allowance jumps (about $65,160)
              and only $1 per $3 is withheld — and from your FRA month on there&apos;s no limit at all. In
              your first retirement year, a monthly rule protects the checks for the months after you stop.
              The withheld months aren&apos;t forfeited: at full retirement age SSA recalculates your benefit
              as if you&apos;d claimed that many months later, permanently raising the check. Only wages and
              self-employment earnings count — never pensions, withdrawals, or investment income.
            </Info>
          </div>
        );
      })()}
    </div>
  );
}

export function GuidedPlan({ onSeeDetails }: { onSeeDetails: () => void }) {
  const { household, settings, updateSettings, updateHousehold, upsertAccount, removeAccount, mode, setMode, newExample } = useStore();
  const year = useMemo(() => new Date().getFullYear(), []);
  const [step, setStep] = useState(0);
  const [dir, setDir] = useState<"fwd" | "back">("fwd");
  const [, startTransition] = useTransition();
  const router = useRouter();
  const searchParams = useSearchParams();
  const seededRef = useRef(false);
  // Today's market conditions (cached, privacy-safe) — frames the rollover step.
  const marketPulse = useMarketPulse();

  // Step navigation: remember direction so the slide goes the way you're moving.
  const go = (next: number) => {
    const clamped = Math.max(0, Math.min(next, 99));
    setDir(clamped >= step ? "fwd" : "back");
    setStep(clamped);
  };
  // Jump to a step by key (for "Change →" links that point back to a decision).
  const goKey = (key: string) => {
    const i = steps.findIndex((x) => x.key === key);
    if (i >= 0) go(i);
  };
  // Always land at the TOP of each new step (desktop AND mobile) — run it AFTER the
  // new step renders, instantly, and cover whichever element is the scroller. Doing
  // it in the click handler (pre-render) or with smooth behavior let the slide
  // animation/layout shift cancel it, so on desktop you'd stay scrolled down.
  useEffect(() => {
    if (typeof window === "undefined") return;
    window.scrollTo({ top: 0, behavior: "auto" });
    document.documentElement.scrollTop = 0;
    document.body.scrollTop = 0;
  }, [step]);

  // Spending slider tracks at 60fps on LOCAL state; the (heavy) recompute is
  // committed to the store only ~250ms after you stop dragging — so a drag does
  // zero lifetime-projection work per frame.
  const [localSpend, setLocalSpend] = useState(household.annualSpending);
  useEffect(() => setLocalSpend(household.annualSpending), [household.annualSpending]);
  useEffect(() => {
    if (localSpend === household.annualSpending) return;
    const t = setTimeout(() => updateHousehold({ annualSpending: localSpend }), 250);
    return () => clearTimeout(t);
  }, [localSpend, household.annualSpending, updateHousehold]);

  // The one builder (lib/planContext) — the same assumptions every screen uses.
  const activeAssumptions = useMemo(() => activeAssumptionsOf(settings), [settings]);
  const proj = useMemo(() => projectLifetime(household, activeAssumptions), [household, activeAssumptions]);
  // Filing status for THIS year's single-year planner. The app's "no spouse"
  // sentinel is spouse.birthYear <= 1900 (matches lib/goals + lib/projection); a
  // real spouse → married-filing-jointly, otherwise single. This drives the right
  // tax brackets AND the right IRMAA tiers (the joint thresholds are double the
  // single ones), so a couple is read against the MFJ tables and a single person
  // against the single tables.
  const filingStatus: FilingStatus = household.spouse && household.spouse.birthYear > 1900 ? "mfj" : "single";
  // The user's own conversion choice for THIS year (custom amount or skip). A
  // pick from an earlier year has lapsed, so a new year starts from the plan's
  // recommendation and the user chooses again.
  const thisYearPick = conversionPickFor(settings, year);
  const plan = useMemo(
    () => yearPlanFor(household, settings, year, { futureRate: proj.futureRate }),
    [household, settings, proj.futureRate, year],
  );
  // Same year WITHOUT the rollover — its ordinary taxable income is the spending-
  // and-other-income "base" that fills the low brackets before any conversion. The
  // bracket ladder uses it to split each bracket into the part your spending fills
  // vs. the part the rollover tops off. (Gross conversion can't be subtracted from
  // taxable income directly — the standard deduction sits between them.)
  const planNoConv = useMemo(
    () => planYear(household, { ...yearPlanParams(household, settings, year), conversion: null }),
    [household, settings, year],
  );
  // The worst future RMD-era marginal rate, computed independently of whether the
  // rollover is currently ON — proj.futureRate is only populated when conversions
  // are active, so the rollover-confirmation step needs a toggle-independent value
  // to size the recommended rollover it previews. Reuses proj's value when it's
  // available; otherwise derives it from a no-conversion baseline (same formula).
  const futureRateStable = useMemo(() => {
    if (proj.futureRate > 0) return proj.futureRate;
    const baseline = projectLifetime(household, { ...activeAssumptions, strategy: "conventional", convert: null, returnFor: null });
    return baseline.rows.reduce((m, r) => (r.rmd > 0 ? Math.max(m, r.effMarginalRate) : m), 0);
  }, [proj.futureRate, household, activeAssumptions]);
  // Same year WITH the recommended rollover — used by the rollover-confirmation step
  // to show the build-up (spending → + rollover → total) and the IRMAA before/after,
  // regardless of whether the rollover is currently toggled on. When it IS on this
  // equals the active `plan`.
  const planRec = useMemo(
    () =>
      settings.useConversions && thisYearPick == null
        ? plan
        : yearPlanFor(household, { ...settings, ...NO_CONVERSION_EDITS, useConversions: true }, year, { futureRate: futureRateStable }),
    [settings, thisYearPick, plan, household, futureRateStable, year],
  );
  // The conversion amount the user is looking at on the confirmation step: their
  // own pick while dragging (live, before it's committed) or saved, else the
  // recommendation. Committed to settings on a short debounce, like spending.
  const recConvAmt = Math.round(planRec.conversion);
  // The bracket the RECOMMENDED conversions actually stop at. In "recommended"
  // mode the optimizer fills to whichever is lower: the top of the comfort
  // bracket (bracketTarget) or the floor of the bracket your future RMDs land in
  // (rate arbitrage). Text that names "the bracket we fill" must use this, not
  // bracketTarget alone. (Medicare cliffs can trim it further in a given year.)
  const smoothCapRate = useMemo(() => {
    if (settings.convertMode === "fillBracket") return settings.bracketTarget;
    const arbTop = arbitrageCeiling(futureRateStable, filingStatus);
    const capTop = Math.min(arbTop, ordinaryBracketCeiling(settings.bracketTarget, filingStatus));
    const br = FILING_CONSTANTS[filingStatus].ordinary;
    const hit = [...br].reverse().find((b) => b.upTo <= capTop + 1);
    return hit ? hit.rate : br[0].rate;
  }, [settings.convertMode, settings.bracketTarget, futureRateStable, filingStatus]);
  const pretaxBalance = useMemo(
    () => household.accounts.filter((a) => bucketOf(a.kind) === "pretax").reduce((t, a) => t + a.balance, 0),
    [household],
  );
  const savedCustomConv = settings.useConversions && thisYearPick && !thisYearPick.skipped ? thisYearPick.amount : null;
  const [localConv, setLocalConv] = useState<number | null>(savedCustomConv);
  useEffect(() => setLocalConv(savedCustomConv), [savedCustomConv]);
  useEffect(() => {
    if (localConv === savedCustomConv || localConv == null) return;
    const t = setTimeout(() => {
      updateSettings(setConversionYears(settings, { [year]: localConv }));
    }, 250);
    return () => clearTimeout(t);
  }, [localConv, savedCustomConv, year, updateSettings, settings]);
  // Same year WITH the conversion being shown (custom pick, or the recommendation).
  const planWithRoll = useMemo(
    () =>
      localConv == null
        ? planRec
        : savedCustomConv === localConv
          ? plan
          : planYear(household, { ...yearPlanParams(household, settings, year), conversion: { mode: "fixed", amount: localConv } }),
    [localConv, planRec, plan, household, savedCustomConv, settings, year],
  );
  // The cash & brokerage accounts that could pay a conversion's tax, and the
  // user's own pick of them (in order). Until they pick, every one is allowed,
  // savings first — the same order the "savings, then brokerage" option uses.
  const taxPayableAccounts = useMemo(
    () =>
      household.accounts
        .filter((a) => bucketOf(a.kind) === "taxable")
        .sort((a, b) => (a.kind === "cash" ? 0 : 1) - (b.kind === "cash" ? 0 : 1)),
    [household.accounts],
  );
  // The FUTURE-YEARS method's accounts (in order, for "your own split"): the
  // forecast uses them for every year not yet confirmed.
  const cleanPicks = useCallback(
    (list: ConversionTaxPick[] | undefined): ConversionTaxPick[] => {
      const ids = new Set([...taxPayableAccounts.map((a) => a.id), WITHHOLD_PICK]);
      return list
        ? normalizeTaxPicks(list).filter((p) => ids.has(p.id))
        : taxPayableAccounts.map((a) => ({ id: a.id, mode: "rest" as const, value: 0 }));
    },
    [taxPayableAccounts],
  );
  const taxAccountsList = useMemo(() => cleanPicks(settings.conversionTaxAccounts), [cleanPicks, settings.conversionTaxAccounts]);
  // THIS year's own split: the one confirmed for this year, else the method the forecast assumes.
  const yearTaxPlan = settings.conversionTaxPlans?.[String(year)];
  const yearPicks = useMemo(
    () => (yearTaxPlan?.accounts ? cleanPicks(yearTaxPlan.accounts) : taxAccountsList),
    [cleanPicks, yearTaxPlan, taxAccountsList],
  );
  // The tax-payment step: THIS year's conversion paid each way (where every
  // dollar comes from, what lands in the Roth), so the options show their real
  // split, not a description.
  const taxSourceYear = useMemo(() => {
    const amount = plan.conversion > 1 ? plan.conversion : planWithRoll.conversion;
    const mk = (s: ConversionTaxSource) =>
      planYear(household, {
        ...yearPlanParams(household, settings, year),
        conversionTaxSource: s,
        conversionTaxAccounts: yearPicks,
        conversion: amount > 1 ? { mode: "fixed", amount } : null,
      });
    return { amount, outside: mk("outside"), cash: mk("cash"), withhold: mk("withhold"), accounts: mk("accounts") };
  }, [plan.conversion, planWithRoll.conversion, household, settings, year, yearPicks]);
  // The two heaviest computations (a 150-sim Monte Carlo and the 7-config plan
  // grid) run off DEFERRED inputs at low priority, so they catch up a beat after
  // a drag/goal change without ever blocking the slider, buttons, or animations.
  const dHousehold = useDeferredValue(household);
  const dAssumptions = useDeferredValue(activeAssumptions);
  // Run the 300-sim confidence on the Web Worker so it never blocks the walkthrough
  // (this is the primary phone surface). Keyed on the deferred values so it lags
  // smoothly behind a drag/goal change rather than firing on every keystroke.
  const [confidence, setConfidence] = useState<MonteCarloResult | null>(null);
  // The spending level the current `confidence` was computed at — so the spend
  // step can tell whether the (lagging) Monte-Carlo band still matches the slider,
  // and show "updating…" rather than a stale number that contradicts the live
  // sweep verdict right above it.
  const [confidenceSpend, setConfidenceSpend] = useState<number | null>(null);
  useEffect(() => {
    let cancelled = false;
    computeMonteCarlo({
      kind: "mc",
      household: dHousehold,
      assumptions: dAssumptions,
      model: returnModel(dHousehold.accounts),
      runs: 300,
    }).then((res) => {
      if (!cancelled) {
        setConfidence(res);
        setConfidenceSpend(dHousehold.annualSpending);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [dHousehold, dAssumptions]);
  // The ONE app-wide "safe to spend" number (same helper + inputs as the Plan tab's
  // SpendingOddsCard: paired 1,000-run Monte Carlo, default seed, >= 90%, SAFE_LINE). It does not
  // depend on the slider, so it is debounced and keyed on everything EXCEPT spending;
  // the base level is read from a ref at run time so a slider commit never re-runs it.
  const safeBaseRef = useRef(household.annualSpending);
  safeBaseRef.current = household.annualSpending;
  const [safeSpend, setSafeSpend] = useState<{ safe: number | null; atLeast: boolean } | null>(null);
  // "Keep your balance" (same Monte Carlo, run lazily after the safe result, reusing its levels).
  // undefined = still working; null = could not run. Same deps as the safe search: never the slider.
  const [keepBal, setKeepBal] = useState<KeepBalanceResult | null | undefined>(undefined);
  useEffect(() => {
    let cancelled = false;
    setSafeSpend(null);
    setKeepBal(undefined);
    const t = setTimeout(() => {
      const hh = { ...household, annualSpending: safeBaseRef.current };
      const levels: LevelCache = new Map();
      safeSpendFor(hh, settings, recordLevels(levels))
        .then((out) => {
          if (cancelled) return;
          setSafeSpend({ safe: out.safe, atLeast: out.atLeast });
          return keepBalanceFor(hh, settings, levels)
            .then((k) => {
              if (!cancelled) setKeepBal(k);
            })
            .catch(() => {
              if (!cancelled) setKeepBal(null);
            });
        })
        .catch(() => {
          if (!cancelled) {
            setSafeSpend({ safe: null, atLeast: false });
            setKeepBal(null);
          }
        });
    }, 600);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    household.accounts, household.self, household.spouse, household.pensionAnnual, household.otherIncome,
    household.brokerageDividendsAnnual, household.ordinaryDividendsAnnual, household.taxableInterestAnnual,
    household.taxExemptInterestAnnual, household.state, household.priorMagi, activeAssumptions,
  ]);
  // The recommended plan — the SAME one the Plan and Compare tabs show (see
  // components/useRecommendation). It is chosen at the ACTUAL spending, but that
  // spending is held fixed while the user is on the spending step, so dragging the
  // slider never re-optimizes the whole plan mid-drag (which made this year's
  // tax/Medicare read-outs lurch). It updates once they move on.
  const [onSpendStep, setOnSpendStep] = useState(false);
  const [planSpend, setPlanSpend] = useState(household.annualSpending);
  useEffect(() => {
    if (!onSpendStep) setPlanSpend(household.annualSpending);
  }, [onSpendStep, household.annualSpending]);
  // The household's stock/bond/cash mix + the return cards derived from it —
  // the markets step renders these instead of hardcoded rates.
  const rmLive = useMemo(() => returnModel(household.accounts), [household.accounts]);
  const recState = useRecommendation(household, settings, { spend: planSpend });
  const { rec, finalists, mostMoney, mmFresh, recHousehold, inputs } = recState;
  const dRecHousehold = useDeferredValue(recHousehold);

  // What plan EACH goal would pick — so the goal step can show the tradeoff (or
  // reassure when all three agree). Deferred + display-only, and run in LIGHT mode
  // (no claim-age / window search — those are only needed for the active plan), so
  // three goals never trigger three heavy searches.
  const LIGHT = { searchWindow: false, optimizeClaimAge: false } as const;
  const recAll = useMemo(
    () => ({
      maxCapital: recommendPlan(dRecHousehold, inputs, "maxCapital", LIGHT).best.config,
      lowestTax: recommendPlan(dRecHousehold, inputs, "lowestTax", LIGHT).best.config,
      lowestRate: recommendPlan(dRecHousehold, inputs, "lowestRate", LIGHT).best.config,
    }),
    [dRecHousehold, inputs], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const goalsAgree =
    configMatches(recAll.maxCapital, recAll.lowestTax) && configMatches(recAll.maxCapital, recAll.lowestRate);

  // Pre-tax share decides whether the rollover step is even relevant.
  const pretaxShare = useMemo(() => {
    const total = household.accounts.reduce((s, a) => s + a.balance, 0);
    const pre = household.accounts.filter((a) => bucketOf(a.kind) === "pretax").reduce((s, a) => s + a.balance, 0);
    return total > 0 ? pre / total : 0;
  }, [household]);
  // "How much CAN I spend?" — project across spending levels once (cached) to
  // color the slider and show the impact on the account value live.
  const sweep = useMemo(() => spendingSweep(dHousehold, dAssumptions), [dHousehold, dAssumptions]);
  // Prove the point: same household, three rollover approaches, side by side.
  const compare = useMemo(() => {
    const mk = (over: Partial<ProjectionAssumptions>) => projectLifetime(dHousehold, { ...dAssumptions, ...over });
    return {
      none: mk({ convert: null }),
      // The plan's OWN conversion setup (without this year's custom pick), so the
      // "smooth" row is the plan the panel is explaining.
      smooth: mk({ convert: { untilAge: settings.convertUntilAge, mode: settings.convertMode } }),
      aggressive: mk({ convert: { untilAge: settings.convertUntilAge, mode: "fillBracket" }, bracketTarget: 0.32 }),
    };
  }, [dHousehold, dAssumptions, settings.convertUntilAge, settings.convertMode]);
  const rollMath = () =>
    compareBreakdown("Three ways to handle pre-tax money", [
      { label: "No conversions", proj: compare.none },
      { label: "Smoothing", proj: compare.smooth },
      { label: "Aggressive", proj: compare.aggressive },
    ], settings.heirTaxRate);
  // The same plan with each way of paying the conversion tax, whole lifetime —
  // the long-run implication of the choice on the tax-payment step.
  // Lifetime "family keeps" for each way of paying THIS year's tax. With "use
  // this method for future years" on (the default), later years follow the same
  // option; otherwise they keep the user's own future-years method.
  const futureSame = taxFutureSame(settings);
  const taxSourceLife = useMemo(() => {
    const mk = (s: ConversionTaxSource) =>
      projectLifetime(dHousehold, {
        ...dAssumptions,
        ...(futureSame ? { conversionTaxSource: s, conversionTaxAccounts: yearPicks } : {}),
        conversionTaxByYear: { ...dAssumptions.conversionTaxByYear, [String(year)]: { source: s, accounts: yearPicks } },
      });
    return { outside: mk("outside"), cash: mk("cash"), withhold: mk("withhold"), accounts: mk("accounts") };
  }, [dHousehold, dAssumptions, yearPicks, year, futureSame]);
  // Each method for all FUTURE years (this year as chosen), for the separate
  // future-years choice.
  const taxPriorityLife = useMemo(() => {
    const mk = (s: ConversionTaxSource) =>
      projectLifetime(dHousehold, { ...dAssumptions, conversionTaxSource: s, conversionTaxAccounts: taxAccountsList });
    return { outside: mk("outside"), cash: mk("cash"), withhold: mk("withhold"), accounts: mk("accounts") };
  }, [dHousehold, dAssumptions, taxAccountsList]);
  // ── Whose pre-tax accounts go first (couples with pre-tax money in both
  // names). Always the user's call: each option is shown with what it does this
  // year and over the forecast, and nothing is picked for them situationally. ──
  const orderSpouseReal = household.spouse.birthYear > 1900;
  const pretaxByOwner = useMemo(() => {
    const t = { self: 0, spouse: 0 };
    for (const a of household.accounts) if (bucketOf(a.kind) === "pretax" && a.balance > 0) t[a.owner === "spouse" ? "spouse" : "self"] += a.balance;
    return t;
  }, [household.accounts]);
  const orderMatters = orderSpouseReal && pretaxByOwner.self > 0 && pretaxByOwner.spouse > 0;
  const orderFutureSame = household.pretaxOrder?.futureSame !== false;
  const withOrder = useCallback(
    (h: Household, o: PretaxOrder, future: boolean): Household => ({
      ...h,
      pretaxOrder: { ...h.pretaxOrder, byYear: { ...h.pretaxOrder?.byYear, [String(year)]: o }, ...(future ? { future: o } : {}) },
    }),
    [year],
  );
  // The forecast under each order for THIS year (later years follow it when
  // "same in future years" is on, else the user's future-years order).
  const orderLife = useMemo(() => {
    if (!orderMatters) return null;
    const mk = (o: PretaxOrder) => projectLifetime(withOrder(dHousehold, o, orderFutureSame), dAssumptions);
    return { self: mk("self"), spouse: mk("spouse"), split: mk("split") };
  }, [orderMatters, dHousehold, dAssumptions, withOrder, orderFutureSame]);
  // Each order for all FUTURE years (this year as it stands) — the separate
  // forecast-only choice, shown when "same in future years" is off.
  const orderFutureLife = useMemo(() => {
    if (!orderMatters || orderFutureSame) return null;
    const mk = (o: PretaxOrder) => projectLifetime({ ...dHousehold, pretaxOrder: { ...dHousehold.pretaxOrder, future: o } }, dAssumptions);
    return { self: mk("self"), spouse: mk("spouse"), split: mk("split") };
  }, [orderMatters, orderFutureSame, dHousehold, dAssumptions]);

  // ── Cash or brokerage first (taxable savings), and where leftover RMD money
  // goes. Both are the user's call; each option shows what it does. ──
  const taxableTotals = useMemo(() => {
    const t = { cash: 0, brokerage: 0, gain: 0 };
    for (const a of household.accounts) {
      if (bucketOf(a.kind) !== "taxable" || a.balance <= 0) continue;
      if (a.kind === "cash") t.cash += a.balance;
      else {
        t.brokerage += a.balance;
        t.gain += Math.max(0, a.balance - (a.costBasis ?? a.balance));
      }
    }
    return t;
  }, [household.accounts]);
  const taxableOrderMatters = taxableTotals.cash > 0.5 && taxableTotals.brokerage > 0.5;
  const savingsLife = useMemo(() => {
    if (!taxableOrderMatters) return null;
    const mk = (o: TaxableOrder) =>
      projectLifetime({ ...dHousehold, taxableOrder: { ...dHousehold.taxableOrder, byYear: { ...dHousehold.taxableOrder?.byYear, [String(year)]: o }, future: o } }, dAssumptions);
    return { cash: mk("cash"), brokerage: mk("brokerage"), split: mk("split") };
  }, [taxableOrderMatters, dHousehold, dAssumptions, year]);
  // Only households with pre-tax money can be forced to withdraw more than they spend.
  const hasPretax = pretaxByOwner.self + pretaxByOwner.spouse > 0.5;
  const leftoverLife = useMemo(() => {
    if (!hasPretax) return null;
    const mk = (to: SurplusTo) => projectLifetime({ ...dHousehold, surplusTo: to }, dAssumptions);
    return { brokerage: mk("brokerage"), cash: mk("cash") };
  }, [hasPretax, dHousehold, dAssumptions]);

  // Same household, three WITHDRAWAL ORDERS side by side — to show (and prove) why
  // the plan pulls where it does, rather than just asserting it. After-tax estate
  // is the apples-to-apples yardstick (it already accounts for the step-up and the
  // deferred tax on pre-tax left behind).
  const orderCompare = useMemo(() => {
    const mk = (strategy: "conventional" | "smart" | "proportional") =>
      projectLifetime(dHousehold, { ...dAssumptions, strategy });
    return { conventional: mk("conventional"), smart: mk("smart"), proportional: mk("proportional") };
  }, [dHousehold, dAssumptions]);

  // ---- Derived, plain-English values for this year ----
  const w = plan.withdrawals;
  const totalDraw = w.pretax + w.taxable + w.roth;
  const rmd = plan.rmd;
  const voluntaryPretax = Math.max(0, w.pretax - rmd);
  const ssNow = plan.fixed.socialSecurity;
  const allDividends = plan.fixed.dividends + plan.fixed.ordinaryDividends;
  const interestIncome = plan.fixed.taxableInterest + plan.fixed.taxExemptInterest;
  // GUARANTEED income = Social Security + pension only — the money that arrives no
  // matter what the markets do. Dividends & interest are NOT "guaranteed income":
  // they're the yield your savings throw off (and are usually reinvested), so they
  // belong on the "from your savings" side, not as a separate paycheck.
  const divIntIncome = allDividends + interestIncome;
  const workNet = Math.max(0, plan.fixed.wages - plan.ficaTax);
  const guaranteed = ssNow + plan.fixed.pension + workNet + plan.fixed.otherIncome;
  const spending = plan.spendingTarget;
  const conversion = plan.conversion;
  const totalTax = plan.tax.totalTax;
  // What your savings provide this year = the yield they paid out (no selling) + what
  // you actually sold/withdrew to fill the gap.
  // Reinvested dividends never reach the checking account, so they fund nothing.
  const spentDivInt = settings.dividendMode === "spend" ? divIntIncome : 0;
  const fromSavings = spentDivInt + totalDraw;
  const coveredByIncome = totalDraw < 0.5; // no selling/withdrawal needed this year
  const isIL = (household.state ?? "IL") === "IL";

  // ---- "What pays for it" context ----
  // Share of this year's spending covered by guaranteed income (SS + pension) vs.
  // what has to come out of savings.
  const coverageRatio = guaranteed + fromSavings > 0 ? guaranteed / (guaranteed + fromSavings) : 1;
  // Withdrawal rate = what you pull from savings this year ÷ total savings. The
  // classic sustainability yardstick (the "4% rule" lives here).
  const portfolioTotal = household.accounts.reduce((s, a) => s + a.balance, 0);
  const withdrawalRate = portfolioTotal > 0 ? totalDraw / portfolioTotal : 0;
  // Social Security not started yet? Show what becomes guaranteed once each spouse
  // claims, so a low-coverage year reads as "not yet" rather than "you're exposed".
  const ssSelfClaimed = plan.selfAge >= household.self.ssClaimAge;
  const spouseHere = spouseIsReal(household);
  const ssSpouseClaimed = !spouseHere || plan.spouseAge >= household.spouse.ssClaimAge;
  const futureSelfSS = fullBenefit(household, "self").total;
  const futureSpouseSS = spouseHere ? fullBenefit(household, "spouse").total : 0;
  const pendingSS = (ssSelfClaimed ? 0 : futureSelfSS) + (ssSpouseClaimed ? 0 : futureSpouseSS);
  const nextClaimAge = Math.min(
    ssSelfClaimed ? Infinity : household.self.ssClaimAge,
    ssSpouseClaimed ? Infinity : household.spouse.ssClaimAge,
  );

  // ---- IRMAA cliff awareness (a hard step: cross a MAGI line by $1 → the full
  // surcharge for BOTH enrollees, two years later). Surfaced right where spending
  // is chosen, since spending drives the withdrawals that drive MAGI. ----
  // The sentinel "no spouse" (birthYear ≤ 1900 → age ~126) must never count as an
  // enrollee, and because this year's MAGI is billed TWO YEARS OUT, the cliff math
  // counts whoever is on Medicare THEN — a 63-year-old's income today sets their
  // very first premium at 65, so the warnings must already be live for them.
  const spouseOnMedicare = dHousehold.spouse.birthYear > 1900 && plan.spouseAge >= 65;
  const medicareEnrollees = (plan.selfAge >= 65 ? 1 : 0) + (spouseOnMedicare ? 1 : 0);
  const enrolleesAtBilling =
    (plan.selfAge + 2 >= 65 ? 1 : 0) + (dHousehold.spouse.birthYear > 1900 && plan.spouseAge + 2 >= 65 ? 1 : 0);
  const irmaaEnrollees = medicareEnrollees > 0 ? medicareEnrollees : enrolleesAtBilling;

  // The Roth rollover this plan does, sized at a SPEND-INDEPENDENT reference (the
  // ~4% recommended spend). The spend-impact sweep holds the rollover at THIS fixed
  // dollar amount across every spending level — so the slider isolates the SPENDING
  // decision. If the sweep instead let the rollover re-solve per spend level (a
  // bracket-fill rule), it would SHRINK as spending rose and drag MAGI down with it,
  // making the tax/Medicare read-outs move BACKWARDS as you spend more (and the
  // cliff markers jump around / vanish as you drag).
  //
  // The spend step shows the tax & Medicare impact of SPENDING ALONE (conversion:
  // null) — the Roth rollover is confirmed on its OWN step right after this, where
  // we add the rollover's taxable income on top and re-show IRMAA. Keeping spending
  // and the rollover as separate, sequential steps lets the user watch the picture
  // build up in order, and keeps this sweep cleanly monotonic in spending.
  const impact = useMemo(
    () =>
      spendImpact(
        dHousehold,
        {
          ...yearPlanParams(dHousehold, settings, year),
          conversion: null, // spending only — the rollover is its own step
          inflationFactor: plan.inflationFactor,
        },
        FILING_CONSTANTS[plan.filingStatus].irmaaTiers,
        irmaaEnrollees,
        SPEND_MAX,
      ),
    [dHousehold, settings, year, plan.inflationFactor, plan.filingStatus, irmaaEnrollees],
  );
  // The picture at the CURRENT slider position — interpolated, so it updates every
  // frame of a drag without re-running the planner.
  const liveImpact = impact.at(localSpend);
  // IRMAA cliff fed by the LIVE (slider) MAGI, not the committed plan — so the
  // callout actually moves as you drag, instead of sitting on a stale value.
  const irmaaCliff = irmaaCliffInfo(
    liveImpact.magi,
    plan.inflationFactor,
    FILING_CONSTANTS[plan.filingStatus].irmaaTiers,
    irmaaEnrollees,
  );

  // Picking a goal only records the goal. The plan is its own decision: the
  // goal step then shows the plan recommended for that goal next to the user's
  // current plan, and nothing changes until the user taps "Use this plan".
  const applyGoal = (goal: GoalId) => {
    startTransition(() => updateSettings({ goal, ...decide(settings, "goal") }));
  };
  const onRec = onRecommendedPlan(recState, settings);
  const useRecPlan = () => updateSettings(recommendedPlanPatch(recState, settings));
  const keepPlan = () => updateSettings(decide(settings, "plan"));

  // ---- Steps ----
  type Step = { key: string; chapter: ChapterId; render: () => ReactNode };
  const steps: Step[] = [];
  const total = household.accounts.reduce((s, a) => s + a.balance, 0);
  // Truly empty only when the user is on their OWN data with nothing entered yet.
  // In demo mode we SHOW the example (that's the whole point of an example).
  const needsOwnSetup = mode === "own" && household.accounts.length === 0;
  // Taxable dividends & interest the household's accounts throw off. Only when this is
  // meaningful do we ask the reinvest-vs-spend question (retirement-only households see
  // nothing — dividends inside IRAs/401ks/Roths aren't taxed yearly and get no special
  // treatment, so there's nothing to decide).
  const taxableInvestmentIncome =
    (household.brokerageDividendsAnnual ?? 0) +
    (household.ordinaryDividendsAnnual ?? 0) +
    (household.taxableInterestAnnual ?? 0) +
    (household.taxExemptInterestAnnual ?? 0);
  const hasInvestmentIncome = taxableInvestmentIncome > 200;

  // STEP 0 — the one-time fork: you go through the WHOLE walkthrough either on the
  // $5M example or on your own numbers. No mid-flow toggle; to switch, you come back
  // here (Back from step 1, or "Start over" at the end) and re-pick.
  steps.push({
    key: "start",
    chapter: "opening",
    render: () => (
      <div>
        <h2 className="text-xl font-bold leading-snug">How do you want to start?</h2>
        <p className="mt-1 text-[13px] leading-relaxed text-foreground/65">
          Pick one — the whole walkthrough runs on that choice. You can start over anytime to switch.
        </p>
        <div className="mt-4 rounded-2xl border border-border bg-background/40 p-3">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-foreground/65">Here&apos;s what we&apos;ll cover</div>
          <ol className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1.5">
            {CHAPTERS.map((c, i) => (
              <li key={c.id} className="flex items-center gap-2 text-[12px] text-foreground/70">
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-border text-[10px] font-bold text-foreground/65">{i + 1}</span>
                <span aria-hidden>{c.icon}</span>
                <span className="truncate">{c.label}</span>
              </li>
            ))}
          </ol>
          <p className="mt-2 text-[11px] leading-snug text-foreground/65">
            About 15 minutes — you can stop and pick up where you left off any time. Your answers save automatically.
          </p>
        </div>
        <div className="mt-5 grid gap-3">
          <button
            onClick={() => { setMode("own"); go(safeStep + 1); }}
            className={`press flex items-start gap-3 rounded-2xl border p-4 text-left ${mode === "own" ? "border-primary bg-primary/10" : "border-border"}`}
          >
            <span className="text-2xl leading-none">✏️</span>
            <span className="min-w-0">
              <span className="block font-semibold">Use my own numbers</span>
              <span className="mt-0.5 block text-[12px] leading-snug text-foreground/65">
                Enter your accounts and get a plan built around what you actually have. Your numbers stay on your device.
              </span>
            </span>
            {mode === "own" && <span className="ml-auto shrink-0 self-center text-primary">→</span>}
          </button>
          <button
            onClick={() => { setMode("demo"); go(safeStep + 1); }}
            className={`press flex items-start gap-3 rounded-2xl border p-4 text-left ${mode === "demo" ? "border-primary bg-primary/10" : "border-border"}`}
          >
            <span className="text-2xl leading-none">📊</span>
            <span className="min-w-0">
              <span className="block font-semibold">Explore the $5M example</span>
              <span className="mt-0.5 block text-[12px] leading-snug text-foreground/65">
                See exactly how it all works on a realistic sample household first — nothing here is your real money.
              </span>
            </span>
            {mode === "demo" && <span className="ml-auto shrink-0 self-center text-primary">→</span>}
          </button>
        </div>
      </div>
    ),
  });

  // STEPS — "simple balances first". Shown only on the simple-balance path: own
  // mode, with no custom or itemized accounts of the user's own (every account is
  // a guided-* bucket, or there are none yet). Adding a custom/itemized account on
  // /accounts switches this off and the flow falls back to the read-only overview.
  const usingSimpleBuckets = mode === "own" && household.accounts.every((a) => a.id.startsWith("guided-"));
  if (usingSimpleBuckets) {
    GUIDED_BUCKETS.forEach((b, bi) => {
      steps.push({
        key: b.key,
        chapter: "money",
        render: () => {
          const acct = household.accounts.find((a) => a.id === b.id);
          const itemized = !!acct?.holdings && acct.holdings.length > 0;
          return (
            <div>
              <h2 className="text-xl font-bold leading-snug">{b.q}</h2>
              <p className="mt-1 text-[13px] leading-relaxed text-foreground/65">{b.help}</p>
              {itemized ? (
                <div className="mt-4 rounded-2xl border border-border bg-background/50 p-4">
                  <div className="text-[12px] text-foreground/65">Itemized into {acct!.holdings!.length} holdings</div>
                  <div className="tabular mt-1 text-2xl font-bold text-primary">{money(acct!.balance)}</div>
                  <Link
                    href="/accounts"
                    className="press mt-3 inline-block rounded-xl border border-border px-3 py-1.5 text-[13px] font-semibold text-primary"
                  >
                    Edit holdings on the Accounts page →
                  </Link>
                </div>
              ) : (
                <div className="mt-4">
                  {/* Retirement accounts belong to one person (RMDs and Roth
                      conversions are per person), so a couple enters each
                      person's total; brokerage and cash can be joint. */}
                  {(b.kind === "traditional_ira" || b.kind === "roth_ira") && household.spouse.birthYear > 1900 ? (
                    <div className="space-y-3">
                      {(["self", "spouse"] as const).map((w) => {
                        const id = w === "self" ? b.id : `${b.id}-spouse`;
                        const ac = household.accounts.find((x) => x.id === id);
                        const who = household[w].label || (w === "self" ? "You" : "Your spouse");
                        return (
                          <div key={w}>
                            <div className="mb-1 text-[12.5px] font-semibold text-foreground/75">In {who === "You" ? "your" : `${who}'s`} name</div>
                            <BucketInput
                              ariaLabel={`${b.q} (${who})`}
                              value={ac?.balance ?? 0}
                              onCommit={(n) => {
                                if (n <= 0) {
                                  if (ac) removeAccount(id);
                                  return;
                                }
                                upsertAccount({ id, label: b.label, kind: b.kind, owner: w, balance: n });
                              }}
                            />
                          </div>
                        );
                      })}
                      <p className="text-[12px] leading-snug text-foreground/65">
                        Each of these accounts belongs to one person: required withdrawals and Roth conversions are
                        figured per person, from their own accounts.
                      </p>
                    </div>
                  ) : (
                  <BucketInput
                    ariaLabel={b.q}
                    value={acct?.balance ?? 0}
                    onCommit={(n) => {
                      if (n <= 0) {
                        if (acct) removeAccount(b.id);
                        return;
                      }
                      upsertAccount({
                        id: b.id,
                        label: b.label,
                        kind: b.kind,
                        owner: "self",
                        balance: n,
                        ...(b.kind === "brokerage" || b.kind === "cash" ? { costBasis: acct?.costBasis ?? n } : {}),
                      });
                    }}
                  />
                  )}
                  {b.gains && acct && acct.balance > 0 && (
                    <div className="mt-3 rounded-xl border border-border bg-background/40 p-3">
                      <div className="text-[12px] font-medium text-foreground/70">Roughly how much of that is profit (gains)?</div>
                      <p className="mt-0.5 text-[13px] leading-snug text-foreground/65">
                        Only the gain is taxed when you sell, so this sharpens the tax math. Not sure? Leave it — we’ll
                        assume no gain for now, and you can refine it on the Accounts page.
                      </p>
                      <div className="mt-2">
                        <BucketInput
                          ariaLabel="Approximate investment gains in the brokerage account"
                          value={Math.max(0, acct.balance - (acct.costBasis ?? acct.balance))}
                          onCommit={(g) => upsertAccount({ ...acct, costBasis: Math.max(0, acct.balance - g) })}
                        />
                      </div>
                    </div>
                  )}
                  <p className="mt-3 text-[12px] text-foreground/65">Don’t have this kind of account? Leave it at $0.</p>
                </div>
              )}
            </div>
          );
        },
      });
    });
  }

  steps.push({
    key: "accounts",
    chapter: "money",
    render: () => {
      if (needsOwnSetup) {
        return (
          <div>
            <h2 className="text-xl font-bold leading-snug">Add your savings to continue</h2>
            <p className="mt-1 text-[13px] leading-relaxed text-foreground/65">
              Go back a step and enter at least one balance — pre-tax, Roth, brokerage, or cash — and the whole plan
              builds around it. Want to list specific funds (tickers, cost basis, dividends)? You can itemize any
              account on the Accounts page.
            </p>
            <Link
              href="/accounts"
              className="press mt-4 block rounded-2xl border border-border px-4 py-3 text-center text-sm font-semibold text-primary"
            >
              Add detailed accounts on the Accounts page →
            </Link>
          </div>
        );
      }
      return (
        <div>
          {mode === "demo" && (
            <div className="mb-3 rounded-xl border border-ss/25 bg-ss/[0.06] px-3 py-2 text-[12px] text-foreground/70">
              <p>
                📊 You&apos;re exploring a <strong>sample {moneyCompact(total)} household</strong> — nothing here is
                your real money.
              </p>
              <button
                onClick={newExample}
                className="press mt-2 rounded-lg border border-ss/40 bg-card px-3 py-1.5 text-[12px] font-semibold text-foreground/80"
              >
                🎲 New example
              </button>
            </div>
          )}
          <h2 className="text-xl font-bold leading-snug">{mode === "demo" ? "The example portfolio" : "Here’s what you have"}</h2>
          <p className="mt-1 text-[13px] text-foreground/65">
            {mode === "demo"
              ? "Here's exactly what we'll assess — every account, by tax treatment."
              : "Everything below is built from these accounts. Looks right?"}
          </p>
          <div className="mt-4 text-center">
            <div className="tabular text-4xl font-bold text-primary">
              <M t="savings"><AnimatedNumber value={total} format={(n) => money(n)} /></M>
            </div>
            <div className="text-[12px] text-foreground/65">total across {household.accounts.length} accounts</div>
          </div>
          <AccountOverview household={household} total={total} />
          {mode === "own" && (
            <Link href="/accounts" className="press mt-4 block rounded-xl border border-border py-2.5 text-center text-[13px] font-semibold text-primary">
              Edit my accounts
            </Link>
          )}
          {mode === "own" && (
            <>
              <BeneficiaryQuestion household={household} onChange={updateHousehold} />
              <EarlyMoneyQuestions household={household} onAccount={upsertAccount} />
            </>
          )}
        </div>
      );
    },
  });

  // STEP — about you: birth year(s) and the year you plan to start retirement. The
  // birth years already drive ages, RMD timing, and Social Security; the retirement
  // year is captured here up front so the plan is framed around it. Editable on the
  // example too (these are exploratory levers — see HouseholdProvider), so it never
  // silently turns the example into "your own numbers".
  {
    const aboutHasSpouse = !!household.spouse && household.spouse.birthYear > 1900;
    const retYear = household.retirementYear ?? defaultRetirementYear(household.self.birthYear);
    steps.push({
      key: "aboutyou",
      chapter: "you",
      render: () => {
        const optBtn = (on: boolean) =>
          `press flex w-full items-start gap-3 rounded-2xl border p-3.5 text-left ${on ? "border-primary bg-primary/10" : "border-border"}`;
        const yearsAway = retYear - year;
        const selfAgeAtRet = retYear - household.self.birthYear;
        return (
          <div>
            <h2 className="text-xl font-bold leading-snug">A little about you</h2>
            <p className="mt-1 text-[13px] leading-relaxed text-foreground/65">
              The year you were born sets your ages, when RMDs begin, and how Social Security grows. Tell us when you plan
              to start retirement, too — you can change any of this anytime.
            </p>

            <div className="mt-4 space-y-2">
              <BirthRow who="self" household={household} updateHousehold={updateHousehold} year={year} />
              {aboutHasSpouse && <BirthRow who="spouse" household={household} updateHousehold={updateHousehold} year={year} />}
            </div>

            {/* Household: just me, or planning as a couple. Two explicit options rather
                than a toggle — a toggle showing "I have a spouse/partner" as the thing you
                tap to REMOVE the spouse misfires when it's read as a statement, not a switch. */}
            <div className="mt-2 grid gap-2">
              <button
                onClick={() => {
                  updateHousehold({ spouse: { ...household.spouse, birthYear: 1900 } } as never); // sentinel → filed single everywhere
                  updateSettings(decide(settings, "household"));
                }}
                className={optBtn(!aboutHasSpouse)}
              >
                <span className="text-2xl leading-none">🧍</span>
                <span className="min-w-0 flex-1">
                  <span className={`font-semibold ${!aboutHasSpouse ? "text-primary" : ""}`}>Just me</span>
                  <span className="mt-0.5 block text-[12px] leading-snug text-foreground/65">
                    The plan is built around your numbers alone.
                  </span>
                </span>
                {!aboutHasSpouse && <span className="ml-auto shrink-0 self-start text-primary">✓</span>}
              </button>
              <button
                onClick={() => {
                  updateHousehold({
                    spouse: { ...household.spouse, birthYear: household.spouse.birthYear > 1900 ? household.spouse.birthYear : year - 61 },
                  } as never);
                  updateSettings(decide(settings, "household"));
                }}
                className={optBtn(aboutHasSpouse)}
              >
                <span className="text-2xl leading-none">👥</span>
                <span className="min-w-0 flex-1">
                  <span className={`font-semibold ${aboutHasSpouse ? "text-primary" : ""}`}>Me + my spouse or partner</span>
                  <span className="mt-0.5 block text-[12px] leading-snug text-foreground/65">
                    We&apos;ll plan for both of you, including survivor income.
                  </span>
                </span>
                {aboutHasSpouse && <span className="ml-auto shrink-0 self-start text-primary">✓</span>}
              </button>
            </div>
            {!isDecided(settings, "household") && (
              <NotChosen assumed={aboutHasSpouse ? "a couple" : "just you"} onChoose={() => updateSettings(decide(settings, "household"))} />
            )}

            {/* Planned retirement year */}
            <div className="mt-5 rounded-2xl border border-border p-3">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-[14px] font-semibold">Year you plan to start retirement</div>
                  <div className="mt-0.5 text-[11px] text-foreground/65">
                    {yearsAway <= 0 ? "This is now or in the past" : `${yearsAway} ${yearsAway === 1 ? "year" : "years"} from now`}{" "}·
                    you&apos;d be {selfAgeAtRet} that year
                  </div>
                </div>
                <YearField
                  value={retYear}
                  ariaLabel="Year you plan to start retirement"
                  min={year - 5}
                  max={year + 40}
                  labelFor={(y) => (y === year ? `${y} — now` : `${y} — age ${y - household.self.birthYear}`)}
                  onChange={(v) => updateHousehold({ retirementYear: v })}
                  className="w-40"
                />
              </div>
              <div className="mt-3 grid grid-cols-4 gap-2">
                {[year, household.self.birthYear + 65, household.self.birthYear + 67, household.self.birthYear + 70]
                  .map((y) => Math.max(year - 5, Math.min(year + 40, y)))
                  .filter((y, i, arr) => arr.indexOf(y) === i)
                  .map((y) => (
                    <button
                      key={y}
                      onClick={() => updateHousehold({ retirementYear: y })}
                      className={`press rounded-xl border py-2 text-center ${retYear === y ? "border-primary bg-primary/10 text-primary font-semibold" : "border-border text-foreground/65"}`}
                    >
                      <div className="text-[14px] font-bold leading-none">{y}</div>
                      <div className="mt-0.5 text-[10px]">{y === year ? "now" : `age ${y - household.self.birthYear}`}</div>
                    </button>
                  ))}
              </div>
              <p className="mt-2 text-[13px] leading-snug text-foreground/65">
                If you&apos;re still working, your pay runs through this year in the plan — set the amount and exact
                stop month on the <strong>Income</strong> steps. The year-by-year projection starts now; working years
                are simply years with a paycheck.
              </p>
            </div>

            {/* State of residence — state income tax. */}
            <div className="mt-5 rounded-2xl border border-border p-3">
              <div className="text-[14px] font-semibold">Which state do you live in?</div>
              <div className="mt-2 grid grid-cols-2 gap-2">
                {([
                  ["IL", "Illinois", "Its 4.95% tax is counted. Illinois doesn't tax IRA/401(k) withdrawals, conversions, pensions or Social Security, only investment income."],
                  ["none", "Another state", "This app only models Illinois, so no state tax is counted. If your state taxes retirement income, your real tax is higher than shown."],
                ] as const).map(([code, name, what]) => {
                  const sel = household.state != null && household.state === code;
                  return (
                    <button
                      key={code}
                      onClick={() => updateHousehold({ state: code })}
                      aria-pressed={sel}
                      className={`press rounded-xl border p-2.5 text-left ${sel ? "border-primary bg-primary/10" : "border-border"}`}
                    >
                      <div className={`text-[13.5px] font-semibold ${sel ? "text-primary" : ""}`}>{name}</div>
                      <div className="mt-0.5 text-[11px] leading-snug text-foreground/65">{what}</div>
                    </button>
                  );
                })}
              </div>
              {household.state == null && (
                <NotChosen assumed="Illinois (its tax is counted)" onChoose={() => updateHousehold({ state: "IL" })} />
              )}
            </div>
          </div>
        );
      },
    });
  }

  // STEP — plan-to age + survivor (longevity). The horizon drives every number; the
  // survivor model captures the widow's-penalty single-filer years. Always shown
  // (it needs no account data) — so entering a balance in own-setup never inserts
  // an earlier step and shifts the index out from under the user mid-flow.
  {
    const hasSpouse = !!household.spouse && household.spouse.birthYear > 1900;
    steps.push({
      key: "longevity",
      chapter: "you",
      render: () => {
        const btn = (on: boolean) =>
          `press rounded-xl border py-2 text-center ${on ? "border-primary bg-primary/10 text-primary font-semibold" : "border-border text-foreground/70"}`;
        return (
          <div>
            <h2 className="text-xl font-bold leading-snug">How long should your plan cover?</h2>
            <p className="mt-1 text-[13px] leading-relaxed text-foreground/65">
              We run every number out to this age. Planning to a longer age is the safe choice — you won&apos;t outlive the
              plan. Most advisors use about 95.
            </p>
            <div className="mt-4 grid grid-cols-4 gap-2">
              {[90, 95, 100, 105].map((a) => (
                <button key={a} onClick={() => updateSettings({ endAge: a, ...decide(settings, "endAge") })} className={btn(settings.endAge === a)}>
                  <div className="text-lg font-bold leading-none">{a}</div>
                  <div className="mt-0.5 text-[10px]">{a === 95 ? "typical" : a >= 100 ? "cautious" : "shorter"}</div>
                </button>
              ))}
            </div>
            {!isDecided(settings, "endAge") && (
              <NotChosen assumed={`age ${settings.endAge}`} onChoose={() => updateSettings(decide(settings, "endAge"))} />
            )}
            {/* Optional: sex, for the life-expectancy context shown on Forecast.
                Lives here so every input has a home in the questionnaire. */}
            <div className="mt-4 rounded-2xl border border-border p-3">
              <div className="text-[13px] font-semibold">Optional: for life-expectancy context</div>
              <p className="mt-0.5 text-[11px] leading-snug text-foreground/65">
                Used only to show realistic longevity odds alongside the forecast — it doesn&apos;t change the plan math.
              </p>
              {(["self", ...(hasSpouse ? (["spouse"] as const) : [])] as const).map((who) => {
                const cur = who === "self" ? settings.selfSex : settings.spouseSex;
                return (
                  <div key={who} className="mt-2 flex items-center justify-between gap-2">
                    <span className="text-[12px] text-foreground/65">{household[who].label || (who === "self" ? "You" : "Spouse")}</span>
                    <div className="flex gap-1.5">
                      {(["female", "male", "blended"] as const).map((s) => (
                        <button
                          key={s}
                          onClick={() => updateSettings(who === "self" ? { selfSex: s } : { spouseSex: s })}
                          className={`press rounded-lg border px-2.5 py-1 text-[11px] ${cur === s ? "border-primary bg-primary/10 font-semibold text-primary" : "border-border text-foreground/65"}`}
                        >
                          {s === "blended" ? "Skip" : s === "female" ? "Female" : "Male"}
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
            {hasSpouse && (
              <div className="mt-5 rounded-2xl border border-border p-3">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-[14px] font-semibold">Model the surviving spouse</div>
                    <div className="mt-0.5 text-[12px] leading-snug text-foreground/65">
                      When one of you passes, the survivor files taxes as single (narrower brackets) and keeps the larger
                      Social Security — the &ldquo;widow&apos;s penalty.&rdquo; Yes plans for those years; No assumes you both live to the plan&apos;s end.
                    </div>
                  </div>
                  <span className="flex shrink-0 gap-1.5">
                    {([true, false] as const).map((on) => (
                      <button
                        key={String(on)}
                        onClick={() => updateSettings({ survivorModel: on, ...decide(settings, "survivor") })}
                        className={`press rounded-full border px-3 py-1.5 text-[12px] font-semibold ${settings.survivorModel === on ? "border-primary bg-primary text-white" : "border-border text-foreground/65"}`}
                      >
                        {on ? "Yes" : "No"}
                      </button>
                    ))}
                  </span>
                </div>
                {settings.survivorModel && (() => {
                  const olderWho: "self" | "spouse" = household.self.birthYear <= household.spouse.birthYear ? "self" : "spouse";
                  const firstWho = settings.firstToDie ?? olderWho;
                  const nm = (w: "self" | "spouse") => household[w].label || (w === "self" ? "You" : "Your spouse");
                  const other = firstWho === "self" ? "spouse" : "self";
                  const deathYear = household[firstWho].birthYear + settings.firstDeathAge;
                  const factor = settings.survivorSpendingFactor ?? SURVIVOR_SPENDING_FACTOR;
                  return (
                    <>
                      <div className="mt-3">
                        <div className="mb-1 text-[12px] text-foreground/65">Who passes first, in the plan?</div>
                        <div className="grid grid-cols-2 gap-2 text-[13px]">
                          {(["self", "spouse"] as const).map((w) => (
                            <button key={w} onClick={() => updateSettings({ firstToDie: w, ...decide(settings, "survivor") })} className={btn(firstWho === w)}>
                              {nm(w)} (born {household[w].birthYear})
                            </button>
                          ))}
                        </div>
                      </div>
                      <div className="mt-3">
                        <div className="mb-1 text-[12px] text-foreground/65">{nm(firstWho)}&apos;s age then</div>
                        <div className="grid grid-cols-5 gap-2 text-[13px]">
                          {[80, 85, 88, 90, 92].map((a) => (
                            <button key={a} onClick={() => updateSettings({ firstDeathAge: a, ...decide(settings, "survivor") })} className={btn(settings.firstDeathAge === a)}>
                              {a}
                            </button>
                          ))}
                        </div>
                      </div>
                      <div className="mt-3">
                        <div className="mb-1 text-[12px] text-foreground/65">{nm(other)}&apos;s spending after that, compared with the two of you</div>
                        <div className="grid grid-cols-5 gap-2 text-[13px]">
                          {[0.6, 0.7, 0.8, 0.9, 1].map((f) => (
                            <button key={f} onClick={() => updateSettings({ survivorSpendingFactor: f, ...decide(settings, "survivor") })} className={btn(Math.abs(factor - f) < 0.001)}>
                              {Math.round(f * 100)}%
                            </button>
                          ))}
                        </div>
                      </div>
                      <p className="mt-2 text-[12px] leading-snug text-foreground/65">
                        With these, the plan has {nm(firstWho)} passing in <strong>{deathYear}</strong>. From then on {nm(other)} files
                        single, keeps the larger Social Security check, inherits {nm(firstWho) === "You" ? "your" : `${nm(firstWho)}'s`} accounts,
                        and spends {Math.round(factor * 100)}% of what the two of you spend. Lower spending makes the money last longer;
                        single brackets make each dollar of pre-tax income cost more tax.
                      </p>
                    </>
                  );
                })()}
                {!isDecided(settings, "survivor") && (
                  <NotChosen
                    assumed={
                      settings.survivorModel
                        ? `yes: ${(household[settings.firstToDie ?? (household.self.birthYear <= household.spouse.birthYear ? "self" : "spouse")].label || "the older of you")} passes first, around ${settings.firstDeathAge}, and the survivor spends ${Math.round((settings.survivorSpendingFactor ?? SURVIVOR_SPENDING_FACTOR) * 100)}%`
                        : "no"
                    }
                    onChoose={() => updateSettings(decide(settings, "survivor"))}
                  />
                )}
              </div>
            )}
          </div>
        );
      },
    });

    // STEP — work & earned income. The "I just retired mid-year", "my spouse
    // still works", and "I consult part-time" realities: wages fund spending
    // before withdrawals, are taxed federally AND by Illinois (unlike retirement
    // income), raise Medicare/IRMAA and the taxable share of Social Security —
    // and claiming SS early while earning triggers the earnings test (warned on
    // the claim step, which is right after this one so the answer is fresh).
    // The stop year defaults from the retirement year set in "About you", which
    // finally makes that input drive the model.
    {
      steps.push({
        key: "work",
        chapter: "income",
        render: () => (
          <div>
            <h2 className="text-xl font-bold leading-snug">Is anyone still bringing in a paycheck?</h2>
            <p className="mt-1 text-[13px] leading-relaxed text-foreground/65">
              Count this year&apos;s working months even if you just retired, a spouse who&apos;s still working, and any
              part-time or consulting income. A paycheck changes the plan: it covers spending first, it&apos;s taxed
              differently than retirement income — and it interacts with claiming Social Security early (next step).
            </p>
            {mode === "demo" && (
              <div className="mt-3">
                <Callout tone="info" icon="🔒" title="Part of the example">
                  The example household is fully retired. You can flip these to see how work income changes a plan —
                  it stays exploratory until you enter your own accounts.
                </Callout>
              </div>
            )}
            <div className="mt-4 space-y-2">
              <WorkCard who="self" household={household} updateHousehold={updateHousehold} year={year} />
              {hasSpouse && <WorkCard who="spouse" household={household} updateHousehold={updateHousehold} year={year} />}
            </div>
          </div>
        ),
      });
    }

    // STEP — Social Security: the benefit AMOUNT and the claim age (the highest-
    // value lever). ALWAYS asked — gating it on an existing benefit meant an
    // own-numbers user was never asked at all, finished the flow with $0 Social
    // Security, and got a terrifyingly wrong confidence verdict. A true $0 (no
    // benefit) is a valid answer; the pickers handle it.
    const hasSS = household.self.socialSecurityAnnual > 0 || (hasSpouse && household.spouse.socialSecurityAnnual > 0);
    {
      steps.push({
        key: "ssclaim",
        chapter: "income",
        render: () => {
          const adv = rec.claimAdvice;
          const getsSS = (["self", ...(hasSpouse ? ["spouse"] : [])] as ("self" | "spouse")[]).filter((x) => household[x].socialSecurityAnnual > 0);
          const collecting = getsSS.length > 0 && getsSS.every((x) => year - household[x].birthYear >= household[x].ssClaimAge);
          return (
            <div>
              <h2 className="text-xl font-bold leading-snug">
                {hasSS && !collecting ? "When should you claim Social Security?" : "Your Social Security"}
              </h2>
              <p className="mt-1 text-[13px] leading-relaxed text-foreground/65">
                {collecting ? (
                  <>Already collecting, so there&apos;s nothing left to decide. Check that each benefit and claim age below is right: every year of the plan counts on it.</>
                ) : hasSS ? (
                  <>
                    This is often the single highest-value lever. Claiming later means a bigger, inflation-protected
                    check for life — but you lean on savings more in the meantime.
                  </>
                ) : (
                  <>
                    Enter each person&apos;s <strong>full monthly benefit</strong>{" "}from your SSA statement (ssa.gov shows
                    it under &ldquo;my Social Security&rdquo;) — the plan is very different with it than without it. If
                    you genuinely won&apos;t receive a benefit, leave it at 0.
                  </>
                )}
              </p>
              {adv && adv.delayWho && (
                <Callout tone="info" icon="🎯" title={`Our math suggests ${adv.self}${hasSpouse ? ` / ${adv.spouse}` : ""}`}>
                  {settings.goal === "maxCapital" && adv.lift > 1000 ? (
                    <>For your numbers and a plan to {settings.endAge}, this is projected to leave about <strong>{moneyCompact(adv.lift)}</strong> more over your lifetime than your current ages. It&apos;s a suggestion — set what you prefer below.</>
                  ) : (
                    <>For your numbers and a plan to {settings.endAge}, this is the best pair for your goal. It&apos;s a suggestion — set what you prefer below.</>
                  )}
                </Callout>
              )}
              <div className="mt-4 space-y-2">
                <ClaimPicker who="self" household={household} updateHousehold={updateHousehold} onDecide={() => updateSettings(decide(settings, "ssClaim"))} />
                {hasSpouse && <ClaimPicker who="spouse" household={household} updateHousehold={updateHousehold} onDecide={() => updateSettings(decide(settings, "ssClaim"))} />}
                {!isDecided(settings, "ssClaim") && (household.self.socialSecurityAnnual > 0 || (hasSpouse && household.spouse.socialSecurityAnnual > 0)) && (
                  <NotChosen
                    assumed={hasSpouse ? `claiming at ${household.self.ssClaimAge} and ${household.spouse.ssClaimAge}` : `claiming at ${household.self.ssClaimAge}`}
                    onChoose={() => updateSettings(decide(settings, "ssClaim"))}
                  />
                )}
              </div>
            </div>
          );
        },
      });
    }
  }

  // STEP — other income: the pension/annuity plus the dividends & interest the
  // taxable accounts pay out each year. This is the guided HOME for every income
  // input (the questionnaire is complete — nothing consequential hides on a
  // detail page). When holdings carry real dividend data the dividend figures
  // are computed from them and shown read-only, pointing at Accounts to edit.
  {
    const taxableHoldingsForIncome = household.accounts
      .filter((a) => bucketOf(a.kind) === "taxable")
      .flatMap((a) => a.holdings ?? []);
    const divModel = dividendBreakdown(taxableHoldingsForIncome);
    const hasTaxableAccounts = household.accounts.some((a) => bucketOf(a.kind) === "taxable" && a.balance > 0);
    const showInvestFields = hasTaxableAccounts || taxableInvestmentIncome > 0;
    const isDemoIncome = mode === "demo";
    steps.push({
      key: "otherincome",
      chapter: "income",
      render: () => (
        <div>
          <h2 className="text-xl font-bold leading-snug">Any other income coming in?</h2>
          <p className="mt-1 text-[13px] leading-relaxed text-foreground/65">
            Money that shows up every year without selling anything — a pension, and whatever your taxable investments
            pay out. It covers spending first, so you draw less from savings; it also shapes your tax picture.
          </p>
          {isDemoIncome && (
            <div className="mt-3">
              <Callout tone="info" icon="🔒" title="Part of the example">
                These are the example household&apos;s numbers, shown so you can see how they&apos;re used. Choose
                &ldquo;Use my own numbers&rdquo; at the start to enter yours.
              </Callout>
            </div>
          )}
          <div className="mt-4 space-y-3">
            <IncomeField
              label="Pension or annuity (per year, before tax)"
              hint="A company pension or annuity payout. Leave 0 if you don't have one."
              value={Math.round(household.pensionAnnual || 0)}
              onCommit={(v) => updateHousehold({ pensionAnnual: v })}
              readOnly={isDemoIncome}
            />
            {!isDemoIncome && settings.survivorModel && <PensionSurvivorQuestion household={household} onChange={updateHousehold} />}
            <StreamsEditor
              streams={household.otherIncome ?? []}
              onChange={(next) => updateHousehold({ otherIncome: next })}
              readOnly={isDemoIncome}
              year={year}
            />
            {showInvestFields && (
              <div className="rounded-2xl border border-border p-3">
                <div className="text-[13px] font-semibold">Dividends &amp; interest from your taxable accounts</div>
                {divModel.hasData ? (
                  <>
                    <p className="mt-1 text-[11px] leading-snug text-foreground/65">
                      Computed from your holdings — shares × dividend per share. Edit the holdings on the{" "}
                      <Link href="/accounts" className="font-medium text-primary underline">
                        Accounts page
                      </Link>{" "}
                      to change these.
                    </p>
                    <div className="mt-2 grid grid-cols-2 gap-3">
                      <IncomeField label="Qualified dividends" value={Math.round(household.brokerageDividendsAnnual || 0)} onCommit={() => {}} readOnly />
                      <IncomeField label="Ordinary dividends" value={Math.round(household.ordinaryDividendsAnnual || 0)} onCommit={() => {}} readOnly />
                    </div>
                  </>
                ) : (
                  <>
                    <p className="mt-1 text-[11px] leading-snug text-foreground/65">
                      Rough numbers are fine — last year&apos;s 1099 forms have the exact ones. Skip anything that
                      doesn&apos;t apply.
                    </p>
                    <div className="mt-2 grid grid-cols-2 gap-3">
                      <IncomeField
                        label="Qualified dividends"
                        hint="Most stock & index-fund dividends (1099-DIV box 1b)."
                        value={Math.round(household.brokerageDividendsAnnual || 0)}
                        onCommit={(v) => updateHousehold({ brokerageDividendsAnnual: v })}
                        readOnly={isDemoIncome}
                      />
                      <IncomeField
                        label="Ordinary dividends"
                        hint="REITs & bond funds — taxed as regular income."
                        value={Math.round(household.ordinaryDividendsAnnual || 0)}
                        onCommit={(v) => updateHousehold({ ordinaryDividendsAnnual: v })}
                        readOnly={isDemoIncome}
                      />
                    </div>
                  </>
                )}
                <div className="mt-3 grid grid-cols-2 gap-3">
                  <IncomeField
                    label="Taxable interest"
                    hint="Savings, CDs, Treasuries, money market (1099-INT)."
                    value={Math.round(household.taxableInterestAnnual || 0)}
                    onCommit={(v) => updateHousehold({ taxableInterestAnnual: v })}
                    readOnly={isDemoIncome}
                  />
                  <IncomeField
                    label="Muni-bond interest"
                    hint="Tax-exempt — but still counts for Medicare & SS tax."
                    value={Math.round(household.taxExemptInterestAnnual || 0)}
                    onCommit={(v) => updateHousehold({ taxExemptInterestAnnual: v })}
                    readOnly={isDemoIncome}
                  />
                </div>
              </div>
            )}
            {/* Optional: real income from the two pre-retirement years. Medicare's
                2-year lookback means those years — not this plan — set the first
                two premium years; without them the model guesses from THIS year's
                (usually much lower) income. Collapsed: it's a refinement, not a gate. */}
            <Collapsible title="Just retired? Set your first Medicare premiums straight (optional)">
              <p className="text-[13px] leading-relaxed text-foreground/65">
                Medicare sets each year&apos;s premium from your income <strong>two years earlier</strong> — so your{" "}
                {year} and {year + 1} premiums come from your {year - 2} and {year - 1} tax returns (often working
                years, with higher income). Enter the rough <strong>AGI</strong>{" "}from those returns and the plan&apos;s
                first two years show your real premiums. If they&apos;re high, remember{" "}
                <strong>Form SSA-44</strong>{" "}(&ldquo;work stoppage&rdquo;) can get them re-figured on your new income.
              </p>
              <div className="mt-2 grid grid-cols-2 gap-3">
                <IncomeField
                  label={`Income in ${year - 2} (AGI)`}
                  hint={`Sets your ${year} premium.`}
                  value={Math.round(household.priorMagi?.twoYearsAgo || 0)}
                  onCommit={(v) => updateHousehold({ priorMagi: { ...household.priorMagi, twoYearsAgo: v } })}
                  readOnly={isDemoIncome}
                />
                <IncomeField
                  label={`Income in ${year - 1} (AGI)`}
                  hint={`Sets your ${year + 1} premium.`}
                  value={Math.round(household.priorMagi?.lastYear || 0)}
                  onCommit={(v) => updateHousehold({ priorMagi: { ...household.priorMagi, lastYear: v } })}
                  readOnly={isDemoIncome}
                />
              </div>
            </Collapsible>
          </div>
          <DesktopOnly>
            <div className="mt-4 rounded-2xl border border-border bg-background/50 p-3 text-[12px] leading-relaxed text-foreground/65">
              <div className="mb-1 font-semibold text-foreground/75">Why the plan asks for each type separately</div>
              Each type is taxed differently, and the difference compounds over a long retirement:{" "}
              <strong>qualified dividends</strong> get the preferential 0/15/20% capital-gains rates;{" "}
              <strong>ordinary dividends and interest</strong> are taxed like wages; <strong>municipal-bond
              interest</strong> is federally tax-free but still raises the income that sets your Medicare (IRMAA)
              premium and how much of your Social Security is taxed. A pension is fully taxable federally — though
              Illinois exempts it, along with all retirement income.
            </div>
          </DesktopOnly>
        </div>
      ),
    });
  }

  // STEP — dividends & interest: reinvest (default) or spend. Only shown when the
  // taxable accounts actually pay something out, so the user is consciously told
  // reinvest is the default and that spending it is a deliberate choice.
  if (hasInvestmentIncome) {
    steps.push({
      key: "dividends",
      chapter: "income",
      render: () => {
        const spend = settings.dividendMode === "spend";
        const opt = (on: boolean) =>
          `press flex w-full items-start gap-3 rounded-2xl border p-3.5 text-left ${on ? "border-primary bg-primary/10" : "border-border"}`;
        return (
          <div>
            <h2 className="text-xl font-bold leading-snug">What happens to your dividends &amp; interest?</h2>
            <p className="mt-1 text-[13px] leading-relaxed text-foreground/65">
              Your taxable investments pay out about <strong>{money(Math.round(taxableInvestmentIncome))}/yr</strong>{" "}in
              dividends and interest. Most people leave it invested so it keeps compounding — or you can take it as cash
              to help fund your spending. Either way, it&apos;s taxed each year.
            </p>
            <div className="mt-4 grid gap-2">
              <button onClick={() => updateSettings({ dividendMode: "reinvest", ...decide(settings, "dividendMode") })} className={opt(!spend)}>
                <span className="text-2xl leading-none">🔁</span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5">
                    <span className={`font-semibold ${!spend ? "text-primary" : ""}`}>Reinvest it</span>
                    <span className="rounded-full bg-accent/15 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-accent">Most common</span>
                  </span>
                  <span className="mt-0.5 block text-[12px] leading-snug text-foreground/65">
                    It stays invested and keeps growing. You withdraw from your accounts to cover spending (we still set
                    aside the tax it owes).
                  </span>
                </span>
                {!spend && <span className="ml-auto shrink-0 self-start text-primary">✓</span>}
              </button>
              <button onClick={() => updateSettings({ dividendMode: "spend", ...decide(settings, "dividendMode") })} className={opt(spend)}>
                <span className="text-2xl leading-none">💵</span>
                <span className="min-w-0 flex-1">
                  <span className={`font-semibold ${spend ? "text-primary" : ""}`}>Take it as cash to spend</span>
                  <span className="mt-0.5 block text-[12px] leading-snug text-foreground/65">
                    You live partly off the payout, so you withdraw a bit less from your accounts. (Often a touch more
                    tax-efficient — the plan updates so you can compare.)
                  </span>
                </span>
                {spend && <span className="ml-auto shrink-0 self-start text-primary">✓</span>}
              </button>
            </div>
            {!isDecided(settings, "dividendMode") && (
              <NotChosen assumed={spend ? "taking it as cash" : "reinvesting it"} onChoose={() => updateSettings(decide(settings, "dividendMode"))} />
            )}
          </div>
        );
      },
    });
  }

  steps.push({
    key: "goal",
    chapter: "goal",
    render: () => (
      <div>
        <h2 className="text-xl font-bold leading-snug">What&apos;s your #1 goal for this money?</h2>
        <p className="mt-1 text-[13px] text-foreground/65">We&apos;ll show which plan does best for it. You choose the goal and the plan, and can change either any time.</p>
        <div className="mt-4 grid gap-2">
          {GOALS.map((g) => {
            const active = settings.goal === g;
            return (
              <button
                key={g}
                onClick={() => applyGoal(g)}
                className={`press flex items-start gap-3 rounded-2xl border p-3 text-left ${
                  active ? "border-primary bg-primary/10" : "border-border"
                }`}
              >
                <span className="text-2xl leading-none">{GOAL_META[g].icon}</span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5">
                    <span className={`font-semibold ${active ? "text-primary" : ""}`}>{GOAL_META[g].short}</span>
                    {g === "maxCapital" && (
                      <span className="rounded-full bg-accent/15 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-accent">Most common</span>
                    )}
                  </span>
                  <span className="mt-0.5 block text-[12px] leading-snug text-foreground/65">{GOAL_META[g].blurb}</span>
                  <span className={`mt-1 block text-[12px] font-medium leading-snug ${active ? "text-foreground/70" : "text-foreground/65"}`}>
                    → {planGist(recAll[g])}
                  </span>
                </span>
                {active && <span className="ml-auto shrink-0 self-start text-primary">✓</span>}
              </button>
            );
          })}
        </div>
        {!isDecided(settings, "goal") && (
          <p className="mt-3 rounded-xl border border-accent/40 bg-accent/10 px-3 py-2 text-[12.5px] leading-relaxed text-foreground/80">
            You haven&apos;t picked a goal yet. Until you do, the recommendation below assumes{" "}
            <strong>{GOAL_META[settings.goal].short.toLowerCase()}</strong>. Tap the goal you want.
          </p>
        )}
        <p className="mt-3 rounded-xl bg-gain/5 px-3 py-2 text-[12px] leading-relaxed text-foreground/70">
          {goalsAgree ? (
            <>
              🤖 For your numbers, all three goals lead to the <strong>same recommended plan</strong> (the line under each
              is identical){recAll.maxCapital.useConversions ? <>, and it does include some Roth conversions</> : <>, and it does <strong>not</strong> call for Roth conversions</>}.
              You still choose the goal and the plan.
            </>
          ) : (
            <>
              🤖 Your goals would lead to <strong>different plans</strong> — the one-line summary under each button shows
              how.{" "}
              {isDecided(settings, "goal") ? (
                <>
                  You picked <strong>{GOAL_META[settings.goal].short}</strong>.
                </>
              ) : (
                <>Pick the one that matters most to you.</>
              )}
            </>
          )}
        </p>
        {(() => {
          // The plan is its own decision: the recommendation for the goal next to
          // the plan the numbers use now; the user taps to choose.
          const chosen = isDecided(settings, "plan") || settings.planCustomized;
          const active = { strategy: settings.strategy, bracketTarget: settings.bracketTarget, useConversions: settings.useConversions, convertMode: settings.convertMode };
          const activeCand = rec.ranked.find((c) => configMatches(c.config, active));
          const recM = recState.target.metrics;
          const curM = activeCand?.metrics ?? metricsOf(proj);
          const row = (label: string, a: number, b: number, lowerBetter = false) => {
            const d = b - a;
            return (
              <span className="contents">
                <span className="text-foreground/70">{label}</span>
                <span className="text-right">{moneyCompact(a)}</span>
                <span className="text-right">
                  {moneyCompact(b)}
                  {Math.abs(d) >= 1_000 && (
                    <span className={`block text-[10px] ${(lowerBetter ? d < 0 : d > 0) ? "text-gain" : "text-tax"}`}>
                      {d > 0 ? "+" : "−"}
                      {moneyCompact(Math.abs(d))}
                    </span>
                  )}
                </span>
              </span>
            );
          };
          return (
            <div className={`mt-3 rounded-2xl border p-3 ${chosen ? "border-border" : "border-accent/50 bg-accent/[0.06]"}`}>
              <div className="text-[13px] font-semibold">
                {chosen ? (onRec ? "✓ Your plan: the one recommended for this goal" : "✓ Your plan (your choice)") : "Choose your plan"}
              </div>
              {recState.pending ? (
                <p className="mt-1 text-[12px] text-foreground/65">
                  <span className="inline-block animate-pulse">↻ Checking the top plans across simulated markets…</span>
                </p>
              ) : onRec ? (
                <p className="mt-1 text-[12px] leading-relaxed text-foreground/70">
                  {planGist(recState.target.config)}.{" "}
                  {chosen ? (
                    <>You chose it; the whole app follows it.</>
                  ) : (
                    <>
                      This is the plan recommended for <strong>{GOAL_META[settings.goal].short.toLowerCase()}</strong>. The
                      numbers use it as an assumption until you choose.
                    </>
                  )}
                </p>
              ) : (
                <>
                  <p className="mt-1 text-[12px] leading-relaxed text-foreground/70">
                    {chosen ? "Your plan" : "The numbers use now (not chosen yet)"}: <strong>{planGist(active)}</strong>. Recommended for{" "}
                    <strong>{GOAL_META[settings.goal].short.toLowerCase()}</strong>: <strong>{planGist(recState.target.config)}</strong>.
                    What changes if you switch:
                  </p>
                  <div className="mt-1.5 grid grid-cols-[1fr_auto_auto] gap-x-3 gap-y-0.5 text-[11.5px] tabular">
                    <span />
                    <span className="text-right text-[10px] font-semibold uppercase tracking-wide text-foreground/55">{chosen ? "Yours" : "Now"}</span>
                    <span className="text-right text-[10px] font-semibold uppercase tracking-wide text-foreground/55">Recommended</span>
                    {row("Your family keeps", curM.netWealth, recM.netWealth)}
                    {row("Lifetime tax", curM.lifetimeTax, recM.lifetimeTax, true)}
                    {row("Medicare surcharges", curM.lifetimeIrmaa, recM.lifetimeIrmaa, true)}
                    {row("Largest RMD", curM.peakRmd, recM.peakRmd, true)}
                  </div>
                </>
              )}
              {!recState.pending && (!chosen || !onRec) && (
                <div className="mt-2 flex flex-wrap gap-2">
                  <button onClick={useRecPlan} className="press rounded-full bg-primary px-3 py-1 text-[12px] font-semibold text-white">
                    {onRec ? "Use this plan" : "Use the recommended plan"}
                  </button>
                  {!chosen && !onRec && (
                    <button onClick={keepPlan} className="press rounded-full border border-primary px-3 py-1 text-[12px] font-semibold text-primary">
                      Keep the current one
                    </button>
                  )}
                </div>
              )}
              <p className="mt-1.5 text-[10.5px] leading-snug text-foreground/60">
                Or pick the withdrawal method yourself below{showMostMoney ? ", or compare the top plans across markets" : ""}.
              </p>
            </div>
          );
        })()}
        {/* Advanced: the withdrawal-order machinery, for people who want to steer it
            directly. Lives HERE (the goal decision's step) so no consequential
            control exists only on a detail page. Overriding marks the plan custom. */}
        <Info q="Advanced: pick the withdrawal method yourself" className="mt-3">
          <p className="mb-2">
            A &quot;method&quot; is the <em>order</em>{" "}money comes out of your accounts. Pick one here and it becomes
            your plan&apos;s method; it stays until you change it.
          </p>
          <div className="flex flex-wrap gap-2">
            {(["smart", "conventional", "proportional"] as const).map((s) => (
              <button
                key={s}
                onClick={() => updateSettings({ strategy: s, planCustomized: true, ...decide(settings, "plan") })}
                className={`press whitespace-nowrap rounded-full px-3 py-1.5 text-[12px] font-medium ${
                  settings.strategy === s ? "bg-primary text-white" : "border border-border bg-card text-foreground/70"
                }`}
              >
                {STRATEGY_META[s].label}
              </button>
            ))}
          </div>
          <p className="mt-1.5 text-[11px] text-foreground/65">{STRATEGY_META[settings.strategy].blurb}</p>
          {settings.strategy === "smart" && (
            <div className="mt-2">
              <div className="text-[12px] font-semibold text-foreground/70">Fill pre-tax up to this bracket</div>
              <div className="mt-1.5 grid grid-cols-4 gap-1.5">
                {([0.12, 0.22, 0.24, 0.32] as const).map((b) => (
                  <button
                    key={b}
                    onClick={() => updateSettings({ bracketTarget: b, planCustomized: true, ...decide(settings, "plan") })}
                    className={`press rounded-lg border py-1.5 text-center text-[12px] font-bold ${
                      settings.bracketTarget === b ? "border-primary bg-primary/10 text-primary" : "border-border text-foreground/65"
                    }`}
                  >
                    {Math.round(b * 100)}%
                  </button>
                ))}
              </div>
              <p className="mt-1 text-[11px] text-foreground/65">
                The highest rate you&apos;ll accept to voluntarily pull extra pre-tax dollars now — not your overall
                tax rate.
              </p>
            </div>
          )}
        </Info>
        {showMostMoney && (
          <Collapsible title="Advanced: compare the top plans across markets" defaultOpenDesktop={false} className="mt-2">
            {mostMoneyPanel()}
          </Collapsible>
        )}
      </div>
    ),
  });

  // STEP — "most money" method (only for maxCapital, when there are distinct plans to
  // weigh). Ranks the finalists by how they do across the SAME simulated markets, by
  // the metric the user picks. The user taps a plan to choose it; nothing is applied for them.
  // Folded into the goal step as an optional "Advanced" panel: the winner is
  // only ranked here, so a first-time customer never has to weigh win-rate
  // vs median before seeing their plan.
  const showMostMoney = settings.goal === "maxCapital" && finalists.length >= 2;
  const mostMoneyPanel = () => {
        const metric = settings.mostMoneyMetric;
        const METRIC_BTN: Record<MostMoneyMetric, string> = {
          winRate: "Wins most often",
          median: "Highest typical",
          mean: "Highest average",
        };
        const valueOf = (s: MostMoneyStat) => (metric === "winRate" ? s.winRate : metric === "median" ? s.median : s.mean);
        const ranked = mmFresh
          ? finalists.map((f, i) => ({ f, s: mostMoney![i] })).sort((a, b) => valueOf(b.s) - valueOf(a.s))
          : finalists.map((f) => ({ f, s: null as MostMoneyStat | null }));
        return (
          <div>
            <p className="text-[13px] leading-relaxed text-foreground/65">
              &ldquo;Most money&rdquo; depends on the markets you get. So we run your top {finalists.length} plans through the{" "}
              <strong>same</strong>{" "}hundreds of simulated markets and rank them. Tap a plan to choose it.
            </p>
            <div className="mt-3">
              <div className="mb-1.5 text-[12px] font-semibold text-foreground/70">Score plans by</div>
              <div className="grid grid-cols-3 gap-2">
                {(["winRate", "median", "mean"] as const).map((k) => (
                  <button
                    key={k}
                    onClick={() => updateSettings({ mostMoneyMetric: k })}
                    className={`press rounded-xl border px-2 py-2 text-[12px] font-semibold ${metric === k ? "border-primary bg-primary/10 text-primary" : "border-border text-foreground/65"}`}
                  >
                    {METRIC_BTN[k]}
                  </button>
                ))}
              </div>
              <p className="mt-1.5 text-[11px] leading-snug text-foreground/65">
                {metric === "winRate"
                  ? "Ends up with the most in the largest share of markets (it can lose some — it wins most)."
                  : metric === "median"
                    ? "Highest typical (middle) ending estate — the steadiest, most-likely outcome."
                    : "Highest average ending estate — rewards upside, can favor a riskier plan."}
              </p>
            </div>

            {!mmFresh ? (
              <div className="mt-4 rounded-2xl border border-border p-5 text-center text-[13px] text-foreground/65">
                <span className="inline-block animate-pulse">↻ Running your plans through the markets…</span>
              </div>
            ) : (
              <>
                <div className="mt-4 space-y-2">
                  {ranked.map(({ f, s }, i) => {
                    if (!s) return null;
                    const winner = i === 0; // best under the current measure
                    const active = configMatches(
                      { strategy: settings.strategy, bracketTarget: settings.bracketTarget, useConversions: settings.useConversions, convertMode: settings.convertMode },
                      f.config,
                    );
                    return (
                      <button
                        key={f.label}
                        onClick={() =>
                          updateSettings({
                            strategy: f.config.strategy,
                            bracketTarget: f.config.bracketTarget,
                            useConversions: f.config.useConversions,
                            convertMode: f.config.convertMode,
                            convertUntilAge: rec.chosenConvertUntilAge,
                            planCustomized: true,
                            ...NO_YEAR_EDITS,
                            ...decide(settings, "plan"),
                          })
                        }
                        className={`press block w-full rounded-2xl border p-3 text-left ${active ? "border-primary bg-primary/[0.06]" : "border-border"}`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className={`text-[13px] font-semibold ${active ? "text-primary" : ""}`}>{f.label}</span>
                          <span className="flex shrink-0 items-center gap-1">
                            {winner && <Pill tone="roth">Recommended</Pill>}
                            {active && <Pill tone="gain">{isDecided(settings, "plan") || settings.planCustomized ? "✓ Your plan" : "Assumed now"}</Pill>}
                          </span>
                        </div>
                        <div className="mt-2 grid grid-cols-3 gap-2 text-center">
                          <Stat label="Wins" value={`${(s.winRate * 100).toFixed(1)}%`} hot={metric === "winRate"} />
                          <Stat label="Typical" value={money(Math.round(s.median))} hot={metric === "median"} />
                          <Stat label="Average" value={money(Math.round(s.mean))} hot={metric === "mean"} />
                        </div>
                      </button>
                    );
                  })}
                </div>
                <p className="mt-2 text-center text-[11px] text-foreground/65">Tap a plan to choose it.</p>
              </>
            )}
            <p className="mt-3 rounded-xl bg-gain/[0.06] px-3 py-2 text-[12px] leading-relaxed text-foreground/70">
              💡 The <strong>Recommended</strong>{" "}plan is the best under the measure you picked. Nothing is applied for
              you: tap the plan you want. Win-rate is the measure a planner would call &ldquo;most likely to leave you the
              most&rdquo;; median is the steadier choice; average chases upside.
            </p>
          </div>
        );
  };

  steps.push({
    key: "spend",
    chapter: "spending",
    render: () => {
      const cur = sweep.at(localSpend);
      const compPct = Math.max(0, Math.min(100, (sweep.comfortableMax / sweep.max) * 100));
      const sustPct = Math.max(compPct, Math.min(100, (sweep.sustainableMax / sweep.max) * 100));
      const zone = localSpend <= sweep.comfortableMax ? "comfortable" : localSpend <= sweep.sustainableMax ? "tight" : "short";
      const hasRoom = sweep.sustainableMax > 0;
      const pos = (v: number) => Math.max(0, Math.min(100, (v / SPEND_MAX) * 100));
      const round5 = (n: number) => Math.round(n / 5_000) * 5_000;
      const floor5 = (n: number) => Math.floor(n / 5_000) * 5_000;
      const safeX = safeSpend?.safe ?? null;
      const safeAtLeast = !!safeSpend?.atLeast;
      const underRoom = safeX != null ? safeX - localSpend : 0;
      const weakYear = Math.floor(sweep.sustainableMax / 1_000) * 1_000;
      const shortTier = (label: string) => label.replace(" surcharge", "").replace("Standard premium", "standard premium");

      // Ticks under the slider: the safe ceilings (green/amber) and every IRMAA
      // cliff the chosen plan would hit (red), each placed at the spending level
      // where it bites.
      const markers: { key: string; value: number; cls: string; title: string; dotted?: boolean }[] = [];
      if (hasRoom && sweep.comfortableMax > 0 && sweep.comfortableMax < SPEND_MAX)
        markers.push({ key: "comf", value: sweep.comfortableMax, cls: "bg-gain", title: "Cushion even in a weak market" });
      if (hasRoom && sweep.sustainableMax > sweep.comfortableMax + 5_000 && sweep.sustainableMax < SPEND_MAX)
        markers.push({ key: "sust", value: sweep.sustainableMax, cls: "bg-accent", title: "Lasts even in a weak market" });
      if (safeX != null && safeX < SPEND_MAX)
        markers.push({ key: "safe", value: safeX, cls: "bg-primary", title: "Safe (lasts in at least 900 of 1,000 simulated markets)" });
      if (keepBal?.keep != null && keepBal.keep < SPEND_MAX)
        markers.push({ key: "keep", value: keepBal.keep, cls: "bg-foreground", title: "Keeps your balance (a typical market ends with today's savings, in today's dollars)" });
      // The IRMAA lines are drawn DOTTED — they mark where this year's income would
      // cross a Medicare surcharge. Because spending is funded partly from cash/Roth/
      // basis (not taxable income), this line sits far to the right of your spending:
      // it's the "typical" cliff that doesn't bind you yet.
      impact.irmaaCliffs
        .filter((c) => c.spend > 0 && c.spend < SPEND_MAX)
        .forEach((c, i) => markers.push({ key: `irmaa${i}`, value: c.spend, cls: "bg-tax", title: `Medicare (IRMAA) line → ${c.toLabel}`, dotted: true }));

      // The RECOMMENDED amount: the spend whose savings draw lands at the classic
      // ~4% safe-withdrawal pace (capped so it's never above what the downside
      // sweep says is sustainable). This is the headline "quick amount" — a
      // recognizable, advisor-grade anchor — so the user has a default to start from.
      let recSpend: number | null = null;
      if (portfolioTotal > 0) {
        const target = 0.04 * portfolioTotal;
        const pts = impact.points;
        for (let i = 1; i < pts.length; i++) {
          if (pts[i - 1].draw < target && pts[i].draw >= target) {
            const t = pts[i].draw === pts[i - 1].draw ? 0 : (target - pts[i - 1].draw) / (pts[i].draw - pts[i - 1].draw);
            recSpend = round5(pts[i - 1].spend + (pts[i].spend - pts[i - 1].spend) * t);
            break;
          }
        }
        // Fallback for large portfolios: a 4% DRAW can land beyond the slider's max
        // spending (you'd never spend that much), so the crossing above isn't found.
        // Anchor the recommended on ~4% of savings as a spend instead, so there's
        // always a sensible default chip. Either way, cap at the sustainable ceiling.
        if (recSpend == null) recSpend = floor5(Math.min(SPEND_MAX, target));
        if (recSpend != null && hasRoom && sweep.sustainableMax > 5_000) recSpend = Math.min(recSpend, floor5(sweep.sustainableMax));
        if (recSpend != null && recSpend < 5_000) recSpend = null;
      }

      // Secondary "quick amounts": just under each IRMAA cliff, and the most you
      // could safely spend. Deduped (within $5k) and sorted.
      const rawChips: { label: string; value: number; cls: string }[] = [];
      impact.irmaaCliffs.forEach((c) => {
        const v = floor5(c.spend - 2_500); // land just UNDER the cliff
        if (v >= 5_000 && v < SPEND_MAX) rawChips.push({ label: `Under ${shortTier(c.toLabel)}`, value: v, cls: "border-tax/40 text-tax" });
      });
      if (hasRoom && sweep.sustainableMax > 5_000 && sweep.sustainableMax <= SPEND_MAX)
        rawChips.push({ label: "Most you can afford", value: floor5(sweep.sustainableMax), cls: "border-accent/50 text-accent" });
      // The SUGGESTED amount is the comfortable ceiling (what you can spend without
      // worry); the classic 4% pace, when it differs, stays as an ordinary chip.
      if (safeX != null && safeX >= 5_000) {
        const sug = Math.min(SPEND_MAX, floor5(safeX));
        if (recSpend != null && Math.abs(recSpend - sug) >= 5_000)
          rawChips.push({ label: "4% pace", value: recSpend, cls: "border-border text-foreground/70" });
        recSpend = sug;
      }
      const otherChips: typeof rawChips = [];
      rawChips
        .sort((a, b) => a.value - b.value)
        .forEach((c) => {
          if (recSpend != null && Math.abs(c.value - recSpend) < 5_000) return; // don't duplicate the recommended
          if (!otherChips.some((x) => Math.abs(x.value - c.value) < 5_000)) otherChips.push(c);
        });
      const chips = otherChips.slice(0, 3);

      // Confidence band (today's dollars) for the "what's it worth at the end"
      // readout — a real range, not a single number. Settles a beat behind a drag.
      const cw = confidence?.endingWealthReal;
      const band = confidence?.bandReal;
      // Does spending actually move the IRMAA tier, or is it pinned by other income
      // (SS, dividends, forced RMDs)? If your MAGI at this spend is already at the
      // floor it'd be with ZERO spending, then spending isn't adding to it — so you
      // can't trim your way under the cliff. Say that honestly instead of implying
      // a smaller spend would help.
      const baseMagi = impact.points[0]?.magi ?? 0;
      const irmaaPinned = irmaaEnrollees > 0 && !!irmaaCliff?.inSurcharge && liveImpact.magi <= baseMagi + 5_000;

      return (
        <div>
          <h2 className="text-xl font-bold leading-snug">How much do you want to spend each year?</h2>
          {/* The "retirement paycheck": lead with what you're ALLOWED to spend. Careful
              savers chronically under-spend, so the permission comes before the dial. */}
          {safeSpend == null ? (
            <div className="mt-3 rounded-2xl border border-gain/30 bg-gain/[0.07] p-3 text-[15px] text-foreground/75" aria-live="polite">
              Working out what you can safely spend…
            </div>
          ) : safeX != null && safeX >= 5_000 ? (
            <div className="mt-3 rounded-2xl border border-gain/30 bg-gain/[0.07] p-3">
              <p className="text-[16px] font-semibold leading-snug">
                You can safely spend {safeAtLeast ? "at least" : "up to"}{" "}
                <span className="tabular text-gain">{money(safeX)} a year</span> —{" "}
                <span className="tabular text-gain">{money(Math.round(safeX / 12))} a month</span>
                {plan.filingStatus === "mfj" ? " (both of you)" : ""}.
              </p>
              {hasRoom && weakYear >= 5_000 && (
                <p className="mt-1 text-[14px] leading-snug text-foreground/70">
                  Even if markets stay below average for decades, about{" "}
                  <strong>{money(weakYear)} a year</strong> would still last.
                </p>
              )}
            </div>
          ) : null}
          {safeSpend != null &&
            (keepBal === undefined ? (
              <p className="mt-2 text-[14px] text-foreground/75" aria-live="polite">
                Working out what keeps your balance…
              </p>
            ) : (
              <div className="rounded-2xl border border-border bg-card/60 px-3 pb-3 pt-0 text-foreground/85">
                <KeepBalanceBlock
                  showPair={false}
                  safe={safeX}
                  keep={keepBal}
                  endAge={settings.endAge}
                  who={plan.filingStatus === "mfj" ? "both of you" : "you"}
                />
              </div>
            ))}
          <p className="mt-2 text-[13px] text-foreground/65">
            Your <strong>take-home</strong> target — money in your pocket after all taxes. As you move it, watch your tax
            rate, your Medicare (IRMAA) tier, and what your savings are worth at the end all update below.
          </p>
          <div className="mt-4 text-center">
            <div className="tabular text-4xl font-bold text-primary">
              <AnimatedNumber value={localSpend} format={(n) => money(n)} />
            </div>
            <div className="text-[13px] text-foreground/65">per year, after tax</div>
            <div className="tabular text-xl font-semibold text-primary/85">
              ≈ {money(Math.round(localSpend / 12))} a month
            </div>
            {plan.filingStatus === "mfj" && <div className="text-[13px] text-foreground/65">total for both of you</div>}
          </div>

          {/* Under-spending callout — live with the slider. Only claims growth when the
              (cautious, below-average-market) projection really ends above today's total. */}
          {safeX != null && underRoom >= 5_000 && !cur.depleted && (
            <div className="mt-3 rounded-2xl border border-primary/25 bg-primary/[0.06] p-3 text-[14px] leading-relaxed text-foreground/80" aria-live="polite">
              {cur.endingEstateReal > sweep.startingTotal ? (
                <p>
                  At <strong>{money(localSpend)} a year</strong>, your savings keep growing — even in a below-average market,
                  to about <strong>{moneyCompact(cur.endingEstateReal)}</strong> by age {settings.endAge}{" "}in today&apos;s
                  dollars (you have {moneyCompact(sweep.startingTotal)} now).
                </p>
              ) : (
                <p>
                  At <strong>{money(localSpend)} a year</strong>, even in a below-average market you&apos;d still have about{" "}
                  <strong>{moneyCompact(cur.endingEstateReal)}</strong> left at age {settings.endAge}{" "}in today&apos;s dollars
                  (you have {moneyCompact(sweep.startingTotal)} now).
                </p>
              )}
              <p className="mt-1">
                That&apos;s money you saved to enjoy. You could spend about{" "}
                <strong>{money(Math.floor(underRoom / 12 / 10) * 10)} more a month</strong>{" "}and still be safe. If
                leaving more to family is your goal, that&apos;s a fine choice too — this is just the extra room if you want it.
              </p>
            </div>
          )}

          {/* Colored "how much you can spend" zones with the slider thumb riding
              directly ON the zone bar (iOS style: the bar IS the track). */}
          <div className="relative mt-4">
            <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-foreground/5">
              <div className="bg-gain/70" style={{ width: `${compPct}%` }} title="Comfortable" />
              <div className="bg-accent/60" style={{ width: `${sustPct - compPct}%` }} title="Doable but tight" />
              <div className="bg-tax/50" style={{ width: `${100 - sustPct}%` }} title="Runs short" />
            </div>
            <input
              type="range"
              min={0}
              max={SPEND_MAX}
              step={5_000}
              value={Math.min(SPEND_MAX, localSpend)}
              onChange={(e) => {
                setLocalSpend(Number(e.target.value));
                if (!isDecided(settings, "spending")) updateSettings(decide(settings, "spending"));
              }}
              className="ios-range ios-range-overlay absolute inset-x-0 top-1/2 w-full -translate-y-1/2"
              aria-label="Yearly spending"
            />
          </div>

          {/* Marker rail: where the safe ceilings and the IRMAA cliffs fall, in
              spending terms — so the cliffs aren't a surprise you only meet later. */}
          {markers.length > 0 && (
            <>
              <div className="relative mt-1 h-4">
                {markers.map((m) =>
                  m.dotted ? (
                    <div
                      key={m.key}
                      className="absolute top-0 h-4 w-0 -translate-x-1/2 border-l-2 border-dotted border-tax"
                      style={{ left: `${pos(m.value)}%` }}
                      title={`${m.title} — kicks in around ${money(m.value)}/yr of spending`}
                    />
                  ) : (
                    <div
                      key={m.key}
                      className={`absolute top-0 h-3 w-[2px] -translate-x-1/2 rounded-full ${m.cls}`}
                      style={{ left: `${pos(m.value)}%` }}
                      title={`${m.title} — ${money(m.value)}/yr`}
                    />
                  ),
                )}
              </div>
              <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[10px] text-foreground/65">
                <span className="flex items-center gap-1"><span className="inline-block h-2 w-[2px] rounded-full bg-gain" /> cushion even in a weak market</span>
                {markers.some((m) => m.key === "safe") && (
                  <span className="flex items-center gap-1"><span className="inline-block h-2 w-[2px] rounded-full bg-primary" /> safe (lasts in at least 900 of 1,000 simulated markets)</span>
                )}
                {markers.some((m) => m.key === "keep") && (
                  <span className="flex items-center gap-1"><span className="inline-block h-2 w-[2px] rounded-full bg-foreground" /> keeps your balance (typical market ends with today&apos;s savings)</span>
                )}
                {markers.some((m) => m.key === "sust") && (
                  <span className="flex items-center gap-1"><span className="inline-block h-2 w-[2px] rounded-full bg-accent" /> lasts even in a weak market</span>
                )}
                {markers.some((m) => m.dotted) && (
                  <span className="flex items-center gap-1"><span className="inline-block h-2.5 w-0 border-l-2 border-dotted border-tax" /> 🏥 where IRMAA would start (you&apos;re under it now)</span>
                )}
              </div>
            </>
          )}

          {/* Each year after this: grow with inflation (sensible default) or stay flat.
              Costs rise, so flat spending for decades quietly erodes your lifestyle — we
              default to keeping it steady in real terms, but let you choose flat. */}
          {(() => {
            const yearsToEnd = Math.max(0, settings.endAge - plan.selfAge);
            const grownAtEnd = localSpend * Math.pow(1 + settings.inflationRate, yearsToEnd);
            return (
              <div className="mt-4 rounded-2xl border border-border p-3">
                <div className="text-[12px] font-semibold">Each year after this…</div>
                <p className="mt-0.5 text-[12px] leading-relaxed text-foreground/65">
                  Prices rise over time. Growing your spending with inflation (about{" "}
                  {percent(settings.inflationRate, 1)}/yr) keeps your lifestyle the same — {money(localSpend)} today
                  would be about <strong>{money(Math.round(grownAtEnd))}</strong>/yr at age {settings.endAge}. You choose
                  how the forecast treats it:
                </p>
                <div className="mt-2 grid grid-cols-3 gap-2">
                  <button
                    onClick={() => updateSettings({ spendingStrategy: "constant", ...decide(settings, "spendingStrategy") })}
                    className={`press rounded-xl border p-2 text-left ${settings.spendingStrategy === "constant" ? "border-primary bg-primary/10" : "border-border"}`}
                  >
                    <div className="text-[12px] font-semibold">Grow with inflation</div>
                    <div className="text-[10px] text-foreground/65">keeps your lifestyle</div>
                  </button>
                  <button
                    onClick={() => updateSettings({ spendingStrategy: "flatNominal", ...decide(settings, "spendingStrategy") })}
                    className={`press rounded-xl border p-2 text-left ${settings.spendingStrategy === "flatNominal" ? "border-primary bg-primary/10" : "border-border"}`}
                  >
                    <div className="text-[12px] font-semibold">Keep it flat</div>
                    <div className="text-[10px] text-foreground/65">same dollars · buys less each year</div>
                  </button>
                  <button
                    onClick={() => updateSettings({ spendingStrategy: "guardrails", ...decide(settings, "spendingStrategy") })}
                    className={`press rounded-xl border p-2 text-left ${settings.spendingStrategy === "guardrails" ? "border-primary bg-primary/10" : "border-border"}`}
                  >
                    <div className="text-[12px] font-semibold">Guardrails</div>
                    <div className="text-[10px] text-foreground/65">trim in bad years, raise in good</div>
                  </button>
                </div>
                {settings.spendingStrategy === "guardrails" && (
                  <p className="mt-2 text-[11.5px] leading-snug text-foreground/65">
                    The forecast follows these rules: no inflation raise after a down year if you&apos;re already
                    withdrawing more than at the start; a 10% cut when your withdrawal rate climbs more than 20% above
                    the starting rate (not in the last 15 years of the plan); a 10% raise when it falls more than 20%
                    below. In real life, you decide each year whether to adjust.
                  </p>
                )}
                {!isDecided(settings, "spendingStrategy") && (
                  <NotChosen
                    assumed={settings.spendingStrategy === "flatNominal" ? "keeping it flat" : settings.spendingStrategy === "guardrails" ? "guardrails" : "growing with inflation"}
                    onChoose={() => updateSettings(decide(settings, "spendingStrategy"))}
                  />
                )}
              </div>
            );
          })()}

          {!isDecided(settings, "spending") && (
            <NotChosen assumed={`${money(localSpend)} a year`} onChoose={() => updateSettings(decide(settings, "spending"))} />
          )}

          {/* Quick amounts — anchor the choice to a meaningful number in one tap.
              The recommended ~4% safe-pace amount leads, styled as the default. */}
          {(recSpend != null || chips.length > 0) && (
            <div className="mt-3">
              <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-foreground/65">Quick amounts</div>
              <div className="flex flex-wrap gap-2">
                {recSpend != null && (() => {
                  const active = Math.abs(localSpend - recSpend) < 2_500;
                  return (
                    <button
                      onClick={() => {
                        setLocalSpend(recSpend!);
                        updateSettings(decide(settings, "spending"));
                      }}
                      className={`press rounded-full border px-3 py-1 text-[12px] font-semibold ${active ? "border-primary bg-primary text-white" : "border-primary bg-primary/10 text-primary"}`}
                    >
                      ✓ Suggested for you · {moneyCompact(recSpend)} (≈ {moneyCompact(Math.round(recSpend / 12))}/mo)
                    </button>
                  );
                })()}
                {chips.map((c) => {
                  const active = Math.abs(localSpend - c.value) < 2_500;
                  return (
                    <button
                      key={c.label}
                      onClick={() => {
                        setLocalSpend(c.value);
                        updateSettings(decide(settings, "spending"));
                      }}
                      className={`press rounded-full border px-3 py-1 text-[12px] font-medium ${active ? "border-primary bg-primary/10 text-primary" : `${c.cls} bg-transparent`}`}
                    >
                      {c.label} · {moneyCompact(c.value)}
                    </button>
                  );
                })}
              </div>
              {recSpend != null && (
                <p className="mt-1 text-[10px] leading-snug text-foreground/65">
                  Suggested = the most you can spend and still be comfortable, even in a below-average market.
                </p>
              )}
            </div>
          )}

          {/* Live "what this number means right now" — tax rate + Medicare tier,
              both reading off the chosen spending so they move with the slider. */}
          <div className="mt-3 grid grid-cols-2 gap-2">
            <div className="rounded-xl border border-border bg-card/60 p-2.5">
              <div className="text-[10px] uppercase tracking-wide text-foreground/65">Tax this year</div>
              <div className="tabular text-lg font-bold text-foreground/85">{localSpend === household.annualSpending ? <MathScope household={household} plan={planNoConv} note="Spending only, before any Roth conversion."><M t="tax">{moneyCompact(liveImpact.totalTax)}</M></MathScope> : moneyCompact(liveImpact.totalTax)}</div>
              <div className="text-[10px] leading-snug text-foreground/65">
                federal + state · from your spending
                {liveImpact.marginalRate > 0.12 ? ` · top bracket ${percent(liveImpact.marginalRate, 0)}` : ""}
              </div>
            </div>
            <div className={`rounded-xl border p-2.5 ${irmaaCliff?.inSurcharge ? "border-tax/30 bg-tax/[0.05]" : "border-border bg-card/60"}`}>
              <div className="text-[10px] uppercase tracking-wide text-foreground/65">Medicare (IRMAA)</div>
              {irmaaEnrollees === 0 ? (
                <>
                  <div className="text-[13px] font-bold text-foreground/70">Not yet</div>
                  <div className="text-[10px] leading-snug text-foreground/65">starts at 65</div>
                </>
              ) : medicareEnrollees === 0 && !irmaaCliff?.inSurcharge ? (
                <>
                  <div className="text-[13px] font-bold text-gain">No surcharge</div>
                  <div className="text-[10px] leading-snug text-foreground/65">
                    counts already — this income sets your first premium at 65
                    {irmaaCliff && Number.isFinite(irmaaCliff.distance) ? ` · ${moneyCompact(irmaaCliff.distance)} of room` : ""}
                  </div>
                </>
              ) : irmaaCliff?.inSurcharge ? (
                <>
                  <div className="tabular text-lg font-bold text-tax">+{moneyCompact(irmaaCliff.curSurcharge)}/yr</div>
                  <div className="text-[10px] leading-snug text-foreground/65">
                    {shortTier(irmaaCliff.curLabel)} · {money(Math.round(irmaaCliff.curPerPersonMo))}/mo per person
                    {irmaaCliff.enrollees > 1 ? ` × ${irmaaCliff.enrollees}` : ""}
                    {medicareEnrollees === 0 ? " · your first premium, at 65" : ""}
                  </div>
                  <div className="mt-0.5 text-[10px] leading-snug text-foreground/65">
                    = {money(Math.round(irmaaCliff.curPartB))} Part B + {money(Math.round(irmaaCliff.curPartD))} Part D
                  </div>
                </>
              ) : (
                <>
                  <div className="text-[13px] font-bold text-gain">No surcharge</div>
                  <div className="text-[10px] leading-snug text-foreground/65">
                    {irmaaCliff && Number.isFinite(irmaaCliff.distance) ? `${moneyCompact(irmaaCliff.distance)} of room` : "well clear"}
                  </div>
                </>
              )}
            </div>
          </div>
          {pretaxShare > 0.2 && (
            <p className="mt-1.5 text-[13px] leading-snug text-foreground/65">
              This is from your <strong>spending alone</strong>. Your Roth conversion is the <strong>next step</strong> — it adds
              taxable income on top of this, which is what can push your Medicare (IRMAA) tier up.
            </p>
          )}

          {/* Why no IRMAA today can be temporary: a take-home spend funded largely from
              already-taxed/non-taxable money (cash & CD principal, brokerage cost basis,
              Roth) keeps MAGI low NOW — but as those drain and RMDs ramp, MAGI climbs and
              a surcharge can arrive. Only shown when the gap is real AND the no-conversion
              projection actually crosses into IRMAA in a future year. */}
          {(() => {
            if (irmaaCliff?.inSurcharge) return null; // already in surcharge — covered above
            const magiNow = Math.round(liveImpact.magi);
            const spendNow = Math.round(localSpend);
            const gap = spendNow - magiNow;
            const firstIrmaa = compare.none.rows.find((r) => r.irmaa > 0 && r.year > year);
            if (!firstIrmaa || gap < 50_000) return null;
            return (
              <p className="mt-2 rounded-xl border border-ss/25 bg-ss/[0.06] px-3 py-2 text-[11.5px] leading-relaxed text-foreground/70">
                ⏳ <strong>Don&apos;t count on $0 IRMAA forever — this is mostly a &ldquo;right now&rdquo; thing.</strong> A big
                slice of your {money(spendNow)}{" "}comes from money that isn&apos;t taxable income — cash &amp; CD principal, the
                original cost of your brokerage holdings (you already paid tax on it), and any Roth — so your taxable income
                (MAGI) is only about {money(magiNow)} this year, well under the surcharge line. As those draw down and required
                withdrawals (RMDs) ramp up, more of your spending comes from pre-tax accounts and your MAGI climbs: even funding
                it the way you do now, your Forecast crosses into an IRMAA surcharge around <strong>{firstIrmaa.year}</strong>{" "}
                (age {firstIrmaa.selfAge}). No surprise later — it&apos;s already in the projections.
              </p>
            );
          })()}

          {/* Deep IRMAA policy — desktop only; mobile keeps the live tier readout above. */}
          <DesktopOnly>
          {irmaaEnrollees > 0 && (
            <Info q="How is this Medicare (IRMAA) number figured — and why doesn't it match Medicare's premium table?" sources={[SOURCES.irmaa]}>
              <p>
                <strong>IRMAA</strong> is an income-related surcharge that gets <strong>added on top of</strong> the standard
                Medicare premium everyone pays (in 2026 that base is about <strong>$203/mo</strong> for Part B, plus your Part D
                plan). Once your income crosses a threshold, you pay the standard premium <em>plus</em> this extra.
              </p>
              <p className="mt-2">
                Medicare quotes it <strong>per person, per month</strong>, and splits it into Part&nbsp;B and Part&nbsp;D. The figure
                here is the <strong>surcharge only</strong> (not the total premium), with Part&nbsp;B and Part&nbsp;D{" "}
                <strong>combined</strong>, then shown <strong>per year</strong> for the{" "}
                {irmaaEnrollees > 1 ? `${irmaaEnrollees} of you` : "one of you"}{" "}on Medicare{medicareEnrollees === 0 ? " when this bills (two years out — Medicare looks back at this year's income)" : ""}. So Medicare&apos;s own
                table looks bigger because it shows the <em>whole</em> monthly premium (standard + surcharge), each part on its own
                line — this shows just the added yearly cost.
              </p>
              {irmaaCliff?.inSurcharge && (
                <p className="mt-2 rounded-lg bg-tax/[0.06] px-2 py-1.5">
                  In your tier ({shortTier(irmaaCliff.curLabel)}) that&apos;s about{" "}
                  <strong>{money(Math.round(irmaaCliff.curPartB))}/mo Part&nbsp;B</strong> +{" "}
                  <strong>{money(Math.round(irmaaCliff.curPartD))}/mo Part&nbsp;D</strong> ≈{" "}
                  <strong>{money(Math.round(irmaaCliff.curPerPersonMo))}/mo per person</strong>. Part&nbsp;D alone tops out near{" "}
                  <strong>$91/mo</strong>{" "}even at the highest income — so the big piece is always Part&nbsp;B (that&apos;s why
                  this is far more than the ~$91 max on the Part&nbsp;D table).{" "}
                  {irmaaCliff.enrollees > 1 ? (
                    <>With <strong>{irmaaCliff.enrollees} of you</strong> on Medicare, the household pays{" "}
                    {money(Math.round(irmaaCliff.curPerPersonMo))} × 12 × {irmaaCliff.enrollees} ={" "}
                    <strong>{money(irmaaCliff.curSurcharge)}/yr</strong>.</>
                  ) : (
                    <>For the one of you on Medicare so far, that&apos;s {money(Math.round(irmaaCliff.curPerPersonMo))} × 12 ={" "}
                    <strong>{money(irmaaCliff.curSurcharge)}/yr</strong> (it doubles once both of you are enrolled).</>
                  )}
                </p>
              )}
              <p className="mt-2">
                The spending number above is your <strong>whole household&apos;s</strong>{" "}take-home — not per person. The
                IRMAA surcharge is the opposite: it&apos;s billed to <strong>each person</strong> on Medicare, so the yearly
                household cost is the per-person amount × the number of you enrolled.
              </p>
              <p className="mt-2">
                Your tier is set by your{" "}
                <strong>{plan.filingStatus === "single" ? "single-filer" : "married-filing-jointly"} MAGI from two years earlier</strong>{" "}
                — your 2026 premium uses your 2024 income. The brackets are the{" "}
                {plan.filingStatus === "single" ? "single" : "joint"} ones (for 2026, the surcharge starts at{" "}
                <strong>{plan.filingStatus === "single" ? "$109,000" : "$218,000"}</strong>{" "}of MAGI
                {plan.filingStatus === "single" ? "" : " — double the single-filer threshold"}).
              </p>
            </Info>
          )}
          </DesktopOnly>

          {/* Zone verdict — does it last, and what's left (live, downside path). */}
          {hasRoom && (
            <p
              className={`mt-3 rounded-xl px-3 py-2 text-[13px] leading-relaxed ${
                zone === "comfortable" ? "bg-gain/5 text-foreground/80" : zone === "tight" ? "bg-accent/10 text-foreground/80" : "bg-tax/5 text-foreground/80"
              }`}
            >
              {zone === "comfortable" && (
                <>✅ <strong>Comfortable.</strong> Even on a single cautious (below-average) market path your money lasts to{" "}
                  {settings.endAge}, leaving about <strong>{money(cur.endingEstateReal)}</strong>{" "}in today&apos;s dollars. The
                  range below stress-tests that across hundreds of markets.</>
              )}
              {zone === "tight" && (
                <>🟡 <strong>Doable, but tight.</strong> On a cautious market path it lasts to {settings.endAge}, ending with
                  only about <strong>{money(cur.endingEstateReal)}</strong>{" "}in today&apos;s dollars. The range below shows
                  how much the markets could swing that.</>
              )}
              {zone === "short" && (
                <>
                  🔴 <strong>Too high.</strong> At this level your savings would run short around{" "}
                  <strong>age {Number.isFinite(cur.depletionAge) ? cur.depletionAge : settings.endAge}</strong>{" "}
                  <em className="text-foreground/65">
                    on a deliberately cautious (below-average) market path — the odds check at the end of the
                    walkthrough weighs thousands of paths, good and bad, so its percentage can look friendlier than
                    this conservative read. Both are true; this is the safety margin.
                  </em>
                </>
              )}
            </p>
          )}

          {/* Withdrawal-rate guide — the classic "4% rule" yardstick. Desktop-only:
              the zone verdict above already gives mobile the sustainability read. */}
          <DesktopOnly>
          {portfolioTotal > 0 && (() => {
            const liveWR = liveImpact.draw / portfolioTotal;
            const drawing = liveImpact.draw > 0.5;
            const wrTone = !drawing || liveWR <= 0.045 ? "gain" : liveWR <= 0.06 ? "accent" : "tax";
            return (
              <p className={`mt-2 rounded-xl px-3 py-2 text-[12px] leading-relaxed bg-${wrTone}/[0.07] text-foreground/80`}>
                💡{" "}
                {!drawing ? (
                  <>Your guaranteed income covers this spending — you&apos;re not drawing from savings yet, so you&apos;re well within a sustainable pace.</>
                ) : (
                  <>
                    At this spending you&apos;d pull about <strong className={`text-${wrTone}`}>{(liveWR * 100).toFixed(1)}%</strong> of your{" "}
                    <strong>{money(portfolioTotal)}</strong> in savings this year.{" "}
                    {liveWR <= 0.045
                      ? "That's at or below the ~4–4.5% pace planners treat as sustainable for a long retirement — a comfortable draw."
                      : liveWR <= 0.06
                        ? "That's a bit above the classic ~4% pace — workable, but worth watching, especially before Social Security starts."
                        : "That's a steep pace versus the ~4% rule of thumb — the market-risk range below shows whether it holds up."}
                  </>
                )}
              </p>
            );
          })()}
          </DesktopOnly>

          {/* Portfolio value over time, as a confidence interval — the standard
              high-end "fan", not a single line. Reads off the off-thread Monte
              Carlo, which lags a drag; while it catches up we show "updating…"
              rather than a stale band that would contradict the verdict above. */}
          {/* The full market-risk range is detail — on mobile it lives on the final
              "how solid is this plan?" step; here we keep it only where there's room. */}
          <DesktopOnly>
          {(() => {
            const fanFresh = confidenceSpend != null && Math.abs(confidenceSpend - localSpend) < 2_500;
            const haveFan = band && band.length > 1 && cw;
            return (
              <div className="mt-3 rounded-2xl border border-border p-3">
                <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-foreground/65">
                  What your savings could be worth — range across {(confidence?.runs ?? 300).toLocaleString()} markets
                </div>
                {haveFan && fanFresh ? (
                  <>
                    <FanChart band={band!} height={180} yLabel={(n) => moneyCompact(n)} startAge={plan.selfAge} />
                    <p className="mt-1 text-[12px] leading-relaxed text-foreground/70">
                      At age {settings.endAge}, in today&apos;s dollars, your savings are likely worth between{" "}
                      <strong>{moneyCompact(cw!.p10)}</strong> and <strong>{moneyCompact(cw!.p90)}</strong> — typically around{" "}
                      <strong>{moneyCompact(cw!.p50)}</strong>. The shaded band is the middle range of outcomes; the line is the median.
                    </p>
                    <p className="mt-1 text-[10px] text-foreground/65">
                      Spans good and bad market sequences, not a single average path.
                    </p>
                    <Info q="How is this range figured?" sources={[SOURCES.monteCarlo, SOURCES.cma]}>
                      We replay your whole plan across {(confidence?.runs ?? 300).toLocaleString()}{" "}different market histories
                      (a &ldquo;Monte Carlo&rdquo; simulation). In each one, every year we roll the dice on stocks, bonds, cash,
                      and inflation <em>together</em>{" "}— the way they actually move, so a 2022-style year where stocks and bonds
                      fall while inflation spikes can happen — and we allow more big crashes and booms than a plain bell curve
                      would (&ldquo;fat tails&rdquo;). Each year&apos;s spending is withdrawn <em>before</em>{" "}the market grows, so
                      a bad early stretch hurts the way it really would (sequence-of-returns risk). The shaded band is the
                      middle range (10th–90th percentile) of where you land; the dark line is the median. Returns use
                      forward-looking 2026 capital-market assumptions (≈7.9% stocks / 4.9% bonds, cross-checked across J.P.
                      Morgan, Vanguard &amp; Morningstar), not a backward-looking ~10% average.
                    </Info>
                  </>
                ) : (
                  <div className="flex items-center gap-2 py-6 text-[12px] text-foreground/65">
                    <span className="h-4 w-4 animate-spin rounded-full border-2 border-primary/25 border-t-primary" />
                    Updating the range for {money(localSpend)}/yr across hundreds of market simulations…
                  </div>
                )}
              </div>
            );
          })()}
          </DesktopOnly>

          {/* Medicare IRMAA cliff awareness — live, fed by the slider's MAGI. The
              spending you pick drives the withdrawals that drive MAGI, and IRMAA
              is a hard step, not a slope. */}
          {irmaaCliff && (irmaaCliff.inSurcharge || (!irmaaCliff.atTop && irmaaCliff.distance < 30_000)) && (
            <div className="mt-3 rounded-xl border border-tax/30 bg-tax/[0.06] px-3 py-2 text-[12px] leading-relaxed text-foreground/80">
              <div className="font-semibold text-tax">🏥 Watch the Medicare (IRMAA) cliff</div>
              {irmaaCliff.inSurcharge ? (
                <p className="mt-1">
                  At this spending level your income lands in <strong>{irmaaCliff.curLabel}</strong> — about{" "}
                  <strong>{money(irmaaCliff.curSurcharge)}/yr</strong> in extra Medicare premiums for{" "}
                  {irmaaCliff.enrollees > 1 ? "both of you" : "you"}, billed two years later.
                  {irmaaPinned ? (
                    <>
                      {" "}
                      Dialing spending up or down won&apos;t clear this — your tier is set by your Roth conversion and fixed
                      income (dividends, RMDs), not your spending. Adjust the conversion (next step) to change it.
                    </>
                  ) : (
                    irmaaCliff.overBy > 0 && irmaaCliff.overBy < 15_000 && irmaaCliff.dropSaving > 0 && (
                      <>
                        {" "}
                        You&apos;re only <strong>{money(irmaaCliff.overBy)}</strong> over the line — trimming spending (the{" "}
                        <em>Under {shortTier(irmaaCliff.curLabel)}</em> quick amount above does it) could drop{" "}
                        {money(irmaaCliff.dropSaving)}/yr of that surcharge entirely.
                      </>
                    )
                  )}
                </p>
              ) : (
                <p className="mt-1">
                  You&apos;re within <strong>{money(irmaaCliff.distance)}</strong> of the next IRMAA cliff (MAGI{" "}
                  {money(irmaaCliff.nextThreshold)}). Crossing it would add about <strong>{money(irmaaCliff.nextJump)}/yr</strong>{" "}
                  in Medicare premiums for {irmaaCliff.enrollees > 1 ? "both of you" : "you"}{" "}— and it&apos;s a cliff: one
                  dollar over triggers the whole surcharge.
                </p>
              )}
              {portfolioTotal > 0 && (() => {
                const amt = irmaaCliff.inSurcharge ? irmaaCliff.curSurcharge : irmaaCliff.nextJump;
                if (amt <= 0) return null;
                const pct = amt / portfolioTotal;
                const pctStr = pct < 0.001 ? "under 0.1%" : `${(pct * 100).toFixed(pct < 0.01 ? 2 : 1)}%`;
                const tiny = pct < 0.005;
                return (
                  <p className="mt-1.5 rounded-lg bg-gain/[0.06] px-2 py-1.5 text-[11px] leading-relaxed text-foreground/75">
                    💡 But keep it in scale: {money(amt)}/yr is only about <strong>{pctStr}</strong> of your{" "}
                    {money(portfolioTotal)} in savings{tiny ? <> — a tiny slice. It&apos;s rarely a good reason to spend less than you comfortably can; you saved this money to use it.</> : "."}
                  </p>
                );
              })()}
              <p className="mt-1 text-[13px] text-foreground/65">
                IRMAA is based on your income from two years prior, so today&apos;s choices set your premiums then.
              </p>
            </div>
          )}
        </div>
      );
    },
  });

  // STEP — market assumptions (return + inflation). These set the MIDDLE of every
  // projection; the forecast still stress-tests across hundreds of paths around them.
  steps.push({
    key: "markets",
    chapter: "markets",
    render: () => {
      const btn = (on: boolean) =>
        `press rounded-xl border py-2 text-center ${on ? "border-primary bg-primary/10 text-primary font-semibold" : "border-border text-foreground/70"}`;
      const near = (a: number, b: number) => Math.abs(a - b) < 1e-9;
      const opts = buildReturnOptions(rmLive);
      const activeChoice = settings.returnChoice ?? matchReturnChoice(rmLive, settings.returnRate);
      const activeOpt = opts.find((o) => o.choice === activeChoice) ?? null;
      const heavySide = rmLive.bondPct + rmLive.cashPct;
      const mixReason =
        rmLive.equityPct >= 0.85
          ? "Nearly all stocks — so “History repeated” sits near the famous ~10%/yr long-run stock average."
          : heavySide >= 0.15
            ? `Your ${Math.round(heavySide * 100)}% in bonds & cash is why these sit below the ~10%/yr all-stock average you may have heard.`
            : "";
      return (
        <div>
          <h2 className="text-xl font-bold leading-snug">What should we assume about markets?</h2>
          <p className="mt-1 text-[13px] leading-relaxed text-foreground/65">
            These set the middle of every projection. The numbers below are figured from <strong>your actual mix</strong> —{" "}
            {describeMix(rmLive)}. {mixReason}
            {rmLive.basis !== "holdings" && " (Accounts without itemized holdings are assumed to hold a 70/25/5 stock/bond/cash mix.)"}
          </p>
          <div className="mt-4">
            <div className="mb-1 text-[12px] font-medium text-foreground/65">Average yearly return, after fees (before inflation)</div>
            <div className="grid grid-cols-2 gap-2">
              {opts.map((o) => (
                <button
                  key={o.choice}
                  onClick={() => updateSettings({ returnChoice: o.choice, returnRate: o.rate, ...decide(settings, "returns") })}
                  className={btn(activeChoice === o.choice)}
                >
                  <div className="text-lg font-bold leading-none">{percent(o.rate, 1)}</div>
                  <div className="mt-0.5 text-[10px]">{o.label}</div>
                </button>
              ))}
            </div>
            {activeChoice === null && (
              <button className={`${btn(true)} mt-2 w-full`} aria-pressed>
                <div className="text-lg font-bold leading-none">{percent(settings.returnRate, 1)}</div>
                <div className="mt-0.5 text-[10px]">Custom — your saved assumption; tap a card to switch</div>
              </button>
            )}
            <p className="mt-1.5 min-h-[2.5em] text-[13px] leading-snug text-foreground/65">
              {activeOpt
                ? activeOpt.blurb
                : "A number you set yourself. The cards are figured from your holdings — tap one anytime and it will keep tracking your mix."}
            </p>
            <p className="mt-1 text-[11px] leading-snug text-foreground/65">
              Whichever you pick sets the steady middle path; the forecast still stress-tests hundreds of good and bad market
              sequences around it.
            </p>
            <ReturnMethodInfo rm={rmLive} />
            {!isDecided(settings, "returns") && (
              <NotChosen assumed={`${percent(settings.returnRate, 1)} a year${activeOpt ? ` (${activeOpt.label.toLowerCase()})` : ""}`} onChoose={() => updateSettings(decide(settings, "returns"))} />
            )}
          </div>
          <div className="mt-4">
            <div className="mb-1 text-[12px] font-medium text-foreground/65">Inflation</div>
            <div className="grid grid-cols-4 gap-2 text-[13px]">
              {[0.02, 0.025, 0.03, 0.035].map((r) => (
                <button key={r} onClick={() => updateSettings({ inflationRate: r, ...decide(settings, "inflation") })} className={btn(near(settings.inflationRate, r))}>
                  {percent(r, 1)}
                </button>
              ))}
            </div>
            <p className="mt-1.5 text-[11px] leading-snug text-foreground/65">
              How fast prices rise each year. <strong>2.5%</strong>{" "}is about the long-run average and the Fed&apos;s
              target.
            </p>
            {!isDecided(settings, "inflation") && (
              <NotChosen assumed={`${percent(settings.inflationRate, 1)} a year`} onChoose={() => updateSettings(decide(settings, "inflation"))} />
            )}
          </div>
        </div>
      );
    },
  });

  // ── Confirm the Roth rollover — its own step right after spending, so the picture
  // builds up in order: spending first (previous step), then we add the rollover's
  // taxable income on top and re-show the Medicare (IRMAA) tier. ──
  if (pretaxShare > 0.2) {
    steps.push({
      key: "rollconfirm",
      chapter: "conversion",
      render: () => {
        const skippedThisYear = settings.useConversions && localConv == null && !!thisYearPick?.skipped;
        const on = (settings.useConversions && !skippedThisYear) || localConv != null;
        const convChoice: "rec" | "custom" | "skip" = localConv != null ? "custom" : on ? "rec" : "skip";
        const convSliderMax = Math.max(
          5_000,
          Math.ceil(Math.min(pretaxBalance, Math.max(recConvAmt * 2, (localConv ?? 0) * 1.25, 100_000)) / 1_000) * 1_000,
        );
        const tiers = FILING_CONSTANTS[plan.filingStatus].irmaaTiers;
        const fct = plan.inflationFactor;
        const before = irmaaCliffInfo(planNoConv.tax.magi, fct, tiers, irmaaEnrollees);
        const after = irmaaCliffInfo(planWithRoll.tax.magi, fct, tiers, irmaaEnrollees);
        const rollAmt = planWithRoll.conversion;
        const addlMagi = Math.max(0, planWithRoll.tax.magi - planNoConv.tax.magi);
        const irmaaJump = (after?.curSurcharge ?? 0) - (before?.curSurcharge ?? 0);
        const tierName = (l: string) => l.replace(" surcharge", "").replace("Standard premium", "no surcharge");
        const irmaaCell = (c: ReturnType<typeof irmaaCliffInfo>) =>
          irmaaEnrollees === 0 ? "—" : c?.inSurcharge ? `+${moneyCompact(c.curSurcharge)}/yr` : "none";
        return (
          <div>
            <h2 className="text-xl font-bold leading-snug">Confirm your Roth conversion (sometimes called a rollover)</h2>
            <p className="mt-1 text-[13px] leading-relaxed text-foreground/65">
              Separate from your spending, your plan can move some pre-tax money into a Roth this year — taxed at a low,
              controlled rate now — to shrink the big forced withdrawals (RMDs) that would be taxed harder later. Here&apos;s
              exactly what it adds on top of the spending you just chose.
            </p>

            {recConvAmt < 1 && localConv == null ? (
              (() => {
                // Nothing to convert THIS year — so answer the real question: WHEN does
                // it start to pay off? Read it straight from the projection. compare.smooth
                // is the rate-arbitrage path; its first FUTURE conversion year is the answer.
                const noneThis = compare.none.rows[0];
                const convRows = compare.smooth.rows.filter((r) => r.conversion > 1);
                const fc = convRows.find((r) => r.year > year);
                const gainReal = compare.smooth.endingEstateAfterTaxReal - compare.none.endingEstateAfterTaxReal;
                const peakRate = compare.none.peakMarginalRate;
                const peakRmd = compare.none.peakRmd;
                const thisRate = noneThis?.marginalRate ?? planNoConv.tax.marginalOrdinaryRate;
                const thisMagi = Math.round(noneThis?.magi ?? planNoConv.tax.magi);

                if (fc && gainReal > 1_000) {
                  const total = compare.smooth.totalConverted;
                  const yearsAway = fc.year - year;
                  const avgPerYear = Math.round(total / Math.max(1, convRows.length));
                  return (
                    <>
                      <Callout tone="info" icon="📅" title={`Start converting in ${fc.year} — at age ${fc.selfAge}`}>
                        Not this year. Your plan converts only in years when moving the money costs less than letting it
                        come out later as a forced withdrawal (RMD) — and <strong>{fc.year}</strong>
                        {yearsAway > 0 ? <>, about {yearsAway} {yearsAway === 1 ? "year" : "years"} out,</> : null}{" "}is the
                        first year that&apos;s true for you. Converting sooner would push your next dollars into a higher
                        rate (counting how a conversion adds to your taxable Social Security and Medicare premiums), so the
                        plan waits for the room to open.
                      </Callout>

                      <div className="mt-3 rounded-2xl border border-border p-3 text-[12.5px] leading-relaxed">
                        <div className="text-[10px] font-semibold uppercase tracking-wide text-foreground/65">
                          The math, straight from your projection
                        </div>
                        <ul className="mt-2 space-y-1.5 text-foreground/75">
                          <li>
                            📅 First conversion in <strong>{fc.year}</strong> (age {fc.selfAge}), then about{" "}
                            <strong>{convRows.length} {convRows.length === 1 ? "year" : "years"}</strong> of conversions —
                            roughly <strong><M b={rollMath}>{moneyCompact(avgPerYear)}/yr</M></strong>, <strong><M b={rollMath}>{moneyCompact(total)}</M></strong>{" "}
                            moved into tax-free Roth in all.
                          </li>
                          <li>
                            🪜 Each move is taxed around <strong>{percent(fc.marginalRate, 0)}</strong> — versus up to{" "}
                            <strong>{percent(peakRate, 0)}</strong> on the RMDs it heads off (which would otherwise force
                            out as much as <strong><M b={rollMath}>{moneyCompact(peakRmd)}</M></strong> in a single year).
                          </li>
                          <li>
                            💰 Net projected payoff: about <strong><M b={rollMath}>{moneyCompact(gainReal)}</M></strong>{" "}more for your
                            family after every tax is paid (in today&apos;s dollars).
                          </li>
                        </ul>
                        <p className="mt-2 text-[11px] text-foreground/65">
                          There&apos;s nothing to act on this year. Each year you&apos;ll decide whether to convert, with that year&apos;s amount shown.
                        </p>
                      </div>
                    </>
                  );
                }

                return (
                  <>
                  <Callout tone="info" icon="✓" title="No conversion pays off — this year or later">
                    The plan checked every year through age <strong>{settings.convertUntilAge}</strong> and found none where
                    converting clearly wins: your taxable income never drops far enough below the{" "}
                    <strong>{percent(peakRate, 0)}</strong>{" "}your future RMDs are taxed at to make paying the tax early worth
                    it. That&apos;s the right answer for your numbers — and the plan re-checks it each year, so
                    if a lower-income or down-market year opens up, it&apos;ll show you the conversion then, for you to decide.
                  </Callout>
                  {pretaxBalance > 1_000 && (
                    <button
                      onClick={() => setLocalConv(Math.min(25_000, Math.floor(pretaxBalance / 1_000) * 1_000))}
                      className="press mt-2 text-[12px] font-semibold text-primary underline-offset-2 hover:underline"
                    >
                      Convert some anyway — choose your own amount →
                    </button>
                  )}
                  </>
                );
              })()
            ) : (
              <>
                <div className="mt-4 rounded-2xl border border-border p-3">
                  <div className="text-[10px] uppercase tracking-wide text-foreground/65">
                    {convChoice === "custom" ? "Your amount this year" : "Recommended this year"}
                  </div>
                  <div className="tabular text-2xl font-bold text-primary">{money(rollAmt)}</div>
                  <div className="text-[12px] text-foreground/65">
                    moved from pre-tax → Roth. It isn&apos;t spent — it stays invested and grows tax-free, with no future RMDs.
                  </div>
                  {convChoice === "custom" && (
                    <div className="mt-3">
                      <input
                        type="range"
                        min={0}
                        max={convSliderMax}
                        step={1_000}
                        value={Math.min(convSliderMax, localConv ?? 0)}
                        onChange={(e) => setLocalConv(Number(e.target.value))}
                        className="ios-range w-full"
                        aria-label="Amount to convert this year"
                      />
                      <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-foreground/65">
                        <span>$0</span>
                        {recConvAmt > 0 && (
                          <button
                            onClick={() => setLocalConv(recConvAmt)}
                            className="press rounded-full border border-border px-2 py-0.5 text-foreground/70"
                          >
                            Recommended: {moneyCompact(recConvAmt)}
                          </button>
                        )}
                        <span>{moneyCompact(convSliderMax)}</span>
                      </div>
                      <label className="mt-2 flex items-center gap-2 text-[12px] text-foreground/70">
                        Exact amount
                        <span className="relative flex-1">
                          <span className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-foreground/50">$</span>
                          <input
                            type="number"
                            inputMode="numeric"
                            min={0}
                            max={Math.round(pretaxBalance)}
                            step={1_000}
                            value={localConv ?? 0}
                            onChange={(e) => {
                              const v = Number(e.target.value);
                              if (Number.isFinite(v)) setLocalConv(Math.max(0, Math.min(Math.round(pretaxBalance), Math.round(v))));
                            }}
                            className="tabular w-full rounded-lg border border-border bg-transparent py-1 pl-5 pr-2"
                          />
                        </span>
                      </label>
                      <p className="mt-1.5 text-[11px] leading-snug text-foreground/65">
                        {recConvAmt > 0 && Math.abs(rollAmt - recConvAmt) >= 1_000 ? (
                          rollAmt > recConvAmt ? (
                            <>That&apos;s {money(rollAmt - recConvAmt)} more than recommended — more tax now (watch the Medicare column), smaller RMDs later.</>
                          ) : (
                            <>That&apos;s {money(recConvAmt - rollAmt)} less than recommended — less tax now, but more stays pre-tax for future RMDs.</>
                          )
                        ) : (
                          <>The rows below update as you adjust. Up to {moneyCompact(pretaxBalance)} is in your pre-tax accounts.</>
                        )}
                      </p>
                    </div>
                  )}
                </div>

                {/* Build-up: spending → + rollover → total, with the Medicare tier at each line. */}
                <div className="mt-3 overflow-hidden rounded-2xl border border-border text-[12px]">
                  <div className="grid grid-cols-[1fr_6.5rem_5.5rem] gap-x-3 border-b border-border/60 px-3 py-1.5 text-[9px] uppercase tracking-wide text-foreground/65">
                    <span />
                    <span className="text-right">Income (MAGI)</span>
                    <span className="text-right">Medicare</span>
                  </div>
                  <div className="grid grid-cols-[1fr_6.5rem_5.5rem] items-center gap-x-3 px-3 py-2">
                    <span className="text-foreground/75">
                      From your spending
                      <div className="text-[10px] text-foreground/65">{money(household.annualSpending)}/yr take-home</div>
                    </span>
                    <span className="tabular text-right text-foreground/80"><MathScope household={household} plan={planNoConv} note="Without the conversion."><M t="medicare">{money(Math.round(planNoConv.tax.magi))}</M></MathScope></span>
                    <span className="tabular text-right text-foreground/70">{irmaaCell(before)}</span>
                  </div>
                  <div className="grid grid-cols-[1fr_6.5rem_5.5rem] items-center gap-x-3 bg-gain/[0.05] px-3 py-2">
                    <span className="font-medium text-gain">+ Roth conversion</span>
                    <span className="tabular text-right text-gain">
                      +{money(Math.round(addlMagi))}
                    </span>
                    <span className="tabular text-right text-foreground/70">
                      {irmaaEnrollees === 0 ? "—" : irmaaJump > 1 ? `+${moneyCompact(irmaaJump)}/yr` : "none"}
                    </span>
                  </div>
                  <div className="grid grid-cols-[1fr_6.5rem_5.5rem] items-center gap-x-3 border-t border-border/60 px-3 py-2 font-semibold">
                    <span>{on ? "= Your full plan" : "= If you do it"}</span>
                    <span className="tabular text-right"><MathScope household={household} plan={planWithRoll}><M t="medicare">{money(Math.round(planWithRoll.tax.magi))}</M></MathScope></span>
                    <span className={`tabular text-right ${after?.inSurcharge ? "text-tax" : "text-gain"}`}>{irmaaCell(after)}</span>
                  </div>
                </div>

                {irmaaEnrollees > 0 && (before?.inSurcharge || after?.inSurcharge) && (() => {
                  const t = after?.inSurcharge ? after : before;
                  const perMo = Math.round(t?.curPerPersonMo ?? 0);
                  return (
                    <p className="mt-1.5 px-1 text-[10px] leading-relaxed text-foreground/65">
                      The Medicare figures are the <strong>yearly total for everyone on Medicare</strong>, not per person.{" "}
                      {irmaaEnrollees > 1
                        ? `It covers both of you — about ${money(perMo)}/mo each (${money(perMo)} × 12 × 2)${medicareEnrollees === 0 ? ", starting with your first premiums at 65 (set by this year's income)" : ""}.`
                        : `It covers one person (${money(perMo)}/mo × 12)${medicareEnrollees === 0 ? " — your first premium at 65, set by this year's income" : ""}; a spouse adds the same once they reach 65.`}
                    </p>
                  );
                })()}

                {irmaaEnrollees > 0 && irmaaJump > 1 && (
                  <p className="mt-2 rounded-xl border border-tax/30 bg-tax/[0.06] px-3 py-2 text-[12px] leading-relaxed text-foreground/80">
                    🏥 <strong>Only in the years you convert.</strong> Adding this {money(rollAmt)} conversion on top of your
                    income lifts your taxable income (MAGI) this year from{" "}
                    <strong>{money(Math.round(planNoConv.tax.magi))}</strong>{" "}to{" "}
                    <strong>{money(Math.round(planWithRoll.tax.magi))}</strong> — high enough to reach Medicare&apos;s{" "}
                    <strong>{tierName(after?.curLabel ?? "")}</strong> surcharge band, about <strong>+{money(irmaaJump)}/yr</strong>{" "}
                    {irmaaEnrollees > 1 ? "for both of you combined" : "for the one of you on Medicare then"}{" "}(billed two years
                    out). You&apos;re <strong>not</strong>{" "}in that tier today — without the conversion you&apos;d owe no surcharge
                    (the top row) — and you&apos;d pay it only in years you actually convert. The next step shows the full
                    bracket math.
                  </p>
                )}
                {(() => {
                  const gainReal = compare.smooth.endingEstateAfterTaxReal - compare.none.endingEstateAfterTaxReal;
                  const peakBomb = compare.none.peakRmd;
                  const bombRate = compare.none.peakMarginalRate;
                  const noneIrmaa = compare.none.lifetimeIrmaa;
                  const smoothIrmaa = compare.smooth.lifetimeIrmaa;
                  const worthIt = gainReal > 1_000;
                  const surPct = irmaaJump > 1 && portfolioTotal > 0 ? irmaaJump / portfolioTotal : 0;
                  const surStr = surPct < 0.001 ? "under 0.1%" : `${(surPct * 100).toFixed(surPct < 0.01 ? 2 : 1)}%`;
                  return (
                    <DesktopOnly>
                    <p className="mt-2 rounded-xl bg-gain/[0.06] px-3 py-2 text-[12px] leading-relaxed text-foreground/75">
                      💡 <strong>Why it&apos;s worth it.</strong> Leave this money in pre-tax and your biggest forced withdrawal
                      (RMD) climbs to about <strong><M b={rollMath}>{moneyCompact(peakBomb)}</M></strong>{" "}in a single year, taxed up at{" "}
                      <strong>{percent(bombRate, 0)}</strong>{" "}— a tax bomb you don&apos;t get to time.
                      {worthIt ? (
                        <> {convChoice === "rec" ? "Converting now heads" : "The plan's recommended conversions head"} that off: {convChoice === "rec" ? "it's" : "they're"} projected to leave your family about{" "}
                        <strong>{moneyCompact(gainReal)}</strong>{" "}more (in today&apos;s dollars) after every tax is paid</>
                      ) : (
                        <> Converting now shrinks that forced withdrawal and the tax on it</>
                      )}
                      {irmaaEnrollees > 0 && noneIrmaa > smoothIrmaa + 100 ? (
                        <>, and holds your lifetime Medicare surcharges near <strong>{moneyCompact(smoothIrmaa)}</strong>{" "}instead
                        of about <strong>{moneyCompact(noneIrmaa)}</strong> if you wait</>
                      ) : null}
                      .{irmaaJump > 1 ? (
                        <> The <strong>+{money(irmaaJump)}/yr</strong> surcharge during conversion years — about {surStr} of your
                        savings — is small next to that.</>
                      ) : null}
                    </p>
                    </DesktopOnly>
                  );
                })()}

                {/* Market framing: a down market makes the SAME planned rollover more
                    valuable (more shares move per dollar; the recovery is tax-free in
                    the Roth). Only shown when today's market is meaningfully down. */}
                {marketPulse && marketPulse.drawdownPct <= -0.08 && (
                  <Callout tone="good" icon="📉" title={`Markets are ~${Math.round(Math.abs(marketPulse.drawdownPct) * 100)}% below their recent high — that helps this move`} className="mt-3">
                    The dollar amount and its tax don&apos;t change, but the same conversion moves <strong>more shares</strong>{" "}
                    while prices are marked down — and their recovery then happens inside the Roth, tax-free, with no
                    future RMDs. (Markets can always fall further — this isn&apos;t timing advice, just why a down market
                    makes the conversion you already planned more attractive, not less.)
                  </Callout>
                )}

                <div className="mt-3">
                  <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-foreground/65">
                    How much do you want to convert?
                  </div>
                  {!conversionChosen(settings, year) && (
                    <p className="mb-2 rounded-xl border border-accent/40 bg-accent/10 px-3 py-2 text-[12.5px] leading-relaxed text-foreground/80">
                      You haven&apos;t chosen for {year} yet. Until you do, the numbers assume{" "}
                      <strong>{on ? `the recommended amount (${moneyCompact(recConvAmt)})` : "no conversion"}</strong>, as an
                      assumption. Tap one below.
                    </p>
                  )}
                  <div className="grid grid-cols-3 gap-2">
                    {([
                      ["rec", `Recommended (${moneyCompact(recConvAmt)})`],
                      ["custom", "Choose amount"],
                      ["skip", "Skip this year"],
                    ] as const).map(([k, label]) => (
                      <button
                        key={k}
                        onClick={() => {
                          if (k === "custom") {
                            setLocalConv(localConv ?? Math.round(recConvAmt / 1_000) * 1_000);
                          } else {
                            setLocalConv(null);
                            // "Recommended" with conversions off turns the plan's
                            // conversions on; skipping never does.
                            const on = settings.useConversions ? settings : { ...settings, ...NO_CONVERSION_EDITS, useConversions: true };
                            updateSettings(setConversionYears(k === "skip" ? settings : on, { [year]: k === "skip" ? 0 : "plan" }));
                          }
                        }}
                        className={`press min-w-0 rounded-xl border px-1 py-2 text-[13px] font-semibold tracking-tight ${
                          convChoice === k
                            ? k === "skip"
                              ? "border-primary bg-primary/10 text-primary"
                              : "border-primary bg-primary text-white"
                            : "border-border text-foreground/70"
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <p className="mt-1.5 text-[11px] leading-snug text-foreground/65">
                    {convChoice === "rec" ? (
                      <>{conversionChosen(settings, year) ? "Your choice." : "Assumed until you choose."} Everything after this — your tax, your future RMDs, and what your family keeps — reflects this conversion.</>
                    ) : convChoice === "custom" ? (
                      <>
                        Your choice: you&apos;ll convert <strong>{money(rollAmt)}</strong>{" "}in {year}. Everything after this reflects
                        your amount.
                      </>
                    ) : (
                      <>
                        {conversionChosen(settings, year) ? <>Skipped{skippedThisYear ? <> for {year}</> : null}.</> : <>No conversion assumed until you choose.</>} Your taxable income stays at{" "}
                        {money(Math.round(planNoConv.tax.magi))} and your Medicare stays{" "}
                        {tierName(before?.curLabel ?? "no surcharge")} — but your pre-tax balance keeps growing, so your future
                        RMDs (and the tax on them) will be larger.
                      </>
                    )}
                  </p>
                  {convChoice !== "skip" && rollAmt > 1 && (
                    <p className="mt-1 text-[11px] leading-snug text-foreground/65">
                      ➡️ Next step: you choose how the tax on this conversion gets paid, and see what each way means.
                    </p>
                  )}
                  {settings.useConversions && settings.convertUntilAge > (household.self ? year - household.self.birthYear : 0) && (
                    <p className="mt-1 text-[11px] leading-snug text-foreground/65">
                      📅 This choice is for <strong>{year}</strong>.{" "}
                      {settings.conversionOthers === "none"
                        ? "Later years convert only where you set an amount."
                        : `Later years follow the plan's recommended amount (through age ${settings.convertUntilAge}) unless you set your own.`}{" "}
                      Set as many years as you like in the table below.
                    </p>
                  )}
                </div>
              </>
            )}

            <Collapsible
              title="Year by year: set your own amounts"
              summary="See every year's math, and choose what to convert or withdraw in any of them"
              className="mt-3"
            >
              <YearTable household={household} projection={proj} />
            </Collapsible>

            {/* The two remaining levers, tucked in an expander so they don't crowd the
                decision: how many years to keep converting, and the heir's tax rate. */}
            <Info q="Advanced — conversion window & your heirs' tax rate">
              <div className="space-y-3">
                <div>
                  <div className="mb-1 text-[12px] font-medium text-foreground/70">Keep converting through age</div>
                  <div className="grid grid-cols-4 gap-2 text-[13px]">
                    {[70, 73, 75, 80].map((a) => (
                      <button
                        key={a}
                        onClick={() => updateSettings({ convertUntilAge: a, planCustomized: true, ...decide(settings, "plan") })}
                        className={`press rounded-xl border py-1.5 ${settings.convertUntilAge === a ? "border-primary bg-primary/10 font-semibold text-primary" : "border-border text-foreground/70"}`}
                      >
                        {a}
                      </button>
                    ))}
                  </div>
                  <p className="mt-1 text-[11px] leading-snug text-foreground/65">
                    How long the plan keeps moving pre-tax → Roth. Longer can shift more before RMDs start, but spreads the
                    tax over more years.
                  </p>
                </div>
                <div>
                  <div className="mb-1 text-[12px] font-medium text-foreground/70">If a non-spouse heir inherits your pre-tax, assume they pay</div>
                  <div className="grid grid-cols-4 gap-2 text-[13px]">
                    {[0.12, 0.22, 0.24, 0.32].map((r) => (
                      <button
                        key={r}
                        onClick={() => updateSettings({ heirTaxRate: r, ...decide(settings, "heirTaxRate") })}
                        className={`press rounded-xl border py-1.5 ${Math.abs(settings.heirTaxRate - r) < 1e-9 ? "border-primary bg-primary/10 font-semibold text-primary" : "border-border text-foreground/70"}`}
                      >
                        {percent(r, 0)}
                      </button>
                    ))}
                  </div>
                  <p className="mt-1 text-[11px] leading-snug text-foreground/65">
                    Inherited pre-tax money is taxed as the heir&apos;s income (SECURE Act 10-year rule). This sets how the
                    &ldquo;money your family keeps&rdquo; figures discount it — Roth is inherited tax-free.
                  </p>
                </div>
              </div>
            </Info>

            <Collapsible title="Why this amount? See it compared" summary="Doing nothing vs. smoothing vs. converting aggressively" defaultOpenDesktop={false} className="mt-3">
              {rollDetailPanel()}
            </Collapsible>

            <Info q="Is there a waiting period on converted money?">
              Each conversion starts a 5-year clock before that converted amount can be withdrawn penalty-free if
              you&apos;re under 59½. After 59½ the clock only matters for earnings in a brand-new Roth. It never blocks
              you from converting.
            </Info>
          </div>
        );
      },
    });
  }

  // ── How to pay the conversion's tax — its own decision, after the amount. Each
  // option shows exactly where the money comes from this year, what lands in the
  // Roth, and what it means long-term; the choice re-runs every number. ──
  if (pretaxShare > 0.2) {
    steps.push({
      key: "convtax",
      chapter: "conversion",
      render: () => {
        const anyConversion =
          settings.useConversions && (plan.conversion > 1 || taxSourceLife.outside.rows.some((r) => r.conversion > 1));
        if (!anyConversion)
          return (
            <div>
              <h2 className="text-xl font-bold leading-snug">How do you want to pay the tax on your conversion?</h2>
              <p className="mt-2 text-[13px] leading-relaxed text-foreground/70">
                Your plan doesn&apos;t convert anything right now, so there&apos;s no conversion tax to pay. If you add a
                conversion on the previous step, come back here to choose how its tax gets paid.
              </p>
              <button
                onClick={() => goKey("rollconfirm")}
                className="press mt-3 text-[13px] font-semibold text-primary underline-offset-2 hover:underline"
              >
                ← Back to the conversion
              </button>
            </div>
          );
        const sources: ConversionTaxSource[] = ["outside", "cash", "withhold", "accounts"];
        // THIS year's choice: the one confirmed for this year, else what the plan
        // assumes until the user picks (last year's method, or the default).
        const chosen = taxPlanFor(settings, year).source;
        const picked = taxSourceChosenFor(settings, year);
        const future = settings.conversionTaxSource;
        // Last year, for reference: the most recent recorded year with a
        // conversion (as the plan ran it), and the most recent confirmed choice.
        const lastRec = Object.entries(settings.yearDecisions ?? {})
          .map(([y, d]) => ({ year: Number(y), ...d }))
          .filter((d) => d.year < year && d.taxSource && d.conversion > 0.5)
          .sort((a, b) => b.year - a.year)[0];
        const lastPlanYear =
          Object.keys(settings.conversionTaxPlans ?? {})
            .map(Number)
            .filter((y) => y < year)
            .sort((a, b) => b - a)[0] ?? null;
        const lastPlan = lastPlanYear != null ? settings.conversionTaxPlans![String(lastPlanYear)] : null;
        const lastSource: ConversionTaxSource | null =
          lastPlan && (lastRec == null || lastPlanYear! >= lastRec.year) ? lastPlan.source : (lastRec?.taxSource ?? null);
        const lastYearNum = lastPlan && (lastRec == null || lastPlanYear! >= lastRec.year) ? lastPlanYear : (lastRec?.year ?? null);
        // Save THIS year's choice (and, with "use for future years" on, make it
        // the forecast's method for the years after). Keeps the last few years.
        const saveYear = (t: ConversionTaxPlan) =>
          updateSettings({
            conversionTaxPlans: Object.fromEntries(
              Object.entries({ ...settings.conversionTaxPlans, [String(year)]: t }).filter(([y]) => Number(y) >= year - 5),
            ),
            ...(futureSame ? { conversionTaxSource: t.source, conversionTaxAccounts: t.accounts } : {}),
          });
        const pickYear = (s: ConversionTaxSource) => saveYear({ source: s, accounts: yearPicks });
        const setYearPicks = (next: ConversionTaxPick[]) => saveYear({ source: "accounts", accounts: next });
        const setFutureSame = (on: boolean) =>
          updateSettings({
            conversionTaxFutureSame: on,
            // Turning it back on: future years follow this year's choice again.
            ...(on ? { conversionTaxSource: chosen, conversionTaxAccounts: yearPicks } : {}),
          });
        const setFuturePicks = (next: ConversionTaxPick[]) =>
          updateSettings({ conversionTaxAccounts: next, conversionTaxSource: "accounts" });
        // This year's conversion, or (none this year) the first year the plan converts.
        const thisYear = taxSourceYear.amount > 1;
        const firstRow = (s: ConversionTaxSource) => taxPriorityLife[s].rows.find((r) => r.conversion > 1) ?? null;
        const yearOf = thisYear ? year : (firstRow(future)?.year ?? year);
        const split = (s: ConversionTaxSource) => ({ amount: taxSourceYear[s].conversion, f: taxSourceYear[s].conversionFunding });
        const keeps = (s: ConversionTaxSource) => taxSourceLife[s].endingEstateAfterTaxReal;
        const best = sources.reduce((b, s) => (keeps(s) > keeps(b) + 1 ? s : b), sources[0]);
        const ranked = [...sources].sort((a, b) => keeps(b) - keeps(a));
        const edge = keeps(ranked[0]) - keeps(ranked[1]);
        const keepsF = (s: ConversionTaxSource) => taxPriorityLife[s].endingEstateAfterTaxReal;
        const bestF = sources.reduce((b, s) => (keepsF(s) > keepsF(b) + 1 ? s : b), sources[0]);
        // Future years where a method can't hold (savings / brokerage ran out).
        const shortYears = (s: ConversionTaxSource, picks: ConversionTaxPick[]) =>
          s === "withhold" || (s === "accounts" && picks.some((p) => p.id === WITHHOLD_PICK))
            ? []
            : taxPriorityLife[s].rows.filter((r) => r.year > year && r.conversion > 1 && (r.conversionFunding?.withheld ?? 0) > 0.5);
        const laterYears = taxPriorityLife[future].rows.filter((r) => r.year > year && r.conversion > 1).length;
        const base = split("outside");
        const why: Record<ConversionTaxSource, string> = {
          outside:
            "Paying from outside the IRA lets every converted dollar grow tax-free in the Roth. Selling some brokerage investments costs a little capital-gains tax, but that costs less than shrinking the Roth.",
          cash:
            "Cash earns little, so spending it on the tax costs less than selling investments or shrinking the Roth. Keeping the brokerage invested also avoids capital-gains tax on a sale.",
          withhold:
            "For your numbers, keeping your savings and brokerage untouched comes out ahead of moving every dollar into the Roth.",
          accounts:
            "Paying from the accounts you picked, in your order, keeps the most growing tax-free in the Roth while leaving the accounts you excluded alone.",
        };
        // The account picker: which cash and brokerage accounts may pay, in
        // order, and how much each. Unchecked = off-limits. Used for this year's
        // split and (separately) for a future-years method.
        const availAfterSpend = taxableLeftAfterDraw(household.accounts, plan.withdrawals.taxable, taxableOrderFor(household, year));
        const picker = (
          list: ConversionTaxPick[],
          setList: (next: ConversionTaxPick[]) => void,
          cfg: { title: string; note: string; mine: ConversionFunding | null; thisYear: boolean },
        ) => {
          const pickIdx = (id: string) => list.findIndex((p) => p.id === id);
          const updatePick = (id: string, patch: Partial<ConversionTaxPick>) =>
            setList(list.map((p) => (p.id === id ? { ...p, ...patch } : p)));
          // Rows: picked pieces in order, then the unpicked accounts, then
          // withholding (if it isn't a piece yet).
          const rowIds = [
            ...list.map((p) => p.id),
            ...taxPayableAccounts.filter((a) => pickIdx(a.id) < 0).map((a) => a.id),
            ...(pickIdx(WITHHOLD_PICK) < 0 ? [WITHHOLD_PICK] : []),
          ];
          const mine = cfg.mine;
          const need = mine ? mine.incomeTax + mine.gainTax : 0;
          const setTotal = list
            .filter((p) => p.mode !== "rest")
            .reduce((t, p) => t + (p.mode === "pct" ? (need * p.value) / 100 : p.value), 0);
          const shortPieces = mine
            ? list
                .filter((p) => p.mode !== "rest" && p.id !== WITHHOLD_PICK)
                .map((p) => {
                  const asked = Math.min(p.mode === "pct" ? (need * p.value) / 100 : p.value, need);
                  const got = mine.byAccount.find((x) => x.id === p.id)?.amount ?? 0;
                  return { p, asked, got };
                })
                .filter((x) => x.asked - x.got > 1 && setTotal <= need + 1)
            : [];
          return (
            <div className="mt-2 rounded-2xl border border-primary/30 bg-primary/[0.03] p-3">
              <div className="text-[12.5px] font-semibold">{cfg.title}</div>
              <p className="mt-0.5 text-[11.5px] leading-snug text-foreground/65">
                Check each place the tax may come from, and say how much: a set <strong>$ amount</strong>, a{" "}
                <strong>% of the tax</strong>, or <strong>the rest</strong>{" "}(whatever&apos;s still owed, in the order
                shown, so put the account you want used first at the top). Set amounts and percents are paid first.
                Unchecked accounts are off-limits. Anything left over comes out of the converted money.
              </p>
              <ul className="mt-2 space-y-1.5">
                {rowIds.map((id) => {
                  const isW = id === WITHHOLD_PICK;
                  const a = isW ? null : taxPayableAccounts.find((x) => x.id === id)!;
                  const i = pickIdx(id);
                  const p = i >= 0 ? list[i] : null;
                  const on = !!p;
                  const avail = a ? (cfg.thisYear ? (availAfterSpend.get(a.id) ?? a.balance) : a.balance) : 0;
                  const gainPct = a && a.kind !== "cash" && a.balance > 0 ? Math.max(0, a.balance - (a.costBasis ?? a.balance)) / a.balance : 0;
                  const move = (d: -1 | 1) => {
                    const next = [...list];
                    const j = i + d;
                    if (j < 0 || j >= next.length) return;
                    [next[i], next[j]] = [next[j], next[i]];
                    setList(next);
                  };
                  return (
                    <li key={id} className={`rounded-xl border px-2.5 py-2 ${on ? "border-border bg-card" : "border-dashed border-border/70 opacity-75"}`}>
                      <div className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={on}
                          onChange={() => setList(on ? list.filter((x) => x.id !== id) : [...list, { id, mode: "rest", value: 0 }])}
                          className="h-4 w-4 shrink-0 accent-[var(--color-primary)]"
                          aria-label={isW ? "Pay part of the tax out of the converted money" : `Use ${a!.label} to pay the conversion tax`}
                        />
                        <span className="min-w-0 flex-1 text-[12.5px] leading-snug">
                          {on && <span className="mr-1 font-semibold text-primary">{i + 1}.</span>}
                          <span className="font-medium">{isW ? "Out of the converted money" : a!.label || ACCOUNT_KIND_META[a!.kind].label}</span>
                          <span className="block text-[10.5px] text-foreground/60">
                            {isW ? (
                              <>The custodian sends it to the IRS; that part doesn&apos;t reach the Roth{plan.selfAge <= 59 ? " (and adds a 10% penalty under 59½)" : ""}.</>
                            ) : (
                              <>
                                {money(avail)}{" "}
                                {cfg.thisYear ? "left after this year’s spending" : "today"}
                                {cfg.thisYear && Math.abs(avail - a!.balance) > 1 ? ` (of ${money(a!.balance)})` : ""} ·{" "}
                                {a!.kind === "cash" ? "cash (no tax to use it)" : `brokerage · about ${Math.round(gainPct * 100)}% of it is gain, taxed when sold`}
                                {on ? "" : " · off-limits"}
                              </>
                            )}
                          </span>
                        </span>
                        {on && list.length > 1 && (
                          <span className="flex shrink-0 gap-1">
                            <button onClick={() => move(-1)} disabled={i === 0} className="press rounded-md border border-border px-1.5 text-[12px] disabled:opacity-30" aria-label="Move up">↑</button>
                            <button onClick={() => move(1)} disabled={i === list.length - 1} className="press rounded-md border border-border px-1.5 text-[12px] disabled:opacity-30" aria-label="Move down">↓</button>
                          </span>
                        )}
                      </div>
                      {p && (
                        <div className="mt-1.5 flex flex-wrap items-center gap-1.5 pl-6">
                          {(["rest", "amount", "pct"] as const).map((m) => (
                            <button
                              key={m}
                              onClick={() =>
                                updatePick(id, {
                                  mode: m,
                                  value:
                                    m === p.mode
                                      ? p.value
                                      : m === "pct"
                                        ? 50
                                        : m === "amount"
                                          ? Math.max(100, Math.round(Math.min((need || 2000) / 2, avail || (need || 2000) / 2) / 100) * 100)
                                          : 0,
                                })
                              }
                              className={`press rounded-full border px-2.5 py-0.5 text-[11.5px] font-semibold ${
                                p.mode === m ? "border-primary bg-primary text-white" : "border-border text-foreground/70"
                              }`}
                            >
                              {m === "rest" ? "The rest" : m === "amount" ? "$ amount" : "% of tax"}
                            </button>
                          ))}
                          {p.mode !== "rest" && (
                            <label className="flex items-center gap-1 text-[12px]">
                              {p.mode === "amount" && <span className="text-foreground/60">$</span>}
                              <input
                                key={`${id}-${p.mode}-${p.value}`}
                                type="number"
                                inputMode="numeric"
                                min={0}
                                max={p.mode === "pct" ? 100 : undefined}
                                step={p.mode === "pct" ? 5 : 100}
                                defaultValue={p.value}
                                onBlur={(e) => {
                                  const v = Math.max(0, Math.min(p.mode === "pct" ? 100 : 1e9, Math.round(Number(e.target.value) || 0)));
                                  if (v !== p.value) updatePick(id, { value: v });
                                }}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                                }}
                                className="tabular w-24 rounded-lg border border-border bg-transparent px-2 py-0.5"
                                aria-label={p.mode === "pct" ? "Percent of the tax" : "Dollar amount"}
                              />
                              {p.mode === "pct" && <span className="text-foreground/60">% {need > 0 ? `≈ ${money((need * p.value) / 100)}` : ""}</span>}
                            </label>
                          )}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
              <div className="mt-2 space-y-1 text-[11px] leading-snug text-foreground/70">
                <p>
                  <strong>{mine ? "Your split, as applied:" : "Your order:"}</strong> {describePicks(list, household.accounts)}.
                </p>
                {mine && setTotal > need + 1 && (
                  <p className="text-tax">
                    Your set amounts and percents add up to {money(setTotal)}, more than this year&apos;s {money(need)} of
                    tax, so the pieces lower in the list are trimmed.
                  </p>
                )}
                {shortPieces.map(({ p, asked, got }) => (
                  <p key={p.id} className="text-tax">
                    {household.accounts.find((x) => x.id === p.id)?.label} only has {money(got)} available for its{" "}
                    {money(asked)}{" "}share this year; the rest goes to your &ldquo;rest&rdquo; picks, or out of the converted money.
                  </p>
                ))}
              </div>
              <p className="mt-2 text-[10.5px] leading-snug text-foreground/60">
                Retirement accounts aren&apos;t listed: paying from a Roth gives up tax-free growth, and taking it from a
                pre-tax account is the same as paying it out of the converted money. {cfg.note}
              </p>
            </div>
          );
        };
        const sel = split(chosen);
        const todo = conversionSteps(sel.amount, sel.f);
        // The separate future-years method (only when "use this year's method for
        // future years" is off, or there's no conversion this year to choose for).
        const futureChooser = (
          <div className="mt-2 space-y-1.5">
            {sources.map((s) => {
              const isSel = s === future;
              const short = shortYears(s, taxAccountsList);
              const diff = keepsF(s) - keepsF(bestF);
              return (
                <div key={s}>
                  <button
                    onClick={() => updateSettings({ conversionTaxSource: s })}
                    aria-pressed={isSel}
                    className={`press block w-full rounded-xl border px-3 py-2 text-left ${
                      isSel ? "border-primary bg-primary/[0.06] ring-1 ring-primary/40" : "border-border"
                    }`}
                  >
                    <div className="flex items-start gap-2">
                      <span
                        className={`mt-0.5 inline-block h-3.5 w-3.5 shrink-0 rounded-full border-2 ${isSel ? "border-primary bg-primary" : "border-foreground/30"}`}
                        aria-hidden
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                          <span className="text-[13px] font-semibold">{TAX_SOURCE_META[s].label}</span>
                          {s === bestF && (
                            <span className="rounded-full bg-gain/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-gain">
                              Recommended
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-baseline justify-between gap-x-3 text-[11.5px]">
                          <span className="text-foreground/65">Your family keeps (today&apos;s dollars)</span>
                          <span className="tabular font-semibold">
                            {moneyCompact(keepsF(s))}
                            {Math.abs(diff) >= 500 && <span className="ml-1 font-normal text-tax">({moneyCompact(Math.abs(diff))} less)</span>}
                          </span>
                        </div>
                        {short.length > 0 && (
                          <p className="mt-0.5 text-[10.5px] leading-snug text-foreground/65">
                            {`In ${short.length} future conversion year${short.length > 1 ? "s" : ""} (${
                              short.length > 1 ? `${short[0].year}–${short[short.length - 1].year}` : short[0].year
                            }), ${s === "cash" ? "your cash savings" : s === "accounts" ? "the accounts you picked" : "your savings and brokerage"} likely won't cover all of it, so the forecast takes the rest out of the converted money.`}
                          </p>
                        )}
                      </div>
                    </div>
                  </button>
                  {s === "accounts" &&
                    isSel &&
                    picker(taxAccountsList, setFuturePicks, {
                      title: "Your order for future years",
                      note: "Set dollar amounts apply in each future year; percents scale with each year’s tax.",
                      mine: null,
                      thisYear: false,
                    })}
                </div>
              );
            })}
          </div>
        );
        return (
          <div>
            <h2 className="text-xl font-bold leading-snug">
              {thisYear ? `How do you want to pay ${year}’s conversion tax?` : "How do you want to pay the tax on your conversion?"}
            </h2>
            <p className="mt-1 text-[13px] leading-relaxed text-foreground/65">
              {thisYear ? (
                <>
                  Converting <strong><M t="conversion">{money(base.amount)}</M></strong> in {year} adds about{" "}
                  <strong><M t="conversion">{money(base.f?.incomeTax ?? 0)}</M></strong>{" "}to this year&apos;s income tax (plus capital-gains tax on
                  any investments you sell to pay it). That tax must be paid from somewhere, and you choose where.{" "}
                  <strong>This choice is for {year} only.</strong>{" "}Next year you&apos;ll choose again, with this
                  year&apos;s choice shown. Each option shows exactly where the money comes from, how much ends up in
                  your Roth, and what it means for what your family keeps. Every number in the app follows your choice.
                </>
              ) : (
                <>
                  No conversion this year, so there&apos;s no conversion tax to pay in {year}. Your next one is in{" "}
                  <strong>{yearOf}</strong>
                  {firstRow(future) ? (
                    <>
                      {" "}(about <strong>{money(firstRow(future)!.conversion)}</strong>)
                    </>
                  ) : null}
                  , and you&apos;ll choose how to pay its tax that year. For the forecast, pick the method the plan
                  should assume until then. You can change it any time.
                </>
              )}
            </p>

            {lastRec ? (
              <div className="mt-3 rounded-xl border border-border bg-foreground/[0.03] px-3 py-2 text-[12.5px] leading-relaxed text-foreground/75">
                <div className="text-[10px] font-semibold uppercase tracking-wide text-foreground/60">
                  What you did in {lastRec.year}
                </div>
                How the tax was paid: <strong>{TAX_SOURCE_META[lastRec.taxSource!].phrase}</strong>{" "}
                ({lastRec.taxSourceChosen ? "your choice" : "the plan’s default; you didn’t pick that year"}). On your{" "}
                {money(lastRec.conversion)} conversion:{" "}
                {[
                  lastRec.taxPaidFrom ? `paid ${lastRec.taxPaidFrom}` : null,
                  !lastRec.taxPaidFrom && (lastRec.taxFromCash ?? 0) > 0.5 ? `${money(lastRec.taxFromCash!)} paid from savings` : null,
                  !lastRec.taxPaidFrom && (lastRec.taxBrokerageSale ?? 0) > 0.5 ? `${money(lastRec.taxBrokerageSale!)} of brokerage sold to pay the tax` : null,
                  (lastRec.taxWithheld ?? 0) > 0.5 ? `${money(lastRec.taxWithheld!)} out of the converted money` : "none out of the converted money",
                ]
                  .filter(Boolean)
                  .join(", ")}
                , and {money(lastRec.toRoth ?? lastRec.conversion)} landed in your Roth.
                {thisYear ? <> You can choose the same again or change it for {year}.</> : null}
              </div>
            ) : lastPlan && lastPlanYear != null ? (
              <p className="mt-3 rounded-xl border border-border bg-foreground/[0.03] px-3 py-2 text-[12.5px] leading-relaxed text-foreground/75">
                In {lastPlanYear} you chose <strong>{TAX_SOURCE_META[lastPlan.source].phrase}</strong>.
                {thisYear ? <> You can choose the same again or change it for {year}.</> : null}
              </p>
            ) : null}

            {thisYear && (
              <>
                {!picked && (
                  <div className="mt-3 rounded-xl border border-accent/40 bg-accent/10 px-3 py-2 text-[12.5px] leading-relaxed text-foreground/80">
                    You haven&apos;t chosen for {year} yet. Until you do, the plan assumes{" "}
                    <strong>{TAX_SOURCE_META[chosen].phrase}</strong>
                    {lastSource === chosen && lastYearNum != null ? <> (what you chose in {lastYearNum})</> : <> (the starting default)</>}.
                    <div className="mt-1.5 flex flex-wrap gap-2">
                      <button
                        onClick={() => pickYear(chosen)}
                        className="press rounded-full bg-primary px-3 py-1 text-[12px] font-semibold text-white"
                      >
                        {lastSource === chosen && lastYearNum != null ? `Same as ${lastYearNum}` : "Use this"} for {year}
                      </button>
                      {best !== chosen && (
                        <button
                          onClick={() => pickYear(best)}
                          className="press rounded-full border border-primary px-3 py-1 text-[12px] font-semibold text-primary"
                        >
                          Use the recommended way
                        </button>
                      )}
                    </div>
                  </div>
                )}

                <div className="mt-3 space-y-2.5">
                  {sources.map((s) => {
                    const { amount, f } = split(s);
                    const isSel = s === chosen;
                    const total = f ? f.incomeTax + f.gainTax + f.penalty : 0;
                    const diff = keeps(s) - keeps(best);
                    return (
                      <div key={s}>
                        <button
                          onClick={() => pickYear(s)}
                          aria-pressed={isSel && picked}
                          className={`press block w-full rounded-2xl border p-3 text-left ${
                            isSel ? "border-primary bg-primary/[0.06] ring-1 ring-primary/40" : "border-border"
                          }`}
                        >
                          <div className="flex items-start gap-2">
                            <span
                              className={`mt-0.5 inline-block h-4 w-4 shrink-0 rounded-full border-2 ${isSel ? "border-primary bg-primary" : "border-foreground/30"}`}
                              aria-hidden
                            />
                            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                              <span className="text-[14px] font-semibold">{TAX_SOURCE_META[s].label}</span>
                              {s === best && (
                                <span className="rounded-full bg-gain/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-gain">
                                  Recommended
                                </span>
                              )}
                              {isSel && picked && (
                                <span className="rounded-full bg-primary/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-primary">
                                  Your {year} choice
                                </span>
                              )}
                              {lastSource === s && lastYearNum != null && (
                                <span className="rounded-full bg-foreground/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-foreground/70">
                                  Chosen in {lastYearNum}
                                </span>
                              )}
                            </div>
                          </div>
                          <p className="mt-1 text-[12px] leading-relaxed text-foreground/70">{TAX_SOURCE_META[s].how}</p>

                          {f && (
                            <div className="mt-2 rounded-xl bg-foreground/[0.03] px-2.5 py-2 text-[12px]">
                              <div className="text-[10px] font-semibold uppercase tracking-wide text-foreground/60">This year ({year})</div>
                              <div className="mt-1 grid grid-cols-[1fr_auto] gap-x-3 gap-y-0.5 tabular">
                                {f.byAccount
                                  .filter((p) => p.amount > 0.5)
                                  .map((p) => (
                                    <span key={p.id} className="contents">
                                      <span className="text-foreground/70">
                                        {p.kind === "cash" ? "From" : "Sell from"} {p.label}
                                        {p.kind === "brokerage" && p.gain > 0.5 && (
                                          <span className="block text-[10px] text-foreground/60">realizes {money(p.gain)} of capital gain</span>
                                        )}
                                      </span>
                                      <span className="text-right">{money(p.amount)}</span>
                                    </span>
                                  ))}
                                {f.gainTax > 0.5 && (
                                  <span className="col-span-2 text-[10px] text-foreground/60">
                                    The sale adds {money(f.gainTax)} of capital-gains tax; the amounts above already cover it.
                                  </span>
                                )}
                                {f.withheld > 0.5 && (
                                  <>
                                    <span className="text-foreground/70">
                                      Out of the converted money (sent to the IRS)
                                      {f.penalty > 0.5 && (
                                        <span className="block text-[10px] text-tax">
                                          includes a {money(f.penalty)}{" "}early-withdrawal penalty (you&apos;re under 59½)
                                        </span>
                                      )}
                                    </span>
                                    <span className="text-right">{money(f.withheld)}</span>
                                  </>
                                )}
                                <span className="border-t border-border/60 pt-0.5 font-medium">Total tax for the conversion</span>
                                <span className="border-t border-border/60 pt-0.5 text-right font-medium">{money(total)}</span>
                                <span className="font-semibold text-gain">Lands in your Roth</span>
                                <span className="text-right font-semibold text-gain">
                                  {money(f.toRoth)} <span className="font-normal text-foreground/60">of {money(amount)}</span>
                                </span>
                              </div>
                              {s !== "withhold" && f.withheld > 0.5 && !(s === "accounts" && yearPicks.some((p) => p.id === WITHHOLD_PICK)) && (
                                <p className="mt-1 text-[10.5px] leading-snug text-foreground/65">
                                  {s === "cash"
                                    ? "Your cash savings can't cover all of it"
                                    : s === "accounts"
                                      ? "Your picks don't cover all of it"
                                      : "Your savings and brokerage can't cover all of it"}
                                  , so the rest comes out of the converted money.
                                </p>
                              )}
                              {s === "withhold" && f.withheld > 0.5 && (
                                <p className="mt-1 text-[10.5px] leading-snug text-foreground/65">
                                  {`${money(f.withheld)} less goes into the Roth than if you paid the tax separately. To get the full ${money(amount)} in this way, you'd have to convert more, and owe tax on that extra too.`}
                                </p>
                              )}
                            </div>
                          )}

                          <div className="mt-2 flex flex-wrap items-baseline justify-between gap-x-3 text-[12px]">
                            <span className="text-foreground/70">
                              Your family keeps, after every tax (today&apos;s dollars)
                              {futureSame ? <span className="block text-[10px] text-foreground/55">if future years are paid the same way</span> : null}
                            </span>
                            <span className="tabular font-semibold">
                              {moneyCompact(keeps(s))}
                              {Math.abs(diff) >= 500 && <span className="ml-1 font-normal text-tax">({moneyCompact(Math.abs(diff))} less)</span>}
                            </span>
                          </div>
                        </button>
                        {s === "accounts" &&
                          isSel &&
                          picker(yearPicks, setYearPicks, {
                            title: `Split ${year}’s tax your way`,
                            note: `This split is for ${year} only.`,
                            mine: f,
                            thisYear: true,
                          })}
                      </div>
                    );
                  })}
                </div>

                <p className="mt-3 rounded-xl bg-gain/[0.06] px-3 py-2 text-[12px] leading-relaxed text-foreground/75">
                  💡 <strong>Recommended: {TAX_SOURCE_META[best].phrase}.</strong> It leaves your family the most —{" "}
                  {edge >= 500 ? <>about {moneyCompact(edge)} more than the next-best way</> : <>though the options land within a few hundred dollars of each other</>}
                  . {why[best]}{" "}It&apos;s your call; pick whichever fits how you want to manage your money.
                </p>

                {todo.length > 0 && (
                  <div className="mt-3 rounded-2xl border border-border p-3">
                    <div className="text-[10px] font-semibold uppercase tracking-wide text-foreground/65">
                      Exactly what to do in {year} ({TAX_SOURCE_META[chosen].short})
                    </div>
                    <ol className="mt-1.5 list-decimal space-y-1 pl-4 text-[12.5px] leading-relaxed text-foreground/80">
                      {todo.map((t, i) => (
                        <li key={i}>{t}</li>
                      ))}
                    </ol>
                    <p className="mt-1.5 text-[11px] leading-snug text-foreground/60">
                      These same steps appear on your Plan to-do list and in the report, with this choice named, so you
                      don&apos;t have to remember it.
                    </p>
                  </div>
                )}
              </>
            )}

            {(laterYears > 0 || !thisYear) && (
              <div className="mt-3 rounded-2xl border border-border p-3">
                <div className="text-[10px] font-semibold uppercase tracking-wide text-foreground/65">
                  Future years: what you expect to do (forecast only)
                </div>
                <p className="mt-1 text-[12px] leading-snug text-foreground/70">
                  Nothing is paid, moved or set aside now for future years. The forecast just needs a guess at how
                  you&apos;ll pay each future year&apos;s conversion tax when that year comes, so its long-run numbers
                  are realistic. When each year arrives, you&apos;ll choose for real on this step.
                </p>
                {thisYear ? (
                  <>
                    <label className="mt-1.5 flex items-start gap-2 text-[12.5px] leading-snug">
                      <input
                        type="checkbox"
                        checked={futureSame}
                        onChange={(e) => setFutureSame(e.target.checked)}
                        className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--color-primary)]"
                      />
                      <span>
                        <strong>Assume I&apos;ll pay the same way in future years</strong>
                        {laterYears > 0 ? <> ({laterYears} more conversion year{laterYears > 1 ? "s" : ""} in the plan)</> : null}.
                      </span>
                    </label>
                    {futureSame && (
                      <p className="mt-1 pl-6 text-[11px] leading-snug text-foreground/60">
                        Expect to pay differently later? Uncheck it and pick how you think you&apos;ll pay.
                      </p>
                    )}
                    {!futureSame && (
                      <>
                        <p className="mt-2 text-[12px] leading-snug text-foreground/70">
                          In the years after {year}, I expect to pay the tax:
                        </p>
                        {futureChooser}
                      </>
                    )}
                  </>
                ) : (
                  <>
                    <p className="mt-2 text-[12px] leading-snug text-foreground/70">I expect to pay the tax:</p>
                    {futureChooser}
                  </>
                )}
              </div>
            )}
          </div>
        );
      },
    });
  }

  // ── Whose pre-tax accounts go first — the user's decision, shown with what
  // each choice does; the app never picks one for them. Couples with pre-tax
  // money in both names only. ──
  if (orderMatters && orderLife) {
    steps.push({
      key: "pretaxorder",
      chapter: "conversion",
      render: () => {
        const po = household.pretaxOrder ?? {};
        const chosenThisYear = pretaxOrderChosen(household, year);
        const current = pretaxOrderFor(household, year);
        const nameOf = (w: "self" | "spouse") => (w === "spouse" ? household.spouse.label || "Your spouse" : household.self.label || "You");
        const poss = (w: "self" | "spouse") => (nameOf(w) === "You" ? "your" : `${nameOf(w)}'s`);
        const Poss = (w: "self" | "spouse") => (nameOf(w) === "You" ? "Your" : `${nameOf(w)}'s`);
        const rmdYear = (w: "self" | "spouse") => household[w].birthYear + rmdStartAge(household[w].birthYear);
        const since = (w: "self" | "spouse") => `${rmdYear(w) < year ? "since" : "from"} ${rmdYear(w)}`;
        const lastYear = Object.keys(po.byYear ?? {})
          .map(Number)
          .filter((y) => y < year)
          .sort((a, b) => b - a)[0];
        const lastChoice = lastYear != null ? po.byYear![String(lastYear)] : null;
        const save = (next: typeof po) => updateHousehold({ pretaxOrder: next });
        const pickYear = (o: PretaxOrder) =>
          save({
            ...po,
            byYear: Object.fromEntries(Object.entries({ ...po.byYear, [String(year)]: o }).filter(([y]) => Number(y) >= year - 5)),
            ...(orderFutureSame ? { future: o } : {}),
          });
        const setFutureSame = (on: boolean) => save({ ...po, futureSame: on, ...(on ? { future: current } : {}) });
        const orders: PretaxOrder[] = ["self", "spouse", "split"];
        const label = (o: PretaxOrder) => (o === "split" ? "Both, in proportion to the balances" : `${Poss(o)} accounts first`);
        // This year, under each order: what comes out of each person's pre-tax
        // accounts (their own RMD + any extra withdrawal + the conversion).
        const thisYear = (o: PretaxOrder) => {
          const h = withOrder(household, o, false);
          const first = pretaxTakes(h, household.accounts, plan.withdrawals.pretax, plan.rmdDetails, year);
          const after = household.accounts.map((a) => ({ ...a, balance: a.balance - (first.find((t) => t.account.id === a.id)?.take ?? 0) }));
          const conv = plan.conversion > 0.5 ? pretaxTakes(h, after, plan.conversion, [], year, true) : [];
          const by = { self: 0, spouse: 0 };
          for (const t of [...first, ...conv]) by[t.account.owner === "spouse" ? "spouse" : "self"] += t.take;
          return by;
        };
        const extra = Math.max(0, plan.withdrawals.pretax - plan.rmd) + plan.conversion;
        const rmdOf = (w: "self" | "spouse") => plan.rmdDetails.filter((d) => d.owner === w).reduce((t, d) => t + d.amount, 0);
        const firstRmd = (o: PretaxOrder, w: "self" | "spouse") => {
          const r = orderLife[o].rows.find((x) => x.rmdByOwner.some((d) => d.owner === w && d.amount > 0.5));
          return r ? { year: r.year, amount: r.rmdByOwner.find((d) => d.owner === w)!.amount } : null;
        };
        const keeps = (o: PretaxOrder) => orderLife[o].endingEstateAfterTaxReal;
        const tax = (o: PretaxOrder) => orderLife[o].lifetimeTaxReal;
        const what = (o: PretaxOrder): string => {
          if (o === "split") {
            return `Each year's extra pre-tax money comes out of both of your accounts, in proportion to how much is in each. Both balances shrink together, so each person's required withdrawals (${poss("self")} ${since("self")}, ${poss("spouse")} ${since("spouse")}) come out somewhat smaller, but neither as small as when that person's accounts go first.`;
          }
          const b = o === "self" ? "spouse" : "self";
          return `Extra pre-tax money comes out of ${poss(o)} accounts until they run out, then ${poss(b)}. ${Poss(o)} balance shrinks, so ${poss(o)} required withdrawals (${since(o)}) are smaller. ${Poss(b)} accounts are left alone to keep growing tax-deferred, so ${poss(b)} required withdrawals (${since(b)}) are larger.`;
        };
        const diffTxt = (v: number, base: number, lowerIsBetter = false) => {
          const d = v - base;
          if (Math.abs(d) < 500) return null;
          const good = lowerIsBetter ? d < 0 : d > 0;
          return (
            <span className={`ml-1 font-normal ${good ? "text-gain" : "text-tax"}`}>
              ({d > 0 ? "+" : "−"}
              {moneyCompact(Math.abs(d))} vs. your current choice)
            </span>
          );
        };
        return (
          <div>
            <h2 className="text-xl font-bold leading-snug">Whose pre-tax accounts should the money come from first?</h2>
            <p className="mt-1 text-[13px] leading-relaxed text-foreground/65">
              You both have pre-tax accounts (IRA / 401k): {poss("self")} <M t="savings" who="self">{money(pretaxByOwner.self)}</M> and {poss("spouse")}{" "}
              <M t="savings" who="spouse">{money(pretaxByOwner.spouse)}</M>. Each person&apos;s required withdrawal (RMD) always comes from their own
              accounts; that&apos;s the law. Anything more ({extra > 0.5 ? <>in {year}, <strong><M b={() => ({
                title: `${year}: more than the required withdrawals`,
                value: extra,
                parts: [{ lines: [{ label: "Extra withdrawals for spending", value: extra - plan.conversion }, { sign: "+" as const, label: "Roth conversion", value: plan.conversion }], result: { label: "Can come from either of you", value: extra } }],
              })}>{money(extra)}</M></strong> of extra withdrawals and conversion</> : "extra withdrawals and Roth conversions"}) can come from
              either of you, and <strong>you decide whose</strong>. Each option below shows what it does. This choice is for{" "}
              <strong>{year} only</strong>; next year you&apos;ll choose again, with this year&apos;s choice shown.
            </p>

            {lastChoice && lastYear != null && (
              <p className="mt-3 rounded-xl border border-border bg-foreground/[0.03] px-3 py-2 text-[12.5px] leading-relaxed text-foreground/75">
                In {lastYear} you chose <strong>{label(lastChoice).toLowerCase()}</strong>.
              </p>
            )}
            {!chosenThisYear && (
              <div className="mt-3 rounded-xl border border-accent/40 bg-accent/10 px-3 py-2 text-[12.5px] leading-relaxed text-foreground/80">
                You haven&apos;t chosen for {year} yet. Until you do, the numbers assume{" "}
                <strong>{label(current).toLowerCase()}</strong>
                {po.future ? " (your earlier choice)" : " (an assumption, not a recommendation)"}. Pick one below.
              </div>
            )}

            {orders.every((o) => Math.abs(keeps(o) - keeps("split")) < 500 && Math.abs(tax(o) - tax("split")) < 500) && (
              <p className="mt-3 rounded-xl border border-border bg-foreground/[0.03] px-3 py-2 text-[12.5px] leading-relaxed text-foreground/75">
                <strong>For your numbers, the totals come out about the same whichever you choose.</strong>{" "}
                The order changes whose accounts the money comes from (and each person&apos;s RMD), but hardly changes how
                much is taxed overall. It still decides which accounts you draw down and what each of you has left.
              </p>
            )}

            <div className="mt-3 space-y-2.5">
              {orders.map((o) => {
                const isSel = o === current;
                const by = thisYear(o);
                return (
                  <button
                    key={o}
                    onClick={() => pickYear(o)}
                    aria-pressed={isSel && chosenThisYear}
                    className={`press block w-full rounded-2xl border p-3 text-left ${isSel ? "border-primary bg-primary/[0.06] ring-1 ring-primary/40" : "border-border"}`}
                  >
                    <div className="flex items-start gap-2">
                      <span
                        className={`mt-0.5 inline-block h-4 w-4 shrink-0 rounded-full border-2 ${isSel ? "border-primary bg-primary" : "border-foreground/30"}`}
                        aria-hidden
                      />
                      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="text-[14px] font-semibold">{label(o)}</span>
                        {isSel && chosenThisYear && (
                          <span className="rounded-full bg-primary/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-primary">
                            Your {year} choice
                          </span>
                        )}
                        {lastChoice === o && lastYear != null && (
                          <span className="rounded-full bg-foreground/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-foreground/70">
                            Chosen in {lastYear}
                          </span>
                        )}
                      </div>
                    </div>
                    <p className="mt-1 text-[12px] leading-relaxed text-foreground/70">{what(o)}</p>
                    <div className="mt-2 rounded-xl bg-foreground/[0.03] px-2.5 py-2 text-[12px]">
                      <div className="text-[10px] font-semibold uppercase tracking-wide text-foreground/60">This year ({year})</div>
                      {extra > 0.5 ? (
                        <div className="mt-1 grid grid-cols-[1fr_auto] gap-x-3 gap-y-0.5 tabular">
                          {(["self", "spouse"] as const).map((w) => (
                            <span key={w} className="contents">
                              <span className="text-foreground/70">
                                From {poss(w)} accounts
                                {rmdOf(w) > 0.5 && <span className="text-foreground/55"> (incl. {money(rmdOf(w))} RMD)</span>}
                              </span>
                              <span className="text-right font-semibold">{money(by[w])}</span>
                            </span>
                          ))}
                        </div>
                      ) : (
                        <p className="mt-1 text-foreground/65">
                          Nothing beyond each person&apos;s own RMD comes out of pre-tax this year, so this changes nothing
                          in {year}; it matters for the years ahead.
                        </p>
                      )}
                      <div className="mt-2 text-[10px] font-semibold uppercase tracking-wide text-foreground/60">
                        Over the forecast{orderFutureSame ? " (later years the same way)" : ""}
                      </div>
                      <div className="mt-1 grid grid-cols-[1fr_auto] gap-x-3 gap-y-0.5 tabular">
                        {(["self", "spouse"] as const).map((w) => {
                          const r = firstRmd(o, w);
                          return (
                            <span key={w} className="contents">
                              <span className="text-foreground/70">
                                {Poss(w)} {r && r.year > rmdYear(w) ? `${r.year} RMD` : `first RMD${r ? ` (${r.year})` : ""}`}
                              </span>
                              <span className="text-right">{r ? money(r.amount) : "none in the forecast"}</span>
                            </span>
                          );
                        })}
                        <span className="text-foreground/70">Largest RMD year</span>
                        <span className="text-right">{money(orderLife[o].peakRmd)}</span>
                        <span className="text-foreground/70">Lifetime tax (today&apos;s dollars)</span>
                        <span className="text-right">
                          {moneyCompact(tax(o))}
                          {!isSel && diffTxt(tax(o), tax(current), true)}
                        </span>
                        <span className="text-foreground/70">Your family keeps (today&apos;s dollars)</span>
                        <span className="text-right font-semibold">
                          {moneyCompact(keeps(o))}
                          {!isSel && diffTxt(keeps(o), keeps(current))}
                        </span>
                      </div>
                    </div>
                  </button>
                );
              })}
              <SeeMath b={() => compareBreakdown("Whose accounts go first", orders.map((o) => ({ label: o === "split" ? "Both" : `${Poss(o)} first`, proj: orderLife[o] })), settings.heirTaxRate)}>
                See the math behind all three, year by year
              </SeeMath>
            </div>

            <div className="mt-3 rounded-2xl border border-border p-3">
              <label className="flex items-start gap-2 text-[13px]">
                <input
                  type="checkbox"
                  checked={orderFutureSame}
                  onChange={(e) => setFutureSame(e.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--color-primary)]"
                />
                <span>
                  <strong>Assume the same order in future years</strong>
                  <span className="block text-[11.5px] leading-snug text-foreground/65">
                    This only sets what the forecast assumes for later years. Nothing is moved now for future years, and
                    you&apos;ll choose again each year.
                  </span>
                </span>
              </label>
              {!orderFutureSame && orderFutureLife && (
                <div className="mt-2 space-y-1.5">
                  <div className="text-[12px] font-semibold">For the forecast, from {year + 1} on:</div>
                  {orders.map((o) => {
                    const isSel = (po.future ?? current) === o;
                    const k = orderFutureLife[o].endingEstateAfterTaxReal;
                    const base = orderFutureLife[po.future ?? current].endingEstateAfterTaxReal;
                    return (
                      <button
                        key={o}
                        onClick={() => save({ ...po, future: o })}
                        aria-pressed={isSel}
                        className={`press block w-full rounded-xl border px-3 py-2 text-left ${isSel ? "border-primary bg-primary/[0.06] ring-1 ring-primary/40" : "border-border"}`}
                      >
                        <div className="flex items-baseline justify-between gap-2 text-[12.5px]">
                          <span className="font-semibold">{label(o)}</span>
                          <span className="tabular text-[11.5px]">
                            family keeps {moneyCompact(k)}
                            {!isSel && diffTxt(k, base)}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <Info q="What these numbers mean" className="mt-3">
              <p>
                &ldquo;Your family keeps&rdquo; is everything left at the end of the forecast after the income tax still owed
                on pre-tax money, in today&apos;s dollars. RMD amounts are in each year&apos;s own dollars. After the first
                of you dies, the survivor inherits the other&apos;s accounts, so from then on there&apos;s only one
                person&apos;s money and this choice no longer applies. The app doesn&apos;t pick for you: whichever you
                choose, the plan, the forecast and your to-do list follow it.
              </p>
            </Info>
          </div>
        );
      },
    });
  }

  if (taxableOrderMatters || leftoverLife) {
    steps.push({
      key: "savingsorder",
      chapter: "conversion",
      render: () => {
        const tChosen = taxableOrderChosen(household, year);
        const tCur = taxableOrderFor(household, year);
        const tOrders: TaxableOrder[] = ["cash", "brokerage", "split"];
        const tLabel = (o: TaxableOrder) => (o === "cash" ? "Cash first" : o === "brokerage" ? "Brokerage first" : "Both, in proportion to the balances");
        const tWhat = (o: TaxableOrder) =>
          o === "cash"
            ? "Spend from cash/savings until it runs out, then sell brokerage. No gain is taxed while cash lasts, and the investments stay invested longer, but the cash cushion is used up first."
            : o === "brokerage"
              ? "Sell brokerage investments first and keep the cash. Selling realizes gain (taxed at the capital-gains rate, which can be 0%), and the cash stays available for emergencies."
              : "Take from both each year, in proportion to how much is in each. Some gain is realized every year, and both balances shrink together.";
        const gainFrac = taxableTotals.brokerage > 0 ? taxableTotals.gain / taxableTotals.brokerage : 0;
        const tDraw = plan.withdrawals.taxable;
        const pickT = (o: TaxableOrder) =>
          updateHousehold({
            taxableOrder: {
              ...household.taxableOrder,
              byYear: Object.fromEntries(Object.entries({ ...household.taxableOrder?.byYear, [String(year)]: o }).filter(([y]) => Number(y) >= year - 5)),
              future: o,
            },
          });
        const sChosen = household.surplusTo != null;
        const sCur: SurplusTo = household.surplusTo ?? SURPLUS_TO_UNCHOSEN;
        const sLabel = (t: SurplusTo) => (t === "brokerage" ? "Invest it in the brokerage" : "Keep it in cash/savings");
        const sWhat = (t: SurplusTo) =>
          t === "brokerage"
            ? "Leftover after-tax money is invested. It can grow (the forecast grows it at your return assumption), and its dividends and any later sale gains are taxed."
            : "Leftover after-tax money sits in savings. It's available any time and doesn't move with markets; the forecast assumes it earns nothing, so it doesn't grow.";
        const diff = (v: number, base: number, lowerIsBetter = false) => {
          const d = v - base;
          if (Math.abs(d) < 500) return null;
          const good = lowerIsBetter ? d < 0 : d > 0;
          return (
            <span className={`ml-1 font-normal ${good ? "text-gain" : "text-tax"}`}>
              ({d > 0 ? "+" : "−"}
              {moneyCompact(Math.abs(d))} vs. your current choice)
            </span>
          );
        };
        const radio = (sel: boolean) => (
          <span className={`mt-0.5 inline-block h-4 w-4 shrink-0 rounded-full border-2 ${sel ? "border-primary bg-primary" : "border-foreground/30"}`} aria-hidden />
        );
        const card = (sel: boolean) => `press block w-full rounded-2xl border p-3 text-left ${sel ? "border-primary bg-primary/[0.06] ring-1 ring-primary/40" : "border-border"}`;
        const leftoverTotal = leftoverLife ? leftoverLife.brokerage.rows.reduce((t, r) => t + r.leftoverSaved, 0) : 0;
        const firstLeftover = leftoverLife?.brokerage.rows.find((r) => r.leftoverSaved > 100);
        return (
          <div>
            <h2 className="text-xl font-bold leading-snug">Your savings: which goes first, and where extra money goes</h2>
            <p className="mt-1 text-[13px] leading-relaxed text-foreground/65">
              These are your calls. Each option shows what happens with it; the plan, the forecast and your to-do list
              follow whatever you choose.
            </p>

            {taxableOrderMatters && savingsLife && (
              <div className="mt-4">
                <h3 className="text-[15px] font-semibold">When you take money from taxable savings, cash or brokerage first?</h3>
                <p className="mt-1 text-[12.5px] leading-relaxed text-foreground/65">
                  You have {money(taxableTotals.cash)} in cash/savings and {money(taxableTotals.brokerage)} in brokerage
                  ({Math.round(gainFrac * 100)}% of it is gain). {tDraw > 0.5 ? <>In {year} the plan takes <strong><M t="withdrawals">{money(tDraw)}</M></strong> from taxable savings.</> : <>The plan takes nothing from taxable savings in {year}, so this matters for later years.</>}{" "}
                  This choice is for <strong>{year}</strong>; the forecast assumes the same in later years, and you can change it any year.
                </p>
                {tOrders.every((o) => Math.abs(savingsLife[o].endingEstateAfterTaxReal - savingsLife.cash.endingEstateAfterTaxReal) < 500 && Math.abs(savingsLife[o].lifetimeTaxReal - savingsLife.cash.lifetimeTaxReal) < 500) && (
                  <p className="mt-2 rounded-xl border border-border bg-foreground/[0.03] px-3 py-2 text-[12.5px] leading-relaxed text-foreground/75">
                    <strong>For your numbers, the totals come out the same whichever you choose.</strong>{" "}Your plan rarely
                    takes money from taxable savings, so the order barely changes the tax. It still decides whether you
                    keep a cash cushion or keep the investments.
                  </p>
                )}
                <div className="mt-2 space-y-2">
                  {tOrders.map((o) => {
                    const sel = o === tCur;
                    const parts = splitTaxableDraw(o, tDraw, taxableTotals.cash, taxableTotals.brokerage);
                    const life = savingsLife[o];
                    return (
                      <button key={o} onClick={() => pickT(o)} aria-pressed={sel && tChosen} className={card(sel)}>
                        <div className="flex items-start gap-2">
                          {radio(sel)}
                          <span className="text-[14px] font-semibold">{tLabel(o)}</span>
                          {sel && tChosen && (
                            <span className="rounded-full bg-primary/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-primary">Your {year} choice</span>
                          )}
                        </div>
                        <p className="mt-1 text-[12px] leading-relaxed text-foreground/70">{tWhat(o)}</p>
                        <div className="mt-2 grid grid-cols-[1fr_auto] gap-x-3 gap-y-0.5 rounded-xl bg-foreground/[0.03] px-2.5 py-2 text-[12px] tabular">
                          {tDraw > 0.5 && (
                            <>
                              <span className="text-foreground/70">{year}: from cash / from brokerage</span>
                              <span className="text-right">{money(parts.cash)} / {money(parts.brokerage)}</span>
                              <span className="text-foreground/70">{year}: gain realized by selling</span>
                              <span className="text-right">{money(parts.brokerage * gainFrac)}</span>
                            </>
                          )}
                          <span className="text-foreground/70">Lifetime tax (today&apos;s dollars)</span>
                          <span className="text-right">
                            {moneyCompact(life.lifetimeTaxReal)}
                            {!sel && diff(life.lifetimeTaxReal, savingsLife[tCur].lifetimeTaxReal, true)}
                          </span>
                          <span className="text-foreground/70">Your family keeps (today&apos;s dollars)</span>
                          <span className="text-right font-semibold">
                            {moneyCompact(life.endingEstateAfterTaxReal)}
                            {!sel && diff(life.endingEstateAfterTaxReal, savingsLife[tCur].endingEstateAfterTaxReal)}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
                <SeeMath className="mt-2" b={() => compareBreakdown("Which savings go first", tOrders.map((o) => ({ label: tLabel(o), proj: savingsLife[o] })), settings.heirTaxRate)}>
                  See the math behind these, year by year
                </SeeMath>
                {!tChosen && (
                  <NotChosen className="mt-2" assumed={taxableOrderPhrase(tCur)} onChoose={() => pickT(tCur)} />
                )}
              </div>
            )}

            {leftoverLife && (
              <div className="mt-5">
                <h3 className="text-[15px] font-semibold">Where should leftover RMD money go?</h3>
                <p className="mt-1 text-[12.5px] leading-relaxed text-foreground/65">
                  In some years a required withdrawal can be more than you spend. After its tax, the rest has to go
                  somewhere.{" "}
                  {firstLeftover ? (
                    <>
                      In the forecast that first happens in <strong>{firstLeftover.year}</strong>, and it adds up to about{" "}
                      <strong>{moneyCompact(leftoverTotal)}</strong>{" "}
                      over the years (each year&apos;s own dollars).
                    </>
                  ) : (
                    <>In the forecast it doesn&apos;t happen with your current numbers, so both options come out the same; your choice applies if that changes.</>
                  )}
                </p>
                <div className="mt-2 space-y-2">
                  {(["brokerage", "cash"] as const).map((t) => {
                    const sel = t === sCur;
                    const life = leftoverLife[t];
                    const base = leftoverLife[sCur];
                    return (
                      <button key={t} onClick={() => updateHousehold({ surplusTo: t })} aria-pressed={sel && sChosen} className={card(sel)}>
                        <div className="flex items-start gap-2">
                          {radio(sel)}
                          <span className="text-[14px] font-semibold">{sLabel(t)}</span>
                          {sel && sChosen && (
                            <span className="rounded-full bg-primary/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-primary">Your choice</span>
                          )}
                        </div>
                        <p className="mt-1 text-[12px] leading-relaxed text-foreground/70">{sWhat(t)}</p>
                        <div className="mt-2 grid grid-cols-[1fr_auto] gap-x-3 gap-y-0.5 rounded-xl bg-foreground/[0.03] px-2.5 py-2 text-[12px] tabular">
                          <span className="text-foreground/70">Lifetime tax (today&apos;s dollars)</span>
                          <span className="text-right">
                            {moneyCompact(life.lifetimeTaxReal)}
                            {!sel && diff(life.lifetimeTaxReal, base.lifetimeTaxReal, true)}
                          </span>
                          <span className="text-foreground/70">Your family keeps (today&apos;s dollars)</span>
                          <span className="text-right font-semibold">
                            {moneyCompact(life.endingEstateAfterTaxReal)}
                            {!sel && diff(life.endingEstateAfterTaxReal, base.endingEstateAfterTaxReal)}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
                <SeeMath className="mt-2" b={() => compareBreakdown("Where leftover RMD money goes", (["brokerage", "cash"] as const).map((t) => ({ label: sLabel(t), proj: leftoverLife[t] })), settings.heirTaxRate)}>
                  See the math behind these, year by year
                </SeeMath>
                {!sChosen && (
                  <NotChosen className="mt-2" assumed={sLabel(sCur).toLowerCase()} onChoose={() => updateHousehold({ surplusTo: sCur })} />
                )}
              </div>
            )}

            <Info q="What these numbers mean" className="mt-3">
              <p>
                &ldquo;Your family keeps&rdquo; is everything left at the end of the forecast after the income tax still owed
                on pre-tax money, in today&apos;s dollars. The forecast uses one steady return; real markets go up and
                down, which is when a cash cushion matters most. Within each kind of account, the to-do list splits
                amounts across your accounts in proportion to their balances, as an assumption: you can take it from any
                mix of accounts of that kind.
              </p>
            </Info>
          </div>
        );
      },
    });
  }

  // ── How to pay the year's tax: withholding or estimated payments. The user's
  // call each year; both are shown with what each means. ──
  const taxItem = buildChecklist(household, plan, {
    yearTaxTotal: plan.tax.totalTax,
    taxSourceChosen: taxSourceChosenFor(settings, year),
    ...progressFor(settings, year),
  }).find((i) => i.kind === "tax" && (i.amount ?? 0) > 100);
  if (taxItem && taxItem.withholdPct != null) {
    steps.push({
      key: "taxpay",
      chapter: "conversion",
      render: () => {
        const chosen = taxPaymentFor(settings, year);
        const pick = (m: TaxPaymentMethod) => updateSettings({ taxPayment: { ...Object.fromEntries(Object.entries(settings.taxPayment ?? {}).filter(([y]) => Number(y) >= year - 5)), [String(year)]: m } });
        const est = taxItem.estimates!;
        const opts: { m: TaxPaymentMethod; title: string; what: string; how: string }[] = [
          {
            m: "withhold",
            title: "Withholding from your pre-tax withdrawals",
            what: "The custodian sends part of each withdrawal to the IRS. The IRS counts withholding as paid evenly through the year, even if it happens in December, so there are no dates to track and no underpayment penalty for timing. Each withdrawal pays you that much less, so you take out a bit more to net the same spending.",
            how: `Ask for ${taxItem.withholdPct}% federal withholding on your remaining pre-tax withdrawals this year.`,
          },
          {
            m: "estimates",
            title: "Quarterly estimated payments",
            what: "You pay the IRS yourself on set dates (Form 1040-ES, or online at IRS Direct Pay). You keep the money until each date. A payment that's late or short can owe a small underpayment penalty.",
            how:
              est.due.length === 1
                ? `Pay about ${money(est.each)} by ${est.due[0]}.`
                : `Pay about ${money(est.each)} on each of: ${est.due.join(", ")}.`,
          },
        ];
        return (
          <div>
            <h2 className="text-xl font-bold leading-snug">How do you want to pay {year}&apos;s tax?</h2>
            <p className="mt-1 text-[13px] leading-relaxed text-foreground/65">
              About <strong><M t="tax">{money(taxItem.amount ?? 0)}</M></strong> of tax is still to be paid for {year}. The amount is the
              same either way; this is only how and when it reaches the IRS. This choice is for <strong>{year}</strong>.
            </p>
            <div className="mt-3 space-y-2.5">
              {opts.map((o) => {
                const sel = chosen === o.m;
                return (
                  <button
                    key={o.m}
                    onClick={() => pick(o.m)}
                    aria-pressed={sel}
                    className={`press block w-full rounded-2xl border p-3 text-left ${sel ? "border-primary bg-primary/[0.06] ring-1 ring-primary/40" : "border-border"}`}
                  >
                    <div className="flex items-start gap-2">
                      <span className={`mt-0.5 inline-block h-4 w-4 shrink-0 rounded-full border-2 ${sel ? "border-primary bg-primary" : "border-foreground/30"}`} aria-hidden />
                      <span className="text-[14px] font-semibold">{o.title}</span>
                      {sel && (
                        <span className="rounded-full bg-primary/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-primary">Your {year} choice</span>
                      )}
                    </div>
                    <p className="mt-1 text-[12px] leading-relaxed text-foreground/70">{o.what}</p>
                    <p className="mt-1.5 rounded-xl bg-foreground/[0.03] px-2.5 py-1.5 text-[12px] font-medium">{o.how}</p>
                  </button>
                );
              })}
            </div>
            {!chosen && (
              <p className="mt-3 rounded-xl border border-accent/40 bg-accent/10 px-3 py-2 text-[12.5px] leading-relaxed text-foreground/80">
                You haven&apos;t chosen for {year} yet. Your to-do list shows both ways until you pick one. Nothing is assumed
                here: neither changes the forecast.
              </p>
            )}
            <Info q="Safe harbor and late-year income" className="mt-3">
              <p>
                Either way, if what you&apos;ve paid during the year matches 100% of last year&apos;s total tax (110% if your
                income was over $150,000), no underpayment penalty applies. If most of the income comes late in the year,
                the &ldquo;annualized income&rdquo; method (Form 2210 Schedule AI) matches each payment to when the income
                arrived.
              </p>
            </Info>
          </div>
        );
      },
    });
  }

  steps.push({
    key: "fund",
    chapter: "conversion",
    render: () => {
      const pct = Math.round(coverageRatio * 100);
      const heading = coveredByIncome
        ? "Your income already covers it"
        : coverageRatio >= 0.5
          ? "Good news — most of it is already covered"
          : coverageRatio >= 0.25
            ? "A good chunk is already covered"
            : pendingSS > 0.5
              ? "This year, most comes from your accounts"
              : "Here's what funds your spending";
      // Itemize guaranteed income (SS + pension) so it isn't a black box.
      const gItems = [
        { label: "Social Security", value: ssNow },
        { label: "Pension", value: plan.fixed.pension },
        { label: "Pay from work, after payroll tax", value: workNet },
        { label: "Rental, annuity and other income", value: plan.fixed.otherIncome },
      ].filter((g) => g.value > 0.5);
      // Withdrawal-rate read: is the savings draw a sustainable pace?
      const wrPct = (withdrawalRate * 100).toFixed(1);
      const wrTone = withdrawalRate <= 0.045 ? "gain" : withdrawalRate <= 0.06 ? "accent" : "tax";

      // Where that savings draw comes from: required first, then the order that keeps
      // the most after lifetime tax. (Same money as "From savings" above — this is its breakdown.)
      const items: { label: string; amount: number; why: string; rmd?: boolean }[] = [];
      if (rmd > 0.5) {
        // A couple's RMDs are per person, from each person's OWN accounts — say so.
        const owed = plan.rmdDetails.filter((d) => d.amount > 0.5);
        const split =
          owed.length > 1
            ? ` ${owed
                .map((d) => `${household[d.owner].label || (d.owner === "self" ? "You" : "Spouse")} ${money(d.amount)}`)
                .join(" · ")} — each from your own accounts, by Dec 31.`
            : " Complete it by December 31.";
        items.push({
          label: "Take your required withdrawal (RMD)",
          amount: rmd,
          rmd: true,
          why: `The IRS forces this out of pre-tax accounts first; it's taxed as ordinary income.${split}`,
        });
      }
      if (voluntaryPretax > 0.5) items.push({ label: "Withdraw from pre-tax (IRA/401k)", amount: voluntaryPretax, why: "Taxed as ordinary income — but done now, in a low bracket, so less is forced out at higher rates later." });
      if (w.taxable > 0.5) items.push({ label: `Spend from taxable accounts (${taxableOrderPhrase(taxableOrderFor(household, year))})`, amount: w.taxable, why: `${taxableOrderChosen(household, year) ? "The order you chose" : "The order assumed until you choose it (Your savings step)"}. Cash isn't taxed; selling brokerage taxes only the gain, at the capital-gains rate.` });
      if (w.roth > 0.5) items.push({ label: "Tap your Roth (tax-free)", amount: w.roth, why: "Used last — tax-free and never forced out, so it keeps compounding the longest." });
      const keep = (p: typeof orderCompare.conventional) =>
        Math.max(0, p.endingEstateAfterTax - p.endingBuckets.taxableGain * 0.15);
      const orders = [
        { key: "conventional", name: "Brokerage & cash first", v: keep(orderCompare.conventional) },
        { key: "smart", name: "Pre-tax first (fill low brackets)", v: keep(orderCompare.smart) },
        { key: "proportional", name: "A little from everything", v: keep(orderCompare.proportional) },
      ];
      const ranked = [...orders].sort((a, b) => b.v - a.v);
      const drawMath = () => {
        const all = orders.map((o) => ({ label: o.name, proj: orderCompare[o.key as keyof typeof orderCompare] }));
        const b = compareBreakdown("Three withdrawal orders", all, settings.heirTaxRate);
        b.parts.unshift({
          title: "Counted conservatively",
          table: {
            head: ["", ...all.map((x) => x.label)],
            rows: [
              ["Left after tax", ...all.map((x) => x.proj.endingEstateAfterTax)],
              ["Less 15% tax if heirs sold the brokerage's gain", ...all.map((x) => -Math.min(x.proj.endingEstateAfterTax, x.proj.endingBuckets.taxableGain * 0.15))],
            ],
            total: ["Counted conservatively", ...orders.map((o) => o.v)],
          },
          note: `${ranked[0].name} keeps ${money(ranked[0].v - ranked[1].v)} more than ${ranked[1].name.toLowerCase()}, and ${money(ranked[0].v - ranked[2].v)} more than ${ranked[2].name.toLowerCase()}.`,
        });
        return b;
      };
      const chosen = orders.find((o) => o.key === settings.strategy) ?? ranked[0];
      const runnerUp = ranked.find((o) => o.key !== chosen.key) ?? ranked[1];
      const edge = chosen.v - (runnerUp?.v ?? chosen.v);
      const usesBrokerageFirst = settings.strategy === "conventional";
      return (
        <div>
          <h2 className="text-xl font-bold leading-snug">{heading}</h2>
          <p className="mt-1 text-[13px] text-foreground/65">
            Two sources fund your spending: <strong>income that arrives on its own</strong>{" "}(Social Security, pension
            and the like) and <strong>your savings</strong>. Here&apos;s the split for {year}, and exactly which accounts the
            savings draw comes from.
          </p>
          <div className="mt-4">
            <StackedBar
              segments={[
                { value: guaranteed, className: "bg-ss", label: "Income" },
                { value: fromSavings, className: "bg-taxable", label: "From your savings" },
              ].filter((s) => s.value > 0.5)}
            />
            <div className="mt-1 flex justify-between text-[11px] text-foreground/65">
              <span>{pct}% income</span>
              <span>{100 - pct}% from your savings</span>
            </div>
            <div className="mt-3 space-y-1 text-[13px]">
              <Row label="Income that arrives on its own" value={<M t="spending">{money(guaranteed)}</M>} tone="ss" bold />
              {guaranteed > 0.5 ? (
                gItems.map((g) => <Row key={g.label} label={`…${g.label}`} value={<M t={g.label === "Social Security" ? "ss" : "spending"}>{money(g.value)}</M>} sub />)
              ) : (
                <Row label="…not yet — Social Security hasn't started" value="$0" sub />
              )}
              <div className="my-1 border-t border-border/60" />
              <Row label="From your savings" value={<M t="spending">{money(fromSavings)}</M>} tone="taxable" bold />
              {spentDivInt > 0.5 && (
                <>
                  <Row label="…Dividends &amp; interest your accounts paid out (no selling)" value={money(divIntIncome)} sub />
                  <div className="pl-2">
                    <DividendInterestDetail
                      household={household}
                      qualified={plan.fixed.dividends}
                      ordinary={plan.fixed.ordinaryDividends}
                      taxableInt={plan.fixed.taxableInterest}
                      taxExemptInt={plan.fixed.taxExemptInterest}
                    />
                  </div>
                </>
              )}
              <Row label="…Sold or withdrawn from your accounts" value={<M t="withdrawals">{money(totalDraw)}</M>} sub />
              <div className="my-1 border-t border-border/60" />
              {plan.early && <Row label={`…10% IRS penalty for money taken before 59½ (in the tax below)`} value={<M t="withdrawals">{money(plan.early.penalty)}</M>} sub />}
              <Row label="Less income tax on it" value={<>− <M t="tax">{money(plan.tax.totalTax - plan.conversionTax)}</M></>} />
              <Row label="Yours to spend" value={<M t="spending">{money(Math.min(plan.netCash, spending))}</M>} bold />
              {plan.netCash - spending > 0.5 && <Row label="Left over, saved for you" value={<M t="spending">{money(plan.netCash - spending)}</M>} />}
            </div>
            <p className="mt-1 text-[10px] leading-snug text-foreground/65">
              &ldquo;Your savings&rdquo; means everything you&apos;ve saved — pre-tax (IRA/401k), taxable (cash &amp;
              brokerage), and Roth combined. {divIntIncome > 0.5 && spentDivInt < 0.5 && <>Your {money(divIntIncome)} of dividends &amp; interest stays invested, so it isn&apos;t counted here. </>}The steps below show which accounts this year&apos;s <em>sold/withdrawn</em> draw comes from.
            </p>
          </div>

          {/* What this means — the real value: is the draw sustainable, and what changes when SS starts. */}
          {coveredByIncome ? (
            <p className="mt-3 rounded-xl bg-ss/5 px-3 py-2 text-[13px] text-foreground/75">
              Your guaranteed income alone covers your spending this year — you don&apos;t need to pull from your accounts
              {rmd > 0.5 ? " beyond the required RMD" : ""}. Anything left over can stay invested.
            </p>
          ) : (
            <>
              {portfolioTotal > 0 && (
                <p className={`mt-3 rounded-xl px-3 py-2 text-[13px] leading-relaxed bg-${wrTone}/[0.07] text-foreground/80`}>
                  💡 The <strong><M t="withdrawals">{money(totalDraw)}</M></strong> you pull is about{" "}
                  <strong className={`text-${wrTone}`}>{wrPct}%</strong> of your <strong><M t="savings">{money(portfolioTotal)}</M></strong> in savings.{" "}
                  {withdrawalRate <= 0.045
                    ? "That's at or below the ~4–4.5% pace planners treat as sustainable for a long retirement — a comfortable draw."
                    : withdrawalRate <= 0.06
                      ? "That's a bit above the classic ~4% pace — workable for now, but worth watching, especially before Social Security starts."
                      : "That's a steep pace versus the ~4% rule of thumb — the longevity check later will show whether it lasts."}
                </p>
              )}
              {pendingSS > 0.5 && Number.isFinite(nextClaimAge) && (
                <p className="mt-2 rounded-xl bg-primary/5 px-3 py-2 text-[13px] leading-relaxed text-foreground/75">
                  📅 This is the heavy-lifting phase: <strong>{guaranteed > 0.5 && ssNow > 0.5 ? "not all of your Social Security has started" : <>Social Security hasn&apos;t started yet</>}</strong>. Once it does
                  ({[ssSelfClaimed || futureSelfSS < 0.5 ? null : `${spouseHere ? `${household.self.label || "you"} at` : "at"} ${household.self.ssClaimAge}`, ssSpouseClaimed || futureSpouseSS < 0.5 ? null : `${household.spouse.label || "your spouse"} at ${household.spouse.ssClaimAge}`].filter(Boolean).join(", ")}), about <strong>{money(pendingSS)}/yr</strong>{" "}more becomes guaranteed income — so
                  you&apos;ll pull noticeably less from your accounts, and these early years are the most you&apos;ll lean on them.
                </p>
              )}
            </>
          )}

          {/* Where that savings draw comes from — the withdrawal order, on the same money. */}
          {!coveredByIncome && items.length > 0 && (
            <div className="mt-5 border-t border-border pt-4">
              <h3 className="text-base font-bold leading-snug">Where that {money(totalDraw)} comes from — in this order</h3>
              <p className="mt-1 text-[13px] text-foreground/65">
                What&apos;s required comes first, then your plan&apos;s withdrawal order, with tax-free Roth saved for last.
              </p>
              <ol className="mt-4 space-y-2">
                {items.map((it, i) => (
                  <li key={i} className="rise flex gap-3 rounded-2xl border border-border p-3" style={{ ["--i" as string]: i } as React.CSSProperties}>
                    <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary text-[12px] font-bold text-white">{i + 1}</span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="font-semibold">{it.label}</span>
                        <span className="tabular shrink-0 font-bold"><M t={it.rmd ? "rmd" : "withdrawals"}>{money(it.amount)}</M></span>
                      </div>
                      <p className="mt-0.5 text-[12px] leading-snug text-foreground/65">{it.why}</p>
                    </div>
                  </li>
                ))}
              </ol>

              {items.length === 1 && (
                <p className="mt-2 text-[12px] leading-snug text-foreground/65">
                  That one source covers this whole year&apos;s gap, so it&apos;s all you need now. In later years the mix can
                  shift as balances and tax brackets change.
                </p>
              )}

              {/* The rollover is SEPARATE money movement, not spending — connect the two. */}
              {conversion > 0.5 && (
                <p className="mt-2 rounded-xl bg-roth/[0.08] px-3 py-2 text-[12px] leading-relaxed text-foreground/75">
                  🔄 Separately, you&apos;ll move about <strong><M t="conversion">{money(conversion)}</M></strong>{" "}from pre-tax into your Roth
                  (the conversion you confirmed). That&apos;s <em>not</em> spending, and it isn&apos;t in the list above.{" "}
                  {fundingSummary(conversion, plan.conversionFunding, taxSourceChosenFor(settings, year))}{" "}
                  <button onClick={() => goKey("convtax")} className="press font-semibold text-primary underline-offset-2 hover:underline">
                    Change how it&apos;s paid →
                  </button>
                </p>
              )}

              {/* Why THIS order — proven on the user's own numbers, and honest about the
                  "spend taxable first" rule of thumb. Desktop-only: it's the evidence; the
                  order itself is already shown in the breakdown above. */}
              <DesktopOnly>
              <div className="mt-3 rounded-2xl border border-border p-3">
                {chosen.key === ranked[0].key ? (
                  <>
                    <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-foreground/65">
                      Why this order? We tested all three on your numbers
                    </div>
                    <div className="space-y-1">
                      {ranked.map((o) => (
                        <div key={o.key} className="flex items-baseline justify-between gap-2 text-[12px]">
                          <span className={o.key === chosen.key ? "font-semibold text-gain" : "text-foreground/65"}>
                            {o.key === chosen.key ? "✓ " : ""}
                            {o.name}
                          </span>
                          <span className={`tabular ${o.key === chosen.key ? "font-bold text-gain" : "text-foreground/65"}`}>
                            <M b={drawMath}>{moneyCompact(o.v)}</M> left
                          </span>
                        </div>
                      ))}
                    </div>
                    <p className="-mt-0.5 mb-1 text-[10px] leading-snug text-foreground/65">
                      &ldquo;Left&rdquo; = after-tax estate counted conservatively (assuming heirs may sell the brokerage rather
                      than always getting a full step-up), so the winner isn&apos;t resting on a single tax bet.
                    </p>
                    <p className="mt-1 text-[12px] leading-relaxed text-foreground/70">
                      {usesBrokerageFirst ? (
                        <>
                          Many advisors say &ldquo;spend your brokerage first&rdquo; — and for you that&apos;s exactly right
                          {edge > 1000 ? <>, by about <strong>{moneyCompact(edge)}</strong></> : null}. Spending the brokerage
                          keeps your taxable income low, which opens up cheap room to roll pre-tax → Roth; and anything you
                          leave in the brokerage gets a <strong>step-up at death</strong> that erases the gain for your heirs.
                        </>
                      ) : settings.strategy === "smart" ? (
                        <>
                          Here it pays to pull <strong>pre-tax first</strong>
                          {edge > 1000 ? <>, by about <strong>{moneyCompact(edge)}</strong></> : null}. Filling your low
                          brackets with pre-tax dollars now shrinks the balance that would otherwise be forced out later as
                          RMDs at higher rates — worth more than the capital-gains savings of selling the brokerage first.
                        </>
                      ) : (
                        <>
                          For you a <strong>balanced draw</strong> from every account wins
                          {edge > 1000 ? <>, by about <strong>{moneyCompact(edge)}</strong></> : null} — it keeps taxable
                          income low enough to convert pre-tax → Roth cheaply while still preserving brokerage gains for the
                          step-up.
                        </>
                      )}
                    </p>
                  </>
                ) : (
                  <p className="text-[12px] leading-relaxed text-foreground/70">
                    On a side-by-side of the three orders (counted conservatively, without relying on the step-up),{" "}
                    <strong>{ranked[0].name.toLowerCase()}</strong> keeps about{" "}
                    <strong><M b={drawMath}>{moneyCompact(ranked[0].v - chosen.v)}</M></strong> more than{" "}
                    <strong>{chosen.name.toLowerCase()}</strong>, which your plan uses.{" "}
                    {!onRec ? (
                      <>That&apos;s because this isn&apos;t the plan recommended for your goal ({isDecided(settings, "plan") || settings.planCustomized ? "you chose it" : "you haven't chosen a plan yet"}); the goal step shows the recommendation.</>
                    ) : settings.goal !== "maxCapital" ? (
                      <>
                        That&apos;s because your goal is <strong>{GOAL_META[settings.goal].short.toLowerCase()}</strong>, not the
                        most money, and this order serves that goal best.
                      </>
                    ) : (
                      <>
                        The recommendation scores the whole plan, conversions included. Counting the full step-up, or across
                        simulated markets, this order came out ahead. Compare shows the head-to-head.
                      </>
                    )}
                  </p>
                )}
                <Info q="Wait — why not just spend the brokerage first like advisors say?">
                  <p>
                    It&apos;s a great rule of thumb, and often right — but not always. The catch is that the money in your
                    pre-tax IRA/401(k) will be taxed as ordinary income <em>eventually</em>, either when you take it or when
                    your heirs do. If you only ever touch the brokerage, that pre-tax balance keeps growing and gets forced
                    out in your 70s–80s as RMDs — often at a <em>higher</em>{" "}rate than you&apos;d pay today, and it can push
                    up your Medicare (IRMAA) premiums too.
                  </p>
                  <p className="mt-2">
                    So the real comparison isn&apos;t &ldquo;15% on a brokerage gain vs 22% on a pre-tax dollar this
                    year.&rdquo; It&apos;s &ldquo;a known low rate now vs a likely higher rate later&rdquo; on the pre-tax
                    money, plus the fact that brokerage gains can escape tax entirely via the step-up at death. The table
                    above is that full lifetime comparison run on your actual accounts — whichever order keeps the most after
                    every tax is the one we use.
                  </p>
                </Info>
              </div>
              </DesktopOnly>
            </div>
          )}

          {/* The year's FULL tax bill. This step now renders AFTER the conversion
              is confirmed (the "conversion" chapter ordering), so the headline must
              be all-in — quoting only the spending tax right after the user okayed
              a five-figure conversion understates the set-aside. The prose still
              explains the spending mechanics; the conversion's share is called out
              as its own line. */}
          {(() => {
            const t = planNoConv.tax;
            const convOn = settings.useConversions && plan.conversion > 0.5;
            const shown = convOn ? plan.tax : planNoConv.tax; // all-in when converting
            const fedZero = t.federalTax < 100 && t.taxableIncome > 1000;
            const lowTax = t.taxableIncome < 2000;
            return (
              <div className="mt-5 border-t border-border pt-4">
                <h3 className="text-base font-bold leading-snug">
                  Set aside about {money(Math.max(0, shown.totalTax - (convOn ? plan.conversionFunding?.withheld ?? 0 : 0)))} for tax
                </h3>
                {convOn && (() => {
                  const f = plan.conversionFunding;
                  const withheld = f?.withheld ?? 0;
                  return (
                    <p className="mt-1 text-[13px] leading-relaxed text-foreground/65">
                      That includes ≈<strong>{money(plan.conversionTax)}</strong> for the Roth conversion and about{" "}
                      {money(t.totalTax)} on the spending itself.{" "}
                      {f && (
                        <>
                          {taxSourceChosenFor(settings, year) ? "You chose to pay" : `Not chosen for ${year} yet; for now the plan pays`} the conversion&apos;s tax {f.source === "withhold" ? "out of the converted money" : `from ${TAX_SOURCE_META[f.source].short}`}
                          {withheld > 0.5 ? (
                            <>
                              : <strong>{money(withheld)}</strong> comes out of the converted money (the custodian sends it to the IRS) and already counts as paid, so
                              you set aside the other <strong>{money(Math.max(0, shown.totalTax - withheld))}</strong>.
                            </>
                          ) : (
                            <>, so none comes out of the converted money and you pay all of it yourself.</>
                          )}{" "}
                          <button onClick={() => goKey("convtax")} className="press font-semibold text-primary underline-offset-2 hover:underline">
                            Change →
                          </button>
                        </>
                      )}
                    </p>
                  );
                })()}
                <DesktopOnly>{lowTax ? (
                  <p className="mt-1 text-[13px] leading-relaxed text-foreground/65">
                    Almost none of this year&apos;s <strong>{money(spending)}</strong>{" "}is taxable income — you funded it
                    largely from money you&apos;ve already paid tax on (cash, brokerage basis — or gains taxed at the 0%
                    rate), and your {money(t.deductions)} standard deduction covers the rest. So the spending itself
                    costs only about <strong>{money(t.totalTax)}</strong> in tax.
                  </p>
                ) : (
                  <p className="mt-1 text-[13px] leading-relaxed text-foreground/65">
                    Spending isn&apos;t the same as taxable income. Of your <strong>{money(spending)}</strong>, only{" "}
                    <strong>{money(t.taxableIncome)}</strong> is taxed: the cash you spend is money you already paid tax on
                    (and a brokerage sale is taxed only on its <em>gain</em>), and your {money(t.deductions)} standard
                    deduction shields the first slice of the rest. Your top rate is{" "}
                    <strong>{percent(t.marginalOrdinaryRate, 0)}</strong>, so the spending itself costs about{" "}
                    <strong>{money(t.totalTax)}</strong> in tax — roughly {percent(t.effectiveRate)} of your income.
                  </p>
                )}</DesktopOnly>
                <div className="mt-2 grid grid-cols-2 gap-2 text-[12px]">
                  <div className="rounded-xl border border-border bg-background/60 p-2 text-center">
                    <div className="text-[10px] uppercase tracking-wide text-foreground/65">Federal</div>
                    <div className="tabular text-sm font-bold text-tax"><M t="tax">{moneyCompact(shown.federalTax)}</M></div>
                  </div>
                  <div className="rounded-xl border border-border bg-background/60 p-2 text-center">
                    <div className="text-[10px] uppercase tracking-wide text-foreground/65">{isIL ? "Illinois" : "State"} (4.95%)</div>
                    <div className="tabular text-sm font-bold text-tax"><M t="tax">{moneyCompact(shown.stateTax)}</M></div>
                  </div>
                </div>
                <DesktopOnly>{fedZero ? (
                  <p className="mt-2 text-[12px] leading-relaxed text-foreground/65">
                    Federal is about $0 because most of your income is qualified dividends &amp; long-term gains, which
                    get a <strong>0% federal rate</strong> while your taxable income stays under about{" "}
                    {money(ltcgZeroCeiling(planNoConv.filingStatus))}
                    {isIL ? <> — Illinois still taxes that investment income at 4.95% (the {moneyCompact(t.stateTax)}).</> : "."}
                  </p>
                ) : isIL ? (
                  <p className="mt-2 text-[12px] text-foreground/65">
                    🟢 Illinois taxes only your investment income — withdrawals, RMDs, pension, and Social Security are state-tax-free.
                  </p>
                ) : null}</DesktopOnly>
              </div>
            );
          })()}
        </div>
      );
    },
  });

  // "Why this amount?" — the three-approach comparison behind the conversion,
  // rendered as an expander INSIDE the conversion step (it used to be its own
  // step in the Review chapter, after the decision it justifies).
  const rollDetailPanel = () => {
        const rows = [
          { name: `Do nothing extra${settings.useConversions ? "" : " (your plan)"}`, p: compare.none, hint: "RMDs arrive in big, high-bracket chunks", best: !settings.useConversions },
          { name: `Smooth${settings.useConversions ? " (your plan)" : ""}`, p: compare.smooth, hint: "small conversions, stay in low brackets", best: settings.useConversions },
          { name: "Convert aggressively", p: compare.aggressive, hint: "fill the 32% bracket every year" },
        ];
        const mostKept = Math.max(...rows.map((r) => r.p.endingEstateAfterTax));
        const biggestRmd = Math.max(...rows.map((r) => r.p.peakRmd));
        const smoothKeep = compare.smooth.endingEstateAfterTax;
        const aggrKeep = compare.aggressive.endingEstateAfterTax;
        const noneKeep = compare.none.endingEstateAfterTax;
        const gainVsNothing = smoothKeep - noneKeep;
        // How much of the best-case gain smoothing captures, vs. doing nothing.
        const captured =
          aggrKeep > noneKeep + 1 ? Math.round(((smoothKeep - noneKeep) / (aggrKeep - noneKeep)) * 100) : 100;
        const aggrEdge = aggrKeep - smoothKeep;
        // Smoothing vs doing nothing, worded by sign (it can lose).
        const smoothVsNone =
          gainVsNothing > 1000
            ? `about ${moneyCompact(gainVsNothing)} more than`
            : gainVsNothing < -1000
              ? `about ${moneyCompact(-gainVsNothing)} less than`
              : "about the same as";
        // Why the plan converts / doesn't when that gives up money on this view.
        const planWhy = conversionTradeoff(
          metricsOf(settings.useConversions ? compare.smooth : compare.none),
          metricsOf(settings.useConversions ? compare.none : compare.smooth),
          { useConversions: settings.useConversions, planCustomized: !onRec, goal: settings.goal },
        ).why;

        // ---- Detailed, plain-English scenario explanations -------------------
        // Drafted through 3 lenses and adversarially verified for accuracy across
        // household types (wealthy / moderate / low-pre-tax). Every numeric claim
        // is dynamic; phrasing flips so it stays TRUE whether aggressive helps,
        // ties, or loses money. moneyCompact() keeps the sign of negatives, so all
        // magnitude comparisons use Math.abs() + an explicit more/less/same word.
        const pctBT = percent(smoothCapRate, 0);
        // "low"/"gentle" only fits brackets that are actually low.
        const lowWord = smoothCapRate <= 0.22 + 1e-9 ? "low " : "";
        const gentleWord = smoothCapRate <= 0.22 + 1e-9 ? "gentle " : "";
        const pctAggr = percent(compare.aggressive.peakMarginalRate, 0);
        const pctFuture = percent(proj.futureRate, 0);
        const pctNonePeak = percent(compare.none.peakMarginalRate, 0);
        // The RECOMMENDED amount — this panel explains the plan's recommendation, so
        // it must not echo the user's own pick (custom amount or skip) as "suggested".
        const moveThisYear = recConvAmt < 1000 ? "little or no conversion" : `about ${money(recConvAmt)}`;
        const ownPickNote =
          thisYearPick && Math.abs(conversion - recConvAmt) >= 1000
            ? thisYearPick.skipped
              ? ` (You've chosen to skip this year's conversion.)`
              : ` (You've chosen ${money(conversion)} instead.)`
            : "";
        // Why aggressive converting loses, from the numbers (not a blanket "you'd pay
        // a higher rate now"): it can lose even when the later RMD rate is higher.
        const aggrRate = compare.aggressive.peakMarginalRate;
        const extraIrmaa = metricsOf(compare.aggressive).lifetimeIrmaa - metricsOf(compare.smooth).lifetimeIrmaa;
        const aggrLossWhy = (() => {
          const r: string[] = [];
          if (proj.futureRate < aggrRate - 0.005)
            r.push(`you'd pay ${pctAggr} now to dodge about ${pctFuture} later`);
          if (settings.heirTaxRate < aggrRate - 0.005)
            r.push(`pre-tax money left to your heirs is taxed at their assumed ${percent(settings.heirTaxRate, 0)} rate, below the ${pctAggr} it costs to convert it`);
          if (extraIrmaa > 1000) r.push(`it adds about ${moneyCompact(extraIrmaa)} in Medicare (IRMAA) surcharges`);
          return r.length ? r.join("; ") : "the extra tax paid up front costs more than it saves later";
        })();
        const aggrVsSmooth =
          aggrEdge > 1
            ? `about ${moneyCompact(aggrEdge)} more than smoothing — a small edge in return for a much bigger tax bill now`
            : aggrEdge < -1
              ? `about ${moneyCompact(Math.abs(aggrEdge))} less than smoothing, because ${aggrLossWhy}`
              : "about the same as smoothing — so there's no reason to take on the bigger, lumpier tax bill";
        const RMD_DEF =
          "RMD stands for Required Minimum Distribution. Starting at age 73 the IRS makes you take a minimum amount out of your pre-tax retirement accounts (a traditional IRA or a workplace 401(k) — money you set aside before paying tax, so the tax has never been paid on it) every year, whether you need it or not, and you pay income tax on it — the same way a paycheck or pension is taxed. The bigger that account grows, the bigger this forced withdrawal gets.";
        const BRACKET_DEF =
          "Income tax comes in steps. The first slice of your income is taxed at a low rate, the next slice a bit higher, and so on. A tax bracket is just the rate the next dollar you earn gets taxed at. Filling a low step up to its top means paying that gentle rate; any income above it is taxed at the next, higher rate.";
        const ROTH_DEF =
          "A Roth is a retirement account you've already paid the tax on. It grows tax-free, you owe nothing when you take money out, and you are never forced to withdraw from your own Roth — there are no RMDs on it during your life.";
        const explain = [
          {
            q: "⬜ Do nothing — and let big forced withdrawals push you into higher taxes later",
            body: `In this path you never move a dollar on purpose. Your pre-tax retirement accounts — a traditional IRA or workplace 401(k), money you set aside before paying tax — just keep growing. The catch is that starting at age 73 the IRS makes you take a minimum amount out every year (that's an RMD, a required minimum distribution) and taxes it the same way a paycheck is taxed. Because the forced withdrawal is a share of an account that keeps growing, the dollar amount you're made to take out gets bigger over time — in your case the largest one reaches about ${moneyCompact(compare.none.peakRmd)}, and the top of your income in those years lands in the ${pctNonePeak} bracket. Nothing is wrong with the money — it's all still yours — but you don't get to pick the years you pay the tax; the IRS decides for you. And whatever pre-tax money is left when you pass still owes income tax: whoever inherits it pays it. Your family keeps about ${moneyCompact(compare.none.endingEstateAfterTax)} after every tax is paid — ${
              gainVsNothing > 1000
                ? `about ${moneyCompact(gainVsNothing)} less than the smoothing plan would leave.`
                : gainVsNothing < -1000
                  ? `about ${moneyCompact(-gainVsNothing)} more than the smoothing plan would leave, because for you the tax paid on conversions outweighs what they save later.`
                  : "about the same as the smoothing plan."
            }`,
            upside: "Nothing to do and no tax you chose to trigger — your money keeps growing untouched until it's withdrawn or inherited.",
            downside: `You don't control when the tax hits, and the leftover pre-tax money still owes income tax for your heirs.${
              gainVsNothing > 1000 ? ` Your family keeps about ${moneyCompact(gainVsNothing)} less than with smoothing.` : ""
            }`,
            catchFirst: false,
          },
          {
            q: `🟩 Smooth${settings.useConversions ? " (your plan)" : ""} — move a little to your Roth each year, at a gentle rate`,
            body: `Here you take the IRS's required minimum withdrawal as usual, and then quietly move a modest extra amount from your pre-tax account into a Roth — an account where the money then grows tax-free and is never forced out again. The key is the size: each year you move at most enough to fill your ${lowWord}${pctBT} bracket to its top (less when a Medicare surcharge line is close), and not a dollar more, so the tax stays small and predictable. This year's suggested move is ${moveThisYear}.${ownPickNote} The rule behind it is simple: never move a dollar at a higher tax rate than you'd pay on it later, so you're only ever paying tax you'd owe anyway, just sooner and at a known low rate. Doing this gently shrinks the pre-tax balance that drives those forced withdrawals, so your biggest RMD ever stays down around ${moneyCompact(compare.smooth.peakRmd)} instead of ${moneyCompact(compare.none.peakRmd)}. After every tax is paid your family keeps about ${moneyCompact(compare.smooth.endingEstateAfterTax)}, ${smoothVsNone} leaving it alone.`,
            upside: `A small, known tax now buys tax-free growth and smaller forced withdrawals later, all at or below your ${pctBT} bracket${
              gainVsNothing > 1000 ? `, and about ${moneyCompact(gainVsNothing)} more for your family than doing nothing` : ""
            }.`,
            downside: "You do pay a little tax in each year you move money, and it takes a small, steady bit of attention rather than being fully hands-off.",
            catchFirst: false,
          },
          {
            q: "🟧 Convert aggressively — empty the pre-tax account fast",
            body: `This is the same idea as smoothing, but with much bigger amounts each year: instead of stopping at the top of your ${pctBT} bracket, you move so much that the last of it is taxed up at the ${pctAggr} rate. Over the conversion years you'd move a large total out of the pre-tax account. Because you clear it out fastest, your forced withdrawals later nearly disappear — your biggest RMD ever drops to about ${moneyCompact(compare.aggressive.peakRmd)}. Whether this is wise comes down to one comparison: the tax rate you'd likely pay later, once those forced withdrawals are large, is about ${pctFuture}, and you'd be paying ${pctAggr} now to avoid it. On your numbers this path leaves your family ${aggrVsSmooth}.`,
            upside: `Your forced withdrawals later nearly disappear — your biggest RMD ever falls to about ${moneyCompact(compare.aggressive.peakRmd)}.`,
            downside: `You pay a big tax bill now, up at the ${pctAggr} rate — and whenever the rate you'd have paid later would be lower, that's paying a high rate now just to dodge a lower one.`,
            catchFirst: aggrEdge <= 0,
          },
        ];

        // ---- Single, first-match recommendation -----------------------------
        // Ordered so it NEVER praises aggressive when it loses/ties, and only says
        // "little to do" when the whole decision barely moves the outcome (not just
        // when this one year's conversion is $0 — the moderate household converts
        // $0 THIS year yet the lifetime choice still swings ~$200k).
        const worstKeep = Math.min(noneKeep, smoothKeep, aggrKeep);
        const barelyMatters = mostKept - worstKeep < Math.max(40_000, mostKept * 0.02);
        const aggrThreshold = Math.max(50_000, noneKeep * 0.005);
        let takeaway: string;
        if (barelyMatters) {
          takeaway = `For your situation there's very little to do here, and that's good news. You don't have much pre-tax money driving future forced withdrawals, so your outcome stays about the same no matter which path you pick — all three land within a hair of each other (around ${moneyCompact(smoothKeep)} for your family). This year the plan suggests ${moveThisYear}.${ownPickNote} Converting harder wouldn't meaningfully change your outcome, so don't feel you need to act.`;
        } else if (gainVsNothing < -1000) {
          takeaway = `For your numbers, converting doesn't pay off: doing nothing extra leaves your family about ${moneyCompact(-gainVsNothing)} more than smoothing${
            aggrKeep < smoothKeep ? ", and converting aggressively is worse still" : ""
          }. ${settings.useConversions ? "" : "That's why your plan doesn't convert."}${ownPickNote}`;
        } else if (aggrEdge < 0) {
          takeaway = `Smoothing is the clear winner for you, and converting aggressively would be a mistake. Paying up in the ${pctAggr} bracket now to clear the account faster leaves your family about ${moneyCompact(Math.abs(aggrEdge))} worse off than smoothing, because ${aggrLossWhy}. Stick with the steady moves that never go past your ${pctBT} bracket — ${moveThisYear} this year — and keep the roughly ${moneyCompact(gainVsNothing)} you gain over doing nothing.${ownPickNote}`;
        } else if (aggrEdge <= aggrThreshold) {
          takeaway = `Go with smoothing. It captures about ${captured}% of the entire benefit — roughly ${moneyCompact(gainVsNothing)} more for your family than doing nothing — in small, low-rate steps that never go past your ${pctBT} bracket. Converting aggressively would add only about ${moneyCompact(aggrEdge)} on top, and only by paying tax up in the higher ${pctAggr} bracket — not worth the bigger, lumpier tax bill. This year, the plan suggests ${moveThisYear}.${ownPickNote}`;
        } else {
          takeaway = `Both active paths beat doing nothing handily. Smoothing alone already gets your family about ${moneyCompact(gainVsNothing)} more, gently and predictably. Because the rate you'd face later is genuinely high (about ${pctFuture}), converting aggressively could add a further ${moneyCompact(aggrEdge)} on top — but only by paying a much bigger tax bill now, up in the ${pctAggr} bracket. If you have the cash to cover that bill and want to wring out every dollar, aggressive edges ahead; if you'd rather keep it calm, smoothing is still an excellent choice. Either way, the plan suggests starting with ${moveThisYear} this year.${ownPickNote}`;
        }

        if (planWhy) takeaway += ` ${planWhy}`;

        return (
          <div>

            {/* Decision-critical content lives here, OUTSIDE DesktopOnly, so phones
                get it too: the 3-approach comparison and the personalized verdict.
                Only the deep-dive bracket visualization and long explanatory prose
                below are desktop-only. */}
            <div className="mt-3 overflow-hidden rounded-2xl border border-border">
              <div className="grid grid-cols-[1.5fr_1fr_1fr] bg-foreground/[0.03] px-3 py-2 text-[10px] font-semibold uppercase tracking-wide text-foreground/65">
                <span>Approach</span>
                <span className="text-right">Money you keep</span>
                <span className="text-right">Biggest RMD</span>
              </div>
              {rows.map((r) => (
                <div
                  key={r.name}
                  className={`grid grid-cols-[1.5fr_1fr_1fr] items-center px-3 py-2 text-[12px] ${r.best ? "bg-gain/[0.06]" : "border-t border-border/50"}`}
                >
                  <span>
                    <span className={`font-semibold ${r.best ? "text-gain" : ""}`}>{r.name}</span>
                    <span className="block text-[10px] leading-tight text-foreground/65">{r.hint}</span>
                  </span>
                  <span className={`tabular text-right font-semibold ${r.p.endingEstateAfterTax >= mostKept - 1 ? "text-gain" : "text-foreground/70"}`}>
                    <M b={rollMath}>{moneyCompact(r.p.endingEstateAfterTax)}</M>
                  </span>
                  <span className={`tabular text-right font-semibold ${r.p.peakRmd >= biggestRmd - 1 ? "text-tax/80" : "text-foreground/70"}`}>
                    <M b={rollMath}>{moneyCompact(r.p.peakRmd)}</M>
                  </span>
                </div>
              ))}
            </div>
            <p className="mt-1.5 text-[10px] leading-relaxed text-foreground/65">
              &ldquo;Money you keep&rdquo; is your estate after all taxes — the tax still owed on any pre-tax left behind
              (at your heirs&apos; assumed {percent(settings.heirTaxRate, 0)} rate) <em>and</em>{" "}the lifetime Medicare (IRMAA) premium surcharges your income
              triggers. A taxable brokerage left to heirs gets a step-up in basis, so its gains pass tax-free.
              &ldquo;Biggest RMD&rdquo; is the largest single forced withdrawal you&apos;d ever face.
            </p>

            {/* The single, honest recommendation for THIS household. */}
            <Callout tone="good" icon="💡" title="Bottom line for you" className="mt-3">
              {takeaway}
            </Callout>

            <DesktopOnly
              mobileNote={
                <p className="mt-3 text-[13px] leading-relaxed text-foreground/65">
                  Open this on a larger screen for the bracket-by-bracket math and a full explanation of each approach.
                </p>
              }
            >
              <div>
                <p className="mt-3 text-[13px] leading-relaxed text-foreground/65">
                  RMDs aren&apos;t the enemy — a steady withdrawal is fine. The trap is one <strong>big</strong>{" "}forced
                  withdrawal that lands in a high bracket. The fix: move a little to Roth each year, only up to the top of a
                  low bracket, so the balance that drives future RMDs shrinks gently. We never convert a dollar at a higher
                  rate than you&apos;d pay later.
                </p>

                {/* Bracket reference: what "a low bracket" actually means, in dollars */}
                <BracketLadder
                  status={plan.filingStatus}
                  fillRate={smoothCapRate}
                  futureRate={compare.none.peakMarginalRate}
                  year={year}
                  ordinaryIncome={plan.tax.ordinaryTaxableIncome}
                  baseOrdinary={planNoConv.tax.ordinaryTaxableIncome}
                  conversion={plan.conversion}
                  customAmount={settings.useConversions && !!thisYearPick && !thisYearPick.skipped}
                  trimmedForMedicare={plan.notes.some((n) => n.startsWith("Trimmed the conversion"))}
                />

                {compare.aggressive.lifetimeIrmaa > compare.smooth.lifetimeIrmaa + 5_000 && (
                  <p className="mt-1.5 rounded-xl bg-ss/[0.06] px-3 py-2 text-[11px] leading-relaxed text-foreground/65">
                    🩺 Converting aggressively pushes your income into higher Medicare (IRMAA) tiers — about{" "}
                    <strong>{moneyCompact(compare.aggressive.lifetimeIrmaa)}</strong> in lifetime Part B/D surcharges vs.{" "}
                    <strong>{moneyCompact(compare.smooth.lifetimeIrmaa)}</strong>{" "}with smoothing. That extra premium cost
                    is already counted in &ldquo;money you keep&rdquo; above — it&apos;s part of why bigger isn&apos;t always
                    better.
                  </p>
                )}

                {/* Detailed, plain-English explanation of each choice — collapsed by
                    default so the page stays calm; tap any row to understand it fully. */}
                <div className="mt-3">
                  <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-foreground/65">
                    What each choice means — tap to read
                  </div>
                  {explain.map((e) => (
                    <Info key={e.q} q={e.q}>
                      <p>{e.body}</p>
                      {e.catchFirst ? (
                        <>
                          <p className="mt-2 text-tax">
                            <strong>The catch:</strong> {e.downside}
                          </p>
                          <p className="mt-1 text-gain">
                            <strong>Good thing:</strong> {e.upside}
                          </p>
                        </>
                      ) : (
                        <>
                          <p className="mt-2 text-gain">
                            <strong>Good thing:</strong> {e.upside}
                          </p>
                          <p className="mt-1 text-tax">
                            <strong>The catch:</strong> {e.downside}
                          </p>
                        </>
                      )}
                    </Info>
                  ))}
                  <div className="mb-1 mt-2 text-[11px] font-semibold uppercase tracking-wide text-foreground/65">
                    New to these words? Tap any
                  </div>
                  <Info q="What's an RMD?">{RMD_DEF}</Info>
                  <Info q="What's a tax bracket?">{BRACKET_DEF}</Info>
                  <Info q="What's a Roth?">{ROTH_DEF}</Info>
                </div>

                {/* No decision here — the rollover is chosen ONCE, on the "Confirm your
                    rollover" step. This step is just the detailed comparison behind it. */}
                <p className="mt-4 rounded-xl border border-border bg-background/40 px-3 py-2 text-[12px] text-foreground/65">
                  You decide whether to do this back on the <strong>&ldquo;Confirm your Roth conversion&rdquo;</strong> step — this is
                  just the detailed comparison behind that choice.
                </p>
                {isIL && (
                  <p className="mt-2 rounded-xl bg-gain/10 px-3 py-2 text-[12px] text-gain">
                    🟢 In Illinois the conversion itself is <strong>state-tax-free</strong> — you only owe federal tax to do it.
                  </p>
                )}
              </div>
            </DesktopOnly>
          </div>
        );
  };

  // ---- The finale: a short reveal, not another wall of numbers. The verdict,
  // the first three moves (the same custodian-ready list the Plan tab leads
  // with), and one button to the plan. Everything else lives on the Plan tab. ----
  steps.push({
    key: "done",
    chapter: "review",
    render: () => {
      const moves = buildChecklist(household, plan, { yearTaxTotal: plan.tax.totalTax, taxSourceChosen: taxSourceChosenFor(settings, year), taxPayment: taxPaymentFor(settings, year), ...progressFor(settings, year) })
        .filter((i) => i.kind !== "irmaa")
        .slice(0, 3);
      const pct = confidence ? confidence.successPct : null;
      const tone = pct == null ? "var(--color-primary)" : pct >= 0.85 ? "var(--color-gain)" : pct >= 0.7 ? "var(--color-accent)" : "var(--color-tax)";
      return (
        <div className="text-center">
          <div className="emoji-bounce text-4xl">{pct == null ? "🧭" : pct >= 0.85 ? "🎉" : pct >= 0.7 ? "👍" : "⚠️"}</div>
          <h2 className="mt-2 text-2xl font-bold leading-snug">
            {mode === "demo" ? "The example plan is ready" : "Your plan is ready"}
          </h2>
          {pct != null ? (
            <>
              <div className="pop mt-3 tabular text-5xl font-bold" style={{ color: tone }}>
                <AnimatedNumber value={pct * 100} format={(n) => `${Math.round(n)}%`} />
              </div>
              <p className="mx-auto mt-1 max-w-sm text-[13px] leading-relaxed text-foreground/65">
                In <strong><M b={() => oddsBreakdown({ frac: pct, runs: confidence?.runs ?? 0, endAge: settings.endAge, spending: household.annualSpending })}>{oddsText(pct, confidence?.runs)}</M></strong> — crashes and slumps
                included — your money lasts to age {settings.endAge}.
                {pct < 0.7 ? " A little less spending or a later Social Security claim can move this a lot." : ""}
              </p>
              <Info q="How precise is this number?" className="mt-2 text-left">
                Based on {confidence!.runs.toLocaleString()}{" "}simulated market futures, so the true odds are likely
                within a couple of points — call it {Math.round(confidence!.successCI[0] * 100)}–
                {Math.round(confidence!.successCI[1] * 100)}%. The Forecast tab runs a larger simulation, so its
                number can differ by a point or two.
              </Info>
            </>
          ) : (
            <div className="py-5">
              <div className="mx-auto h-7 w-7 animate-spin rounded-full border-2 border-primary/25 border-t-primary" />
              <p className="mt-2 text-[13px] text-foreground/65">Stress-testing your plan against hundreds of markets…</p>
            </div>
          )}

          {moves.length > 0 && (
            <div className="mt-5 rounded-2xl border border-border bg-background/50 p-3 text-left">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-foreground/65">Your first moves for {year}</div>
              <ol className="mt-2 space-y-2">
                {moves.map((m, i) => (
                  <li key={i} className="flex items-start gap-2.5 text-[13px] leading-snug">
                    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary text-[11px] font-bold text-white">{i + 1}</span>
                    <span className="min-w-0 flex-1 font-medium text-foreground/85">
                      {m.title}
                      {m.deadline === "Dec 31" && <span className="ml-1.5 whitespace-nowrap text-[11px] font-semibold text-tax">by Dec 31</span>}
                      {(m.accounts?.length ?? 0) > 0 && <AccountAmounts rows={m.accounts!} className="font-normal" />}
                    </span>
                  </li>
                ))}
              </ol>
            </div>
          )}

          <Link href="/plan" className="press mt-5 block w-full rounded-2xl bg-primary py-3.5 text-center text-[15px] font-semibold text-white" style={{ boxShadow: "var(--shadow-card-hi)" }}>
            See exactly what to do →
          </Link>
          <Link href="/report" className="press mt-2 block w-full rounded-2xl border border-border bg-card py-3 text-center text-[14px] font-semibold text-primary">
            📄 Download your full plan (PDF)
          </Link>
          <p className="mt-2 text-[12px] leading-snug text-foreground/65">
            Your Plan tab has the full step-by-step — which account each dollar comes from, the deadlines, and why.
            {mode === "demo" ? " This is the example household — start over anytime with your own numbers." : " Change any answer later from the Setup tab."}
          </p>
          <button onClick={() => go(0)} className="press mt-3 text-[12px] font-semibold text-foreground/65 underline decoration-foreground/20 underline-offset-2">
            {mode === "demo" ? "Start over with my own numbers" : "↺ Walk through it again"}
          </button>
        </div>
      );
    },
  });

  // Order the (conditionally-built) steps into chapter order; stable sort keeps
  // insertion order within a chapter.
  steps.sort((a, b) => CHAPTER_ORDER.indexOf(a.chapter) - CHAPTER_ORDER.indexOf(b.chapter));

  const safeStep = Math.min(step, steps.length - 1);
  const current = steps[safeStep];
  // Hold the plan's spending fixed while the user is on the spending step (see
  // planSpend near the top); it catches up as soon as they move on.
  const onSpendNow = current?.key === "spend";
  useEffect(() => setOnSpendStep(onSpendNow), [onSpendNow]);
  const isLast = safeStep >= steps.length - 1;
  // Derive the visible chapter list from the steps actually present so the
  // orientation chrome ("3 of 6", the rail) never counts a chapter with no steps.
  const visibleChapters = CHAPTERS.filter((c) => steps.some((s) => s.chapter === c.id));
  const curChapter = CHAPTERS.find((c) => c.id === current.chapter) ?? null;
  const curChapterIdx = curChapter ? visibleChapters.findIndex((c) => c.id === curChapter.id) : -1;
  const firstIndexOfChapter = (id: ChapterId) => steps.findIndex((s) => s.chapter === id);

  // Reaching the finale = the walkthrough is done for this mode. From then on the
  // app's front door is the Plan tab (app/page.tsx), and the Setup tab shows the
  // answers to revisit instead of restarting at "How do you want to start?".
  useEffect(() => {
    if (current.key !== "done" || needsOwnSetup || settings.walkthroughDone?.[mode]) return;
    updateSettings({ walkthroughDone: { ...settings.walkthroughDone, [mode]: Date.now() } });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current.key, mode]);
  // Walking through to the end again in a new year counts as that year's check-in
  // (the Plan tab's "Walk through everything again" path).
  useEffect(() => {
    if (current.key !== "done" || mode !== "own" || !settings.walkthroughDone?.own) return;
    if ((settings.checkInYear ?? 0) < year) updateSettings({ checkInYear: year });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current.key, mode]);

  // Deep-link entry: another page (Plan/Forecast "Adjust →") can open the
  // walkthrough at a specific step via `/?step=<key>`. Seed once on mount, by KEY
  // (robust to conditional steps); if that exact step isn't in the current flow,
  // fall back to its chapter's first visible step. Clear the param so a refresh or
  // Back doesn't strand the user on a re-seed. Runs after `ready` (the page gates
  // GuidedPlan on it, so the right mode/steps are already built).
  useEffect(() => {
    if (seededRef.current) return;
    seededRef.current = true;
    const target = searchParams.get("step");
    if (!target) return;
    let i = steps.findIndex((s) => s.key === target);
    if (i < 0 && STEP_CHAPTER[target]) i = firstIndexOfChapter(STEP_CHAPTER[target]);
    if (i >= 0) {
      setDir("fwd");
      setStep(i);
    }
    router.replace("/", { scroll: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Every step ends with the math behind what it shows.
  const stepMath = (key: string): Topic[] => {
    const rmds: Topic[] = hasPretax ? ["rmdYears"] : [];
    const rolls: Topic[] = proj.totalConverted > 0.5 ? ["conversionYears"] : [];
    const roll: Topic[] = plan.conversion > 0.5 ? ["conversion"] : [];
    const owed: Topic[] = rmd > 0.5 ? ["rmd"] : [];
    const map: Record<string, Topic[]> = {
      accounts: ["savings", ...rmds],
      aboutyou: ["ss", ...rmds],
      longevity: ["estate", ...rmds],
      work: ["spending", "tax"],
      ssclaim: ["ss", "spending"],
      otherincome: ["spending", "tax"],
      dividends: ["tax", "accounts"],
      goal: ["estate", "lifetimeTax", ...rolls],
      markets: ["accounts", "estate"],
      spend: ["spending", "withdrawals", "tax", "medicare", "estate"],
      rollconfirm: [...roll, ...rolls, ...rmds, "medicareYears", "lifetimeTax"],
      convtax: [...roll, "tax", ...rolls],
      pretaxorder: ["withdrawals", ...owed, ...roll, ...rmds, ...rolls],
      savingsorder: ["withdrawals", "accounts", "lifetimeTax"],
      taxpay: ["tax"],
      fund: ["spending", "withdrawals", ...owed, ...roll, "tax", "accounts"],
      done: ["withdrawals", ...owed, ...roll, "tax", ...rmds, ...rolls, "estate"],
    };
    return map[key] ?? [];
  };
  return (
    <Card className="overflow-hidden">
      <div className="lg:flex lg:items-start lg:gap-5">
        {/* Desktop chapter rail — the client always sees where they are & what's left */}
        {visibleChapters.length > 0 && (
          <nav
            className="mb-4 hidden shrink-0 self-start rounded-xl border border-border bg-background/50 p-3 lg:mb-0 lg:block lg:w-52"
            aria-label="Plan steps"
          >
            <div className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-foreground/65">Your plan</div>
            <ol className="space-y-0.5">
              {visibleChapters.map((c, i) => {
                const state = i < curChapterIdx ? "done" : i === curChapterIdx ? "current" : "todo";
                return (
                  <li key={c.id}>
                    <button
                      onClick={() => go(firstIndexOfChapter(c.id))}
                      aria-current={state === "current" ? "step" : undefined}
                      className={`press flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-[13px] ${
                        state === "current" ? "bg-primary/10 font-semibold text-primary" : "text-foreground/65 hover:bg-foreground/5"
                      }`}
                    >
                      <span
                        className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] font-bold ${
                          state === "done"
                            ? "bg-primary text-white"
                            : state === "current"
                              ? "border-2 border-primary text-primary"
                              : "border border-border text-foreground/65"
                        }`}
                      >
                        {state === "done" ? "✓" : i + 1}
                      </span>
                      <span className="min-w-0 truncate">{c.label}</span>
                    </button>
                  </li>
                );
              })}
            </ol>
          </nav>
        )}

        {/* Step content column */}
        <div className="min-w-0 lg:flex-1">
          {/* One compact "where am I" header: chapter + how far along, and the
              example-data reminder. The desktop rail above shows the full list;
              the phone gets a slim chapter bar. Nothing else stacks above the
              question — the step's own heading does the talking. */}
          {curChapter && (
            <div className="mb-3">
              <div className="flex items-center justify-between gap-2">
                <span className="flex min-w-0 items-center gap-1.5 text-[12px] font-semibold uppercase tracking-wide text-primary">
                  <span aria-hidden className="text-sm">{curChapter.icon}</span>
                  <span className="truncate">{curChapter.label}</span>
                </span>
                <span className="flex shrink-0 items-center gap-2 whitespace-nowrap">
                  {mode === "demo" && <Pill>📊 Example</Pill>}
                  <span className="text-[11px] text-foreground/65 lg:hidden">
                    {curChapterIdx + 1} of {visibleChapters.length}
                  </span>
                </span>
              </div>
              <div className="mt-2 flex gap-1 lg:hidden">
                {visibleChapters.map((c, i) => (
                  <button
                    key={c.id}
                    onClick={() => go(firstIndexOfChapter(c.id))}
                    aria-label={`Go to ${c.label}`}
                    className="press flex-1 py-1.5"
                  >
                    <span className={`block h-1.5 rounded-full transition-colors duration-300 ${i < curChapterIdx ? "bg-primary" : i === curChapterIdx ? "bg-primary/60" : "bg-foreground/10"}`} />
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* animated step body — re-keyed so the directional slide replays each step */}
          <div key={current.key} className={`mt-1 min-h-[360px] ${dir === "back" ? "step-back" : "step-fwd"}`}>
            <MathScope household={household} projection={proj} plan={plan}>
              {current.render()}
              {stepMath(current.key).length > 0 && (
                <MathBar topics={stepMath(current.key)} label="See the full math, by person and account:" className="mt-4 border-t border-border/60 pt-3" />
              )}
            </MathScope>
          </div>

          {/* nav */}
          <div className="mt-5 flex items-center justify-between gap-3 border-t border-border pt-3">
            <button
              onClick={() => go(safeStep - 1)}
              disabled={safeStep === 0}
              className="press shrink-0 whitespace-nowrap rounded-xl px-2 py-2 text-sm font-medium text-foreground/65 disabled:opacity-30 lg:px-4"
            >
              ← Back
            </button>
            {/* Already finished once? Changing one answer shouldn't mean re-walking
                the rest — one tap back to the plan, which has already updated. */}
            {settings.walkthroughDone?.[mode] && current.key !== "done" ? (
              <Link href="/plan" className="press rounded-full px-2 py-1 text-[12px] font-semibold text-primary">
                ✓ Back to my plan
              </Link>
            ) : (
              <span />
            )}
            {isLast ? (
              // The finale carries its own big "See exactly what to do" button.
              <span className="w-[88px]" aria-hidden />
            ) : (
              <button onClick={() => go(safeStep + 1)} className="press shrink-0 whitespace-nowrap rounded-xl bg-primary px-5 py-2 text-sm font-semibold text-white">
                Next →
              </button>
            )}
          </div>
        </div>
      </div>
    </Card>
  );
}


/**
 * Where this year's MAGI sits relative to the Medicare IRMAA cliffs. IRMAA is a
 * step function: crossing a tier's MAGI ceiling adds the FULL next-tier surcharge
 * (per enrollee, ×12 months), two years later. Returns the current surcharge, the
 * distance to the next cliff, and the jump if you cross it — so the UI can warn
 * before spending/withdrawals push the household over a line.
 */
type IrmaaTier = { upTo: number; monthlyPerPerson: number; partB?: number; partD?: number; label: string };
function irmaaCliffInfo(magi: number, factor: number, tiers: IrmaaTier[], enrollees: number) {
  if (enrollees <= 0) return null; // nobody on Medicare yet → IRMAA doesn't apply
  let idx = tiers.findIndex((t) => magi <= t.upTo * factor);
  if (idx < 0) idx = tiers.length - 1;
  const cur = tiers[idx];
  const atTop = idx >= tiers.length - 1;
  const next = atTop ? null : tiers[idx + 1];
  const nextThreshold = atTop ? Infinity : cur.upTo * factor; // top of current tier = the next cliff
  const prevThreshold = idx > 0 ? tiers[idx - 1].upTo * factor : 0; // the cliff just below you
  const prev = idx > 0 ? tiers[idx - 1] : null;
  return {
    inSurcharge: cur.monthlyPerPerson > 0,
    curLabel: cur.label,
    curSurcharge: cur.monthlyPerPerson * 12 * enrollees,
    curPerPersonMo: cur.monthlyPerPerson,
    curPartB: cur.partB ?? 0,
    curPartD: cur.partD ?? 0,
    atTop,
    nextThreshold,
    distance: nextThreshold - magi,
    nextJump: next ? (next.monthlyPerPerson - cur.monthlyPerPerson) * 12 * enrollees : 0,
    // How far you've crossed the line BELOW you, and what dropping back under it saves.
    overBy: magi - prevThreshold,
    dropSaving: prev ? (cur.monthlyPerPerson - prev.monthlyPerPerson) * 12 * enrollees : 0,
    enrollees,
  };
}


/** Professional, advisor-grade snapshot of the accounts being assessed: grouped
 *  by tax treatment (Pre-tax / Roth / Taxable) with subtotals and % of total,
 *  each account showing its type, owner, balance, and (for taxable) unrealized
 *  gain. Answers "what exactly are we looking at?" at a glance. */
function AccountOverview({ household, total }: { household: Household; total: number }) {
  const nameOf = (owner: "self" | "spouse") => (owner === "self" ? household.self.label : household.spouse.label);
  const sumOf = (b: TaxBucket) =>
    household.accounts.filter((a) => bucketOf(a.kind) === b).reduce((s, a) => s + a.balance, 0);
  const groups: { bucket: TaxBucket; title: string; note: string; dot: string }[] = [
    {
      bucket: "pretax",
      title: "Pre-tax (Traditional)",
      note: `Taxed as income when withdrawn · the IRS forces withdrawals (RMDs) starting at ${rmdStartAge(household.self.birthYear)} for you`,
      dot: "bg-deferred",
    },
    { bucket: "roth", title: "Roth", note: "Already taxed · grows tax-free · no forced withdrawals", dot: "bg-roth" },
    { bucket: "taxable", title: "Taxable (brokerage & cash)", note: "Only the gains are taxed when you sell — not the original money you put in", dot: "bg-taxable" },
  ];
  // Largest-remainder rounding so the displayed bucket percentages always sum
  // to exactly 100 (independent Math.round could show 61+27+13 = 101).
  const pctFor = (() => {
    const vals: Record<TaxBucket, number> = { pretax: sumOf("pretax"), roth: sumOf("roth"), taxable: sumOf("taxable") };
    const raw = (Object.entries(vals) as [TaxBucket, number][]).map(([k, v]) => ({ k, exact: total > 0 ? (v / total) * 100 : 0 }));
    const floored = raw.map((r) => ({ ...r, pct: Math.floor(r.exact) }));
    let left = 100 - floored.reduce((t, r) => t + r.pct, 0);
    for (const r of floored.sort((a, b) => (b.exact - Math.floor(b.exact)) - (a.exact - Math.floor(a.exact)))) {
      if (left <= 0) break;
      r.pct += 1;
      left -= 1;
    }
    const map = Object.fromEntries(floored.map((r) => [r.k, r.pct])) as Record<TaxBucket, number>;
    return (b: TaxBucket) => map[b];
  })();

  const legend: { label: string; dot: string; value: number }[] = [
    { label: "Pre-tax", dot: "bg-deferred", value: sumOf("pretax") },
    { label: "Taxable", dot: "bg-taxable", value: sumOf("taxable") },
    { label: "Roth", dot: "bg-roth", value: sumOf("roth") },
  ];
  return (
    <div className="mt-4">
      <StackedBar
        segments={[
          { value: sumOf("pretax"), className: "bg-deferred", label: "Pre-tax" },
          { value: sumOf("taxable"), className: "bg-taxable", label: "Taxable" },
          { value: sumOf("roth"), className: "bg-roth", label: "Roth" },
        ].filter((s) => s.value > 0.5)}
      />
      <div className="mt-1.5 flex flex-wrap justify-center gap-x-4 gap-y-1 text-[11px] text-foreground/65">
        {legend.filter((l) => l.value > 0.5).map((l) => (
          <span key={l.label} className="flex items-center gap-1.5">
            <span className={`inline-block h-2 w-2 rounded-full ${l.dot}`} />
            {l.label} <span className="text-foreground/65">{pctFor(l.label === "Pre-tax" ? "pretax" : l.label === "Roth" ? "roth" : "taxable")}%</span>
          </span>
        ))}
      </div>
      <div className="mt-3 space-y-2.5">
        {groups
          .map((g) => ({ ...g, accts: household.accounts.filter((a) => bucketOf(a.kind) === g.bucket), subtotal: sumOf(g.bucket) }))
          .filter((g) => g.subtotal > 0.5)
          .map((g) => (
            <div key={g.bucket} className="rounded-xl border border-border/70 p-2.5">
              <div className="flex items-baseline justify-between gap-2">
                <span className="flex items-center gap-1.5 text-[12px] font-semibold">
                  <span className={`inline-block h-2 w-2 rounded-full ${g.dot}`} />
                  {g.title}
                  <span className="font-normal text-foreground/65">· {pctFor(g.bucket)}%</span>
                </span>
                <span className="tabular text-[13px] font-semibold">{money(g.subtotal)}</span>
              </div>
              <p className="mt-0.5 text-[10px] leading-snug text-foreground/65">{g.note}</p>
              <div className="mt-1.5 space-y-1 border-t border-border/40 pt-1.5">
                {g.accts.map((a) => {
                  const meta = ACCOUNT_KIND_META[a.kind];
                  const gain = g.bucket === "taxable" && a.costBasis != null ? Math.max(0, a.balance - a.costBasis) : 0;
                  return (
                    <div key={a.id} className="flex items-baseline justify-between gap-2">
                      <span className="min-w-0">
                        <span className="text-[12px] text-foreground/85">{a.label}</span>
                        <span className="block text-[10px] leading-snug text-foreground/65">
                          {meta.label} · {nameOf(a.owner)}
                          {gain > 0 ? ` · ${moneyCompact(gain)} unrealized gain` : ""}
                        </span>
                      </span>
                      <span className="tabular shrink-0 text-[12px] font-medium text-foreground/80">{money(a.balance)}</span>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
      </div>
    </div>
  );
}


/** Plain-English reference for "a low bracket": the actual federal ordinary
 *  brackets with their dollar ranges, marking where the smoothing plan FILLS to
 *  (green) and where untouched RMDs would eventually LAND (red). Turns the
 *  abstract "fill the low bracket" into something the user can sanity-check. */
function BracketLadder({
  status,
  fillRate,
  futureRate,
  year,
  ordinaryIncome,
  baseOrdinary: baseOrdinaryProp = 0,
  conversion = 0,
  customAmount = false,
  trimmedForMedicare = false,
}: {
  status: FilingStatus;
  fillRate: number;
  futureRate: number;
  year: number;
  /** This year's ordinary taxable income (after deductions, excludes preferential
   *  gains/dividends) — what actually fills these brackets. INCLUDES the rollover. */
  ordinaryIncome: number;
  /** Ordinary taxable income WITHOUT the rollover — the spending/other-income base
   *  that fills the low brackets first. The rollover taxable footprint is the rest. */
  baseOrdinary?: number;
  /** Gross pre-tax rolled over to Roth this year. 0 if no rollover. */
  conversion?: number;
  /** True when this year's conversion is the user's own amount, not the plan's. */
  customAmount?: boolean;
  /** True when the optimizer cut this year's conversion to stay under an IRMAA line. */
  trimmedForMedicare?: boolean;
}) {
  const brackets = FILING_CONSTANTS[status].ordinary;
  const fmt = (n: number) => moneyCompact(n);
  const showFuture = futureRate > fillRate + 1e-9; // only flag a future bracket that's actually higher
  const hasIncome = ordinaryIncome > 0.5;
  const clampN = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));
  // Split this year's ordinary income into the SPENDING/other-income base (fills the
  // low brackets first) and the ROLLOVER taxable footprint that sits on top of it.
  // baseOrdinary comes from a no-conversion plan, so it's in the same TAXABLE terms
  // as ordinaryIncome (can't just subtract gross conversion — the deduction is between).
  const baseOrdinary = clampN(baseOrdinaryProp, 0, ordinaryIncome);
  const hasRollover = conversion > 0.5;
  // How this year's ordinary income fills each bracket: the slice inside it (split
  // spending vs rollover) and the tax on just that slice. A bracket taxes only the
  // dollars that land IN it, not your whole income.
  const rows = brackets.map((b, i) => {
    const from = i === 0 ? 0 : brackets[i - 1].upTo;
    const slice = Math.max(0, Math.min(ordinaryIncome, b.upTo) - from);
    const spendSlice = Math.max(0, Math.min(baseOrdinary, b.upTo) - from);
    const rollSlice = Math.max(0, Math.min(ordinaryIncome, b.upTo) - Math.max(from, baseOrdinary));
    const width = b.upTo === Infinity ? null : b.upTo - from;
    return {
      rate: b.rate,
      from,
      upTo: b.upTo,
      slice,
      spendSlice,
      rollSlice,
      tax: slice * b.rate,
      pctFull: width ? clampN(slice / width, 0, 1) : null,
      spendPct: width ? clampN(spendSlice / width, 0, 1) : 0,
      rollPct: width ? clampN(rollSlice / width, 0, 1) : 0,
      isFill: false,
      isFuture: showFuture && Math.abs(b.rate - futureRate) < 1e-9,
    };
  });
  const totalTax = rows.reduce((s, r) => s + r.tax, 0);
  const effective = ordinaryIncome > 0 ? totalTax / ordinaryIncome : 0;
  const topRow = [...rows].reverse().find((r) => r.slice > 0); // highest bracket actually reached
  // Highlight in green where the conversion actually ENDS this year (or, with no
  // income to show, the plan's ceiling bracket). Using the ceiling bracket when a
  // conversion stops short of it highlighted an empty row and mis-described it.
  const greenRate = hasIncome && hasRollover && topRow ? topRow.rate : fillRate;
  for (const r of rows) r.isFill = Math.abs(r.rate - greenRate) < 1e-9 && !r.isFuture;
  const pctOf = (r: number) => Math.round(r * 100);
  // The bracket the spending/other-income base reaches, and where the conversion ends.
  const baseRow = rows.find((r) => baseOrdinary > r.from + 0.5 && baseOrdinary <= r.upTo + 0.5) ?? rows[0];
  const addedTaxable = Math.max(0, ordinaryIncome - baseOrdinary);
  const endRow = topRow;
  const endFull = endRow && endRow.upTo !== Infinity && ordinaryIncome >= endRow.upTo - 500;
  const lowerFull = rows.filter((r) => r.upTo !== Infinity && baseOrdinary >= r.upTo - 0.5).map((r) => `${pctOf(r.rate)}%`);
  const cols = "grid grid-cols-[2.1rem_minmax(0,1fr)_4.75rem_3.5rem_4rem] items-center gap-x-2";
  return (
    <div className="mt-4 rounded-2xl border border-border p-3">
      <div className="mb-2 text-[10px] font-semibold uppercase tracking-wide text-foreground/65">
        Your federal brackets ({status === "mfj" ? "married filing jointly" : "single"}, {year})
      </div>
      {hasIncome && (
        <div className={`${cols} px-2 pb-1 text-[9px] uppercase tracking-wide text-foreground/65`}>
          <span>Rate</span>
          <span>Income range</span>
          <span>Filled</span>
          <span className="text-right">Yours</span>
          <span className="text-right">Tax</span>
        </div>
      )}
      <div className="space-y-1">
        {rows.map((r) => {
          const range = r.upTo === Infinity ? `${fmt(r.from)}+` : `${fmt(r.from)} – ${fmt(r.upTo)}`;
          const filled = r.slice > 0.5;
          return (
            <div
              key={r.rate}
              className={`${cols} rounded-lg px-2 py-1 text-[12px] ${r.isFill ? "bg-gain/10" : r.isFuture ? "bg-tax/[0.07]" : ""}`}
            >
              <span className={`font-semibold ${r.isFill ? "text-gain" : r.isFuture ? "text-tax" : "text-foreground/70"}`}>
                {Math.round(r.rate * 100)}%
              </span>
              <span className="tabular truncate text-foreground/65">{range}</span>
              {hasIncome ? (
                <>
                  {/* "How full" bar — spending fills first (blue), the rollover tops
                      it off (green). The top, open-ended bracket has no width. */}
                  <span className="flex items-center gap-1">
                    <span className="relative h-2 w-9 shrink-0 overflow-hidden rounded-full bg-foreground/10">
                      <span className="absolute inset-y-0 left-0 bg-ss/70" style={{ width: `${r.spendPct * 100}%` }} />
                      <span className="absolute inset-y-0 bg-gain" style={{ left: `${r.spendPct * 100}%`, width: `${r.rollPct * 100}%` }} />
                    </span>
                    <span className="tabular w-6 text-right text-[9px] text-foreground/65">
                      {r.pctFull == null ? "" : `${Math.round(r.pctFull * 100)}%`}
                    </span>
                  </span>
                  <span className={`tabular text-right ${filled ? "font-semibold text-foreground/85" : "text-foreground/25"}`}>
                    {filled ? fmt(r.slice) : "—"}
                  </span>
                  <span className={`tabular text-right ${filled ? "text-tax/80" : "text-foreground/25"}`}>
                    {filled ? fmt(r.tax) : "—"}
                  </span>
                </>
              ) : (
                <>
                  <span />
                  <span />
                  <span className="text-right text-[10px] font-semibold">
                    {r.isFill ? <span className="text-gain">↑ fill</span> : r.isFuture ? <span className="text-tax">↑ RMDs</span> : ""}
                  </span>
                </>
              )}
            </div>
          );
        })}
      </div>
      {hasIncome && (
        <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 px-2 text-[9px] text-foreground/65">
          <span className="flex items-center gap-1"><span className="inline-block h-2 w-2 rounded-sm bg-ss/70" /> from spending &amp; other income</span>
          {hasRollover && <span className="flex items-center gap-1"><span className="inline-block h-2 w-2 rounded-sm bg-gain" /> from the Roth conversion</span>}
        </div>
      )}
      {hasIncome && hasRollover && endRow && (
        <p className="mt-2 rounded-lg bg-gain/[0.06] px-2 py-1.5 text-[11px] leading-relaxed text-foreground/75">
          💡 Your spending &amp; other income add about <strong>{money(baseOrdinary)}</strong> of ordinary taxable income
          {baseOrdinary < 0.5 ? (
            <>, so your brackets start empty</>
          ) : lowerFull.length > 0 ? (
            <>
              {" "}— that fills your {lowerFull.join(" and ")} {lowerFull.length === 1 ? "bracket" : "brackets"}
              {baseRow && baseOrdinary < baseRow.upTo - 0.5 ? <> and reaches into your {pctOf(baseRow.rate)}%</> : null}
            </>
          ) : (
            <> — part of your {pctOf(baseRow.rate)}% bracket</>
          )}
          . The conversion then moves <strong>{money(conversion)}</strong> to Roth, adding about{" "}
          <strong>{money(addedTaxable)}</strong> of taxable income
          {addedTaxable > conversion + 500 ? (
            <> (more than the conversion itself, because extra income also makes more of your Social Security taxable)</>
          ) : addedTaxable < conversion - 500 ? (
            <> (less than the conversion itself, because part of it is covered by your unused standard deduction)</>
          ) : null}
          {" "}— bringing you to <strong>{money(ordinaryIncome)}</strong>,{" "}
          {endFull ? (
            <>which fills your <strong className="text-gain">{pctOf(endRow.rate)}%</strong> bracket to about its {fmt(endRow.upTo)} top</>
          ) : (
            <>
              partway up your <strong className="text-gain">{pctOf(endRow.rate)}%</strong> bracket
              {endRow.upTo !== Infinity ? <> ({fmt(endRow.from)}–{fmt(endRow.upTo)})</> : null}
            </>
          )}
          {showFuture && endRow.rate < futureRate - 1e-9 ? (
            <>
              , still below the <strong className="text-tax">{pctOf(futureRate)}%</strong> rate your future RMDs would
              otherwise hit
            </>
          ) : futureRate > 0 && endRow.rate >= futureRate - 1e-9 ? (
            <>
              . That&apos;s at or above the <strong className="text-tax">{pctOf(futureRate)}%</strong>{" "}your future RMDs are
              expected to face, so the top slice costs more now than it&apos;s likely to save later
            </>
          ) : null}
          .
          {!customAmount && endRow.rate < fillRate - 1e-9 && endRow.upTo !== Infinity && !endFull ? (
            trimmedForMedicare ? (
              <>
                {" "}It stops short of your <strong>{pctOf(fillRate)}%</strong> ceiling this year to stay under a Medicare
                (IRMAA) surcharge line — the extra premium would cost more than converting the next dollars saves.
              </>
            ) : (
              <> It stops short of your <strong>{pctOf(fillRate)}%</strong> ceiling this year because converting more wouldn&apos;t beat the rate those dollars would face later.</>
            )
          ) : null}
        </p>
      )}
      {hasIncome && topRow && (
        <p className="mt-2 rounded-lg bg-foreground/[0.03] px-2 py-1.5 text-[11px] leading-relaxed text-foreground/70">
          The <strong>{money(ordinaryIncome)}</strong> of your income taxed at these rates this year owes about{" "}
          <strong>{money(totalTax)}</strong> — an effective <strong>{percent(effective, 0)}</strong>, even though your top
          bracket is <strong>{Math.round(topRow.rate * 100)}%</strong>.{" "}
          {topRow.rate > 0.10 ? (
            <>
              Only the <strong>{money(topRow.slice)}</strong> above {fmt(topRow.from)} is taxed at {Math.round(topRow.rate * 100)}%
              (about <strong>{money(topRow.tax)}</strong>) — a bracket is a slice, not a cliff, so &ldquo;being in the{" "}
              {Math.round(topRow.rate * 100)}% bracket&rdquo; costs far less than {Math.round(topRow.rate * 100)}% of everything.
            </>
          ) : (
            <>All of it sits in the lowest bracket.</>
          )}
        </p>
      )}
      <p className="mt-2 text-[11px] leading-relaxed text-foreground/65">
        {customAmount ? <>You picked this year&apos;s amount yourself. </> : null}
        The plan&apos;s recommended conversions never go past the top of your{" "}
        <span className="font-semibold">{Math.round(fillRate * 100)}%</span> bracket
        {showFuture ? (
          <>
            {" "}— we don&apos;t push you into the{" "}
            <span className="font-semibold text-tax">{Math.round(futureRate * 100)}%</span> bracket your big forced RMDs
            would otherwise reach.
          </>
        ) : (
          " — already at or below where your future RMDs land, so there's little to gain from converting more."
        )}
      </p>
    </div>
  );
}

/** "See where this comes from" for the Dividends & interest line. The category
 *  totals are exact (the user enters them per type on the Accounts page); the
 *  per-asset attribution is by holding TYPE (dividend-paying vs interest-bearing),
 *  since we don't track each fund's individual payout — so we show which assets
 *  generate each, the amount of those assets, and the implied yield, without
 *  inventing per-fund dollar figures. */
function DividendInterestDetail({
  household,
  qualified,
  ordinary,
  taxableInt,
  taxExemptInt,
}: {
  household: Household;
  qualified: number;
  ordinary: number;
  taxableInt: number;
  taxExemptInt: number;
}) {
  const totalDiv = qualified + ordinary;
  const totalInt = taxableInt + taxExemptInt;
  if (totalDiv + totalInt < 0.5) return null;

  const cats = [
    { label: "Qualified dividends", value: qualified, note: "preferential 0/15/20% rate" },
    { label: "Ordinary dividends", value: ordinary, note: "taxed as ordinary income (REITs, some funds)" },
    { label: "Taxable interest", value: taxableInt, note: "ordinary income (CDs, Treasuries, savings)" },
    { label: "Tax-exempt interest", value: taxExemptInt, note: "federal-tax-free (munis) — still counts for IRMAA" },
  ].filter((c) => c.value > 0.5);

  // Per-holding dividend model: when taxable holdings carry real dividend data
  // (auto-fetched or entered), show exactly which holdings throw off the dividends
  // — shares × dividend-per-share — plus their yield and modeled growth, and where
  // that income is projected to go (the growth model). Cash interest is separate.
  const taxableHoldings = household.accounts.filter((a) => bucketOf(a.kind) === "taxable").flatMap((a) => a.holdings ?? []);
  const bd = dividendBreakdown(taxableHoldings);
  const traj = bd.hasData ? dividendIncomeTrajectory(taxableHoldings, 20) : null;

  // Fallback (no per-holding data): attribute by holding type / account kind.
  const taxable = household.accounts.filter((a) => bucketOf(a.kind) === "taxable");
  let divAssets = 0;
  const divNames: string[] = [];
  for (const a of taxable) {
    if (a.holdings && a.holdings.length > 0) {
      for (const h of a.holdings) {
        if (h.type === "cash" || h.type === "bond_fund") continue;
        divAssets += h.shares * h.price;
        divNames.push(h.name);
      }
    } else if (a.kind !== "cash") {
      divAssets += a.balance;
      divNames.push(a.label);
    }
  }
  const namesList = (names: string[]) =>
    names.length ? `${names.slice(0, 4).join(", ")}${names.length > 4 ? `, +${names.length - 4} more` : ""}` : "";

  return (
    <Info q="See where this comes from">
      <p>Here&apos;s the makeup of this income and exactly which holdings throw it off:</p>
      <p className="mt-2 rounded-lg bg-ss/[0.06] px-2 py-1.5 text-foreground/70">
        Only your <strong>taxable (brokerage)</strong> dividends count as income here — those are the ones you actually
        receive and pay tax on each year. Dividends inside your <strong>IRA / 401(k) / Roth</strong> automatically reinvest
        and compound <em>inside</em>{" "}the account (they&apos;re part of its growth, not spendable income), so they&apos;re
        not counted in this figure.
      </p>
      <div className="mt-2 space-y-1">
        {cats.map((c) => (
          <div key={c.label} className="flex items-baseline justify-between gap-2">
            <span className="text-foreground/75">
              {c.label} <span className="text-foreground/65">· {c.note}</span>
            </span>
            <span className="tabular shrink-0 font-medium">{money(c.value)}</span>
          </div>
        ))}
      </div>

      {bd.hasData && bd.holdings.filter((h) => h.kind !== "none").length > 0 ? (
        <>
          <div className="mt-2 border-t border-border/50 pt-2">
            <div className="mb-1 grid grid-cols-[1fr_auto_auto] gap-x-2 text-[10px] uppercase tracking-wide text-foreground/65">
              <span>Holding (shares × div/share)</span>
              <span className="text-right">Yield</span>
              <span className="text-right">Income/yr</span>
            </div>
            <div className="space-y-1">
              {bd.holdings
                .filter((h) => h.kind !== "none" && h.income > 0.5)
                .map((h) => (
                  <div key={h.ticker} className="grid grid-cols-[1fr_auto_auto] items-baseline gap-x-2">
                    <span className="min-w-0 truncate text-foreground/80">
                      <strong>{h.ticker}</strong>{" "}
                      <span className="text-foreground/65">
                        {h.shares.toLocaleString()} × ${h.dps.toFixed(2)} · {percent(h.growth, 0)}/yr growth
                      </span>
                    </span>
                    <span className="tabular text-right text-foreground/65">{percent(h.yieldPct, 1)}</span>
                    <span className="tabular text-right font-medium">{money(h.income)}</span>
                  </div>
                ))}
            </div>
          </div>
          {traj && (
            <p className="mt-2 rounded-lg bg-gain/[0.06] px-2 py-1.5 text-[11px] leading-relaxed text-foreground/75">
              📈 At each holding&apos;s modeled dividend-growth rate, this <strong>{money(traj[0].total)}</strong> of dividends
              is projected to grow to about <strong>{money(traj[10].total)}</strong> in 10 years and{" "}
              <strong>{money(traj[20].total)}</strong> in 20 — before you sell a single share. Individual stocks fade from
              their recent growth toward a steady long-run rate; broad funds grow at their own history (the
              dividend-discount approach advisors use).
            </p>
          )}
          <p className="mt-2 text-foreground/65">
            Dividend-per-share and growth are pulled from the market feed and refreshed daily — edit any holding on the
            Accounts page to override.
          </p>
        </>
      ) : (
        <>
          <div className="mt-2 border-t border-border/50 pt-2">
            {totalDiv > 0.5 && (
              <p>
                <strong>{money(totalDiv)} in dividends</strong> comes from your dividend-paying holdings
                {namesList(divNames) ? <> ({namesList(divNames)})</> : null}
                {divAssets > 0 ? (
                  <> — about {money(divAssets)} of assets, an implied <strong>{percent(totalDiv / divAssets, 1)}</strong> yield</>
                ) : null}
                .
              </p>
            )}
          </div>
          <p className="mt-2 text-foreground/65">
            Add tickers &amp; shares on the Accounts page and we&apos;ll pull each holding&apos;s real dividend-per-share and
            growth automatically.
          </p>
        </>
      )}
    </Info>
  );
}

function Row({ label, value, tone, bold, sub }: { label: string; value: ReactNode; tone?: "ss" | "taxable"; bold?: boolean; sub?: boolean }) {
  const color = tone === "ss" ? "text-ss" : tone === "taxable" ? "text-taxable" : "";
  return (
    <div className={`flex items-center justify-between gap-2 ${sub ? "pl-2" : ""}`}>
      <span className={`${bold ? "font-semibold" : sub ? "text-foreground/65" : "text-foreground/70"} text-[13px]`}>{label}</span>
      <span className={`tabular shrink-0 ${bold ? "font-bold" : "font-medium"} ${color}`}>{value}</span>
    </div>
  );
}

/** A small labeled stat cell; `hot` highlights the metric the user is ranking by. */
function Stat({ label, value, hot }: { label: string; value: string; hot?: boolean }) {
  return (
    <div className={`rounded-lg px-1 py-1.5 ${hot ? "bg-primary/10" : ""}`}>
      <div className={`tabular text-[12.5px] font-bold leading-tight ${hot ? "text-primary" : "text-foreground/80"}`}>{value}</div>
      <div className="text-[10px] uppercase tracking-wide text-foreground/65">{label}</div>
    </div>
  );
}
