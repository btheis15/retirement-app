"use client";

import { useMemo } from "react";
import Link from "next/link";
import { taxScope } from "@/lib/tax/state";
import { LawBanner } from "@/components/LawWhatIf";
import { planOnScreen, useStore } from "@/components/HouseholdProvider";
import { Side, SideBySide } from "@/components/SideBySide";
import { Card, PageTitle, SectionTitle, Pill, Disclaimer, Callout, Collapsible, Explainer, Info, PageSkeleton, AdjustLink, DesktopOnly } from "@/components/ui";
import { CompareBars } from "@/components/charts";
import { ScenarioLab } from "@/components/ScenarioLab";
import { GOAL_META, metricsOf } from "@/lib/goals";
import { recommendedPlanPatch, useRecommendation } from "@/components/useRecommendation";
import { planChosen } from "@/lib/decisions";
import { planGist } from "@/lib/goals";
import { whyRecommended, whySummary } from "@/lib/recommendationWhy";
import { buildScenarios, LabAssumptions, PlanConfig } from "@/lib/scenarioLab";
import { returnModel } from "@/lib/returns";
import { GoalId } from "@/lib/defaults";
import { hasYearEdits, NO_YEAR_EDITS, yearEditsPhrase } from "@/lib/yearEdits";
import { projectLifetime } from "@/lib/projection";
import { activeAssumptions } from "@/lib/planContext";
import { ReturnMethodInfo } from "@/components/ReturnMethodInfo";
import { M, MathScope } from "@/components/MathPopup";
import { compareBreakdown } from "@/lib/breakdown";
import { money, moneyCompact, percent } from "@/lib/format";
import { HEX } from "@/lib/palette";
import { SOURCES } from "@/lib/sources";

const sigOf = (c: PlanConfig) => `${c.strategy}|${c.bracketTarget}|${c.useConversions ? c.convertMode : "none"}`;

export default function ScenariosPage() {
  const { ready, mode, plans, planKey, planName, household, settings, updateSettings } = useStore();

  const rm = useMemo(() => returnModel(household.accounts), [JSON.stringify(household.accounts)]);
  const model = rm;

  // The ONE recommendation every page shares (components/useRecommendation): same
  // spending, same assumptions, same simulated-markets pick as Start and the Plan
  // tab, so "Recommended" here is the plan that's actually active everywhere.
  const recState = useRecommendation(household, settings, { claimAdvice: false });
  const { pending } = recState;
  const recommended: PlanConfig = recState.targetConfig;
  // Base lifetime assumptions for the scenario projections: the recommendation's
  // own (actual spending, its conversion window), so each card's numbers are the
  // numbers the plan was chosen on.
  const base: LabAssumptions = recState.labBase;

  // An option that comes out the same as one already listed adds nothing to compare.
  const scenarios = useMemo(() => {
    const all = buildScenarios(household, base, recommended);
    const first = all.filter((s) => s.id === "recommended");
    const twin = (x: (typeof all)[number], y: (typeof all)[number]) =>
      Math.abs(x.projection.lifetimeTax - y.projection.lifetimeTax) < 1 && Math.abs(x.projection.endingEstateAfterTax - y.projection.endingEstateAfterTax) < 1;
    return [...first, ...all.filter((s) => s.id !== "recommended")].filter((s, i, list) => !list.slice(0, i).some((y) => twin(s, y)));
  }, [household, base, recommended]);

  const activeConfig: PlanConfig = {
    strategy: settings.strategy,
    bracketTarget: settings.bracketTarget,
    useConversions: settings.useConversions,
    convertMode: settings.convertMode,
  };
  const activeSig = sigOf(activeConfig);
  // Your plan exactly as the rest of the app runs it (your window and any
  // years you set by hand included). When none of the cards above is
  // exactly that, it gets its own card, so "your plan" is always on the page.
  const edited = hasYearEdits(settings);
  const cardIsYours = (c: PlanConfig) =>
    !edited && sigOf(c) === activeSig && (!c.useConversions || settings.convertUntilAge === base.convertUntilAge);
  const yoursShown = scenarios.some((sc) => cardIsYours(sc.config));
  const allScenarios = useMemo(
    () =>
      yoursShown
        ? scenarios
        : [
            ...scenarios,
            {
              id: "yours",
              label: "Your plan",
              how: `${planGist(activeConfig)}${activeConfig.useConversions ? `, converting until age ${settings.convertUntilAge}` : ""}${
                edited ? `, with ${yearEditsPhrase(settings)}` : ""
              }. Run with all of your choices, exactly as the rest of the app shows it.`,
              config: activeConfig,
              projection: projectLifetime(household, activeAssumptions(settings)),
            },
          ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [yoursShown, scenarios, household, settings],
  );
  // The head-to-head and the data tables run your plan exactly, years set by hand included.
  const labScenarios = useMemo(
    () => allScenarios.map((s) => (s.id === "yours" ? { ...s, config: { ...s.config, exact: activeAssumptions(settings) } } : s)),
    [allScenarios, settings],
  );
  const recSig = sigOf(recommended);
  const activeIsRecommended =
    !edited && activeSig === recSig && (!recommended.useConversions || settings.convertUntilAge === recState.targetWindow);
  // The plan is the user's decision: the recommendation is never applied for them.
  const chosen = planChosen(settings);

  const resetToRecommended = () => updateSettings(recommendedPlanPatch(recState, settings));
  const keepCurrent = () => updateSettings({ decided: { ...settings.decided, plan: Date.now() } });

  // What the side-by-side can show: every option here, your plan without the
  // years you set by hand, and your other saved plans.
  const yoursId = allScenarios.find((s) => s.id === "yours" || cardIsYours(s.config))?.id ?? "yours";
  const sides = useMemo<Side[]>(() => {
    const others = plans.filter((p) => (mode === "demo" || p.id !== planKey) && p.household.accounts.length > 0);
    // With several plans saved, each goes by its own name.
    const yours = others.length ? planName : "Your plan";
    const options = allScenarios.map((s) => ({ id: s.id, label: s.id !== yoursId ? s.label : s.id === "yours" ? yours : `${yours} (${s.label})`, household, projection: s.projection }));
    const mine = options.filter((s) => s.id === yoursId);
    const plain: Side[] = edited
      ? [{ id: "plain", label: `${yours}, without your own amounts`, household, projection: projectLifetime(household, activeAssumptions({ ...settings, ...NO_YEAR_EDITS })) }]
      : [];
    const saved: Side[] = others
      .map((p) => {
        const x = planOnScreen(p);
        return { id: `plan:${p.id}`, label: p.name, household: x.household, projection: projectLifetime(x.household, activeAssumptions(x.settings)) };
      });
    return [...mine, ...plain, ...options.filter((s) => s.id !== yoursId), ...saved];
  }, [allScenarios, yoursId, edited, household, settings, plans, mode, planKey, planName]);

  if (!ready) return <PageSkeleton />;

  const withMetrics = allScenarios.map((s) => ({
    ...s,
    netWealth: s.projection.endingEstateAfterTax,
    lifetimeTax: s.projection.lifetimeTax,
  }));
  const mostWealth = withMetrics.reduce((a, b) => (b.netWealth > a.netWealth ? b : a));
  const lowestTax = withMetrics.reduce((a, b) => (b.lifetimeTax < a.lifetimeTax ? b : a));
  const ranked = [...withMetrics].sort((a, b) => b.netWealth - a.netWealth);

  // Whenever another option beats the recommended one on a number shown here (more
  // money left, less tax), say why it's still the recommendation.
  const recCard = withMetrics.find((p) => p.id === "recommended");
  const whyNotes = recCard
    ? whyRecommended(
        { label: recCard.label, m: metricsOf(recCard.projection) },
        withMetrics.filter((p) => p.id !== "recommended").map((p) => ({ label: p.label, m: metricsOf(p.projection) })),
        recState.why,
      )
    : [];
  const whyFor = (label: string) => whyNotes.find((n) => n.label === label);

  const allMath = () => compareBreakdown("Your options, side by side", ranked.map((p) => ({ label: p.label, proj: p.projection })), settings.heirTaxRate);
  const goalMeta = GOAL_META[settings.goal];

  return (
    <div>
      <PageTitle
        title="Compare your options"
        subtitle="Put any two options next to each other: tax, RMDs at each age, and what's left. You choose."
      />
      <LawBanner className="mb-3" />

      {/* ───── Your goal (from Start) + active vs recommended ───── */}
      <SectionTitle>Your goal</SectionTitle>
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2 text-[15px] font-semibold">
          <span aria-hidden className="text-lg leading-none">{goalMeta.icon}</span>
          <span>{goalMeta.short}</span>
        </div>
        <AdjustLink step="goal" />
      </div>

      <Callout
        tone={chosen ? "good" : "warn"}
        icon={chosen ? "✓" : "🧭"}
        title={
          !chosen
            ? "You haven't chosen a plan yet"
            : activeIsRecommended
              ? "You chose the plan recommended for your goal"
              : "You chose a plan other than the recommendation"
        }
        className="mt-3"
      >
        {pending ? (
          <>
            For <strong>{goalMeta.short.toLowerCase()}</strong>, we&apos;re still checking the top plans across simulated
            markets before naming a recommendation. Nothing changes until you choose.
          </>
        ) : (
          <>
            For <strong>{goalMeta.short.toLowerCase()}</strong>, the recommendation is <strong>{recState.target.label}</strong>.{" "}
            {!chosen ? (
              <>
                Until you choose, the numbers use{" "}
                <strong>{activeIsRecommended ? "that plan" : planGist(activeConfig).toLowerCase()}</strong>, as an
                assumption. Tap <em>&ldquo;Use this plan&rdquo;</em> on any option below, or:{" "}
                <span className="mt-1.5 flex flex-wrap gap-2">
                  <button onClick={resetToRecommended} className="press rounded-full bg-primary px-3 py-1 text-[12px] font-semibold text-white">
                    Use the recommended plan
                  </button>
                  {!activeIsRecommended && (
                    <button onClick={keepCurrent} className="press rounded-full border border-primary px-3 py-1 text-[12px] font-semibold text-primary">
                      Keep the current one
                    </button>
                  )}
                </span>
              </>
            ) : activeIsRecommended ? (
              <>Tapping <em>&ldquo;Use this plan&rdquo;</em> on any option below switches the whole app to that plan instead.</>
            ) : (
              <>
                Your plan is <strong>{planGist(activeConfig).toLowerCase()}</strong>{edited ? <>, with {yearEditsPhrase(settings)}</> : null}, your choice.{" "}
                <button onClick={resetToRecommended} className="font-semibold text-primary underline decoration-primary/30 underline-offset-2">
                  Use the recommendation instead
                </button>
                .
              </>
            )}
          </>
        )}
      </Callout>
      {!pending && (
        <p className="mt-2 text-[12px] leading-relaxed text-foreground/65">
          Chosen at your actual spending ({moneyCompact(household.annualSpending)}/yr), the same as on the Plan tab.
        </p>
      )}

      {/* ───── Any two, side by side ───── */}
      <SectionTitle>Side by side</SectionTitle>
      <SideBySide sides={sides} first={yoursId} second={yoursId === "recommended" ? (sides.find((x) => x.id !== yoursId)?.id ?? yoursId) : "recommended"} note={pending ? "The recommendation is still being checked against simulated markets, so its numbers may change." : undefined} />

      {/* ───── The options, with Use this plan ───── */}
      <SectionTitle>Every option</SectionTitle>
      <Explainer>Your plan, the one recommended for your goal, and the main alternatives. &quot;Use this plan&quot; switches the whole app to it.{edited ? <> It also clears {yearEditsPhrase(settings)}, so you get exactly the card&apos;s numbers.</> : null}</Explainer>
      <div className="space-y-2 lg:grid lg:grid-cols-2 lg:gap-3 lg:space-y-0">
        {ranked.map((p) => {
          const isActive = p.id === "yours" || cardIsYours(p.config);
          const isRec = p.id === "recommended";
          return (
            <MathScope key={p.id} household={household} projection={p.projection} note={`Plan: ${p.label}`}>
            <Card as="div" className={isActive ? "border-primary/40 bg-primary/[0.03]" : ""}>
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-semibold">{p.label}</div>
                  <p className="mt-0.5 text-[12px] text-foreground/65">{p.how}</p>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1">
                  {isRec && <Pill tone="roth">Recommended</Pill>}
                  {p.id === mostWealth.id && <Pill tone="gain">Most wealth</Pill>}
                  {p.id === lowestTax.id && <Pill tone="ss">Lowest tax</Pill>}
                  {p.projection.depleted && <Pill tone="tax">Runs short</Pill>}
                </div>
              </div>
              {!isRec && whyFor(p.label) && (
                <p className="mt-2 rounded-lg bg-roth/[0.07] px-2.5 py-1.5 text-[12px] leading-snug text-foreground/75">
                  <span className="font-semibold">Why it isn&apos;t recommended:</span> {whyFor(p.label)!.text}
                </p>
              )}
              {isRec && whyNotes.length > 0 && (
                <p className="mt-2 rounded-lg bg-roth/[0.07] px-2.5 py-1.5 text-[12px] leading-snug text-foreground/75">
                  <span className="font-semibold">Why this one, when {whyNotes.length === 1 ? "another option shows" : "other options show"} better numbers:</span>{" "}
                  {whySummary(whyNotes, recState.why.goal) || <>see the note on {whyNotes.length === 1 ? "that card" : "those cards"}.</>}
                </p>
              )}
              <div className="mt-3 grid grid-cols-2 gap-2">
                <div className="rounded-xl border border-border bg-background/60 p-2">
                  <div className="text-[11px] text-foreground/65">After-tax money left</div>
                  <div className="tabular text-[13px] font-semibold text-gain"><M t="estate">{money(p.netWealth)}</M></div>
                  <div className="text-[10px] text-foreground/65">at age {settings.endAge}</div>
                </div>
                <div className="rounded-xl border border-border bg-background/60 p-2">
                  <div className="text-[11px] text-foreground/65">Lifetime tax</div>
                  <div className="tabular text-[13px] font-semibold text-tax"><M t="lifetimeTax">{money(p.lifetimeTax)}</M></div>
                  <div className="text-[10px] text-foreground/65">peak RMD <M t="rmdYears">{moneyCompact(p.projection.peakRmd)}</M></div>
                </div>
              </div>
              <button
                onClick={() =>
                  p.id === "yours"
                    ? keepCurrent()
                    : updateSettings({
                    strategy: p.config.strategy,
                    bracketTarget: p.config.bracketTarget,
                    useConversions: p.config.useConversions,
                    convertMode: p.config.convertMode,
                    // The window this card was projected with, so the plan you
                    // get is the one whose numbers you just compared.
                    ...(p.config.useConversions ? { convertUntilAge: base.convertUntilAge } : {}),
                    ...NO_YEAR_EDITS,
                    planCustomized: p.id !== "recommended",
                    decided: { ...settings.decided, plan: Date.now() },
                  })
                }
                disabled={isActive && chosen}
                className={`press mt-3 w-full rounded-xl py-2 text-sm font-semibold ${isActive && chosen ? "bg-primary/10 text-primary" : "bg-primary text-white"}`}
              >
                {isActive && chosen ? "✓ Your plan" : isActive ? "Use this plan (the numbers assume it now)" : "Use this plan"}
              </button>
            </Card>
            </MathScope>
          );
        })}
      </div>

      <Collapsible title="All the options on one chart" summary="What's left and lifetime tax, ranked, and the return they assume" defaultOpenDesktop={false} className="mt-4">
      {/* ───── Bottom line ───── */}
      <SectionTitle>The bottom line</SectionTitle>
      <Callout tone="good" icon="🏆" title="Most money left after tax">
        Of the options we compared, <strong>{mostWealth.label}</strong> leaves the most — about{" "}
        <strong><M b={allMath}>{money(mostWealth.netWealth)}</M></strong> after tax at age {settings.endAge}
        {mostWealth.id !== lowestTax.id ? <>. It isn&apos;t the lowest-tax option, but it comes out ahead.</> : <>, and it&apos;s also the lowest-tax option here.</>}
        {mostWealth.id !== "recommended" && recCard && (
          <span className="mt-1.5 block">
            It isn&apos;t the one we recommend, though. <strong>Why:</strong> {whyFor(mostWealth.label)?.text ?? ""}
          </span>
        )}
      </Callout>

      {/* ───── After-tax wealth bars ───── */}
      <SectionTitle>After-tax money left at age {settings.endAge}</SectionTitle>
      <Explainer>The true bottom line — what you&apos;d actually keep or pass on, taxes accounted for. Higher is better.</Explainer>
      <Card>
        <CompareBars
          items={ranked.map((p) => ({ label: p.label, value: p.netWealth, color: p.id === mostWealth.id ? HEX.gain : HEX.taxable }))}
          format={(n) => money(n)}
          math={allMath}
        />
        <Info q="How is &quot;after-tax money left&quot; calculated?">
          A pre-tax dollar still owes income tax when withdrawn, so to compare fairly we discount leftover pre-tax by your
          heirs&apos; assumed {percent(settings.heirTaxRate, 0)} rate. The brokerage counts at full value, because heirs
          get a step-up in basis that wipes out the gain, and Roth counts at full value (already tax-free). An estimate
          for comparison, not a prediction.
        </Info>
      </Card>

      {/* ───── Lifetime tax bars ───── */}
      <SectionTitle>Total lifetime tax ({taxScope(household.state)})</SectionTitle>
      <Explainer>Every dollar of tax across the whole projection. Lower looks better — but it&apos;s only half the story (the lowest-tax plan can leave you poorer).</Explainer>
      <Card>
        <CompareBars
          items={ranked.map((p) => ({ label: p.label, value: p.lifetimeTax, color: p.id === lowestTax.id ? HEX.gain : HEX.tax }))}
          format={(n) => money(n)}
          math={allMath}
        />
      </Card>

      {/* ───── Assumed return ───── */}
      <SectionTitle hint={`spending ${moneyCompact(household.annualSpending)}/yr · to age ${settings.endAge}`}>Assumed yearly return</SectionTitle>
      <Explainer>Built from your holdings ({percent(rm.equityPct, 0)} stocks · {percent(rm.bondPct, 0)} bonds · {percent(rm.cashPct, 0)} cash).</Explainer>
      <ReturnMethodInfo rm={rm} />

      </Collapsible>

      <Info q="How can paying more tax leave me with more money?" sources={[SOURCES.rothConversion, SOURCES.rmd]} className="mt-3">
        <p className="mb-1.5">Pre-tax accounts (IRA/401k) have a catch: the IRS eventually <em>forces</em> big withdrawals (RMDs), taxed as ordinary income — often at a higher rate than today.</p>
        <p>By pulling or converting some pre-tax now at a <em>low</em> rate, you pay a little more tax today but shrink those forced withdrawals and let tax-free Roth compound. Total tax can be higher yet leave more after-tax wealth.</p>
      </Info>

      {/* ───── The evidence: head-to-head + raw data (desktop-depth only) ───── */}
      <DesktopOnly
        mobileNote={
          <p className="mt-4 rounded-xl border border-border bg-card px-3 py-2.5 text-[12px] text-foreground/65">
            🖥️ The full evidence layer — head-to-head odds across 1,000 simulated markets, the year-by-year numbers
            behind every option, and CSV export — is on the desktop view, where there&apos;s room to lay it out.
          </p>
        }
      >
        <SectionTitle>The evidence</SectionTitle>
        <ScenarioLab household={household} base={base} model={model} scenarios={labScenarios} endAge={settings.endAge} />
      </DesktopOnly>

      <Link
        href="/projection#years"
        className="press mt-5 block rounded-xl border border-primary/30 bg-primary/5 px-4 py-3 text-center text-sm font-semibold text-primary"
      >
        See the year-by-year forecast for the active plan →
      </Link>

      <div className="mt-6">
        <Disclaimer />
      </div>
    </div>
  );
}
