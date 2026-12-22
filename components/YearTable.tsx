"use client";

/**
 * The year-by-year table: every number behind every year, and the place to
 * change a year. One component, used on the Forecast tab, the Plan tab, the
 * walkthrough's conversion step and (read-only) the Compare tab, so whichever
 * view someone likes, the columns and the editing are the same.
 *
 * Editing writes the plan's settings (lib/yearEdits), so a changed year changes
 * the to-do list, the forecast, the odds, the taxes and every other view at once.
 */

import { Fragment, ReactNode, useEffect, useMemo, useState } from "react";
import { Household, spouseIsReal } from "@/lib/accounts";
import { conversionPicksOf } from "@/lib/defaults";
import { money, moneyCompact, percent } from "@/lib/format";
import { activeAssumptions } from "@/lib/planContext";
import { projectLifetime, ProjectionResult, ProjectionRow } from "@/lib/projection";
import { perYearCSV } from "@/lib/scenarioLab";
import { clearYearEdits, hasYearEdits, NO_YEAR_EDITS, setConversionOthers, setConversionYears, setPretaxYears, yearEditsPhrase } from "@/lib/yearEdits";
import { useStore } from "@/components/HouseholdProvider";
import { useIsDesktop } from "@/components/ui";

type Who = "self" | "spouse";
type Group = "rmd" | "income" | "tax" | "balances";
const GROUPS: { id: Group; label: string }[] = [
  { id: "rmd", label: "RMD math" },
  { id: "income", label: "Income" },
  { id: "tax", label: "Tax math" },
  { id: "balances", label: "Balances & growth" },
];
const KEY_COLS = "rto-year-columns";

interface Col {
  id: string;
  label: string;
  /** Said on hover / to screen readers. */
  hint: string;
  tone?: string;
  cell: (r: ProjectionRow, d: number) => ReactNode;
}

const dash = (n: number, d: number) => (Math.abs(n) > 0.5 ? moneyCompact(n * d) : "—");
/** "$200,000", "200k", "1.2m" → dollars; null when empty. */
export function parseMoney(text: string): number | null {
  const t = text.trim().toLowerCase().replace(/[$,\s]/g, "");
  if (!t) return null;
  const m = /^(\d*\.?\d+)([km]?)$/.exec(t);
  return m ? Number(m[1]) * (m[2] === "k" ? 1_000 : m[2] === "m" ? 1_000_000 : 1) : null;
}

export function YearTable({
  household,
  projection,
  editable = true,
  csvName = "year-by-year",
  className = "",
}: {
  household: Household;
  projection: ProjectionResult;
  /** Off for plans that aren't the user's active one (the Compare tab). */
  editable?: boolean;
  csvName?: string;
  className?: string;
}) {
  const { settings, updateSettings } = useStore();
  const isDesktop = useIsDesktop();
  const rows = projection.rows;
  const real = settings.realDollars;
  const defl = (r: ProjectionRow) => (real ? 1 / r.inflationFactor : 1);
  const couple = spouseIsReal(household);
  const people: Who[] = couple ? ["self", "spouse"] : ["self"];
  const name = (w: Who) => household[w].label || (w === "self" ? "You" : "Spouse");
  const [open, setOpen] = useState<number | null>(null);

  // Which column groups are showing. Remembered on this device for every table.
  const [saved, setSaved] = useState<Group[] | null>(null);
  useEffect(() => {
    try {
      const v = JSON.parse(localStorage.getItem(KEY_COLS) ?? "null");
      if (Array.isArray(v)) setSaved(v.filter((x) => GROUPS.some((g) => g.id === x)));
    } catch {
      /* default columns */
    }
  }, []);
  const groups = saved ?? (isDesktop ? (["rmd"] as Group[]) : []);
  const chooseGroups = (g: Group[]) => {
    setSaved(g);
    try {
      localStorage.setItem(KEY_COLS, JSON.stringify(g));
    } catch {
      /* this visit only */
    }
  };
  const on = (g: Group) => groups.includes(g);
  const all = groups.length === GROUPS.length;

  const picks = editable && settings.useConversions ? conversionPicksOf(settings) : {};
  const pretaxPicks = editable ? (settings.pretaxPicks ?? {}) : {};
  const edited = editable && hasYearEdits(settings);
  // The same plan without the hand-set years, to show what they change.
  const baseKey = edited ? JSON.stringify(activeAssumptions({ ...settings, ...NO_YEAR_EDITS })) : "";
  const without = useMemo(
    () => (baseKey ? projectLifetime(household, JSON.parse(baseKey)) : null),
    [household, baseKey],
  );

  const setConv = (r: ProjectionRow, v: number | null) => updateSettings(setConversionYears(settings, { [r.year]: v == null ? null : v / defl(r) }));
  const setPre = (r: ProjectionRow, v: number | null) => updateSettings(setPretaxYears(settings, { [r.year]: v == null ? null : v / defl(r) }));

  const owner = (r: ProjectionRow, w: Who) => r.math.rmd.find((x) => x.owner === w);
  const income = (r: ProjectionRow) =>
    r.socialSecurity + r.math.pension + r.wages + r.otherIncome + (r.math.investmentIncomeSpent ? r.math.dividends + r.math.interest : 0);

  const rmdCols: Col[] = people.flatMap((w) => [
    { id: `bal-${w}`, label: `${name(w)}'s IRA/401k`, hint: `${name(w)}'s own pre-tax balance, which their RMD is figured on`, cell: (r, d) => dash(owner(r, w)?.pretaxBalance ?? 0, d) },
    { id: `div-${w}`, label: "÷ divisor", hint: `The IRS divisor for ${name(w)}'s age (none before their RMD age)`, cell: (r) => (owner(r, w)?.factor ? owner(r, w)!.factor.toFixed(1) : "—") },
    { id: `rmd-${w}`, label: `= ${name(w)}'s RMD`, hint: `The least ${name(w)} must withdraw from their own accounts`, tone: "text-deferred", cell: (r, d) => dash(owner(r, w)?.amount ?? 0, d) },
  ]);
  const incomeCols: Col[] = [
    ...people.map((w): Col => ({ id: `ss-${w}`, label: `${couple ? `${name(w)}'s ` : ""}Social Security`, hint: "Checks that arrive this year", tone: "text-ss", cell: (r, d) => dash(r.math.ssBy[w], d) })),
    { id: "pension", label: "Pension", hint: "Pension income", cell: (r, d) => dash(r.math.pension, d) },
    { id: "work", label: "Work & other", hint: "Wages, rental, annuity and other income", cell: (r, d) => dash(r.wages + r.otherIncome, d) },
    { id: "div", label: "Dividends & int.", hint: "Dividends, fund distributions and interest: taxed every year, and spent only if you chose to spend them", cell: (r, d) => dash(r.math.dividends + r.math.interest, d) },
  ];
  const taxCols: Col[] = [
    { id: "agi", label: "Income (AGI)", hint: "Adjusted gross income, conversion included", cell: (r, d) => dash(r.math.agi, d) },
    { id: "ded", label: "− deductions", hint: "Standard deduction plus the 65+ amounts", cell: (r, d) => dash(r.math.deductions, d) },
    { id: "ti", label: "= taxable", hint: "Taxable income", cell: (r, d) => dash(r.math.taxableIncome, d) },
    { id: "rate", label: "Top bracket", hint: "The highest federal bracket your ordinary income reaches", cell: (r) => percent(r.marginalRate, 0) },
    { id: "fed", label: "Federal", hint: "Federal income tax", tone: "text-tax", cell: (r, d) => dash(r.math.federalTax, d) },
    { id: "state", label: "State", hint: "State income tax", tone: "text-tax", cell: (r, d) => dash(r.math.stateTax, d) },
    { id: "ctax", label: "From conversion", hint: "How much of the year's tax the Roth conversion causes", tone: "text-tax", cell: (r, d) => dash(r.math.conversionTax, d) },
    { id: "irmaa", label: "Medicare extra", hint: "Medicare (IRMAA) surcharge, set by income two years earlier", cell: (r, d) => dash(r.irmaa, d) },
  ];
  const balanceCols: Col[] = [
    { id: "s", label: "Start", hint: "All accounts at the start of the year", cell: (r, d) => dash(r.startBalances.total, d) },
    { id: "g", label: "+ growth", hint: "Investment growth and interest during the year", tone: "text-gain", cell: (r, d) => dash(r.math.growth, d) },
    { id: "ep", label: "End pre-tax", hint: "IRA/401k at year-end", tone: "text-deferred", cell: (r, d) => dash(r.math.endBuckets.pretax, d) },
    { id: "er", label: "End Roth", hint: "Roth at year-end", tone: "text-roth", cell: (r, d) => dash(r.math.endBuckets.roth, d) },
    { id: "et", label: "End taxable", hint: "Cash and brokerage at year-end", tone: "text-taxable", cell: (r, d) => dash(r.math.endBuckets.taxable, d) },
  ];

  const pretaxCell = (r: ProjectionRow, d: number) => {
    const set = pretaxPicks[r.year] != null;
    if (!editable) return dash(r.fromPretax, d);
    return (
      <AmountCell
        value={r.fromPretax * d}
        set={set}
        label={`IRA withdrawal in ${r.year}`}
        note={set && r.fromPretax > pretaxPicks[r.year] + 1 ? (Math.abs(r.fromPretax - r.rmd) < 1 ? "the RMD" : "needed") : set && r.fromPretax < pretaxPicks[r.year] - 1 ? "all that's left" : undefined}
        onSet={(v) => setPre(r, v)}
      />
    );
  };
  const convCell = (r: ProjectionRow, d: number) => {
    const p = picks[r.year];
    if (!editable) return dash(r.conversion, d);
    const asked = p && !p.plan ? p.amount : null;
    return (
      <AmountCell
        value={r.conversion * d}
        set={asked != null}
        label={`Roth conversion in ${r.year}`}
        note={asked != null && r.conversion < asked - 1 ? (r.shortfall ? "savings run short" : "all that's left") : undefined}
        onSet={(v) => setConv(r, v)}
      />
    );
  };

  const sections: { id: string; label: string; cols: Col[] }[] = [
    { id: "conv", label: "Rollover", cols: [
      { id: "conv", label: editable ? "IRA → Roth ✎" : "IRA → Roth", hint: "Converted from pre-tax to Roth: moved, not spent", tone: "text-roth", cell: convCell },
    ] },
    { id: "out", label: "Withdrawals", cols: [
      { id: "rmd", label: "RMD minimum", hint: "The least you must take from pre-tax accounts (already inside the IRA column)", tone: "text-deferred", cell: (r, d) => dash(r.rmd, d) },
      { id: "pre", label: editable ? "IRA/401k ✎" : "IRA/401k", hint: "Total taken from pre-tax accounts, RMD included", tone: "text-deferred", cell: pretaxCell },
      { id: "txb", label: "Cash & broker.", hint: "Taken from savings and brokerage", tone: "text-taxable", cell: (r, d) => dash(r.fromTaxable, d) },
      { id: "rth", label: "Roth", hint: "Taken from Roth, tax-free", tone: "text-roth", cell: (r, d) => dash(r.fromRoth, d) },
    ] },
    { id: "need", label: "The year", cols: [
      { id: "inc", label: "Income", hint: "Social Security, pension, work and other income", tone: "text-ss", cell: (r, d) => dash(income(r), d) },
      { id: "spend", label: "Spending", hint: "What you plan to spend, after tax", cell: (r, d) => dash(r.spendingTarget, d) },
      { id: "tax", label: "Total tax", hint: "The year's full income tax, conversion included", tone: "text-tax", cell: (r, d) => dash(r.tax, d) },
      { id: "end", label: "Left at end", hint: "Everything left in all accounts at year-end", cell: (r, d) => <span className={r.shortfall ? "font-semibold text-tax" : "font-semibold"}>{moneyCompact(r.endTotal * d)}</span> },
    ] },
    ...(on("rmd") ? [{ id: "rmd", label: "RMD math (each person's own)", cols: rmdCols }] : []),
    ...(on("income") ? [{ id: "income", label: "Income", cols: incomeCols }] : []),
    ...(on("tax") ? [{ id: "tax", label: "Tax math", cols: taxCols }] : []),
    ...(on("balances") ? [{ id: "bal", label: "Balances & growth", cols: balanceCols }] : []),
  ];
  const nCols = sections.reduce((n, s) => n + s.cols.length, 1);

  const download = () => {
    const blob = new Blob([perYearCSV([{ label: csvName, projection }])], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${csvName}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  };
  const chip = (active: boolean) =>
    `press rounded-full border px-2.5 py-1 text-[12px] font-medium ${active ? "border-primary bg-primary/10 text-primary" : "border-border text-foreground/65"}`;

  if (!rows.length) return null;
  return (
    <div className={className}>
      {editable && (
        <BulkEditor
          rows={rows}
          defl={defl}
          real={real}
          onApply={(kind, years, amount) => {
            const at = Object.fromEntries(rows.filter((r) => years.includes(r.year)).map((r) => [r.year, amount == null ? null : amount / defl(r)]));
            updateSettings(kind === "conv" ? setConversionYears(settings, at) : setPretaxYears(settings, at));
          }}
        />
      )}
      {editable && (
        <div className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-foreground/70">
          <label className="flex items-center gap-1.5">
            Roth conversions in years I don&apos;t set:
            <select
              value={!settings.useConversions || settings.conversionOthers === "none" ? "none" : "plan"}
              onChange={(e) => updateSettings(setConversionOthers(settings, e.target.value as "plan" | "none"))}
              className="rounded-lg border border-border bg-card px-1.5 py-1 font-semibold"
            >
              <option value="plan">{settings.convertMode === "recommended" ? "the recommended amount" : `fill the ${percent(settings.bracketTarget, 0)} bracket`}</option>
              <option value="none">none</option>
            </select>
            {settings.useConversions && settings.conversionOthers !== "none" && <span className="text-foreground/60">(through age {settings.convertUntilAge})</span>}
          </label>
        </div>
      )}
      {edited && without && (
        <div className="mb-2 rounded-xl border border-primary/30 bg-primary/5 px-3 py-2 text-[12.5px] leading-relaxed text-foreground/80">
          You set <strong>{yearEditsPhrase(settings)}</strong>. Every page uses these amounts.{" "}
          <Change label="Lifetime tax" now={real ? projection.lifetimeTaxReal : projection.lifetimeTax} was={real ? without.lifetimeTaxReal : without.lifetimeTax} />;{" "}
          <Change
            label="after-tax money left at the end"
            now={real ? projection.endingEstateAfterTaxReal : projection.endingEstateAfterTax}
            was={real ? without.endingEstateAfterTaxReal : without.endingEstateAfterTax}
          />
          , compared with the plan&apos;s own amounts{projection.depleted && !without.depleted ? <strong className="text-tax">, and savings now run short</strong> : null}.{" "}
          <button onClick={() => updateSettings(clearYearEdits(settings))} className="press font-semibold text-primary underline underline-offset-2">
            Put every year back
          </button>
        </div>
      )}
      <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
        <button onClick={() => chooseGroups(all ? [] : GROUPS.map((g) => g.id))} aria-pressed={all} className={chip(all)}>
          {all ? "✓ All the math" : "Show all the math"}
        </button>
        {GROUPS.map((g) => (
          <button
            key={g.id}
            onClick={() => chooseGroups(on(g.id) ? groups.filter((x) => x !== g.id) : [...groups, g.id])}
            aria-pressed={on(g.id)}
            className={chip(on(g.id))}
          >
            {on(g.id) ? "✓ " : "+ "}
            {g.label}
          </button>
        ))}
        <span className="ml-auto flex items-center gap-1.5">
          <button onClick={() => updateSettings({ realDollars: !real }, { quiet: true })} aria-pressed={real} className={chip(real)}>
            {real ? "✓ Today's dollars" : "Today's dollars"}
          </button>
          <button onClick={download} className={chip(false)}>
            ⤓ Spreadsheet
          </button>
        </span>
      </div>
      <div className="overflow-hidden rounded-2xl border border-border bg-card" style={{ boxShadow: "var(--shadow-card)" }}>
        <div className="max-h-[75vh] overflow-auto" tabIndex={0} role="region" aria-label="Year by year table">
          <table className="w-full border-separate border-spacing-0 text-right text-[12px]">
            <thead>
              <tr>
                <th className="sticky left-0 top-0 z-20 h-6 bg-card" />
                {sections.map((s) => (
                  <th key={s.id} colSpan={s.cols.length} className="sticky top-0 z-10 h-6 whitespace-nowrap border-l border-border/60 bg-card px-2 text-center text-[10px] font-semibold uppercase tracking-wide text-foreground/60">
                    {s.label}
                  </th>
                ))}
              </tr>
              <tr className="text-foreground/65">
                <th className="sticky left-0 top-6 z-20 whitespace-nowrap border-b border-border bg-card px-2 py-1 text-left font-medium">Year · age</th>
                {sections.flatMap((s) =>
                  s.cols.map((c, i) => (
                    <th key={`${s.id}-${c.id}`} title={c.hint} className={`sticky top-6 z-10 whitespace-nowrap border-b border-border bg-card px-2 py-1 font-medium ${i === 0 ? "border-l border-l-border/60" : ""}`}>
                      {c.label}
                    </th>
                  )),
                )}
              </tr>
            </thead>
            <tbody className="tabular">
              {rows.map((r) => {
                const d = defl(r);
                const isOpen = open === r.year;
                const tint = r.shortfall ? "bg-[#fbeeea]" : isOpen ? "bg-[#eef4f3]" : "bg-card";
                return (
                  <Fragment key={r.year}>
                    <tr>
                      <td className={`sticky left-0 z-[5] whitespace-nowrap border-b border-border/50 px-1 text-left ${tint}`}>
                        <button
                          onClick={() => setOpen(isOpen ? null : r.year)}
                          aria-expanded={isOpen}
                          title={`Show how ${r.year}'s numbers are figured`}
                          className="press flex items-center gap-1 rounded px-1 py-1 text-foreground/80"
                        >
                          <span aria-hidden className={`text-[9px] text-primary transition-transform ${isOpen ? "rotate-90" : ""}`}>▶</span>
                          <span className="font-semibold">{r.year}</span>
                          <span className="text-foreground/60">
                            {ages(r, couple)}
                          </span>
                        </button>
                      </td>
                      {sections.flatMap((s) =>
                        s.cols.map((c, i) => (
                          <td key={`${s.id}-${c.id}`} className={`whitespace-nowrap border-b border-border/50 px-2 py-1 ${i === 0 ? "border-l border-l-border/60" : ""} ${c.tone ?? "text-foreground/75"} ${tint}`}>
                            {c.cell(r, d)}
                          </td>
                        )),
                      )}
                    </tr>
                    {isOpen && (
                      <tr>
                        <td colSpan={nCols} className="border-b border-border bg-[#f6faf9] p-0 text-left">
                          <div className="sticky left-0 w-[calc(100vw-2.5rem)] px-3 py-3 lg:max-w-4xl">
                            <YearMathPanel r={r} d={d} name={name} people={people} />
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
      <p className="mt-1.5 text-[11px] leading-relaxed text-foreground/65">
        {editable && (
          <>
            Click any <strong>IRA/401k</strong> or <strong>IRA → Roth</strong>{" "}amount to type your own (200k works too); clear it to go back to the plan&apos;s amount.
            An IRA withdrawal can&apos;t go below that year&apos;s RMD; anything you don&apos;t spend is saved.{" "}
          </>
        )}
        Tap a year to see its math written out. Amounts are in {real ? "today's" : "future"} dollars.
      </p>
    </div>
  );
}

const ages = (r: ProjectionRow, couple: boolean) =>
  !couple ? r.selfAge : `${r.math.deceased === "self" ? "–" : r.selfAge}/${r.math.deceased === "spouse" ? "–" : r.spouseAge}`;

function Change({ label, now, was }: { label: string; now: number; was: number }) {
  const diff = now - was;
  return (
    <>
      {label}: <strong className="tabular">{moneyCompact(now)}</strong>{" "}
      ({Math.abs(diff) < 500 ? "about the same" : `${moneyCompact(Math.abs(diff))} ${diff > 0 ? "more" : "less"}`})
    </>
  );
}

/** A number in the table you can type over. Shows the amount in effect; saves on
 *  Enter or when you leave it. */
function AmountCell({ value, set, label, note, onSet }: { value: number; set: boolean; label: string; note?: string; onSet: (v: number | null) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const shown = value > 0.5 ? moneyCompact(value) : set ? "$0" : "";
  const full = value > 0.5 || set ? String(Math.round(value)) : "";
  const save = () => {
    const text = draft;
    setDraft(null);
    if (text == null || text === full) return;
    if (!text.trim()) return set ? onSet(null) : undefined;
    const v = parseMoney(text);
    if (v != null) onSet(v);
  };
  return (
    <span className="inline-flex flex-col items-end">
      <input
        inputMode="decimal"
        aria-label={`${label}${set ? " (your amount)" : ""}`}
        title={set ? `${label}: your amount. Clear it to go back to the plan's.` : `${label}: type your own amount`}
        placeholder="—"
        value={draft ?? shown}
        onFocus={(e) => {
          setDraft(full);
          const el = e.currentTarget;
          requestAnimationFrame(() => document.activeElement === el && el.select());
        }}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
          if (e.key === "Escape") {
            setDraft(null);
            const el = e.currentTarget;
            requestAnimationFrame(() => el.blur());
          }
        }}
        className={`w-[4.75rem] rounded-md border px-1.5 py-0.5 text-right outline-none focus:border-primary focus:bg-white max-lg:focus:w-28 max-lg:focus:text-[16px] ${
          set ? "border-primary/60 bg-primary/10 font-bold" : "border-dashed border-border bg-transparent"
        }`}
      />
      {note && <span className="text-[10px] font-normal text-tax">{note}</span>}
    </span>
  );
}

/** One amount for one or several years. */
function BulkEditor({
  rows,
  defl,
  real,
  onApply,
}: {
  rows: ProjectionRow[];
  defl: (r: ProjectionRow) => number;
  real: boolean;
  onApply: (kind: "conv" | "pre", years: number[], amount: number | null) => void;
}) {
  const [kind, setKind] = useState<"conv" | "pre">("conv");
  const [text, setText] = useState("");
  const [from, setFrom] = useState<number | null>(null);
  const [to, setTo] = useState<number | null>(null);
  const first = from ?? rows[0].year;
  const last = Math.max(first, to ?? Math.min(first + 4, rows[rows.length - 1].year));
  const amount = parseMoney(text);
  const years = rows.map((r) => r.year).filter((y) => y >= first && y <= last);
  const start = rows.find((r) => r.year === first) ?? rows[0];
  const field = "rounded-lg border border-border bg-card px-2 py-1 text-[13px] font-semibold max-lg:text-[16px]";
  const yearSelect = (value: number, min: number, on: (y: number) => void, label: string) => (
    <select value={value} aria-label={label} onChange={(e) => on(Number(e.target.value))} className={field}>
      {rows.filter((r) => r.year >= min).map((r) => (
        <option key={r.year} value={r.year}>{r.year} (age {r.selfAge})</option>
      ))}
    </select>
  );
  return (
    <form
      className="mb-2 flex flex-wrap items-center gap-1.5 rounded-xl border border-border bg-card px-3 py-2 text-[13px] text-foreground/80"
      onSubmit={(e) => {
        e.preventDefault();
        if (amount == null) return;
        onApply(kind, years, amount);
        setText("");
      }}
    >
      <span className="font-semibold">Set several years:</span>
      <select value={kind} aria-label="What to set" onChange={(e) => setKind(e.target.value as "conv" | "pre")} className={field}>
        <option value="conv">move IRA → Roth</option>
        <option value="pre">withdraw from IRA/401k</option>
      </select>
      <input
        value={text}
        onChange={(e) => setText(e.target.value)}
        inputMode="decimal"
        placeholder={`e.g. ${moneyCompact(200_000)}`}
        aria-label="Amount per year"
        className={`${field} w-28`}
      />
      a year from {yearSelect(first, rows[0].year, (y) => { setFrom(y); if (to != null && to < y) setTo(y); }, "First year")}
      through {yearSelect(last, first, setTo, "Last year")}
      <button type="submit" disabled={amount == null} className="press rounded-lg bg-primary px-3 py-1 font-semibold text-white disabled:opacity-40">
        Apply{years.length > 1 ? ` to ${years.length} years` : ""}
      </button>
      <button type="button" onClick={() => onApply(kind, years, null)} className="press rounded-lg px-2 py-1 font-semibold text-primary" title="Put these years back to the plan's own amounts">
        Clear these years
      </button>
      {real && amount != null && (
        <span className="text-[11px] text-foreground/60">In today&apos;s dollars ({money(amount / defl(start))} in {first}&apos;s own dollars).</span>
      )}
    </form>
  );
}

/** One year's math, written out as sums that add up exactly. */
function YearMathPanel({ r, d, name, people }: { r: ProjectionRow; d: number; name: (w: Who) => string; people: Who[] }) {
  const m = r.math;
  const $ = (n: number) => money(Math.round(n * d));
  const spendTax = r.tax - m.conversionTax;
  const alive = people.filter((w) => m.deceased !== w);
  const f = r.conversionFunding;
  const invest = m.dividends + m.interest;
  const leftover = r.netCash - r.spendingTarget;
  type Line = [sign: string, label: string, n: number];
  const Sum = ({ title, lines, result }: { title: string; lines: Line[]; result: [string, number] }) => (
    <div>
      <div className="mb-0.5 text-[12px] font-semibold text-foreground">{title}</div>
      <table className="tabular w-full text-[12px]">
        <tbody>
          {lines.filter(([, , n], i) => i === 0 || Math.abs(n) > 0.5).map(([sign, label, n]) => (
            <tr key={label}>
              <td className="w-3 text-foreground/50">{sign}</td>
              <td className="whitespace-normal text-left text-foreground/75">{label}</td>
              <td className="text-right">{$(n)}</td>
            </tr>
          ))}
          <tr className="font-semibold">
            <td className="border-t border-border">=</td>
            <td className="whitespace-normal border-t border-border text-left">{result[0]}</td>
            <td className="border-t border-border text-right">{$(result[1])}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
  return (
    <div className="whitespace-normal">
      <div className="mb-2 text-[13px] leading-relaxed text-foreground/80">
        <strong>{r.year} required withdrawals (RMDs):</strong>{" "}
        {alive.map((w, i) => {
          const x = m.rmd.find((q) => q.owner === w);
          return (
            <span key={w}>
              {i > 0 && " · "}
              {!x || x.pretaxBalance < 1
                ? `${name(w)} (${w === "self" ? r.selfAge : r.spouseAge}): no pre-tax accounts, so no RMD`
                : x.factor > 0
                  ? `${name(w)} (${x.age}): ${$(x.pretaxBalance)} ÷ ${x.factor.toFixed(1)} = ${$(x.amount)}`
                  : `${name(w)} (${x.age}): none until age ${x.startAge}`}
            </span>
          );
        })}
        {m.deceased && ` · ${name(m.deceased)} has passed away in this plan, and their accounts are ${name(m.deceased === "self" ? "spouse" : "self")}'s now`}
        . Filing {m.filingStatus === "mfj" ? "jointly" : "single"}.
      </div>
      <div className="grid gap-x-6 gap-y-3 md:grid-cols-2">
        <Sum
          title="Paying for the year"
          lines={[
            ...alive.map((w): Line => ["+", `${name(w)}'s Social Security`, m.ssBy[w]]),
            ["+", "Pension", m.pension],
            ["+", "Work income", r.wages],
            ["+", "Other income", r.otherIncome],
            ["+", "Dividends & interest you spend", m.investmentIncomeSpent ? invest : 0],
            ["+", "Required withdrawals (RMDs)", Math.min(r.rmd, r.fromPretax)],
            ["+", "More from IRA/401k", Math.max(0, r.fromPretax - r.rmd)],
            ["+", "From cash & brokerage", r.fromTaxable],
            ["+", "From Roth", r.fromRoth],
            ["−", "Income tax (not counting the conversion)", spendTax],
            ["−", "Payroll tax on wages", m.ficaTax],
            ...(leftover < -1 ? [] : [["−", "Left over", leftover] as Line]),
          ]}
          result={[leftover < -1 ? `Cash in hand (short of ${$(r.spendingTarget)})` : "Your spending", leftover < -1 ? r.netCash : r.spendingTarget]}
        />
        <Sum
          title="The year's income tax"
          lines={[
            ["", "Income the IRS counts (AGI)", m.agi],
            ["−", "Deductions", m.deductions],
          ]}
          result={["Taxable income", m.taxableIncome]}
        />
        {r.conversion > 0.5 && f && (
          <Sum
            title="Roth conversion"
            lines={[
              ["", `Out of ${m.conversionBy.self > 0.5 && m.conversionBy.spouse > 0.5 ? `${name("self")}'s (${$(m.conversionBy.self)}) and ${name("spouse")}'s (${$(m.conversionBy.spouse)})` : `${name(m.conversionBy.spouse > 0.5 ? "spouse" : "self")}'s`} IRA/401k`, r.conversion],
              ["−", "Withheld for its tax", f.withheld],
            ]}
            result={["Lands in the Roth", f.toRoth]}
          />
        )}
        <Sum
          title="The tax bill"
          lines={[
            ["", "Federal", m.federalTax],
            ["+", "State", m.stateTax],
          ]}
          result={[m.conversionTax > 0.5 ? `Total tax (${$(m.conversionTax)} of it from the conversion)` : "Total tax", r.tax]}
        />
        <Sum
          title="Your savings"
          lines={[
            ["", "All accounts at the start", r.startBalances.total],
            ["−", "Withdrawals", r.fromPretax + r.fromTaxable + r.fromRoth],
            ["−", "Conversion's tax, paid from savings or withheld", m.conversionTaxPaid],
            ["+", "Left over and saved", r.leftoverSaved],
            ["−", "Medicare surcharge paid from savings", m.premiumFromSavings],
            ["+", m.investmentIncomeSpent ? "Growth (after the dividends you spend)" : "Growth", m.growth],
          ]}
          result={["All accounts at the end", r.endTotal]}
        />
      </div>
    </div>
  );
}
