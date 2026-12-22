"use client";

/**
 * Two options next to each other: what each costs in tax, what the RMDs are at
 * each age, and what's left. Either side can be your plan, the recommendation,
 * another option, or another plan you saved. Every number opens its math.
 */

import { ReactNode, useMemo, useState } from "react";
import { Household, spouseIsReal } from "@/lib/accounts";
import { money, moneyCompact, percent } from "@/lib/format";
import type { ProjectionResult, ProjectionRow } from "@/lib/projection";
import type { Topic, View } from "@/lib/breakdown";
import { HEX } from "@/lib/palette";
import { useStore } from "./HouseholdProvider";
import { M, MathScope } from "./MathPopup";
import { useChartWidth } from "./charts";
import { Card } from "./ui";

export interface Side {
  id: string;
  label: string;
  household: Household;
  projection: ProjectionResult;
}

const COLOR = { a: HEX.ss, b: HEX.deferred };

type Metric = {
  id: string;
  label: string;
  topic: Topic;
  /** True when a smaller number is better; undefined = neither. */
  lessIsBetter?: boolean;
  of: (r: ProjectionRow, who: View) => number;
  perPerson?: boolean;
  hint: string;
};
const METRICS: Metric[] = [
  { id: "rmd", label: "RMDs", topic: "rmd", perPerson: true, hint: "What must come out of pre-tax accounts that year.", of: (r, who) => (who === "both" ? r.rmd : (r.rmdByOwner.find((x) => x.owner === who)?.amount ?? 0)) },
  { id: "tax", label: "Income tax", topic: "tax", lessIsBetter: true, hint: "The year's full federal and state income tax.", of: (r) => r.tax },
  { id: "conv", label: "Roth conversions", topic: "conversion", perPerson: true, hint: "Moved from pre-tax to Roth that year.", of: (r, who) => (who === "both" ? r.conversion : r.math.conversionBy[who]) },
  { id: "irmaa", label: "Medicare surcharge", topic: "medicare", lessIsBetter: true, hint: "Extra Medicare premiums paid that year.", of: (r) => r.irmaa },
  { id: "pretax", label: "Pre-tax left", topic: "accounts", hint: "Left in IRAs and workplace plans at the end of the year, still to be taxed.", of: (r) => r.math.endBuckets.pretax },
  { id: "left", label: "Total savings", topic: "accounts", lessIsBetter: false, hint: "Everything left in all accounts at the end of the year, before any tax still owed.", of: (r) => r.endTotal },
];

/** Full dollars where there's room, short ones on a phone. */
const Amount = ({ n }: { n: number }) => (
  <>
    <span className="sm:hidden">{moneyCompact(n)}</span>
    <span className="hidden sm:inline">{money(n)}</span>
  </>
);

const signed = (n: number, f: (n: number) => string) => (Math.abs(n) < 0.5 ? "same" : `${n > 0 ? "+" : "−"}${f(Math.abs(n))}`);

function Diff({ n, lessIsBetter }: { n: number; lessIsBetter?: boolean }) {
  const tone = lessIsBetter == null || Math.abs(n) < 0.5 ? "text-foreground/70" : n < 0 === lessIsBetter ? "text-gain" : "text-tax";
  return <span className={`tabular ${tone}`}><span className="sm:hidden">{signed(n, moneyCompact)}</span><span className="hidden sm:inline">{signed(n, money)}</span></span>;
}

/** One metric, both options, every year. Move over it to read a year. */
function TwoLines({ years, a, b, names }: { years: { year: number; age: string }[]; a: number[]; b: number[]; names: [string, string] }) {
  const [box, width] = useChartWidth(560);
  const [at, setAt] = useState<number | null>(null);
  const H = 170, L = 52, R = 10, T = 10, B = 24;
  const top = Math.max(1, ...a, ...b);
  const x = (i: number) => L + (i * (width - L - R)) / Math.max(1, years.length - 1);
  const y = (v: number) => T + (1 - v / top) * (H - T - B);
  const path = (v: number[]) => v.map((n, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(n).toFixed(1)}`).join("");
  const pick = (clientX: number, el: Element) => {
    const r = el.getBoundingClientRect();
    const px = ((clientX - r.left) / r.width) * width;
    setAt(Math.max(0, Math.min(years.length - 1, Math.round(((px - L) / (width - L - R)) * (years.length - 1)))));
  };
  const i = at ?? 0;
  const ticks = [0, Math.floor((years.length - 1) / 2), years.length - 1].filter((v, k, all) => all.indexOf(v) === k);
  const key = (color: string, name: string, v: number) => (
    <span className="inline-flex items-center gap-1.5">
      <span aria-hidden className="h-[3px] w-4 rounded-full" style={{ background: color }} />
      {name}
      {at != null && <strong className="tabular text-foreground">{money(v)}</strong>}
    </span>
  );
  return (
    <div ref={box}>
      <div className="mb-1 flex min-h-[20px] flex-wrap items-center gap-x-4 gap-y-0.5 text-[12px] text-foreground/70">
        {key(COLOR.a, names[0], a[i])}
        {key(COLOR.b, names[1], b[i])}
        {at != null && <span>{years[i].year}, {years[i].age}</span>}
      </div>
      <svg
        width={width}
        height={H}
        viewBox={`0 0 ${width} ${H}`}
        role="img"
        aria-label={`${names[0]} and ${names[1]}, year by year. The table below has the same numbers.`}
        className="block max-w-full"
        onPointerMove={(e) => pick(e.clientX, e.currentTarget)}
        onPointerDown={(e) => pick(e.clientX, e.currentTarget)}
        onPointerLeave={() => setAt(null)}
      >
        {[0, 0.5, 1].map((f) => (
          <g key={f}>
            <line x1={L} x2={width - R} y1={y(top * f)} y2={y(top * f)} stroke="currentColor" strokeOpacity={0.1} />
            <text x={L - 6} y={y(top * f) + 3.5} textAnchor="end" fontSize={11} fill="currentColor" fillOpacity={0.65}>{moneyCompact(top * f)}</text>
          </g>
        ))}
        {ticks.map((k) => (
          <text key={k} x={x(k)} y={H - 7} textAnchor={k === 0 ? "start" : k === years.length - 1 ? "end" : "middle"} fontSize={11} fill="currentColor" fillOpacity={0.65}>{years[k].year}</text>
        ))}
        {at != null && <line x1={x(at)} x2={x(at)} y1={T} y2={H - B} stroke="currentColor" strokeOpacity={0.3} />}
        <path d={path(b)} fill="none" stroke={COLOR.b} strokeWidth={2} strokeLinejoin="round" />
        <path d={path(a)} fill="none" stroke={COLOR.a} strokeWidth={2} strokeLinejoin="round" />
        {at != null && [[b, COLOR.b] as const, [a, COLOR.a] as const].map(([v, c]) => <circle key={c} cx={x(at)} cy={y(v[at])} r={4.5} fill={c} stroke="#fff" strokeWidth={2} />)}
      </svg>
    </div>
  );
}

const TH = "px-1 py-1.5 sm:px-2 text-right text-[12px] font-semibold text-foreground/75";
const TD = "tabular px-1 sm:px-2 py-1.5 text-right text-[13px]";

export function SideBySide({ sides, first, second, note }: { sides: Side[]; first: string; second: string; note?: string }) {
  const { settings, updateSettings } = useStore();
  const [picked, setPicked] = useState<{ a?: string; b?: string }>({});
  const [metricId, setMetricId] = useState("rmd");
  const [who, setWho] = useState<View>("both");
  const [every, setEvery] = useState(false);
  const real = settings.realDollars;

  const find = (id: string | undefined, fallback: string) => sides.find((s) => s.id === id) ?? sides.find((s) => s.id === fallback);
  const a = find(picked.a, first) ?? sides[0];
  const b = find(picked.b, second) ?? sides.find((s) => s !== a) ?? sides[0];
  const metric = METRICS.find((m) => m.id === metricId)!;
  const couple = spouseIsReal(a.household) && spouseIsReal(b.household);
  const view: View = metric.perPerson && couple ? who : "both";
  const name = (w: "self" | "spouse") => a.household[w].label || (w === "self" ? "You" : "Spouse");

  const rows = useMemo(() => {
    const later = new Map(b.projection.rows.map((r) => [r.year, r]));
    return a.projection.rows.flatMap((r) => {
      const o = later.get(r.year);
      return o ? [{ a: r, b: o }] : [];
    });
  }, [a, b]);
  if (!rows.length) return null;

  const worth = (r: ProjectionRow, n: number) => (real ? n / r.inflationFactor : n);
  const value = (r: ProjectionRow) => worth(r, metric.of(r, view));
  const ages = (r: ProjectionRow) =>
    [r.selfAge > 0 ? r.selfAge : null, spouseIsReal(a.household) && r.spouseAge > 0 ? r.spouseAge : null].filter((x) => x != null).join(" / ");
  // This year, then every fifth birthday of the first person's, then the last year.
  const age0 = rows[0].a.year - a.household.self.birthYear;
  const key = rows.filter((_, i) => i === 0 || i === rows.length - 1 || (age0 + i) % 5 === 0);
  const shown = every ? rows : key;

  // The figures for the whole forecast.
  const life = (p: ProjectionResult) => {
    const pk = p.rows.reduce((m, r) => (worth(r, r.rmd) > worth(m, m.rmd) ? r : m), p.rows[0]);
    return {
      tax: real ? p.lifetimeTaxReal : p.lifetimeTax,
      irmaa: real ? p.lifetimeIrmaaReal : p.lifetimeIrmaa,
      conv: p.rows.reduce((t, r) => t + worth(r, r.conversion), 0),
      rmds: p.rows.reduce((t, r) => t + worth(r, r.rmd), 0),
      peak: worth(pk, pk.rmd),
      peakYear: pk.year,
      bracket: p.peakMarginalRate,
      left: real ? p.endingEstateAfterTaxReal : p.endingEstateAfterTax,
      short: p.rows.find((r) => r.shortfall)?.year ?? null,
    };
  };
  const la = life(a.projection);
  const lb = life(b.projection);
  const now = { a: rows[0].a, b: rows[0].b };

  const on = (side: Side, node: ReactNode) => <MathScope household={side.household} projection={side.projection} note={`Plan: ${side.label}`}>{node}</MathScope>;
  const line = (label: string, va: number, vb: number, opts: { t: Topic; year?: number; less?: boolean; note?: [string, string] }) => (
    <tr key={label} className="border-t border-border/60">
      <th scope="row" className="py-1.5 pr-2 text-left text-[13px] font-normal text-foreground/80">{label}</th>
      {([[a, va, 0], [b, vb, 1]] as const).map(([s, v, i]) => (
        <td key={i} className={TD}>
          {on(s, <M t={opts.t} year={opts.year}><Amount n={v} /></M>)}
          {opts.note && <span className="block text-[11px] text-foreground/60">{opts.note[i]}</span>}
        </td>
      ))}
      <td className={TD}><Diff n={va - vb} lessIsBetter={opts.less} /></td>
    </tr>
  );

  const more = (n: number, up: string, down: string) => `${money(Math.abs(n))} ${n > 0 ? up : down}`;
  const same = a === b || (Math.abs(la.tax - lb.tax) < 1 && Math.abs(la.left - lb.left) < 1 && Math.abs(la.peak - lb.peak) < 1);
  const select = (side: "a" | "b", cur: Side, label: string) => (
    <label className="min-w-0 flex-1 text-[12px] font-medium text-foreground/70">
      <span className="mb-1 flex items-center gap-1.5">
        <span aria-hidden className="h-2.5 w-2.5 rounded-full" style={{ background: COLOR[side] }} />
        {label}
      </span>
      <select
        value={cur.id}
        onChange={(e) => setPicked({ a: a.id, b: b.id, [side]: e.target.value })}
        className="w-full rounded-xl border border-border bg-card px-2.5 py-2 text-[14px] font-semibold text-foreground"
      >
        {sides.map((s) => (
          <option key={s.id} value={s.id}>{s.label}</option>
        ))}
      </select>
    </label>
  );
  const chip = (active: boolean) =>
    `press rounded-full border px-3 py-1.5 text-[13px] font-medium lg:py-1 lg:text-[12px] ${active ? "border-primary bg-primary/10 text-primary" : "border-border text-foreground/70"}`;
  const head = (firstCol: string) => (
    <thead>
      <tr>
        <th scope="col" className="py-1.5 pr-2 text-left text-[12px] font-semibold text-foreground/75">{firstCol}</th>
        <th scope="col" className={TH}>{a.label}</th>
        <th scope="col" className={TH}>{b.label}</th>
        <th scope="col" className={TH}>Difference</th>
      </tr>
    </thead>
  );

  return (
    <Card>
      <div className="flex items-end gap-2">
        {select("a", a, "Compare")}
        {select("b", b, "with")}
      </div>

      <p className="mt-3 rounded-xl bg-primary/[0.06] px-3 py-2.5 text-[14px] leading-relaxed">
        {same ? (
          a === b ? <>Pick two different options to see how they differ.</> : <>These two come out the same on tax, RMDs and what&apos;s left.</>
        ) : (
          <>
            <strong>{a.label}</strong>, next to <strong>{b.label}</strong>:{" "}
            {Math.abs(la.tax - lb.tax) < 1 ? "the same lifetime tax" : more(la.tax - lb.tax, "more in lifetime tax", "less in lifetime tax")},{" "}
            {Math.abs(la.peak - lb.peak) < 1 ? "the same largest RMD" : `a largest RMD that's ${more(la.peak - lb.peak, "bigger", "smaller")}`}, and{" "}
            {Math.abs(la.left - lb.left) < 1 ? "the same amount left for your family" : more(la.left - lb.left, "more left for your family", "less left for your family")}.
            {la.short && !lb.short ? <strong className="text-tax"> {a.label} runs short in {la.short}.</strong> : null}
            {lb.short && !la.short ? <strong className="text-tax"> {b.label} runs short in {lb.short}.</strong> : null}
          </>
        )}
      </p>
      {note && <p className="mt-1.5 text-[12px] text-foreground/65">{note}</p>}

      <div className="mt-3 flex items-center justify-between gap-2">
        <h3 className="text-[14px] font-semibold">The whole plan</h3>
        <button onClick={() => updateSettings({ realDollars: !real }, { quiet: true })} aria-pressed={real} className={chip(!!real)}>
          {real ? "✓ Today's dollars" : "Today's dollars"}
        </button>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full">
          {head("")}
          <tbody>
            {line(`Income tax in ${now.a.year}`, now.a.tax, now.b.tax, { t: "tax", year: now.a.year, less: true })}
            {line("Lifetime income tax", la.tax, lb.tax, { t: "lifetimeTax", less: true, note: [`top bracket ${percent(la.bracket, 0)}`, `top bracket ${percent(lb.bracket, 0)}`] })}
            {line("Lifetime Medicare surcharges", la.irmaa, lb.irmaa, { t: "medicareYears", less: true })}
            {line("Moved to Roth in all", la.conv, lb.conv, { t: "conversionYears" })}
            {line("RMDs in all", la.rmds, lb.rmds, { t: "rmdYears" })}
            {line("Largest RMD", la.peak, lb.peak, { t: "rmdYears", note: [la.peak > 0.5 ? `in ${la.peakYear}` : "", lb.peak > 0.5 ? `in ${lb.peakYear}` : ""] })}
            {line("Left for your family, after tax", la.left, lb.left, { t: "estate", less: false })}
          </tbody>
        </table>
      </div>

      <h3 className="mt-5 text-[14px] font-semibold">At each age</h3>
      <div role="group" aria-label="What to compare" className="mt-2 flex flex-wrap gap-1.5">
        {METRICS.map((m) => (
          <button key={m.id} onClick={() => setMetricId(m.id)} aria-pressed={m.id === metricId} className={chip(m.id === metricId)}>
            {m.label}
          </button>
        ))}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[12px] text-foreground/65">
        {metric.perPerson && couple && (
          <span role="group" aria-label="Whose numbers" className="inline-flex rounded-xl bg-foreground/[0.06] p-0.5">
            {(["both", "self", "spouse"] as View[]).map((v) => (
              <button key={v} onClick={() => setWho(v)} aria-pressed={who === v} className={`press rounded-[10px] px-3 py-1.5 text-[13px] font-semibold lg:py-1 ${who === v ? "bg-card text-primary shadow-sm" : "text-foreground/70"}`}>
                {v === "both" ? "Together" : name(v)}
              </button>
            ))}
          </span>
        )}
        <span>{metric.hint}</span>
      </div>
      <div className="mt-3">
        <TwoLines years={rows.map((r) => ({ year: r.a.year, age: `age ${ages(r.a)}` }))} a={rows.map((r) => value(r.a))} b={rows.map((r) => value(r.b))} names={[a.label, b.label]} />
      </div>
      <div className="mt-2 overflow-x-auto">
        <table className="w-full">
          {head(couple ? `Year · ${name("self")} / ${name("spouse")}` : "Year · age")}
          <tbody>
            {shown.map((r) => (
              <tr key={r.a.year} className="border-t border-border/60">
                <th scope="row" className="whitespace-nowrap py-1.5 pr-2 text-left text-[13px] font-normal">
                  <strong>{r.a.year}</strong> <span className="text-foreground/65">{ages(r.a)}</span>
                </th>
                {([[a, r.a, 0], [b, r.b, 1]] as const).map(([s, x, i]) => (
                  <td key={i} className={TD}>{value(x) > 0.5 ? on(s, <M t={metric.topic} year={x.year} who={view}><Amount n={value(x)} /></M>) : "—"}</td>
                ))}
                <td className={TD}><Diff n={value(r.a) - value(r.b)} lessIsBetter={metric.lessIsBetter} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <button onClick={() => setEvery(!every)} aria-expanded={every} className="press text-[13px] font-semibold text-primary">
          {every ? "Show key ages only" : `Show all ${rows.length} years`}
        </button>
        <span className="text-[11px] text-foreground/65">{real ? "In today's dollars." : "In each year's own dollars."} Click any number for its math.</span>
      </div>
    </Card>
  );
}
