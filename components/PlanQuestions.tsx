"use client";

/**
 * Short questions that only some households need. Each shows itself only when
 * its answer would change the numbers, and says what the numbers use until then.
 */
import { ReactNode } from "react";
import { Account, bucketOf, Household, spouseIsReal } from "@/lib/accounts";
import { earlyShare, penaltyFree, reaches59Half, ruleOf55Kind, Who } from "@/lib/earlyWithdrawal";
import { rmdStartAge, uniformLifetimeFactor } from "@/lib/tax/constants";
import { jointLifeFactor } from "@/lib/tax/jointLife";
import { SOURCES } from "@/lib/sources";
import { money } from "@/lib/format";
import { Info } from "./ui";

type Update = (p: Partial<Household>) => void;
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const nameOf = (h: Household, w: Who) => h[w].label || (w === "self" ? "You" : "Your spouse");
const poss = (n: string) => (n === "You" ? "your" : `${n}'s`);

function Box({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="mt-3 rounded-2xl border border-border bg-card p-3">
      <div className="text-[14px] font-semibold">{title}</div>
      {children}
    </div>
  );
}

function Choices<T>({ value, options, onPick, label }: { value: T | undefined; options: { v: T; text: string }[]; onPick: (v: T) => void; label: string }) {
  return (
    <div className="mt-2 flex flex-wrap gap-2" role="group" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.text}
          onClick={() => onPick(o.v)}
          aria-pressed={value === o.v}
          className={`press rounded-xl border px-3 py-1.5 text-[13px] font-semibold ${value === o.v ? "border-primary bg-primary/10 text-primary" : "border-border text-foreground/70"}`}
        >
          {o.text}
        </button>
      ))}
    </div>
  );
}

// ─── A spouse more than 10 years younger ─────────────────────────────────────

/** Whose RMDs the joint-life table could change (null = nobody's). */
export function jointTableOwner(h: Household): Who | null {
  if (!spouseIsReal(h)) return null;
  const w: Who = h.self.birthYear < h.spouse.birthYear ? "self" : "spouse";
  const other = w === "self" ? "spouse" : "self";
  if (h[other].birthYear - h[w].birthYear <= 10) return null;
  return h.accounts.some((a) => a.owner === w && bucketOf(a.kind) === "pretax" && a.balance > 0) ? w : null;
}

export function BeneficiaryQuestion({ household: h, onChange }: { household: Household; onChange: Update }) {
  const w = jointTableOwner(h);
  if (!w) return null;
  const other: Who = w === "self" ? "spouse" : "self";
  const p = h[w];
  const [n, o] = [nameOf(h, w), nameOf(h, other)];
  const year = Math.max(new Date().getFullYear(), p.birthYear + rmdStartAge(p.birthYear));
  const age = year - p.birthYear;
  const bal = 100_000;
  const [std, joint] = [bal / uniformLifetimeFactor(age), bal / jointLifeFactor(age, year - h[other].birthYear)];
  return (
    <Box title={`Is ${o === "You" ? "the other spouse" : o} the only beneficiary of ${poss(n)} retirement accounts?`}>
      <p className="mt-0.5 text-[12px] leading-snug text-foreground/65">
        With a spouse more than 10 years younger as the only beneficiary, the IRS lets {n === "You" ? "you" : n} take smaller
        required withdrawals. At {age}, each $100,000 means about {money(joint)} instead of {money(std)}.
      </p>
      <Choices
        label="Only beneficiary"
        value={p.spouseOnlyBeneficiary}
        options={[
          { v: true, text: "Yes, the only one" },
          { v: false, text: "No, or not sure" },
        ]}
        onPick={(v) => onChange({ [w]: { ...p, spouseOnlyBeneficiary: v } } as never)}
      />
      <p className="mt-2 text-[12px] text-foreground/65">
        {p.spouseOnlyBeneficiary === undefined ? "Not answered yet, so the numbers use the standard, larger amount. " : ""}
        The custodian can tell you who is named on each account.
      </p>
    </Box>
  );
}

// ─── Before 59½ ──────────────────────────────────────────────────────────────

const EXEMPT_HELP = "Yes if they left that job in or after the year they turned 55, or have another IRS exception.";

/** One account's question (null when it has none). */
export function EarlyAccountQuestion({ account: a, household: h, onChange }: { account: Account; household: Household; onChange: (a: Account) => void }) {
  const w: Who = a.owner === "spouse" && spouseIsReal(h) ? "spouse" : "self";
  if (earlyShare(h[w], new Date().getFullYear()) <= 0) return null;
  const b = bucketOf(a.kind);
  if (b === "roth")
    return (
      <div className="mt-3">
        <div className="text-[13px] font-medium">How much was put into {a.label || "this Roth"}?</div>
        <p className="mt-0.5 text-[12px] leading-snug text-foreground/65">
          Before 59½, what was put in comes out free. Growth taken early is taxed, plus 10%.
          {a.rothPutIn === undefined ? " Not entered yet, so the numbers treat all of it as growth." : ""}
        </p>
        <label className="field-focus mt-1.5 inline-flex items-center gap-1 rounded-xl border border-border bg-background/50 px-3 py-1.5">
          <span className="text-foreground/65">$</span>
          <input
            inputMode="numeric"
            aria-label={`Total contributions to ${a.label || "this Roth"}`}
            placeholder="0"
            value={a.rothPutIn === undefined ? "" : Math.round(a.rothPutIn).toLocaleString("en-US")}
            onChange={(e) => {
              const digits = e.target.value.replace(/[^0-9]/g, "");
              onChange({ ...a, rothPutIn: digits ? Number(digits) : undefined });
            }}
            className="tabular w-28 bg-transparent text-right font-semibold outline-none"
          />
        </label>
      </div>
    );
  if (b !== "pretax" || a.kind === "govt_457b") return null;
  return (
    <div className="mt-3">
      <div className="text-[13px] font-medium">Can {a.label || "this account"} be used before 59½ without the 10% penalty?</div>
      <p className="mt-0.5 text-[12px] leading-snug text-foreground/65">
        {ruleOf55Kind(a) ? EXEMPT_HELP : "Usually no for an IRA. Yes only with an IRS exception, such as disability or a set 72(t) payment schedule."}
        {a.noEarlyPenalty === undefined ? " Not answered yet, so the numbers count the penalty." : ""}
      </p>
      <Choices
        label="No early-withdrawal penalty"
        value={a.noEarlyPenalty}
        options={[
          { v: true, text: "Yes" },
          { v: false, text: "No" },
        ]}
        onPick={(v) => onChange({ ...a, noEarlyPenalty: v })}
      />
    </div>
  );
}

export function EarlyMoneyQuestions({ household: h, onAccount }: { household: Household; onAccount: (a: Account) => void }) {
  const year = new Date().getFullYear();
  const people = (["self", "spouse"] as const).filter(
    (w) => (w === "self" || spouseIsReal(h)) && earlyShare(h[w], year) > 0 && h.accounts.some((a) => a.owner === w && bucketOf(a.kind) !== "taxable" && a.balance > 0),
  );
  if (!people.length) return null;
  return (
    <Box title="Taking retirement money before 59½">
      <p className="mt-0.5 text-[12px] leading-snug text-foreground/65">
        {people
          .map((w) => {
            const at = reaches59Half(h[w]);
            return `${nameOf(h, w)} ${nameOf(h, w) === "You" ? "reach" : "reaches"} 59½ in ${MONTHS[at.month - 1]} ${at.year}${h[w].birthMonth ? "" : " (assuming a June birthday)"}`;
          })
          .join("; ")}
        . Until then the IRS adds 10% to most withdrawals from retirement accounts. The plan counts that, and uses
        penalty-free money first.
      </p>
      {h.accounts
        .filter((a) => people.includes(a.owner) && a.balance > 0 && (bucketOf(a.kind) === "roth" || ruleOf55Kind(a)))
        .map((a) => (
          <EarlyAccountQuestion key={a.id} account={a} household={h} onChange={onAccount} />
        ))}
      {h.accounts.some((a) => people.includes(a.owner) && a.balance > 0 && a.kind === "govt_457b" && penaltyFree(a)) && (
        <p className="mt-2 text-[12px] text-foreground/65">A government 457(b) never has this penalty, so there is nothing to answer for it.</p>
      )}
      <div className="mt-2">
        <Info q="Which exceptions are there?" sources={[SOURCES.earlyWithdrawal]}>
          The common ones: leaving the job that sponsors a 401(k), 403(b) or TSP in or after the year you turn 55 (it stops
          counting if you roll the money into an IRA); total disability; and a fixed schedule of payments called 72(t).
          Moving money to a Roth isn&apos;t penalized, but converted money taken out within five years, before 59½, is.
        </Info>
      </div>
    </Box>
  );
}

// ─── The pension after one of you passes ─────────────────────────────────────

export const hasSurvivorPension = (h: Household) =>
  spouseIsReal(h) && (h.pensionAnnual > 0 || (h.otherIncome ?? []).some((s) => s.kind === "annuity" && s.annual > 0));

export function PensionSurvivorQuestion({ household: h, onChange }: { household: Household; onChange: Update }) {
  if (!hasSurvivorPension(h)) return null;
  const v = h.pensionSurvivorShare;
  return (
    <Box title="After one of you passes, how much of the pension keeps coming?">
      <p className="mt-0.5 text-[12px] leading-snug text-foreground/65">
        It depends on whose pension it is and the option picked when it started. The plan administrator&apos;s letter says which.
      </p>
      <Choices
        label="Share of the pension that continues"
        value={v}
        options={[1, 0.75, 0.5, 0].map((x) => ({ v: x, text: x === 1 ? "All of it" : x === 0 ? "None" : `${x * 100}%` }))}
        onPick={(x) => onChange({ pensionSurvivorShare: x })}
      />
      {v === undefined && <p className="mt-2 text-[12px] text-foreground/65">Not answered yet, so the numbers assume all of it continues.</p>}
    </Box>
  );
}
