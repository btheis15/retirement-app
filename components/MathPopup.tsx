"use client";

/**
 * "See the math": any number wrapped in <M> opens a pop-up with the full
 * breakdown behind it (lib/breakdown). One pop-up for the whole app, so it looks
 * and works the same everywhere, and from any number you can move to the others:
 * another topic, another year, or just one spouse's part.
 *
 *   <MathScope household={h} projection={p} detail={thisYear}> … </MathScope>
 *   <M t="tax">{money(tax)}</M>          a number of the scope's plan
 *   <M b={() => oddsBreakdown(…)}>…</M>  a number with its own breakdown
 */

import { createContext, ReactNode, useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Household, spouseIsReal } from "@/lib/accounts";
import {
  Breakdown,
  Cell,
  LifeTopic,
  lifeBreakdown,
  Part,
  savingsBreakdown,
  Topic,
  TOPIC_LABEL,
  View,
  YEAR_TOPICS,
  yearBreakdown,
  YearTopic,
} from "@/lib/breakdown";
import { money } from "@/lib/format";
import { ProjectionResult, yearDetailOf } from "@/lib/projection";
import type { YearPlan } from "@/lib/optimizer";
import type { YearDetail } from "@/lib/yearDetail";
import { useStore } from "@/components/HouseholdProvider";

const LIFE: LifeTopic[] = ["rmdYears", "conversionYears", "lifetimeTax", "medicareYears", "estate"];
const isYear = (t: Topic): t is YearTopic => (YEAR_TOPICS as string[]).includes(t);

interface Scope {
  household: Household;
  projection: ProjectionResult | null;
  /** This year's own plan (else the forecast's first year). */
  detail: YearDetail | null;
  heirTaxRate: number;
  /** Which plan these numbers are, when it isn't the user's whole plan. */
  note?: string;
}
type Request = { scope: Scope; topic: Topic; year?: number; view?: View } | { custom: Breakdown };

const ScopeContext = createContext<Scope | null>(null);
const OpenContext = createContext<((r: Request) => void) | null>(null);

/** Hosts the pop-up. Mounted once, around the whole app. */
export function MathProvider({ children }: { children: ReactNode }) {
  const [req, setReq] = useState<Request | null>(null);
  const from = useRef<HTMLElement | null>(null);
  const open = useCallback((r: Request) => {
    from.current = document.activeElement as HTMLElement | null;
    setReq(r);
  }, []);
  const close = useCallback(() => {
    setReq(null);
    from.current?.focus?.();
  }, []);
  return (
    <OpenContext.Provider value={open}>
      {children}
      {req && createPortal(<Dialog req={req} onClose={close} />, document.body)}
    </OpenContext.Provider>
  );
}

/** Says which plan the numbers inside belong to. */
export function MathScope({ household, projection = null, plan = null, note, children }: { household: Household; projection?: ProjectionResult | null; plan?: YearPlan | null; note?: string; children: ReactNode }) {
  const { settings } = useStore();
  const spent = settings.dividendMode === "spend";
  const scope = useMemo<Scope>(
    () => ({ household, projection, detail: plan ? yearDetailOf(household, plan, { dividendsSpent: spent }) : null, heirTaxRate: settings.heirTaxRate, note }),
    [household, projection, plan, spent, settings.heirTaxRate, note],
  );
  return <ScopeContext.Provider value={scope}>{children}</ScopeContext.Provider>;
}

type MProps = {
  children: ReactNode;
  /** A topic of the plan in scope… */
  t?: Topic;
  /** …for one year (default: this year), and one person. */
  year?: number;
  who?: View;
  /** …or this number's own breakdown. */
  b?: () => Breakdown;
  className?: string;
};

function useOpener({ t, year, who, b }: Omit<MProps, "children" | "className">): (() => void) | null {
  const open = useContext(OpenContext);
  const scope = useContext(ScopeContext);
  if (!open) return null;
  if (b) return () => open({ custom: b() });
  if (!t || !scope) return null;
  if (isYear(t) && !scope.detail && !scope.projection?.rows[0]?.detail) return null;
  if (!isYear(t) && t !== "savings" && !scope.projection) return null;
  return () => open({ scope, topic: t, year, view: who });
}

/** A number you can click to see its full math. */
export function M({ children, className = "", ...x }: MProps) {
  const go = useOpener(x);
  if (!go) return <>{children}</>;
  return (
    <button
      type="button"
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        go();
      }}
      title="See the math"
      aria-haspopup="dialog"
      className={`math-num ${className}`}
    >
      {children}
    </button>
  );
}

/** A small "see the math" button, for places where the number itself can't be one. */
export function SeeMath({ children = "See the math", className = "", ...x }: Omit<MProps, "children"> & { children?: ReactNode }) {
  const go = useOpener(x);
  if (!go) return null;
  return (
    <button
      type="button"
      onClick={go}
      aria-haspopup="dialog"
      className={`press inline-flex min-h-[36px] items-center gap-1 rounded-full border border-primary/30 bg-card px-3 py-1 text-[13px] font-semibold text-primary lg:min-h-0 lg:px-2.5 lg:py-0.5 lg:text-[12px] print:hidden ${className}`}
    >
      {children}
    </button>
  );
}

/** A row of "see the math" buttons for the numbers on a screen. */
export function MathBar({ topics, label = "See the full math:", className = "" }: { topics: Topic[]; label?: string; className?: string }) {
  const scope = useContext(ScopeContext);
  const open = useContext(OpenContext);
  if (!open || !scope) return null;
  return (
    <div className={`flex flex-wrap items-center gap-1.5 print:hidden ${className}`}>
      <span className="text-[12px] text-foreground/70">{label}</span>
      {topics.map((t) => (
        <SeeMath key={t} t={t}>{TOPIC_LABEL[t]}</SeeMath>
      ))}
    </div>
  );
}

/** Exactly which accounts an amount comes from, whose they are, and how much each. */
export function AccountAmounts({ rows, className = "" }: { rows: { label: string; owner: string; amount: number; note?: string }[]; className?: string }) {
  return (
    <ul className={`mt-1.5 divide-y divide-border/60 rounded-xl border border-border bg-background/60 text-[13px] ${className}`}>
      {rows.map((r, i) => (
        <li key={i} className="flex items-baseline justify-between gap-3 px-2.5 py-1.5">
          <span className="min-w-0">
            <span className="font-medium">{r.label}</span>
            {r.owner && r.owner !== "You" && <span className="text-foreground/65"> · {r.owner}</span>}
            {r.note && <span className="block text-[12px] leading-snug text-foreground/65">{r.note}</span>}
          </span>
          <span className="tabular shrink-0 font-semibold">{money(r.amount)}</span>
        </li>
      ))}
    </ul>
  );
}

// ─── The pop-up ──────────────────────────────────────────────────────────────

function Dialog({ req, onClose }: { req: Request; onClose: () => void }) {
  const titleId = useId();
  const panel = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const scope = "scope" in req ? req.scope : null;
  const [topic, setTopic] = useState<Topic | null>("scope" in req ? req.topic : null);
  const [view, setView] = useState<View>(("scope" in req && req.view) || "both");
  const thisYear = scope?.detail?.year ?? scope?.projection?.rows[0]?.year ?? 0;
  const [year, setYear] = useState(("scope" in req && req.year) || thisYear);

  useEffect(() => {
    const before = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    panel.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
      if (e.key === "Tab" && panel.current) {
        const all = [...panel.current.querySelectorAll<HTMLElement>("button, select, a[href], [tabindex='0']")].filter((x) => x.offsetParent);
        if (!all.length) return;
        const first = all[0];
        const last = all[all.length - 1];
        const at = document.activeElement;
        if (e.shiftKey && (at === first || at === panel.current)) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && at === last) { e.preventDefault(); first.focus(); }
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.body.style.overflow = before;
      document.removeEventListener("keydown", onKey, true);
    };
  }, [onClose]);
  useEffect(() => {
    body.current?.scrollTo({ top: 0 });
  }, [topic, view, year]);

  const rows = scope?.projection?.rows.filter((r) => r.detail) ?? [];
  const detail = scope ? (year === scope.detail?.year ? scope.detail : (rows.find((r) => r.year === year)?.detail ?? scope.detail)) : null;
  const shown: Breakdown | null = useMemo(() => {
    if ("custom" in req) return req.custom;
    if (!topic) return null;
    if (topic === "savings") return savingsBreakdown(req.scope.household, view);
    if (isYear(topic)) return detail ? yearBreakdown(topic, detail, req.scope.household, view) : null;
    return req.scope.projection ? lifeBreakdown(topic, req.scope.projection, req.scope.household, req.scope.heirTaxRate, view) : null;
  }, [req, topic, view, detail]);
  if (!shown) return null;

  const later = !!topic && isYear(topic) && !!detail && year > thisYear;
  const couple = !!scope && spouseIsReal(scope.household);
  const name = (v: View) => (v === "both" ? "Together" : scope?.household[v].label || (v === "self" ? "You" : "Spouse"));
  const years = [...new Set([...(scope?.detail ? [scope.detail.year] : []), ...rows.map((r) => r.year)])].sort();
  const life = scope?.projection ? LIFE : [];
  const tab = (t: Topic) => (
    <button
      key={t}
      type="button"
      onClick={() => setTopic(t)}
      aria-current={t === topic ? "true" : undefined}
      className={`press shrink-0 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-left text-[13px] lg:whitespace-normal ${t === topic ? "bg-primary/10 font-semibold text-primary" : "text-foreground/75"}`}
    >
      {TOPIC_LABEL[t]}
    </button>
  );
  const heading = "mt-2 hidden px-2.5 text-[10px] font-semibold uppercase tracking-wide text-foreground/60 first:mt-0 lg:block";
  return (
    <div className="fixed inset-0 z-[80] flex items-end justify-center print:hidden lg:items-center lg:p-6">
      <div className="scrim-in absolute inset-0 bg-black/45" onClick={onClose} aria-hidden />
      <div
        ref={panel}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-math-popup
        className={`sheet-panel relative flex max-h-[92%] w-full flex-col overflow-hidden rounded-t-3xl bg-card shadow-2xl outline-none lg:max-h-full lg:rounded-2xl ${scope ? "lg:h-[44rem] lg:max-w-5xl" : "lg:max-w-2xl"}`}
      >
        <div className="flex items-start justify-between gap-3 border-b border-border px-4 pb-2.5 pt-3.5">
          <div className="min-w-0">
            <h2 id={titleId} className="text-[17px] font-bold leading-snug">
              {shown.title}
              {couple && view !== "both" && <span className="font-semibold text-primary">: {name(view)}</span>}
            </h2>
            {shown.value != null && <div className="tabular text-[22px] font-bold leading-tight text-primary">{money(shown.value)}</div>}
            {later && shown.value != null && (
              <div className="text-[12px] text-foreground/70">
                in {year} dollars, about <strong className="tabular">{money(shown.value / detail!.plan.inflationFactor)}</strong>{" "}in today&apos;s dollars
              </div>
            )}
            {scope?.note && <p className="text-[12px] leading-snug text-foreground/70">{scope.note}</p>}
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="press -mr-1.5 -mt-1 flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[22px] text-foreground/65">
            ×
          </button>
        </div>
        {scope && topic && (couple || (isYear(topic) && years.length > 1)) && (
          <div className="flex flex-wrap items-center gap-2 border-b border-border/60 px-4 py-2">
            {couple && (
              <div role="group" aria-label="Whose numbers" className="inline-flex rounded-xl bg-foreground/[0.06] p-0.5">
                {(["both", "self", "spouse"] as View[]).map((v) => (
                  <button
                    key={v}
                    type="button"
                    onClick={() => setView(v)}
                    aria-pressed={view === v}
                    className={`press rounded-[10px] px-3 py-1.5 text-[13px] font-semibold lg:py-1 ${view === v ? "bg-card text-primary shadow-sm" : "text-foreground/70"}`}
                  >
                    {name(v)}
                  </button>
                ))}
              </div>
            )}
            {isYear(topic) && years.length > 1 && (
              <div className="flex items-center gap-1">
                <button type="button" aria-label="Year before" disabled={year <= years[0]} onClick={() => setYear(year - 1)} className="press flex h-9 w-9 items-center justify-center rounded-full text-primary disabled:opacity-30 lg:h-7 lg:w-7">‹</button>
                <select aria-label="Year" value={year} onChange={(e) => setYear(Number(e.target.value))} className="rounded-lg border border-border bg-card px-2 py-1 text-[13px] font-semibold max-lg:text-[16px]">
                  {years.map((y) => <option key={y} value={y}>{y}</option>)}
                </select>
                <button type="button" aria-label="Year after" disabled={year >= years[years.length - 1]} onClick={() => setYear(year + 1)} className="press flex h-9 w-9 items-center justify-center rounded-full text-primary disabled:opacity-30 lg:h-7 lg:w-7">›</button>
              </div>
            )}
          </div>
        )}
        <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
          {scope && (
            <nav aria-label="Other numbers" className="order-last flex shrink-0 gap-1 overflow-x-auto border-t border-border/60 px-2 py-2 lg:order-first lg:w-52 lg:flex-col lg:overflow-y-auto lg:border-r lg:border-t-0">
              <span className={heading}>One year</span>
              {YEAR_TOPICS.map(tab)}
              {life.length > 0 && <span className={heading}>Across the years</span>}
              {life.map(tab)}
              <span className={heading}>Today</span>
              {tab("savings")}
            </nav>
          )}
          <div ref={body} className="min-w-0 flex-1 overflow-y-auto overscroll-contain px-4 py-3" tabIndex={0} role="region" aria-label="The math">
            <div className="space-y-4">
              {shown.parts.map((p, i) => <PartView key={i} p={p} />)}
            </div>
            <p className="mt-4 text-[11px] leading-relaxed text-foreground/60">Rounded to the dollar, so a sum can look $1 off. Estimates, not tax advice.</p>
          </div>
        </div>
      </div>
    </div>
  );
}

const cell = (c: Cell) => (typeof c === "number" ? (Math.abs(c) < 0.5 ? "—" : c < 0 ? `−${money(-c)}` : money(c)) : (c ?? ""));

export function PartView({ p }: { p: Part }) {
  const lines = p.lines?.filter((l, i) => l.by != null || typeof l.value !== "number" || Math.abs(l.value) > 0.5 || (i === 0 && p.lines!.length <= 2)) ?? [];
  return (
    <section>
      {p.title && <h3 className="text-[14px] font-semibold">{p.title}</h3>}
      {p.text && <p className="mt-0.5 text-[13px] leading-relaxed text-foreground/80">{p.text}</p>}
      {(lines.length > 0 || p.result) && (
        <div className="tabular mt-1.5 max-w-xl text-[13px]">
          {lines.map((l, i) => (
            <div key={i} className="flex items-baseline gap-2 py-[3px]">
              <span className="w-3 shrink-0 text-center text-foreground/55">{i === 0 && l.sign === "+" ? "" : l.sign}</span>
              <span className="min-w-0 flex-1 text-foreground/80">{l.label}</span>
              <span className="shrink-0 text-right">{typeof l.value === "number" ? money(l.value) : l.value}</span>
            </div>
          ))}
          {p.result && (
            <div className="flex items-baseline gap-2 border-t border-border py-1 font-semibold">
              <span className="w-3 shrink-0 text-center">=</span>
              <span className="min-w-0 flex-1">{p.result.label}</span>
              <span className="shrink-0 text-right">{money(p.result.value)}</span>
            </div>
          )}
        </div>
      )}
      {p.table && <PartTable t={p.table} />}
      {p.note && <p className="mt-1 text-[12px] leading-relaxed text-foreground/65">{p.note}</p>}
    </section>
  );
}

function PartTable({ t }: { t: NonNullable<Part["table"]> }) {
  // A column of words reads left; a column of numbers lines up right.
  const words = t.head.map((_, i) => i === 0 || t.rows.some((r) => typeof r[i] === "string" && /[a-z]{3}/i.test(r[i] as string)));
  const align = (i: number) => (words[i] ? "text-left" : "text-right whitespace-nowrap");
  return (
    <div className="mt-1.5 overflow-x-auto rounded-xl border border-border">
      <table className="tabular w-full text-[13px]">
        <thead>
          <tr className="bg-foreground/[0.03] text-[11px] text-foreground/70">
            {t.head.map((h, i) => <th key={i} scope="col" className={`px-2.5 py-1.5 font-semibold ${align(i)}`}>{h}</th>)}
          </tr>
        </thead>
        <tbody>
          {t.rows.map((r, i) => (
            <tr key={i} className="border-t border-border/60">
              {r.map((c, j) => <td key={j} className={`px-2.5 py-1.5 ${align(j)} ${j === 0 ? "min-w-[7rem]" : ""}`}>{cell(c)}</td>)}
            </tr>
          ))}
          {t.total && (
            <tr className="border-t border-border font-semibold">
              {t.total.map((c, j) => <td key={j} className={`px-2.5 py-1.5 ${align(j)}`}>{cell(c)}</td>)}
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
