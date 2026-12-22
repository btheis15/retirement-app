"use client";

/**
 * "What if the law changes?" Runs the same plan with higher federal tax rates,
 * smaller Social Security checks, or both. A test can be kept on, so every
 * screen shows it; the banner then says so everywhere it matters.
 */
import { useMemo } from "react";
import { useStore } from "./HouseholdProvider";
import { Card, SectionTitle } from "./ui";
import { M } from "./MathPopup";
import { compareBreakdown } from "@/lib/breakdown";
import { LawChange, lawText, SS_SHORTFALL } from "@/lib/law";
import { moneyCompact } from "@/lib/format";
import { activeAssumptions } from "@/lib/planContext";
import { projectLifetime } from "@/lib/projection";

const TAX_YEAR = 2030;
const TESTS: { name: string; law: LawChange; why: string }[] = [
  {
    name: "Social Security is cut",
    law: { ssCut: SS_SHORTFALL.cut, ssFrom: SS_SHORTFALL.year },
    why: `If Congress does nothing, Social Security's trustees expect the fund to run short late in ${SS_SHORTFALL.year - 1}, with enough coming in to pay 78% of benefits.`,
  },
  { name: "Tax rates go up", law: { taxUp: 0.15, taxFrom: TAX_YEAR }, why: "A made-up test: every federal rate 15% higher, so 12% becomes 13.8% and 22% becomes 25.3%." },
  { name: "Both", law: { ssCut: SS_SHORTFALL.cut, ssFrom: SS_SHORTFALL.year, taxUp: 0.15, taxFrom: TAX_YEAR }, why: "The two together." },
];
const same = (a: LawChange | undefined, b: LawChange) => !!a && (a.ssCut ?? 0) === (b.ssCut ?? 0) && (a.taxUp ?? 0) === (b.taxUp ?? 0);

export function LawWhatIf({ real, deflate }: { real: boolean; deflate: number }) {
  const { household, settings, updateSettings } = useStore();
  const runs = useMemo(() => {
    const base = activeAssumptions(settings);
    return {
      today: projectLifetime(household, { ...base, law: undefined }),
      tests: TESTS.map((t) => ({ ...t, proj: projectLifetime(household, { ...base, law: t.law }) })),
    };
  }, [household, settings]);
  const shown = (n: number) => moneyCompact(real ? n / deflate : n);
  return (
    <>
      <SectionTitle>What if the law changes?</SectionTitle>
      <p className="-mt-1 mb-2 text-[12px] leading-relaxed text-foreground/65">
        Your plan uses today&apos;s law. Nobody knows what Congress will do, so these are tests, not predictions.
      </p>
      <div className="space-y-2">
        {runs.tests.map((t) => {
          const short = t.proj.rows.find((r) => r.shortfall)?.selfAge;
          const on = same(settings.law, t.law);
          const diff = t.proj.endingEstateAfterTax - runs.today.endingEstateAfterTax;
          return (
            <Card as="div" key={t.name} className={`border-l-4 ${short ? "border-l-tax" : "border-l-gain"}`}>
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold">{t.name}</span>
                <span className={`tabular text-[12px] font-semibold ${short ? "text-tax" : "text-gain"}`}>
                  {short ? `runs short at age ${short}` : `lasts · ${shown(t.proj.endingEstateAfterTax)} left`}
                </span>
              </div>
              <p className="mt-1 text-[12px] leading-snug text-foreground/65">
                {lawText(t.law)}. {t.why}
              </p>
              <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[12px]">
                <span className="text-foreground/70">
                  Left after tax, against today&apos;s law:{" "}
                  <M b={() => compareBreakdown("Today's law against the test", [{ label: "Today's law", proj: runs.today }, { label: t.name, proj: t.proj }], settings.heirTaxRate)}>
                    <strong>{Math.abs(diff) < 1 ? "no change" : `${diff > 0 ? "+" : "−"}${shown(Math.abs(diff))}`}</strong>
                  </M>
                </span>
                <button
                  onClick={() => updateSettings({ law: on ? undefined : t.law })}
                  aria-pressed={on}
                  className={`press rounded-full border px-3 py-1 text-[12px] font-semibold ${on ? "border-primary bg-primary text-white" : "border-border text-foreground/70"}`}
                >
                  {on ? "On in your plan · turn off" : "Use in my plan"}
                </button>
              </div>
            </Card>
          );
        })}
      </div>
    </>
  );
}

/** Shown wherever the plan's numbers are, while a test is on. */
export function LawBanner({ className = "" }: { className?: string }) {
  const { settings, updateSettings } = useStore();
  if (!settings.law) return null;
  return (
    <div className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border border-accent/40 bg-accent/10 px-3 py-2 text-[12.5px] text-foreground/80 print:hidden ${className}`}>
      <span>
        <strong>Testing a law change:</strong>{" "}{lawText(settings.law)}.
      </span>
      <button onClick={() => updateSettings({ law: undefined })} className="press rounded-full border border-border bg-card px-3 py-1 text-[12px] font-semibold">
        Back to today&apos;s law
      </button>
    </div>
  );
}
