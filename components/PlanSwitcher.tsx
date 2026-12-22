"use client";

/** Everything for having more than one plan: the picker shown on every page, the
 *  "Your plans" card on the Accounts tab, and the scope that starts a page fresh
 *  when a different plan comes on screen. */

import { Fragment, ReactNode, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useStore } from "@/components/HouseholdProvider";
import { Card, Pill, SectionTitle } from "@/components/ui";
import { ConfirmTapButton } from "@/components/inputs";
import { sumBuckets } from "@/lib/accounts";
import { moneyCompact } from "@/lib/format";

/** Remounts the page when another plan is picked, so half-finished edits, open
 *  sheets and running simulations never carry from one plan to another. */
export function PlanScope({ children }: { children: ReactNode }) {
  const { switches } = useStore();
  return <Fragment key={switches}>{children}</Fragment>;
}

export function PlanSwitcher({ className = "" }: { className?: string }) {
  const { ready, plans, planKey, planName, selectPlan, createPlan } = useStore();
  const router = useRouter();
  if (!ready) return <div className={`h-9 ${className}`} />;
  return (
    <label className={`block min-w-0 print:hidden ${className}`}>
      <span className="sr-only">Plan on screen</span>
      <select
        value={planKey}
        title={`Plan on screen: ${planName}`}
        onChange={(e) => {
          const v = e.target.value;
          if (v === "+copy") createPlan("copy");
          else if (v === "+blank") createPlan("blank");
          else if (v !== "+manage") return selectPlan(v);
          router.push("/accounts");
        }}
        className="field-focus h-9 w-full min-w-0 truncate rounded-xl border border-primary/30 bg-card px-2.5 text-[13px] font-semibold text-primary outline-none"
      >
        <optgroup label="Your plans">
          {plans.map((p) => (
            <option key={p.id} value={p.id}>{p.name}</option>
          ))}
        </optgroup>
        <optgroup label="Sample">
          <option value="demo">Example household</option>
        </optgroup>
        <optgroup label="More">
          <option value="+copy">＋ Copy the plan on screen</option>
          <option value="+blank">＋ New blank plan</option>
          <option value="+manage">Rename or delete plans…</option>
        </optgroup>
      </select>
    </label>
  );
}

function NameField({ id, name }: { id: string; name: string }) {
  const { renamePlan } = useStore();
  const [draft, setDraft] = useState(name);
  useEffect(() => setDraft(name), [name]);
  return (
    <input
      value={draft}
      maxLength={60}
      aria-label={`Name of ${name}`}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => (draft.trim() && draft.trim() !== name ? renamePlan(id, draft) : setDraft(name))}
      onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
      className="field-focus w-full min-w-0 rounded-lg border border-border bg-background/50 px-2 py-1 text-base font-semibold outline-none focus:border-primary lg:text-[14px]"
    />
  );
}

export function PlansCard() {
  const { plans, planKey, selectPlan, createPlan, deletePlan } = useStore();
  const btn = "press rounded-xl border border-primary/30 bg-primary/5 px-3 py-1.5 text-[13px] font-semibold text-primary";
  return (
    <>
      <SectionTitle>Your plans</SectionTitle>
      <Card>
        <p className="mb-2 text-[12px] leading-relaxed text-foreground/65">
          Make as many as you like to try things out. Each plan has its own people, accounts, settings and choices, so changing
          one never changes another. Click a name to rename it.
        </p>
        <ul className="divide-y divide-border/60">
          {plans.map((p) => {
            const on = p.id === planKey;
            const total = sumBuckets(p.household.accounts).total;
            return (
              <li key={p.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5">
                <span className="min-w-[10rem] flex-1"><NameField id={p.id} name={p.name} /></span>
                <span className="tabular text-[12px] text-foreground/65">
                  {p.household.accounts.length ? `${moneyCompact(total)} in ${p.household.accounts.length} account${p.household.accounts.length === 1 ? "" : "s"}` : "No accounts yet"}
                </span>
                {on ? (
                  <Pill tone="gain">✓ On screen</Pill>
                ) : (
                  <button onClick={() => selectPlan(p.id)} className="press px-1 text-[13px] font-semibold text-primary">Open</button>
                )}
                <ConfirmTapButton label="Delete" confirmLabel="Really delete? Tap again" onConfirm={() => deletePlan(p.id)} className="text-[12px] text-tax/80" />
              </li>
            );
          })}
          <li className="flex items-center gap-3 py-1.5">
            <span className="flex-1 px-2 text-[14px] font-semibold text-foreground/75">Example household</span>
            {planKey === "demo" ? (
              <Pill tone="gain">✓ On screen</Pill>
            ) : (
              <button onClick={() => selectPlan("demo")} className="press px-1 text-[13px] font-semibold text-primary">Open</button>
            )}
          </li>
        </ul>
        <div className="mt-2 flex flex-wrap gap-2">
          <button onClick={() => createPlan("copy")} className={btn}>＋ Copy the plan on screen</button>
          <button onClick={() => createPlan("blank")} className={btn}>＋ New blank plan</button>
        </div>
      </Card>
    </>
  );
}
