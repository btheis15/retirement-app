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
import { rmdPool } from "@/lib/yearDetail";
import { GOV_PENSION_STATES, STATE_TAX } from "@/lib/tax/state";
import { formerBenefit, SURVIVOR_MIN_AGE } from "@/lib/socialSecurity";
import { DollarField, YearField } from "./inputs";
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

export function Choices<T>({ value, options, onPick, label }: { value: T | undefined; options: { v: T; text: string }[]; onPick: (v: T) => void; label: string }) {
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

// ─── Whose pension, and what kind ─────────────────────────────────────────────

export function PensionQuestions({ household: h, onChange }: { household: Household; onChange: Update }) {
  const st = h.state ?? "IL";
  if (h.pensionAnnual <= 0) return null;
  const gov = GOV_PENSION_STATES.includes(st);
  if (!gov && !spouseIsReal(h)) return null;
  return (
    <Box title="About the pension">
      {spouseIsReal(h) && (
        <>
          <p className="mt-1.5 text-[13px]">Whose pension is it?</p>
          <Choices
            label="Whose pension"
            value={h.pensionOwner}
            options={(["self", "spouse"] as const).map((w) => ({ v: w, text: nameOf(h, w) }))}
            onPick={(v) => onChange({ pensionOwner: v })}
          />
          {!h.pensionOwner && <p className="mt-1 text-[12px] text-foreground/65">Not answered yet, so state tax treats it as {poss(nameOf(h, "self"))}. If the owner outlives the other, all of it continues.</p>}
        </>
      )}
      {gov && (
        <>
          <p className="mt-2.5 text-[13px]">Is it from a government job, such as teaching, the police or the military?</p>
          <Choices
            label="Government pension"
            value={h.pensionGov}
            options={[
              { v: true, text: "Yes" },
              { v: false, text: "No" },
            ]}
            onPick={(v) => onChange({ pensionGov: v })}
          />
          <p className="mt-1 text-[12px] text-foreground/65">
            {h.pensionGov === undefined ? "Not answered yet, so the numbers assume no. " : ""}
            {STATE_TAX[st].name} taxes most government pensions less, or not at all.
          </p>
        </>
      )}
    </Box>
  );
}

// ─── A former or late spouse's Social Security ───────────────────────────────

export function FormerSpouseQuestion({ household: h, onChange }: { household: Household; onChange: Update }) {
  if (spouseIsReal(h)) return null;
  const p = h.self;
  const f = p.former;
  const year = new Date().getFullYear();
  const set = (x: Partial<NonNullable<typeof f>>) => onChange({ self: { ...p, former: { kind: "divorced", annual: 0, birthYear: p.birthYear, ...f, ...x } } });
  const b = f && f.annual > 0 ? formerBenefit(h) : null;
  return (
    <Box title="Were you married before?">
      <p className="mt-0.5 text-[12px] leading-snug text-foreground/65">
        You may be able to collect on a former spouse&apos;s record if the marriage lasted 10 years and you haven&apos;t
        remarried, or on a late spouse&apos;s record. It doesn&apos;t lower anyone else&apos;s check.
      </p>
      <Choices
        label="Former or late spouse"
        value={f?.kind}
        options={[
          { v: undefined, text: "Doesn't apply" },
          { v: "divorced" as const, text: "Divorced" },
          { v: "died" as const, text: "My spouse died" },
        ]}
        onPick={(v) => (v ? set({ kind: v }) : onChange({ self: { ...p, former: undefined } }))}
      />
      {f && (
        <div className="mt-3 space-y-3">
          <DollarField
            label="Their full-retirement benefit a month"
            hint="Social Security can tell you this amount: call 1-800-772-1213 or visit an office."
            value={f.annual / 12}
            onCommit={(v) => set({ annual: v * 12 })}
          />
          <label className="flex items-center justify-between gap-3 text-[13px]">
            <span>Their birth year</span>
            <YearField ariaLabel="Their birth year" className="max-w-32" min={year - 105} max={year - 40} value={f.birthYear} onChange={(v) => set({ birthYear: v })} />
          </label>
          {f.kind === "died" && (
            <label className="flex items-center justify-between gap-3 text-[13px]">
              <span>Start this benefit at</span>
              <select
                aria-label="Age the survivor benefit starts"
                className="field-focus rounded-xl border border-border bg-background/50 px-3 py-2 text-[14px] font-semibold outline-none"
                value={f.startAge ?? p.ssClaimAge}
                onChange={(e) => set({ startAge: Number(e.target.value) })}
              >
                {[...new Set([...Array.from({ length: 11 }, (_, i) => SURVIVOR_MIN_AGE + i), f.startAge ?? p.ssClaimAge])].sort((a, z) => a - z).map((a) => (
                  <option key={a} value={a}>
                    age {a}
                  </option>
                ))}
              </select>
            </label>
          )}
          {b && (
            <p className="rounded-xl bg-primary/5 px-3 py-2 text-[13px] leading-snug text-foreground/75">
              {b.annual > 0.5 ? (
                <>
                  Adds about <strong>{money(b.annual / 12)} a month</strong> to your own check, from {b.startYear}. It&apos;s in every year of
                  the plan, with its math under Social Security.
                </>
              ) : (
                <>Your own benefit is already larger, so this adds nothing.</>
              )}
            </p>
          )}
        </div>
      )}
      <Info q="How is it figured?" sources={[SOURCES.ssDivorced, SOURCES.ssSurvivor]}>
        Divorced: up to half of their full-retirement amount, less your own, paid once you claim and they&apos;re at least 62.
        Widowed: up to all of what they had, from age 60, reduced if you start before full retirement age. You can start one
        benefit and switch to the other later if it grows larger.
      </Info>
    </Box>
  );
}

// ─── Rules that depend on when and how an account was funded ─────────────────

/** After-tax money in an IRA, a new SIMPLE IRA, a new Roth. */
export function AccountHistoryQuestions({ account: a, household: h, onChange }: { account: Account; household: Household; onChange: (a: Account) => void }) {
  const year = new Date().getFullYear();
  const w: Who = a.owner === "spouse" && spouseIsReal(h) ? "spouse" : "self";
  const ira = bucketOf(a.kind) === "pretax" && rmdPool(a) === "ira";
  const early = earlyShare(h[w], year) > 0;
  return (
    <>
      {ira && (
        <div className="mt-3">
          <DollarField
            label="After-tax money in it, if any"
            hint="Only contributions you didn't deduct. Form 8606 with your tax return shows the total. It comes out tax-free, a little with each withdrawal. Most people have none."
            value={a.afterTax ?? 0}
            onCommit={(v) => onChange({ ...a, afterTax: v || undefined })}
          />
        </div>
      )}
      {a.kind === "simple_ira" && early && (
        <div className="mt-3">
          <div className="text-[13px] font-medium">When did money first go into this SIMPLE IRA?</div>
          <p className="mt-0.5 text-[12px] leading-snug text-foreground/65">In its first two years, taking money out before 59½ costs 25% instead of 10%.</p>
          <Choices
            label="SIMPLE IRA start year"
            value={a.simpleSince ?? 0}
            options={[
              { v: 0, text: "Over two years ago" },
              { v: year - 1, text: `In ${year - 1}` },
              { v: year, text: `In ${year}` },
            ]}
            onPick={(v) => onChange({ ...a, simpleSince: v || undefined })}
          />
        </div>
      )}
      {bucketOf(a.kind) === "roth" && (
        <div className="mt-3">
          <div className="text-[13px] font-medium">When was {poss(nameOf(h, w))} first Roth opened?</div>
          <p className="mt-0.5 text-[12px] leading-snug text-foreground/65">Growth is tax-free only once a first Roth is five years old, even after 59½.</p>
          <Choices
            label="First Roth year"
            value={a.rothSince ?? 0}
            options={[{ v: 0, text: `Before ${year - 4}` }, ...[4, 3, 2, 1, 0].map((k) => ({ v: year - k, text: String(year - k) }))]}
            onPick={(v) => onChange({ ...a, rothSince: v || undefined })}
          />
        </div>
      )}
    </>
  );
}
