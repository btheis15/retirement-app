"use client";

/**
 * PaceCard — "what's left this year, from where I am now?"
 *
 * The walkthrough decides the YEAR's plan; this card turns it into what's still
 * ahead from the month the user says it is (today by default). Nothing is
 * expected to have been done or saved before that month: what's left is spread
 * over the months that are left, the Social Security checks still to come are
 * listed, and the tax still owed is split across the IRS due dates still ahead.
 * The user can say what's already been paid or withdrawn; it's kept for this
 * calendar year only (lib/defaults progressFor).
 */

import { hasIncomeTax, STATE_TAX } from "@/lib/tax/state";
import { M } from "@/components/MathPopup";
import { useEffect, useMemo, useRef, useState } from "react";
import { Card, DesktopOnly, Info } from "@/components/ui";
import { useStore } from "@/components/HouseholdProvider";
import { MONTHS, YearPace } from "@/lib/pace";
import { progressFor, YearProgress } from "@/lib/defaults";
import { money, moneyCompact } from "@/lib/format";

const TONE_BAR: Record<string, string> = {
  taxable: "bg-taxable",
  deferred: "bg-deferred",
  roth: "bg-roth",
  tax: "bg-tax",
  ss: "bg-ss",
};

/** Small debounced dollar field ("already done"). Empty = not entered. */
function DoneField({ value, onCommit, label }: { value: number | null; onCommit: (v: number | undefined) => void; label: string }) {
  const [local, setLocal] = useState(value != null ? String(Math.round(value)) : "");
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setLocal(value != null ? String(Math.round(value)) : "");
  }, [value]);
  useEffect(() => {
    const next = local === "" ? undefined : Number(local);
    if ((next ?? null) === (value != null ? Math.round(value) : null)) return;
    const t = setTimeout(() => onCommit(next), 400);
    return () => clearTimeout(t);
  }, [local, value, onCommit]);
  return (
    <label className="flex items-center gap-1 rounded-lg border border-border bg-background/60 px-2 py-1 focus-within:border-primary">
      <span className="text-[12px] text-foreground/65">$</span>
      <input
        inputMode="numeric"
        aria-label={label}
        placeholder="0"
        value={local ? Number(local).toLocaleString("en-US") : ""}
        onFocus={() => (focused.current = true)}
        onBlur={() => (focused.current = false)}
        onChange={(e) => setLocal(e.target.value.replace(/[^0-9]/g, ""))}
        className="tabular w-20 bg-transparent text-[12px] font-semibold outline-none"
      />
    </label>
  );
}

export function PaceCard({ pace, incomeNote, bare = false }: { pace: YearPace; incomeNote?: string; bare?: boolean }) {
  const { household, settings, updateSettings } = useStore();
  const myState = household.state ?? "IL";
  const realMonth = new Date().getMonth() + 1;
  const prog = progressFor(settings, pace.year);
  const save = (patch: Partial<YearProgress>) => updateSettings({ yearProgress: { ...prog, ...patch, year: pace.year } });
  const nextDeadlines = useMemo(() => pace.deadlines.slice(0, 3), [pace.deadlines]);
  const from = pace.monthName;
  const left = pace.monthsLeft;
  const leftTxt = `${left} month${left === 1 ? "" : "s"}`;
  const ssLeft = pace.ss.filter((x) => x.checksLeft > 0);
  const ssDone = pace.ss.filter((x) => x.checksLeft === 0);

  const Frame = bare ? "div" : Card;
  return (
    <Frame>
      {/* Header: the month the user says it is */}
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="text-[15px] font-bold">
          What&apos;s left of <span className="text-primary">{pace.year}</span>
        </div>
        <label className="flex items-center gap-1.5 text-[12px] text-foreground/70">
          It&apos;s
          <select
            aria-label="Which month it is"
            value={pace.asOfMonth}
            onChange={(e) => {
              const m = Number(e.target.value);
              save({ asOfMonth: m === realMonth ? undefined : m });
            }}
            className="rounded-lg border border-border bg-background px-1.5 py-1 text-[12px] font-semibold"
          >
            {MONTHS.map((m, i) => (
              <option key={m} value={i + 1}>
                {m}
                {i + 1 === realMonth ? " (now)" : ""}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="mt-2 flex gap-0.5" aria-hidden>
        {MONTHS.map((m, i) => (
          <div key={m} className={`h-1.5 flex-1 rounded-full ${i + 1 >= pace.asOfMonth ? "bg-primary" : "bg-foreground/10"}`} />
        ))}
      </div>
      <p className="mt-1.5 text-[12px] leading-snug text-foreground/70">
        From {from} on: {leftTxt} left. Nothing had to be done or saved before {from}{" "}— everything below is
        what&apos;s still ahead, spread over the {leftTxt} from here.
        {pace.isPreview && (
          <>
            {" "}
            <button onClick={() => save({ asOfMonth: undefined })} className="font-semibold text-primary underline">
              Back to {MONTHS[realMonth - 1]}
            </button>
          </>
        )}
      </p>

      {/* The monthly rhythm */}
      <div className="mt-3 grid grid-cols-2 gap-2">
        <div className="rounded-xl border border-border bg-background/60 p-2.5">
          <div className="text-[11px] text-foreground/65">You spend about</div>
          <div className="tabular text-lg font-bold"><M t="spending">{money(Math.round(pace.spendingMonthly))}</M><span className="text-[12px] font-medium text-foreground/65">/mo</span></div>
        </div>
        <div className="rounded-xl border border-border bg-background/60 p-2.5">
          <div className="text-[11px] text-foreground/65">Checks arriving in {from}</div>
          {pace.guaranteedMonthly > 0.5 ? (
            <div className="tabular text-lg font-bold text-ss">
              <M t="spending">{money(Math.round(pace.guaranteedMonthly))}</M>
              <span className="text-[12px] font-medium text-foreground/65">/mo</span>
            </div>
          ) : (
            <>
              <div className="text-lg font-bold text-foreground/65">None yet</div>
              {incomeNote && <div className="text-[10px] leading-snug text-foreground/65">{incomeNote}</div>}
            </>
          )}
        </div>
      </div>

      {/* Social Security still to come this year */}
      {(ssLeft.length > 0 || ssDone.length > 0) && (
        <div className="mt-3 rounded-xl bg-ss/[0.06] px-3 py-2 text-[12px] leading-snug text-foreground/75">
          <div className="font-semibold">Social Security still to come in {pace.year}</div>
          <ul className="mt-1 space-y-0.5">
            {ssLeft.map((x) => (
              <li key={x.who}>
                <strong>{x.label}:</strong> {x.checksLeft} check{x.checksLeft === 1 ? "" : "s"} ({x.months}), about{" "}
                {money(Math.round(x.monthlyCheck))}
                {x.checksLeft > 1 && (
                  <>
                    {" "}each — <strong>{money(Math.round(x.totalLeft))}</strong>
                  </>
                )}
                {x.startsThisYear && x.firstMonth > pace.asOfMonth && <> · the first one arrives in {MONTHS[x.firstMonth - 1]}</>}
              </li>
            ))}
            {ssDone.map((x) => (
              <li key={x.who} className="text-foreground/60">
                {x.label}: no checks left this year{x.firstMonth > 12 ? " — the first one arrives next January" : ""}.
              </li>
            ))}
          </ul>
          {ssLeft.length > 0 && pace.tax.still > 0.5 && (
            <p className="mt-1 text-foreground/65">
              Part of these checks is taxable, and that tax is already in the &ldquo;Pay income tax&rdquo; line below — so
              set that share aside as the checks arrive.
            </p>
          )}
        </div>
      )}

      {/* What's still to do, and what's already done */}
      {pace.items.length > 0 && (
        <div className="mt-3 space-y-3">
          {pace.items.map((it) => {
            const donePct = it.annual > 0 && it.done != null ? Math.min(100, Math.round((it.done / it.annual) * 100)) : 0;
            const key = it.tone === "tax" ? "taxPaid" : "withdrawn";
            return (
              <div key={it.label}>
                <div className="flex items-baseline justify-between gap-2 text-[13px]">
                  <span className="font-medium">{it.label}</span>
                  <span className="tabular text-foreground/65"><M t={it.tone === "tax" ? "tax" : "withdrawals"}>{moneyCompact(it.annual)}</M> for the year</span>
                </div>
                <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-foreground/8">
                  <div className={`h-full rounded-full ${TONE_BAR[it.tone]}`} style={{ width: `${donePct}%`, opacity: 0.75 }} />
                </div>
                <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-[12px]">
                  <span className="text-foreground/75">
                    {it.still > 0.5 ? (
                      <>
                        Still to {it.tone === "tax" ? "pay" : "take"}: <strong>{money(Math.round(it.still))}</strong>
                        {left === 1 ? (
                          <> · all of it in {from}</>
                        ) : (
                          <>
                            {" "}· about <strong>{money(Math.round(it.perMonth))}</strong>/mo from {from}
                          </>
                        )}
                      </>
                    ) : (
                      <strong>✓ Done for the year</strong>
                    )}
                  </span>
                  <span className="flex items-center gap-1.5 text-foreground/65">
                    Already {it.tone === "tax" ? "paid" : "taken"} this year
                    <DoneField
                      value={it.done}
                      label={`Already ${it.tone === "tax" ? "paid in tax" : "withdrawn"} this year`}
                      onCommit={(v) => save({ [key]: v })}
                    />
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Roth conversion: a deadline task, not a monthly chore */}
      {pace.conversion > 0.5 && (
        <p className="mt-3 rounded-xl bg-roth/5 px-3 py-2 text-[12px] leading-snug text-foreground/70">
          🔁 <strong>Roth conversion this year: <M t="conversion">{money(Math.round(pace.conversion))}</M>.</strong> It counts for {pace.year}{" "}as
          long as it&apos;s done by <strong>December 31</strong> — one transfer or a few chunks over the remaining {leftTxt}{" "}
          both work.
        </p>
      )}

      {/* Real dates coming up */}
      {nextDeadlines.length > 0 && (
        <div className="mt-3 border-t border-border/60 pt-2.5">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-foreground/65">Coming up</div>
          <ul className="mt-1.5 space-y-1.5">
            {nextDeadlines.map((d) => (
              <li key={`${d.label}-${d.when}`} className="flex items-start gap-2.5 text-[12px]">
                <span className="tabular mt-px shrink-0 rounded-md bg-primary/8 px-1.5 py-0.5 font-semibold text-primary">
                  {d.when}
                </span>
                <span className="min-w-0 leading-snug">
                  <strong>{d.label}</strong>
                  {d.inDays <= 45 && <span className="text-foreground/65"> · in {d.inDays} day{d.inDays === 1 ? "" : "s"}</span>}
                  <DesktopOnly>
                    <span className="block text-foreground/65">{d.detail}</span>
                  </DesktopOnly>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* How to PAY the tax still owed — the one mechanic a new retiree has never
          done. Deliberately NOT DesktopOnly: it changes what the customer does. */}
      {pace.tax.payments.length > 0 && (
        <>
          <p className="mt-2.5 text-[12px] leading-snug text-foreground/70">
            <strong>Paying the <M t="tax">{money(Math.round(pace.tax.still))}</M> still owed:</strong> either have your custodian{" "}
            <strong>withhold</strong> it from a withdrawal, or pay IRS estimates (1040-ES) on the dates still ahead —{" "}
            {pace.tax.payments.map((p, i) => (
              <span key={p.when}>
                {i > 0 ? (i === pace.tax.payments.length - 1 ? " and " : ", ") : ""}
                <strong>{money(Math.round(p.amount))}</strong> by {p.when}
              </span>
            ))}
            {hasIncomeTax(myState) ? <>. {STATE_TAX[myState].name} may expect its own estimated payments too{myState === "IL" ? " (Form IL-1040-ES, if you'll owe it more than $1,000)" : ""}</> : null}.
          </p>
          {(pace.tax.lateIncome.length > 0 || pace.asOfMonth > 4) && (
            <p className="mt-2 text-[12px] leading-snug text-foreground/65">
              You aren&apos;t expected to have paid on money you didn&apos;t have yet.
              {pace.tax.lateIncome.length > 0 && <> Because {pace.tax.lateIncome.join(" and ")} comes in late in the year,</>}
              {pace.tax.lateIncome.length === 0 && <> If most of this year&apos;s income came in after the spring,</>}{" "}the IRS
              lets you match each payment to when the income actually arrived (the &ldquo;annualized income&rdquo; method,
              Form 2210 Schedule AI — your tax software or CPA fills it in). Simpler still: tax <strong>withheld</strong> from an
              IRA withdrawal, even one in December, counts as if it were paid evenly all year.
            </p>
          )}
          <p className="mt-2 text-[12px] leading-snug text-foreground/65">
            No-penalty shortcut: if your withholding + estimates this year total at least 100% of last year&apos;s tax
            bill (110% if your income was over $150k), the IRS charges no underpayment penalty even if you owe more
            in April — especially useful in your first year of retirement or a big conversion year.
          </p>
        </>
      )}

      <Info q="How to read this" className="mt-2.5">
        <p>
          Pick the month it is (it starts on today&apos;s). Everything is counted from the start of that month: what&apos;s
          left of the year&apos;s plan, spread over the months that are left. Nothing assumes you set money aside before
          then. If you&apos;ve already withdrawn money or paid tax this year (withholding or estimates), enter it and only
          the rest is shown. These amounts are kept for {pace.year}{" "}only and start fresh in January. A steady monthly
          pace is a guide, not a rule — it&apos;s the December 31 totals that matter for taxes, RMDs and conversions.
        </p>
      </Info>
    </Frame>
  );
}
