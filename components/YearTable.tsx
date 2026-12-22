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

import Link from "next/link";
import { Fragment, ReactNode, useEffect, useMemo, useState } from "react";
import { ACCOUNT_KIND_META, Household, spouseIsReal } from "@/lib/accounts";
import { conversionPicksOf } from "@/lib/defaults";
import { money, moneyCompact, percent } from "@/lib/format";
import { activeAssumptions } from "@/lib/planContext";
import { projectLifetime, ProjectionResult, ProjectionRow } from "@/lib/projection";
import { perYearCSV } from "@/lib/scenarioLab";
import { clearYearEdits, hasYearEdits, NO_YEAR_EDITS, setConversionOthers, setConversionYears, setPretaxYears, yearEditsPhrase } from "@/lib/yearEdits";
import { useStore } from "@/components/HouseholdProvider";
import { M, MathScope, SeeMath } from "@/components/MathPopup";
import { Topic, TOPIC_LABEL } from "@/lib/breakdown";
import type { AccountYear } from "@/lib/yearDetail";
import { useIsDesktop } from "@/components/ui";

type Who = "self" | "spouse";
type View = "both" | Who;
type Group = "accounts" | "rmd" | "income" | "tax" | "balances";
const GROUPS: { id: Group; label: string }[] = [
  { id: "accounts", label: "Which accounts" },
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
  /** The pop-up that explains this column (and whose part, if one person's). */
  topic?: Topic;
  who?: Who;
  /** Whose account the column is, shown above its name. */
  owner?: string;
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
  // Everyone together, or one spouse's own accounts and amounts.
  const [viewPick, setView] = useState<View>("both");
  const view: View = couple ? viewPick : "both";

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
  const groups = saved ?? (isDesktop ? (["accounts"] as Group[]) : []);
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

  // One column per account that is ever rolled over (or owes an RMD), with whose it is.
  const mine = (r: ProjectionRow, w: Who) => r.detail?.accounts.filter((a) => a.owner === w) ?? [];
  const add = (xs: AccountYear[], f: (a: AccountYear) => number) => xs.reduce((n, a) => n + f(a), 0);
  const accountCols = (field: "rmd" | "roll"): Col[] => {
    const amount = (a: AccountYear) => (field === "rmd" ? a.rmd : Math.max(0, -a.converted));
    const found = new Map<string, { label: string; owner: Who }>();
    for (const r of rows)
      for (const a of r.detail?.accounts ?? [])
        if (a.bucket === "pretax" && amount(a) > 0.5 && (view === "both" || a.owner === view) && !found.has(a.id))
          found.set(a.id, { label: a.label || ACCOUNT_KIND_META[a.kind].label, owner: household.accounts.find((x) => x.id === a.id)?.owner ?? a.owner });
    return [...found]
      // In one spouse's view, their own accounts come before any they inherit.
      .sort((a, b) => (a[1].owner === b[1].owner ? 0 : a[1].owner === (view === "both" ? "self" : view) ? -1 : 1))
      .map(([id, x]): Col => ({
        id: `${field}-${id}`,
        label: x.label,
        owner: !couple ? undefined : view === "both" || x.owner === view ? name(x.owner) : `Inherited from ${name(x.owner)}`,
        hint: field === "rmd" ? `The RMD figured on ${x.label}` : `Roll over this much from ${x.label} to ${couple ? `${name(x.owner)}'s` : "your"} Roth`,
        tone: field === "rmd" ? "text-deferred" : "text-roth",
        topic: field === "rmd" ? "rmd" : "conversion",
        cell: (r, d) => { const a = r.detail?.accounts.find((q) => q.id === id); return dash(a && (view === "both" || a.owner === view) ? amount(a) : 0, d); },
      }));
  };

  const rmdCols: Col[] = people.filter((w) => view === "both" || w === view).flatMap((w): Col[] => [
    { id: `bal-${w}`, label: `${name(w)}'s IRA/401k`, hint: `${name(w)}'s own pre-tax balance, which their RMD is figured on`, topic: "rmd", who: w, cell: (r, d) => dash(owner(r, w)?.pretaxBalance ?? 0, d) },
    { id: `div-${w}`, label: "÷ divisor", hint: `The IRS divisor for ${name(w)}'s age (none before their RMD age)`, topic: "rmd", who: w, cell: (r) => (owner(r, w)?.factor ? owner(r, w)!.factor.toFixed(1) : "—") },
    { id: `rmd-${w}`, label: `= ${name(w)}'s RMD`, hint: `The least ${name(w)} must withdraw from their own accounts`, tone: "text-deferred", topic: "rmd", who: w, cell: (r, d) => dash(owner(r, w)?.amount ?? 0, d) },
  ]);
  const incomeCols: Col[] = [
    ...people.map((w): Col => ({ id: `ss-${w}`, label: `${couple ? `${name(w)}'s ` : ""}Social Security`, hint: "Checks that arrive this year", tone: "text-ss", topic: "ss", who: w, cell: (r, d) => dash(r.math.ssBy[w], d) })),
    { id: "pension", label: "Pension", hint: "Pension income", topic: "spending", cell: (r, d) => dash(r.math.pension, d) },
    { id: "work", label: "Work & other", hint: "Wages, rental, annuity and other income", topic: "spending", cell: (r, d) => dash(r.wages + r.otherIncome, d) },
    { id: "div", label: "Dividends & int.", hint: "Dividends, fund distributions and interest: taxed every year, and spent only if you chose to spend them", topic: "tax", cell: (r, d) => dash(r.math.dividends + r.math.interest, d) },
  ];
  const taxCols: Col[] = [
    { id: "agi", label: "Income (AGI)", hint: "Adjusted gross income, conversion included", topic: "tax", cell: (r, d) => dash(r.math.agi, d) },
    { id: "ded", label: "− deductions", hint: "Standard deduction plus the 65+ amounts", topic: "tax", cell: (r, d) => dash(r.math.deductions, d) },
    { id: "ti", label: "= taxable", hint: "Taxable income", topic: "tax", cell: (r, d) => dash(r.math.taxableIncome, d) },
    { id: "rate", label: "Top bracket", hint: "The highest federal bracket your ordinary income reaches", topic: "tax", cell: (r) => percent(r.marginalRate, 0) },
    { id: "fed", label: "Federal", hint: "Federal income tax", tone: "text-tax", topic: "tax", cell: (r, d) => dash(r.math.federalTax, d) },
    { id: "state", label: "State", hint: "State income tax", tone: "text-tax", topic: "tax", cell: (r, d) => dash(r.math.stateTax, d) },
    { id: "ctax", label: "From conversion", hint: "How much of the year's tax the Roth conversion causes", tone: "text-tax", topic: "conversion", cell: (r, d) => dash(r.math.conversionTax, d) },
    { id: "irmaa", label: "Medicare extra", hint: "Medicare (IRMAA) surcharge, set by income two years earlier", topic: "medicare", cell: (r, d) => dash(r.irmaa, d) },
  ];
  const balanceCols: Col[] = [
    { id: "s", label: "Start", hint: "All accounts at the start of the year", topic: "accounts", cell: (r, d) => dash(r.startBalances.total, d) },
    { id: "g", label: "+ growth", hint: "Investment growth and interest during the year", tone: "text-gain", topic: "accounts", cell: (r, d) => dash(r.math.growth, d) },
    { id: "ep", label: "End pre-tax", hint: "IRA/401k at year-end", tone: "text-deferred", topic: "accounts", cell: (r, d) => dash(r.math.endBuckets.pretax, d) },
    { id: "er", label: "End Roth", hint: "Roth at year-end", tone: "text-roth", topic: "accounts", cell: (r, d) => dash(r.math.endBuckets.roth, d) },
    { id: "et", label: "End taxable", hint: "Cash and brokerage at year-end", tone: "text-taxable", topic: "accounts", cell: (r, d) => dash(r.math.endBuckets.taxable, d) },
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

  type Section = { id: string; label: string; cols: Col[] };
  const roll = accountCols("roll");
  const perAccount: Section[] = on("accounts")
    ? [
        ...(roll.length ? [{ id: "aroll", label: "Roll over from each account", cols: roll }] : []),
        ...[accountCols("rmd")].filter((c) => c.length).map((cols) => ({ id: "armd", label: "RMD from each account", cols })),
      ]
    : [];
  const personSections = (w: Who): Section[] => [
    { id: "conv", label: "Rollover", cols: [
      { id: "conv", label: "IRA → Roth", hint: `Converted from ${name(w)}'s own accounts to ${name(w)}'s own Roth`, tone: "text-roth", topic: "conversion", who: w, cell: (r, d) => dash(r.math.conversionBy[w], d) },
    ] },
    ...perAccount,
    { id: "out", label: `From ${name(w)}'s accounts`, cols: [
      { id: "rmd", label: "RMD minimum", hint: `The least ${name(w)} must take`, tone: "text-deferred", topic: "rmd", who: w, cell: (r, d) => dash(add(mine(r, w), (a) => a.rmd), d) },
      { id: "pre", label: "IRA/401k", hint: "Total from pre-tax accounts, RMD included", tone: "text-deferred", topic: "withdrawals", who: w, cell: (r, d) => dash(r.math.pretaxBy[w], d) },
      { id: "txb", label: "Cash & broker.", hint: "Taken from savings and brokerage", tone: "text-taxable", topic: "withdrawals", who: w, cell: (r, d) => dash(add(mine(r, w).filter((a) => a.bucket === "taxable"), (a) => a.withdrawn), d) },
      { id: "rth", label: "Roth", hint: "Taken from Roth, tax-free", tone: "text-roth", topic: "withdrawals", who: w, cell: (r, d) => dash(add(mine(r, w).filter((a) => a.bucket === "roth"), (a) => a.withdrawn), d) },
    ] },
    { id: "need", label: `${name(w)}'s year`, cols: [
      { id: "ss", label: "Social Security", hint: "Checks that arrive this year", tone: "text-ss", topic: "ss", who: w, cell: (r, d) => dash(r.math.ssBy[w], d) },
      { id: "bs", label: "Start", hint: `${name(w)}'s accounts at the start of the year`, topic: "accounts", who: w, cell: (r, d) => dash(add(mine(r, w), (a) => a.start), d) },
      { id: "bg", label: "+ growth", hint: "Investment growth and interest", tone: "text-gain", topic: "accounts", who: w, cell: (r, d) => dash(add(mine(r, w), (a) => a.growth), d) },
      { id: "be", label: "Left at end", hint: `${name(w)}'s accounts at year-end`, topic: "accounts", who: w, cell: (r, d) => <span className="font-semibold">{dash(add(mine(r, w), (a) => a.end), d)}</span> },
    ] },
    ...(on("rmd") ? [{ id: "rmd", label: "RMD math", cols: rmdCols }] : []),
  ];
  const sections: Section[] = view !== "both" ? personSections(view) : [
    { id: "conv", label: "Rollover", cols: [
      { id: "conv", label: editable ? "IRA → Roth ✎" : "IRA → Roth", hint: "Converted from pre-tax to Roth: moved, not spent", tone: "text-roth", topic: "conversion", cell: convCell },
    ] },
    ...perAccount,
    { id: "out", label: "Withdrawals", cols: [
      { id: "rmd", label: "RMD minimum", hint: "The least you must take from pre-tax accounts (already inside the IRA column)", tone: "text-deferred", topic: "rmd", cell: (r, d) => dash(r.rmd, d) },
      { id: "pre", label: editable ? "IRA/401k ✎" : "IRA/401k", hint: "Total taken from pre-tax accounts, RMD included", tone: "text-deferred", topic: "withdrawals", cell: pretaxCell },
      { id: "txb", label: "Cash & broker.", hint: "Taken from savings and brokerage", tone: "text-taxable", topic: "withdrawals", cell: (r, d) => dash(r.fromTaxable, d) },
      { id: "rth", label: "Roth", hint: "Taken from Roth, tax-free", tone: "text-roth", topic: "withdrawals", cell: (r, d) => dash(r.fromRoth, d) },
    ] },
    { id: "need", label: "The year", cols: [
      { id: "inc", label: "Income", hint: "Social Security, pension, work and other income", tone: "text-ss", topic: "spending", cell: (r, d) => dash(income(r), d) },
      { id: "spend", label: "Spending", hint: "What you plan to spend, after tax", topic: "spending", cell: (r, d) => dash(r.spendingTarget, d) },
      { id: "tax", label: "Total tax", hint: "The year's full income tax, conversion included", tone: "text-tax", topic: "tax", cell: (r, d) => dash(r.tax, d) },
      { id: "end", label: "Left at end", hint: "Everything left in all accounts at year-end", topic: "accounts", cell: (r, d) => <span className={r.shortfall ? "font-semibold text-tax" : "font-semibold"}>{moneyCompact(r.endTotal * d)}</span> },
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
  // Every figure opens its math; the two you can type in open it from the year's row.
  const cellOf = (c: Col, r: ProjectionRow, d: number) => {
    const shown = c.cell(r, d);
    if (!c.topic || shown === "—" || (editing && (c.id === "conv" || c.id === "pre"))) return shown;
    return <M t={c.topic} year={r.year} who={c.who ?? view} className="quiet">{shown}</M>;
  };
  const chip = (active: boolean) =>
    `press rounded-full border px-2.5 py-1 text-[12px] font-medium ${active ? "border-primary bg-primary/10 text-primary" : "border-border text-foreground/65"}`;

  if (!rows.length) return null;
  const editing = editable && view === "both";
  return (
    <MathScope household={household} projection={projection}>
    <div className={className}>
      {couple && (
        <div className="mb-2 flex flex-wrap items-center gap-2 text-[12px] text-foreground/70">
          <div role="group" aria-label="Whose numbers" className="inline-flex rounded-xl bg-foreground/[0.06] p-0.5">
            {(["both", "self", "spouse"] as View[]).map((v) => (
              <button
                key={v}
                onClick={() => setView(v)}
                aria-pressed={view === v}
                className={`press rounded-[10px] px-3 py-1.5 text-[13px] font-semibold lg:py-1 ${view === v ? "bg-card text-primary shadow-sm" : "text-foreground/70"}`}
              >
                {v === "both" ? "Together" : name(v)}
              </button>
            ))}
          </div>
          {view !== "both" && <span>{editable ? `Only what's in ${name(view)}'s name. Choose Together to change an amount.` : `Only what's in ${name(view)}'s name.`}</span>}
        </div>
      )}
      {editing && (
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
      {editing && (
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
          </button>{" "}
          or{" "}
          <Link href="/scenarios" className="font-semibold text-primary underline underline-offset-2">compare with the recommendation</Link>.
        </div>
      )}
      <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
        <button onClick={() => chooseGroups(all ? [] : GROUPS.map((g) => g.id))} aria-pressed={all} className={chip(all)}>
          {all ? "✓ All the math" : "Show all the math"}
        </button>
        {GROUPS.filter((g) => view === "both" || g.id === "accounts" || g.id === "rmd").map((g) => (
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
                    <th key={`${s.id}-${c.id}`} title={c.hint} className={`sticky top-6 z-10 whitespace-nowrap border-b align-bottom border-border bg-card px-2 py-1 font-medium ${i === 0 ? "border-l border-l-border/60" : ""}`}>
                      {c.owner && <span className="block text-[10px] font-semibold text-foreground/80">{c.owner}</span>}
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
                            {cellOf(c, r, d)}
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
        {editing && (
          <>
            Click any <strong>IRA/401k</strong> or <strong>IRA → Roth</strong>{" "}amount to type your own (200k works too); clear it to go back to the plan&apos;s amount.
            An IRA withdrawal can&apos;t go below that year&apos;s RMD; anything you don&apos;t spend is saved.{" "}
          </>
        )}
        Click any other number to see how it&apos;s figured, account by account, or a year to see its sums. Amounts are in {real ? "today's" : "future"} dollars.
      </p>
    </div>
    </MathScope>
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
  const homeShort = Math.max(0, -(m.homeSale?.toSavings ?? 0));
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
                  ? `${name(w)} (${x.age}): ${$(x.pretaxBalance)} ÷ ${x.factor.toFixed(1)}${x.joint ? " (joint-life table)" : ""} = ${$(x.amount)}`
                  : `${name(w)} (${x.age}): none until age ${x.startAge}`}
            </span>
          );
        })}
        {m.deceased && ` · ${name(m.deceased)} has passed away in this plan, and their accounts are ${name(m.deceased === "self" ? "spouse" : "self")}'s now`}
        . Filing {m.filingStatus === "mfj" ? "jointly" : "single"}.
      </div>
      <div className="mb-3 flex flex-wrap items-center gap-1.5">
        <span className="text-[12px] text-foreground/70">Account by account:</span>
        {(["rmd", "conversion", "withdrawals", "tax", "accounts"] as const).map((t) => (
          <SeeMath key={t} t={t} year={r.year}>{TOPIC_LABEL[t]}</SeeMath>
        ))}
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
            ["−", "Health insurance and care", leftover < -1 ? 0 : m.health.total],
            ["−", "Next home, beyond the sale", leftover < -1 ? 0 : homeShort],
          ]}
          result={[leftover < -1 ? `Cash in hand (short of ${$(r.spendingTarget)})` : m.health.total + homeShort > 0.5 ? "Everyday spending" : "Your spending", leftover < -1 ? r.netCash : r.spendingTarget - m.health.total - homeShort]}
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
            ["", m.earlyPenalty > 0.5 ? `Federal (${$(m.earlyPenalty)} of it the penalty for money taken before 59½)` : "Federal", m.federalTax],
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
            ["+", "From selling the home", Math.max(0, m.homeSale?.toSavings ?? 0)],
            ["−", "Medicare surcharge paid from savings", m.premiumFromSavings],
            ["+", m.investmentIncomeSpent ? "Growth (after the dividends you spend)" : "Growth", m.growth],
          ]}
          result={["All accounts at the end", r.endTotal]}
        />
      </div>
    </div>
  );
}
