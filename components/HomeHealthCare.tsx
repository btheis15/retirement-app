"use client";

/**
 * Three optional parts of a plan: a home, health insurance before Medicare, and
 * long-term care. Each is a plain yes or no, and opens only on yes. Until one
 * is answered, nothing is counted for it, and the open-decisions list says so.
 */
import { ReactNode } from "react";
import { Household, Person, spouseIsReal } from "@/lib/accounts";
import { decide, isDecided, PlannerSettings } from "@/lib/defaults";
import { ACA_CUTOFF, CARE_COSTS, CarePlan, marketplaceMonths, povertyLine } from "@/lib/health";
import { Home, HOME_EXCLUSION, loanEndYear, SELLING_COST } from "@/lib/home";
import { money, percent } from "@/lib/format";
import { SOURCES } from "@/lib/sources";
import { DollarField, YearField } from "./inputs";
import { Choices } from "./PlanQuestions";
import { Info } from "./ui";

type Who = "self" | "spouse";
interface Props {
  household: Household;
  settings: PlannerSettings;
  onHousehold: (p: Partial<Household>) => void;
  onSettings: (p: Partial<PlannerSettings>) => void;
}
const nameOf = (h: Household, w: Who) => h[w].label || (w === "self" ? "You" : "Your spouse");
const people = (h: Household): Who[] => (spouseIsReal(h) ? ["self", "spouse"] : ["self"]);
const without = (p: Person, key: "care" | "marketplaceMonthly"): Person => ({ ...p, [key]: undefined });

function Ask({ title, text, value, onPick, children }: { title: string; text: ReactNode; value: boolean | undefined; onPick: (yes: boolean) => void; children?: ReactNode }) {
  return (
    <div className="rounded-2xl border border-border bg-card p-3">
      <div className="text-[14px] font-semibold">{title}</div>
      <p className="mt-0.5 text-[12px] leading-snug text-foreground/65">{text}</p>
      <Choices
        label={title}
        value={value}
        options={[
          { v: true, text: "Yes" },
          { v: false, text: "No" },
        ]}
        onPick={onPick}
      />
      {value === undefined && <p className="mt-2 text-[12px] text-foreground/65">Not answered yet, so nothing is counted for it.</p>}
      {value && <div className="mt-3 space-y-3 border-t border-border/60 pt-3">{children}</div>}
    </div>
  );
}

export const needsMarketplace = (h: Household, year: number) => people(h).some((w) => year - h[w].birthYear < 65);

export function HomeHealthCare({ household: h, settings, onHousehold, onSettings }: Props) {
  const year = new Date().getFullYear();
  const answered = (id: string) => onSettings(decide(settings, id));
  const setPeople = (change: (p: Person, w: Who) => Person) => onHousehold(Object.fromEntries(people(h).map((w) => [w, change(h[w], w)])) as Partial<Household>);
  const yes = (id: string, has: boolean) => (isDecided(settings, id) ? has : has ? true : undefined);

  const home = h.home;
  const setHome = (p: Partial<Home>) => onHousehold({ home: { value: 0, ...home, ...p } });
  const covered = people(h).filter((w) => year - h[w].birthYear < 65);
  const size = people(h).length;

  return (
    <div className="space-y-3">
      {covered.length > 0 && (
        <Ask
          title={`Will ${covered.length > 1 ? "either of you" : nameOf(h, covered[0]) === "You" ? "you" : nameOf(h, covered[0])} buy health insurance before 65?`}
          text="Medicare starts at 65. Before that, without a job's or a former employer's coverage, most people buy it on HealthCare.gov or their state's own site."
          value={yes("marketplace", h.self.marketplaceMonthly != null || h.spouse.marketplaceMonthly != null)}
          onPick={(v) => {
            setPeople((p, w) => (v && covered.includes(w) ? { ...p, marketplaceMonthly: p.marketplaceMonthly ?? 0 } : without(p, "marketplaceMonthly")));
            answered("marketplace");
          }}
        >
          <div className="grid gap-3 sm:grid-cols-2">
            {covered.map((w) => (
              <DollarField
                key={w}
                label={`${nameOf(h, w)}: full price a month`}
                hint={marketplaceMonths({ ...h[w], marketplaceMonthly: 1 }, year) > 0 ? `Before any credit. Counted until ${nameOf(h, w) === "You" ? "you turn" : `${nameOf(h, w)} turns`} 65 in ${h[w].birthYear + 65}.` : undefined}
                value={h[w].marketplaceMonthly ?? 0}
                onCommit={(v) => onHousehold({ [w]: { ...h[w], marketplaceMonthly: v } } as Partial<Household>)}
              />
            ))}
          </div>
          <p className="text-[12px] leading-snug text-foreground/70">
            Leave this out of your yearly spending: the plan adds the full price on top, then takes off the tax credit your
            income allows. For {size === 1 ? "one person" : "two people"}, the whole credit ends above about{" "}
            <strong>{money(povertyLine(size) * ACA_CUTOFF)}</strong> of income, so the plan avoids crossing that by accident.
          </p>
          <Info q="How does the credit work?" sources={[SOURCES.aca]}>
            You pay a share of your income, about 2% to 10%, and the credit covers the rest of a middle-priced (silver) plan.
            Enter that plan&apos;s price for the closest match. IRA withdrawals and Roth conversions count as income; Roth and
            cash withdrawals don&apos;t. This uses 2026&apos;s rules, with the larger credits of 2021 to 2025 expired. With very low
            income, your state&apos;s Medicaid program may cover you instead of a marketplace plan; that isn&apos;t modeled.
          </Info>
        </Ask>
      )}

      <Ask
        title="Do you own your home?"
        text="It counts in what's left for your family and in estate tax. Nothing is withdrawn from it unless you plan to sell."
        value={yes("home", !!home)}
        onPick={(v) => {
          onHousehold({ home: v ? (home ?? { value: 0 }) : undefined });
          answered("home");
        }}
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <DollarField label="What it would sell for today" value={home?.value ?? 0} onCommit={(v) => setHome({ value: v })} hint="Grows with inflation in the plan." />
          <DollarField label="Still owed on it" value={home?.owed ?? 0} onCommit={(v) => setHome({ owed: v || undefined })} hint="Keep the payments in your yearly spending." />
        </div>
        {(home?.owed ?? 0) > 0 && (
          <label className="flex items-center justify-between gap-3 text-[13px]">
            <span>Paid off in{home?.paidOffYear ? "" : " (assumed)"}</span>
            <YearField ariaLabel="Year the loan is paid off" className="max-w-36" min={year} max={year + 40} value={loanEndYear(home!, year)} onChange={(v) => setHome({ paidOffYear: v })} />
          </label>
        )}
        <div>
          <div className="text-[13px] font-medium">Do you plan to sell it?</div>
          <Choices
            label="Plan to sell the home"
            value={home?.saleYear != null}
            options={[
              { v: false, text: "No plans to" },
              { v: true, text: "Yes" },
            ]}
            onPick={(v) => setHome({ saleYear: v ? (home?.saleYear ?? year + 10) : undefined })}
          />
        </div>
        {home?.saleYear != null && (
          <>
            <label className="flex items-center justify-between gap-3 text-[13px]">
              <span>Sell in</span>
              <YearField ariaLabel="Year you plan to sell" className="max-w-52" min={year} max={year + 45} value={home.saleYear} labelFor={(y) => `${y} (${nameOf(h, "self") === "You" ? "you're" : `${nameOf(h, "self")} is`} ${y - h.self.birthYear})`} onChange={(v) => setHome({ saleYear: v })} />
            </label>
            <div className="grid gap-3 sm:grid-cols-2">
              <DollarField label="What you paid, plus improvements" value={home.basis ?? 0} onCommit={(v) => setHome({ basis: v || undefined })} hint={home.basis ? undefined : "Until you enter it, no tax on the gain is counted."} />
              <DollarField label="Cost of your next home, in today's dollars" value={home.nextHome ?? 0} onCommit={(v) => setHome({ nextHome: v || undefined })} hint="Leave at 0 if you'd rent or move in with family, and add the rent to your spending." />
            </div>
            <p className="text-[12px] leading-snug text-foreground/70">
              {percent(SELLING_COST, 0)} is taken off for selling costs. The first {money(HOME_EXCLUSION[size === 1 ? "single" : "mfj"])} of gain isn&apos;t taxed.
              What&apos;s left goes into your savings that year; see it under &ldquo;Selling the home&rdquo; in that year&apos;s math.
            </p>
          </>
        )}
      </Ask>

      <Ask
        title="Do you want to plan for long-term care?"
        text="Help at home, assisted living or a nursing home. Medicare doesn't pay for it, and most people who need it need it late in life."
        value={yes("care", h.self.care != null || h.spouse.care != null)}
        onPick={(v) => {
          setPeople((p) => (v ? { ...p, care: p.care ?? { annual: CARE_COSTS[1].annual, startAge: 85, years: 3 } } : without(p, "care")));
          answered("care");
        }}
      >
        {people(h).map((w) => (
          <CareFor key={w} name={nameOf(h, w)} care={h[w].care} onChange={(care) => onHousehold({ [w]: { ...h[w], care } } as Partial<Household>)} />
        ))}
        <p className="text-[12px] leading-snug text-foreground/70">
          Added on top of your yearly spending, rising with inflation. Costs above 7.5% of income can be deducted, and the
          plan does that when it beats the standard deduction.
        </p>
        <Info q="Where do these costs come from?" sources={[SOURCES.careCosts]}>
          They&apos;re 2025 national medians, and your area may differ a lot, so change them if you have a local quote.
          Medicaid can pay once savings are nearly used up; the plan doesn&apos;t count on it.
        </Info>
      </Ask>
    </div>
  );
}

function CareFor({ name, care, onChange }: { name: string; care: CarePlan | undefined; onChange: (c: CarePlan | undefined) => void }) {
  const set = (p: Partial<CarePlan>) => care && onChange({ ...care, ...p });
  const select = "field-focus rounded-xl border border-border bg-background/50 px-3 py-2 text-[14px] font-semibold outline-none";
  return (
    <div className="rounded-xl bg-foreground/[0.03] p-3">
      <div className="text-[13px] font-semibold">{name}</div>
      <Choices
        label={`Care for ${name}`}
        value={care ? (CARE_COSTS.find((c) => c.annual === care.annual)?.id ?? "own") : "none"}
        options={[...CARE_COSTS.map((c) => ({ v: c.id as string, text: c.label })), { v: "none", text: "None" }]}
        onPick={(id) => {
          const c = CARE_COSTS.find((x) => x.id === id);
          onChange(c ? { startAge: 85, years: 3, ...care, annual: c.annual } : undefined);
        }}
      />
      {care && (
        <>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <DollarField label="Cost a year, today" value={care.annual} onCommit={(v) => set({ annual: v })} />
            <DollarField label="Care insurance pays a year" value={care.insuranceAnnual ?? 0} onCommit={(v) => set({ insuranceAnnual: v || undefined })} />
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2 text-[13px]">
            <span>From age</span>
            <select aria-label={`Age care starts for ${name}`} className={select} value={care.startAge} onChange={(e) => set({ startAge: Number(e.target.value) })}>
              {Array.from({ length: 41 }, (_, i) => 60 + i).map((a) => (
                <option key={a}>{a}</option>
              ))}
            </select>
            <span>for</span>
            <select aria-label={`Years of care for ${name}`} className={select} value={care.years} onChange={(e) => set({ years: Number(e.target.value) })}>
              {[1, 2, 3, 4, 5, 6, 8, 10].map((a) => (
                <option key={a} value={a}>
                  {a} {a === 1 ? "year" : "years"}
                </option>
              ))}
            </select>
          </div>
        </>
      )}
    </div>
  );
}
