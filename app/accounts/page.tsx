"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { M, MathBar, MathScope } from "@/components/MathPopup";
import { projectLifetime } from "@/lib/projection";
import { activeAssumptions } from "@/lib/planContext";
import { PlansCard } from "@/components/PlanSwitcher";
import { AccountHistoryQuestions, BeneficiaryQuestion, EarlyAccountQuestion } from "@/components/PlanQuestions";
import { useStore } from "@/components/HouseholdProvider";
import { Card, PageTitle, SectionTitle, Pill, Disclaimer, AdjustLink, Collapsible } from "@/components/ui";
import { money, moneyCompact } from "@/lib/format";
import { STATE_TAX } from "@/lib/tax/state";
import {
  Account,
  AccountKind,
  ACCOUNT_KIND_META,
  HOLDING_TYPE_LABEL,
  Holding,
  HoldingType,
  bucketOf,
  sumBuckets,
  holdingValue,
  syncAccountFromHoldings,
  defaultRetirementYear,
  wageForYear,
  otherIncomeForYear,
  spouseIsReal,
} from "@/lib/accounts";
import { holdingDps, holdingDivGrowth, dividendKind, holdingDividendKind, holdingLtCapGainDistPerShare, holdingStCapGainDistPerShare } from "@/lib/dividends";
import { ImportHoldingsSheet } from "@/components/ImportHoldings";
import { AdjustSheet, AdjustPrefill } from "@/components/AdjustSheet";
import { YearField, ConfirmTapButton, useUndo, UndoSnackbar } from "@/components/inputs";
import { parseTickerSharesList } from "@/lib/importHoldings";
import { rmdStartAge } from "@/lib/tax/constants";
import { fullBenefit, fullRetirementAge, ssBenefitFactor } from "@/lib/socialSecurity";
import { searchTickers, getSeries, latestPrices, assetTypeLabel, SearchResult } from "@/lib/prices";
import { PortfolioCard } from "@/components/PortfolioCard";
import { DataVaultCard } from "@/components/DataVaultCard";

const KIND_OPTIONS: AccountKind[] = [
  "rollover_401k",
  "traditional_401k",
  "traditional_ira",
  "traditional_403b",
  "govt_457b",
  "tsp_traditional",
  "sep_ira",
  "simple_ira",
  "solo_401k",
  "roth_ira",
  "roth_401k",
  "roth_403b",
  "tsp_roth",
  "brokerage",
  "cash",
];

/** Friendly age label, e.g. 67 → "67", 66.667 → "66 yr 8 mo". */
function fmtAge(years: number): string {
  const whole = Math.floor(years);
  const months = Math.round((years - whole) * 12);
  return months === 0 ? `${whole}` : `${whole} yr ${months} mo`;
}

export default function AccountsPage() {
  const { ready, mode, household, settings, updateHousehold, upsertAccount, removeAccount, setMode, newExample, resetOwn } = useStore();
  const [editing, setEditing] = useState<Account | null>(null);
  // Which import flow is open: "__new__" = the multi-account file flow, an
  // account id = "update this account from a fresh CSV".
  const [importing, setImporting] = useState<string | null>(null);
  // "± Adjust" — record a real withdrawal/deposit/move so balances track reality.
  const [adjusting, setAdjusting] = useState<AdjustPrefill | null>(null);

  const proj = useMemo(() => (ready ? projectLifetime(household, activeAssumptions(settings)) : null), [ready, household, settings]);

  if (!ready) return <div className="h-screen" />;

  const couple = spouseIsReal(household);
  const nameOf = (w: "self" | "spouse") => household[w].label || (w === "self" ? "You" : "Spouse");

  const buckets = sumBuckets(household.accounts);
  const thisYear = new Date().getFullYear();

  const num = (v: string) => Math.max(0, Number(v.replace(/[^0-9.]/g, "")) || 0);

  return (
    <MathScope household={household} projection={proj}>
    <div>
      <PageTitle title="Your accounts" subtitle="What you have, and whose it is. Everything stays on this device." />

      {mode === "demo" && (
        <Card className="border-accent/30 bg-accent/5">
          <p className="text-sm text-foreground/75">
            You&apos;re viewing a <strong>{moneyCompact(buckets.total)} sample household</strong>. Changing its accounts
            starts a plan of your own from it (the example and your other plans stay as they are).
          </p>
          <p className="mt-1 text-[12px] text-foreground/65">
            🎲 <strong>New example</strong> rolls a fresh random household ($5M–$10M) — a different account mix,
            Social Security claim ages, and spending — so you can see how the planner behaves across many situations.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              onClick={newExample}
              className="press rounded-xl border border-primary px-4 py-2 text-sm font-semibold text-primary"
            >
              🎲 New example
            </button>
            <button
              onClick={() => setMode("own")}
              className="press rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-white"
            >
              Use my own numbers
            </button>
          </div>
        </Card>
      )}

      {/* Live portfolio value (shows once you have holdings with tickers) */}
      <PortfolioCard />

      {/* Accounts */}
      <SectionTitle hint={money(buckets.total)}>Accounts</SectionTitle>
      {couple && household.accounts.length > 0 && (
        <p className="-mt-1 mb-2 text-[12px] leading-relaxed text-foreground/65">
          Each account belongs to one person, and its RMDs run on that person&apos;s age.{" "}
          {(["self", "spouse"] as const).map((w, i) => {
            const own = sumBuckets(household.accounts.filter((a) => a.owner === w));
            return (
              <span key={w}>
                {i > 0 && " · "}
                <strong>{nameOf(w)}</strong>: <M t="savings" who={w}>{moneyCompact(own.total)}</M> ({moneyCompact(own.pretax)} pre-tax, RMDs from age{" "}
                {rmdStartAge(household[w].birthYear)})
              </span>
            );
          })}
        </p>
      )}
      {household.accounts.length > 0 && <MathBar topics={["savings", "rmdYears", "conversionYears", "accounts"]} label="What each account owes and does:" className="mb-2" />}
      <div className="space-y-2">
        {household.accounts.map((a) => (
          <AccountRow
            key={a.id}
            account={a}
            ownerName={couple ? nameOf(a.owner) : undefined}
            onEdit={() => setEditing(a)}
            onRemove={() => removeAccount(a.id)}
            onUpdateCsv={() => setImporting(a.id)}
            onAdjust={() => setAdjusting({ kind: "withdraw", accountId: a.id })}
          />
        ))}
      </div>

      <button
        onClick={() =>
          setEditing({ id: `a${Date.now()}`, label: "", kind: "traditional_ira", owner: "self", balance: 0 })
        }
        className="press mt-3 w-full rounded-2xl border-2 border-dashed border-border py-3 text-sm font-medium text-primary"
      >
        + Add an account
      </button>

      <button
        onClick={() => setImporting("__new__")}
        className="press mt-2 w-full rounded-2xl border-2 border-dashed border-border py-3 text-sm font-medium text-primary"
      >
        ⬇️ Import from your brokerage (CSV)
      </button>
      <p className="mt-1 text-center text-[11px] text-foreground/65">
        Every broker lets you download a positions file — import it instead of typing holdings in.
      </p>

      <BeneficiaryQuestion household={household} onChange={updateHousehold} />

      <Collapsible title="People and Social Security" summary={couple ? `${nameOf("self")} and ${nameOf("spouse")}, filing jointly` : `${nameOf("self")}, filing single`} defaultOpenDesktop={household.accounts.length === 0} className="mt-5">
      {/* People */}
      <div className="flex items-end justify-between gap-2">
        <SectionTitle>{couple ? "Household (filing jointly)" : "Household (filing single)"}</SectionTitle>
        <span className="mb-1"><AdjustLink step="aboutyou" label={couple ? "Change" : "Add a spouse"} /></span>
      </div>
      <div className={couple ? "lg:grid lg:grid-cols-2 lg:gap-3" : ""}>
      {(couple ? (["self", "spouse"] as const) : (["self"] as const)).map((who) => {
        const p = household[who];
        return (
          <Card key={who} className="mb-3">
            <Field label="Name">
              <input
                className={INPUT}
                value={p.label}
                onChange={(e) => updateHousehold({ [who]: { ...p, label: e.target.value } } as never)}
              />
            </Field>
            <div className="mt-2 grid grid-cols-[1fr_auto] items-end gap-3">
              <Field label="Birth year">
                <YearField
                  value={p.birthYear}
                  min={thisYear - 100}
                  max={thisYear - 18}
                  labelFor={(y) => `${y} — age ${thisYear - y}`}
                  ariaLabel={`${p.label || who} birth year`}
                  onChange={(v) => updateHousehold({ [who]: { ...p, birthYear: v } } as never)}
                />
              </Field>
              <div className="pb-2 text-[13px] text-foreground/65">
                age <span className="tabular font-semibold text-foreground/80">{thisYear - p.birthYear}</span>
              </div>
            </div>
            <Field label="Birth month (when Social Security's first check comes)" className="mt-2">
              <select
                className={INPUT}
                value={p.birthMonth ?? ""}
                aria-label={`${p.label || who} birth month`}
                onChange={(e) => updateHousehold({ [who]: { ...p, birthMonth: e.target.value ? Number(e.target.value) : undefined } } as never)}
              >
                <option value="">Not set (assumes mid-year)</option>
                {["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"].map((m, i) => (
                  <option key={m} value={i + 1}>
                    {m}
                  </option>
                ))}
              </select>
            </Field>
            {/* SS claim age is a coached decision (compares breakeven, survivor angle) —
                read-only here, with a single home in the walkthrough to change it. */}
            <Field label={thisYear - p.birthYear >= p.ssClaimAge ? "Age Social Security started" : "Age to claim Social Security"} className="mt-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-base font-medium text-foreground/80">{p.ssClaimAge}</span>
                <AdjustLink step="ssclaim" />
              </div>
            </Field>
            <p className="mt-1 text-[11px] text-foreground/65">
              RMDs begin at age {rmdStartAge(p.birthYear)} for {p.label || (who === "self" ? "you" : "your spouse")}{" "}
              (SECURE 2.0, based on birth year).
            </p>
            {(() => {
              // Collecting already: ask for the check that arrives, and work back to
              // the full benefit the rest of the app uses.
              const collecting = thisYear - p.birthYear >= p.ssClaimAge;
              const factor = collecting ? ssBenefitFactor(p.birthYear, p.ssClaimAge) : 1;
              const b = fullBenefit(household, who);
              return (
                <Field label={collecting ? "Social Security: monthly check now, before Medicare is taken out" : `Social Security: full benefit (monthly, at age ${fmtAge(fullRetirementAge(p.birthYear))})`} className="mt-2">
                  <MoneyInput
                    value={Math.round((p.socialSecurityAnnual * factor) / 12)}
                    onChange={(v) => updateHousehold({ [who]: { ...p, socialSecurityAnnual: (v * 12) / factor } } as never)}
                  />
                  {(p.socialSecurityAnnual * factor) / 12 > 5_500 && (
                    <p className="mt-1 rounded-lg bg-tax/10 px-2 py-1 text-[13px] leading-snug text-tax">
                      That&apos;s above the largest possible Social Security check (~$5,200/mo in 2026) — double-check your
                      statement. Enter the <strong>monthly</strong> amount, not yearly.
                    </p>
                  )}
                  <p className="mt-1 text-[11px] text-foreground/65">
                    {collecting ? (
                      <>That&apos;s <strong>{money(b.own)}</strong> a year.</>
                    ) : (
                      <>
                        SSA lists this on your statement. Claiming at {p.ssClaimAge} makes it <strong>{money(b.own)}</strong> a year.
                      </>
                    )}
                    {b.spousal > 0.5 && <> The plan adds a spousal benefit of <strong>{money(b.spousal)}</strong> a year on the other spouse&apos;s record.</>}
                  </p>
                </Field>
              );
            })()}
            {/* Work income is a coached decision (stop dates, the SS earnings test,
                payroll tax) — read-only here, one home in the walkthrough. */}
            <Field label="Work income" className="mt-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-base font-medium text-foreground/80">
                  {p.work && p.work.annualWages > 0
                    ? `${money(wageForYear(p, household, thisYear))} in ${thisYear}`
                    : "Not working"}
                </span>
                <AdjustLink step="work" />
              </div>
              {p.work && p.work.annualWages > 0 && (
                <p className="mt-1 text-[11px] text-foreground/65">
                  {money(p.work.annualWages)}/yr{p.work.selfEmployed ? " (self-employed)" : ""} through{" "}
                  {p.work.lastWorkMonth && p.work.lastWorkMonth < 12 ? `month ${p.work.lastWorkMonth} of ` : ""}
                  {p.work.lastWorkYear ?? household.retirementYear ?? thisYear}. Covers spending first; taxed like a
                  paycheck.
                </p>
              )}
            </Field>
          </Card>
        );
      })}
      </div>

      {(household.retirementYear ?? defaultRetirementYear(household.self.birthYear)) > thisYear && (
        <Card className="mb-3">
          <Field label="Year you plan to retire">
            <YearField
              value={household.retirementYear ?? defaultRetirementYear(household.self.birthYear)}
              min={thisYear}
              max={thisYear + 40}
              labelFor={(y) => `${y} — age ${y - household.self.birthYear}`}
              ariaLabel="Year you plan to retire"
              onChange={(v) => updateHousehold({ retirementYear: v })}
            />
            <p className="mt-1 text-[11px] text-foreground/65">Your pay runs through this year unless you set an exact stop date in Setup.</p>
          </Field>
        </Card>
      )}

      </Collapsible>

      <Collapsible title="Income and spending" summary={`${money(household.annualSpending)} a year to spend; pension, dividends and interest`} defaultOpenDesktop={false} className="mt-3">
      {/* Income & spending */}
      <Card>
        {/* Spending is a coached decision (weighed against comfortable/sustainable
            ceilings and IRMAA cliffs) — read-only here, with a single home to change it. */}
        <Field label="Desired annual spending (after tax)">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="tabular text-xl font-bold text-primary">{money(household.annualSpending)}</div>
              <div className="tabular text-[12px] text-foreground/65">{money(Math.round(household.annualSpending / 12))}/mo</div>
            </div>
            <AdjustLink step="spend" />
          </div>
        </Field>
        <Field label="Pension / annuity (annual, fully taxable)" className="mt-2">
          <MoneyInput value={household.pensionAnnual} onChange={(v) => updateHousehold({ pensionAnnual: v })} />
        </Field>
        {/* Rental/annuity/other streams have kind-specific tax character — edited in
            the walkthrough's income step (their one home), summarized here. */}
        <Field label="Rental / annuity / other income streams" className="mt-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-base font-medium text-foreground/80">
              {(household.otherIncome?.length ?? 0) > 0
                ? `${household.otherIncome!.length} stream${household.otherIncome!.length > 1 ? "s" : ""} · ${money(
                    otherIncomeForYear(household.otherIncome, thisYear).total,
                  )}/yr`
                : "None"}
            </span>
            <AdjustLink step="otherincome" />
          </div>
        </Field>
        <Field label="Dividends — qualified (annual)" className="mt-2">
          <MoneyInput value={household.brokerageDividendsAnnual} onChange={(v) => updateHousehold({ brokerageDividendsAnnual: v })} />
        </Field>
        <Field label="Dividends — ordinary / REIT (annual)" className="mt-2">
          <MoneyInput value={household.ordinaryDividendsAnnual ?? 0} onChange={(v) => updateHousehold({ ordinaryDividendsAnnual: v })} />
        </Field>
        <Field label="Capital-gains distributions — funds, long-term (annual)" className="mt-2">
          <MoneyInput value={household.ltCapGainDistributionsAnnual ?? 0} onChange={(v) => updateHousehold({ ltCapGainDistributionsAnnual: v })} />
          <p className="mt-1 text-[11px] text-foreground/65">
            Realized <strong>long-term</strong> gains mutual funds pass through each year (taxable even when reinvested),
            taxed at the <strong>preferential capital-gains rate</strong>. <strong>Not dividends</strong>{" "}— this is the
            bulk of a fund&apos;s big year-end payout. Auto-filled from your fund holdings as a smoothed multi-year average
            (they swing a lot). ETFs and individual stocks rarely have these.
          </p>
        </Field>
        <Field label="Capital-gains distributions — funds, short-term (annual)" className="mt-2">
          <MoneyInput value={household.stCapGainDistributionsAnnual ?? 0} onChange={(v) => updateHousehold({ stCapGainDistributionsAnnual: v })} />
          <p className="mt-1 text-[11px] text-foreground/65">
            A fund&apos;s <strong>short-term</strong> gain distributions — taxed as <strong>ordinary income</strong>, not
            capital gains. The market feed can&apos;t separate these out, so enter them per holding from your fund&apos;s
            distribution page if they&apos;re material (they&apos;re usually the smaller slice).
          </p>
        </Field>
        <Field label="Taxable interest — CDs / bonds / savings (annual)" className="mt-2">
          <MoneyInput value={household.taxableInterestAnnual ?? 0} onChange={(v) => updateHousehold({ taxableInterestAnnual: v })} />
        </Field>
        <Field label="Tax-exempt (muni) interest (annual)" className="mt-2">
          <MoneyInput value={household.taxExemptInterestAnnual ?? 0} onChange={(v) => updateHousehold({ taxExemptInterestAnnual: v })} />
          <p className="mt-1 text-[11px] text-foreground/65">
            Not federally taxed — but it still counts toward your Medicare (IRMAA) premiums and how much of your
            Social Security is taxed.
          </p>
        </Field>
        <div className="mt-3 flex items-start gap-2 rounded-xl bg-gain/5 px-3 py-2 text-[12px] text-foreground/70">
          <span>📍</span>
          <span>
            <strong>State: {STATE_TAX[household.state ?? "IL"].name}{household.state ? "" : " (assumed until you choose)"}.</strong>{" "}
            {STATE_TAX[household.state ?? "IL"].note} <AdjustLink step="aboutyou" label="Change" />
          </span>
        </div>
      </Card>

      </Collapsible>

      <PlansCard />

      {mode === "own" && household.accounts.length > 0 && (
        <ConfirmTapButton
          label="Clear all my data"
          confirmLabel="Really clear everything? Tap again"
          onConfirm={resetOwn}
          className="mt-3 w-full rounded-xl py-2 text-[12px] text-tax/80"
        />
      )}

      <DataVaultCard />

      <div className="mt-6">
        <Disclaimer />
      </div>

      {editing && (
        <AccountEditor
          account={editing}
          onClose={() => setEditing(null)}
          onSave={(a) => {
            upsertAccount(a);
            setEditing(null);
          }}
        />
      )}
      {adjusting && <AdjustSheet prefill={adjusting} onClose={() => setAdjusting(null)} />}
      {importing && (
        <ImportHoldingsSheet
          targetAccount={importing === "__new__" ? null : household.accounts.find((a) => a.id === importing) ?? null}
          onClose={() => setImporting(null)}
        />
      )}
    </div>
    </MathScope>
  );
}

function AccountRow({
  account: a,
  ownerName,
  onEdit,
  onRemove,
  onUpdateCsv,
  onAdjust,
}: {
  account: Account;
  ownerName?: string;
  onEdit: () => void;
  onRemove: () => void;
  onUpdateCsv: () => void;
  onAdjust: () => void;
}) {
  const [open, setOpen] = useState(false);
  const meta = ACCOUNT_KIND_META[a.kind];
  const isTaxable = bucketOf(a.kind) === "taxable";
  const gain = isTaxable ? Math.max(0, a.balance - (a.costBasis ?? a.balance)) : 0;
  const holdings = a.holdings ?? [];

  return (
    <Card as="div">
      <div className="flex items-center justify-between">
        <button onClick={onEdit} className="press min-w-0 flex-1 text-left">
          <div className="flex items-center gap-2">
            <span className="text-lg">{meta.emoji}</span>
            <span className="truncate font-medium">{a.label}</span>
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            {ownerName && <Pill>{ownerName}</Pill>}
            <Pill tone={bucketTone(a.kind)}>{meta.label}</Pill>
            {meta.hasRmd && <Pill tone="deferred">RMDs apply</Pill>}
            {!meta.hasRmd && bucketOf(a.kind) === "roth" && <Pill tone="roth">No RMDs</Pill>}
            {gain > 0 && <Pill tone="taxable">{moneyCompact(gain)} gain</Pill>}
          </div>
        </button>
        <div className="ml-3 text-right">
          <div className="tabular font-semibold">{moneyCompact(a.balance)}</div>
          <div className="flex items-center justify-end gap-2">
            <button onClick={onAdjust} className="press text-[11px] font-medium text-primary" title="Record a real withdrawal, deposit, or move — balances update without re-typing anything">
              ± Adjust
            </button>
            {(a.holdings?.length ?? 0) > 0 && (
              <button onClick={onUpdateCsv} className="press text-[11px] font-medium text-primary" title="Re-import a fresh positions file — matching holdings update, your tweaks are kept">
                ⟳ CSV
              </button>
            )}
            <ConfirmTapButton label="Remove" confirmLabel="Really remove? Tap again" onConfirm={onRemove} className="text-[11px] text-tax/80" />
          </div>
        </div>
      </div>

      {holdings.length > 0 && (
        <>
          <button
            onClick={() => setOpen((o) => !o)}
            className="press mt-2 flex w-full items-center justify-between border-t border-border pt-2 text-[12px] text-foreground/65"
          >
            <span>
              {holdings.length} holding{holdings.length > 1 ? "s" : ""}
            </span>
            <span className={`transition-transform ${open ? "rotate-180" : ""}`}>⌄</span>
          </button>
          {open && (
            <div className="rise mt-1 overflow-x-auto">
              <table className="w-full text-right text-[12px]">
                <thead className="text-foreground/65">
                  <tr>
                    <th className="py-1 text-left font-medium">Holding</th>
                    <th className="py-1 font-medium">Shares</th>
                    <th className="py-1 font-medium">Price</th>
                    <th className="py-1 font-medium">Value</th>
                    {isTaxable && <th className="py-1 font-medium">Gain</th>}
                  </tr>
                </thead>
                <tbody className="tabular">
                  {holdings.map((h, i) => {
                    const val = holdingValue(h);
                    const hgain = isTaxable && h.costPerShare != null ? (h.price - h.costPerShare) * h.shares : 0;
                    return (
                      <tr key={i} className="border-t border-border/40">
                        <td className="py-1 text-left">
                          <span className="font-semibold">{h.ticker || h.name}</span>
                          <span className="ml-1 text-[10px] uppercase text-foreground/65">
                            {h.ticker ? HOLDING_TYPE_LABEL[h.type] : "fixed $"}
                          </span>
                          {h.ticker && <div className="text-[10px] text-foreground/65">{h.name}</div>}
                        </td>
                        <td className="py-1">{h.shares.toLocaleString()}</td>
                        <td className="py-1">{money(h.price, { cents: true })}</td>
                        <td className="py-1 font-medium">{moneyCompact(val)}</td>
                        {isTaxable && (
                          <td className={`py-1 ${hgain > 0 ? "text-gain" : "text-foreground/65"}`}>
                            {hgain > 0 ? moneyCompact(hgain) : "—"}
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </Card>
  );
}

function AccountEditor({
  account,
  onClose,
  onSave,
}: {
  account: Account;
  onClose: () => void;
  onSave: (a: Account) => void;
}) {
  const { household } = useStore();
  const [draft, setDraft] = useState<Account>(account);
  const meta = ACCOUNT_KIND_META[draft.kind];
  const isTaxable = bucketOf(draft.kind) === "taxable";
  const holdings = draft.holdings ?? [];
  const hasHoldings = holdings.length > 0;
  const cash = draft.kind === "cash";

  // When holdings are present, the balance (and cost basis) come from them.
  const setHoldings = (next: Holding[]) =>
    setDraft((d) => syncAccountFromHoldings({ ...d, holdings: next }));

  const save = () => {
    const cleaned = hasHoldings ? syncAccountFromHoldings({ ...draft }) : { ...draft, holdings: undefined };
    onSave({ ...cleaned, label: draft.label || meta.label });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center">
      <div className="scrim-in absolute inset-0 bg-black/40" onClick={onClose} />
      <div
        className="sheet-panel relative max-h-[92vh] w-full max-w-md overflow-y-auto rounded-t-3xl border-t border-border bg-card p-5"
        style={{ paddingBottom: "calc(1.25rem + env(safe-area-inset-bottom))" }}
      >
        <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-foreground/15" />
        <h2 className="text-lg font-semibold">{account.label ? "Edit account" : "Add account"}</h2>

        <Field label="Type" className="mt-3">
          <select className={INPUT} value={draft.kind} onChange={(e) => setDraft({ ...draft, kind: e.target.value as AccountKind })}>
            {KIND_OPTIONS.map((k) => (
              <option key={k} value={k}>
                {ACCOUNT_KIND_META[k].label}
              </option>
            ))}
          </select>
        </Field>
        <p className="mt-1 text-[11px] text-foreground/65">
          {meta.bucket === "pretax" && "Pre-tax: every dollar out is ordinary income. Subject to RMDs."}
          {meta.bucket === "roth" && "Roth: tax-free withdrawals, no lifetime RMDs."}
          {meta.bucket === "taxable" && "Taxable: only the gain is taxed (capital gains). No RMDs."}
        </p>

        <Field label="Label" className="mt-3">
          <input className={INPUT} value={draft.label} placeholder="e.g. Fidelity Rollover" onChange={(e) => setDraft({ ...draft, label: e.target.value })} />
        </Field>

        {spouseIsReal(household) && <Field label="Owner (their age sets its RMDs)" className="mt-3">
          <div className="flex gap-2">
            {(["self", "spouse"] as const).map((o) => (
              <button
                key={o}
                onClick={() => setDraft({ ...draft, owner: o })}
                className={`press flex-1 rounded-xl border py-2 text-sm ${
                  draft.owner === o ? "border-primary bg-primary/10 font-semibold text-primary" : "border-border"
                }`}
              >
                {household[o].label || (o === "self" ? "You" : "Spouse")}
              </button>
            ))}
          </div>
        </Field>}

        {/* Holdings (skip for plain cash/savings accounts) */}
        {!cash && (
          <div className="mt-4">
            <div className="text-[12px] font-medium text-foreground/65">What do you own in this account?</div>
            <p className="mt-0.5 text-[11px] text-foreground/65">
              Add your stocks, ETFs, or funds and how many shares you have — we&apos;ll track the real prices for
              you. Only the ticker symbol is ever looked up; your share counts and balances stay on your device.
            </p>
            <HoldingsEditor holdings={holdings} isTaxable={isTaxable} bucket={bucketOf(draft.kind)} onChange={setHoldings} />
          </div>
        )}

        {/* Manual balance fallback when not itemizing holdings */}
        {!hasHoldings && (
          <>
            <Field label={cash ? "Balance" : "Or just enter a total balance"} className="mt-3">
              <MoneyInput value={draft.balance} onChange={(v) => setDraft({ ...draft, balance: v })} />
            </Field>
            {isTaxable && (
              <Field label="Cost basis (what you paid)" className="mt-3">
                <MoneyInput value={draft.costBasis ?? 0} onChange={(v) => setDraft({ ...draft, costBasis: v })} />
                <p className="mt-1 text-[11px] text-foreground/65">
                  Balance − basis = unrealized gain, which is what gets taxed when you sell.
                </p>
              </Field>
            )}
          </>
        )}

        <EarlyAccountQuestion account={draft} household={household} onChange={setDraft} />
        <AccountHistoryQuestions account={draft} household={household} onChange={setDraft} />

        {hasHoldings && (
          <div className="mt-3 flex items-center justify-between rounded-xl bg-primary/5 px-3 py-2 text-[13px]">
            <span className="text-foreground/65">Account value (from holdings)</span>
            <span className="tabular font-semibold text-primary">{money(draft.balance)}</span>
          </div>
        )}

        <div className="mt-5 flex gap-2">
          <button onClick={onClose} className="press flex-1 rounded-xl border border-border py-3 text-sm font-medium">
            Cancel
          </button>
          <button onClick={save} className="press flex-1 rounded-xl bg-primary py-3 text-sm font-semibold text-white">
            Save
          </button>
        </div>
      </div>
    </div>
  );
}

const YAHOO_TO_HOLDING: Record<string, HoldingType> = {
  EQUITY: "stock",
  ETF: "etf",
  MUTUALFUND: "mutual_fund",
};

/** Search-and-add holdings with live share valuation. */
function HoldingsEditor({
  holdings,
  isTaxable,
  bucket,
  onChange,
}: {
  holdings: Holding[];
  isTaxable: boolean;
  bucket: "pretax" | "roth" | "taxable";
  onChange: (next: Holding[]) => void;
}) {
  const [open, setOpen] = useState(false); // search screen open?
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [adding, setAdding] = useState<string | null>(null);
  // Tapping a result expands it to ask for shares FIRST (no more silent "1
  // share" defaults), and the search stays open so a whole portfolio can be
  // entered in one sitting — the session's adds stack up under the box.
  const [picked, setPicked] = useState<SearchResult | null>(null);
  const [pickedShares, setPickedShares] = useState("");
  const [addedThisSession, setAddedThisSession] = useState<{ ticker: string; shares: number }[]>([]);
  const [dupNote, setDupNote] = useState<string | null>(null);
  const [pasteMode, setPasteMode] = useState(false);
  const [pasteText, setPasteText] = useState("");
  const [pasteNotes, setPasteNotes] = useState<string[]>([]);
  const { pending: undoPending, offer: offerUndo, act: actUndo } = useUndo();
  const inputRef = useRef<HTMLInputElement>(null);
  const sharesRef = useRef<HTMLInputElement>(null);

  // Debounced live search.
  useEffect(() => {
    const q = query.trim();
    if (q.length < 1) {
      setResults([]);
      setLoading(false);
      return;
    }
    const ctrl = new AbortController();
    setLoading(true);
    const t = setTimeout(() => {
      searchTickers(q, ctrl.signal)
        .then((r) => setResults(r))
        .finally(() => setLoading(false));
    }, 250);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [query]);

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  const openSearch = () => {
    setQuery("");
    setResults([]);
    setPicked(null);
    setDupNote(null);
    setAddedThisSession([]);
    setOpen(true);
  };
  const closeSearch = () => {
    setOpen(false);
    setQuery("");
    setResults([]);
    setPicked(null);
    setPasteMode(false);
  };

  const pick = (r: SearchResult) => {
    setDupNote(null);
    if (holdings.some((h) => h.ticker === r.symbol)) {
      // No silent close: say why nothing happened.
      setDupNote(`${r.symbol} is already in this account — edit its shares below instead.`);
      return;
    }
    setPicked(r);
    setPickedShares("");
    setTimeout(() => sharesRef.current?.focus(), 30);
  };

  const add = async (r: SearchResult, shares: number) => {
    setAdding(r.symbol);
    let price = 0;
    try {
      const series = await getSeries([r.symbol], "1mo");
      price = latestPrices(series)[r.symbol] ?? 0;
    } catch {
      /* leave price 0; user can still edit later */
    }
    const holding: Holding = {
      ticker: r.symbol,
      name: r.name,
      type: YAHOO_TO_HOLDING[r.type.toUpperCase()] ?? "stock",
      shares,
      price,
      ...(isTaxable ? { costPerShare: price } : {}),
    };
    onChange([...holdings, holding]);
    setAdding(null);
    setAddedThisSession((xs) => [...xs, { ticker: r.symbol, shares }]);
    // Stay open for the next one — clear the query and refocus the search box.
    setPicked(null);
    setQuery("");
    setResults([]);
    inputRef.current?.focus();
  };

  // "Paste a list instead": AAPL 100-style lines → batch-priced adds.
  const addPasted = async () => {
    const { rows: pastedRows, rejected } = parseTickerSharesList(pasteText);
    const fresh = pastedRows.filter((r) => !holdings.some((h) => h.ticker === r.symbol));
    const dups = pastedRows.length - fresh.length;
    const notes: string[] = rejected.map((r) => `"${r.line}" — ${r.reason}`);
    if (dups > 0) notes.push(`${dups} already in this account — skipped.`);
    let priced: Record<string, number> = {};
    try {
      priced = latestPrices(await getSeries(fresh.map((r) => r.symbol), "1mo"));
    } catch {
      /* prices fall back to 0 */
    }
    const found = fresh.filter((r) => priced[r.symbol] != null && priced[r.symbol] > 0);
    const missing = fresh.filter((r) => !(priced[r.symbol] != null && priced[r.symbol] > 0));
    for (const m of missing) notes.push(`Couldn't find ${m.symbol} — check the symbol and add it by search.`);
    if (found.length > 0) {
      onChange([
        ...holdings,
        ...found.map((r) => ({
          ticker: r.symbol,
          name: r.symbol,
          type: "stock" as const,
          shares: r.shares,
          price: priced[r.symbol],
          ...(isTaxable ? { costPerShare: priced[r.symbol] } : {}),
        })),
      ]);
      setAddedThisSession((xs) => [...xs, ...found.map((r) => ({ ticker: r.symbol, shares: r.shares }))]);
      setPasteText("");
      setPasteMode(false);
    }
    setPasteNotes(notes);
  };

  const update = (i: number, patch: Partial<Holding>) =>
    onChange(holdings.map((h, j) => (j === i ? { ...h, ...patch } : h)));
  const remove = (i: number) => {
    const prev = holdings;
    const gone = holdings[i];
    onChange(holdings.filter((_, j) => j !== i));
    offerUndo(`Removed ${gone.ticker || gone.name}`, () => onChange(prev));
  };
  const numFrom = (s: string) => Math.max(0, Number(s.replace(/[^0-9.]/g, "")) || 0);

  // ---- Search screen: tap "+ Add holding" to get here. It STAYS open after
  //      each add (a real portfolio goes in, in one sitting); tapping a result
  //      asks for the share count right there — never a silent "1 share". ----
  if (open) {
    const q = query.trim();
    return (
      <div className="mt-2">
        <div className="mb-2 flex items-center justify-between">
          <span className="text-[13px] font-semibold">Add holdings</span>
          <button onClick={closeSearch} className="press text-[12px] font-medium text-foreground/65">
            {addedThisSession.length > 0 ? "Done" : "Cancel"}
          </button>
        </div>
        {pasteMode ? (
          <div>
            <textarea
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
              rows={4}
              placeholder={"One per line — symbol then shares:\nAAPL 100\nVTI 250.5"}
              className={`${INPUT} font-mono text-[12px]`}
            />
            <div className="mt-2 flex gap-2">
              <button onClick={addPasted} disabled={!pasteText.trim()} className={`press flex-1 rounded-xl py-2 text-[12px] font-semibold ${pasteText.trim() ? "bg-primary text-background" : "bg-foreground/10 text-foreground/65"}`}>
                Add these
              </button>
              <button onClick={() => setPasteMode(false)} className="press rounded-xl border border-border px-3 text-[12px] text-foreground/65">
                Back to search
              </button>
            </div>
          </div>
        ) : (
          <>
            <input
              ref={inputRef}
              className={INPUT}
              value={query}
              placeholder="Search a stock or fund — e.g. Apple, VTI, Vanguard…"
              onChange={(e) => setQuery(e.target.value)}
            />
            <button onClick={() => { setPasteMode(true); setPasteNotes([]); }} className="press mt-1 text-[11px] font-medium text-primary">
              Or paste a list (AAPL 100, one per line)
            </button>
          </>
        )}
        {dupNote && <div className="mt-1 rounded-lg bg-tax/10 px-2 py-1 text-[13px] text-tax">{dupNote}</div>}
        {pasteNotes.map((n, i) => (
          <div key={i} className="mt-1 rounded-lg bg-tax/10 px-2 py-1 text-[13px] leading-snug text-tax">{n}</div>
        ))}
        {!pasteMode && (
          <div className="mt-1 overflow-hidden rounded-xl border border-border bg-card">
            {!q && <div className="px-3 py-3 text-[12px] text-foreground/65">Type a company name or ticker symbol to search.</div>}
            {q && loading && results.length === 0 && <div className="px-3 py-3 text-[12px] text-foreground/65">Searching…</div>}
            {q && !loading && results.length === 0 && (
              <div className="px-3 py-3 text-[12px] text-foreground/65">No matches — try a ticker like VTI or a full company name.</div>
            )}
            {results.map((r) =>
              picked?.symbol === r.symbol ? (
                <div key={r.symbol} className="border-b border-primary/40 bg-primary/5 px-3 py-2.5 last:border-0">
                  <div className="flex items-center justify-between gap-2">
                    <span className="min-w-0">
                      <span className="font-semibold">{r.symbol}</span>
                      <span className="block truncate text-[11px] text-foreground/65">{r.name}</span>
                    </span>
                    <span className="flex shrink-0 items-center gap-1.5">
                      <input
                        ref={sharesRef}
                        inputMode="decimal"
                        value={pickedShares}
                        onChange={(e) => setPickedShares(e.target.value.replace(/[^0-9.]/g, ""))}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && numFrom(pickedShares) > 0) add(r, numFrom(pickedShares));
                        }}
                        placeholder="shares"
                        aria-label={`${r.symbol} share count`}
                        className="tabular w-20 rounded-lg border border-border bg-background px-2 py-1.5 text-right text-[13px] font-semibold outline-none focus:border-primary"
                      />
                      <button
                        onClick={() => add(r, numFrom(pickedShares))}
                        disabled={numFrom(pickedShares) <= 0 || adding === r.symbol}
                        className={`press rounded-lg px-2.5 py-1.5 text-[12px] font-semibold ${numFrom(pickedShares) > 0 ? "bg-primary text-background" : "bg-foreground/10 text-foreground/65"}`}
                      >
                        {adding === r.symbol ? "…" : "Add"}
                      </button>
                    </span>
                  </div>
                </div>
              ) : (
                <button
                  key={r.symbol}
                  onClick={() => pick(r)}
                  className="press flex w-full items-center justify-between gap-2 border-b border-border/50 px-3 py-2.5 text-left last:border-0"
                >
                  <span className="min-w-0">
                    <span className="font-semibold">{r.symbol}</span>
                    <span className="ml-1.5 text-[10px] uppercase text-foreground/65">{assetTypeLabel(r.type)}</span>
                    <span className="block truncate text-[11px] text-foreground/65">{r.name}</span>
                  </span>
                  <span className="shrink-0 text-[12px] font-medium text-primary">Add +</span>
                </button>
              ),
            )}
          </div>
        )}
        {addedThisSession.length > 0 && (
          <div className="mt-2 rounded-xl border border-gain/30 bg-gain/5 px-3 py-2">
            {addedThisSession.map((a, i) => (
              <div key={i} className="text-[12px] text-foreground/70">
                <span className="text-gain">✓</span> Added {a.ticker} · {a.shares} sh
              </div>
            ))}
            <div className="mt-1 text-[11px] text-foreground/65">Keep searching to add more, or tap Done.</div>
          </div>
        )}
      </div>
    );
  }

  // ---- List of holdings + the "+ Add holding" button. ----
  return (
    <div className="mt-2">
      <UndoSnackbar pending={undoPending} onUndo={actUndo} />
      {holdings.length > 0 && (
        <div className="mb-2 space-y-2">
          {holdings.map((h, i) => (
            <div key={`${h.ticker}-${i}`} className="rounded-xl border border-border bg-background/60 p-2.5">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <span className="font-semibold">{h.ticker || h.name}</span>
                  <span className="ml-1.5 text-[10px] uppercase text-foreground/65">{h.ticker ? HOLDING_TYPE_LABEL[h.type] : "fixed $"}</span>
                  {h.ticker && <div className="truncate text-[11px] text-foreground/65">{h.name}</div>}
                </div>
                <button onClick={() => remove(i)} className="press shrink-0 text-[11px] text-tax/80">
                  Remove
                </button>
              </div>
              <div className="mt-2 flex items-end gap-2">
                <label className="flex-1">
                  <span className="mb-1 block text-[10px] text-foreground/65">Shares</span>
                  <input
                    className={`${INPUT} py-1.5 text-sm`}
                    inputMode="decimal"
                    value={h.shares || ""}
                    onChange={(e) => update(i, { shares: numFrom(e.target.value) })}
                  />
                </label>
                {isTaxable && (
                  <label className="flex-1">
                    <span className="mb-1 block text-[10px] text-foreground/65">Cost / share</span>
                    <input
                      className={`${INPUT} py-1.5 text-sm`}
                      inputMode="decimal"
                      value={h.costPerShare ?? ""}
                      placeholder={h.price ? String(h.price) : ""}
                      onChange={(e) => update(i, { costPerShare: numFrom(e.target.value) })}
                    />
                  </label>
                )}
                <div className="flex-1 text-right">
                  <span className="mb-1 block text-[10px] text-foreground/65">Value</span>
                  <span className="tabular text-sm font-semibold">{h.price ? money(holdingValue(h)) : "—"}</span>
                </div>
              </div>
              {h.price > 0 && (
                <div className="mt-1 text-[10px] text-foreground/65">{money(h.price, { cents: true })}/share · updates daily</div>
              )}
              {/* Dividend (taxable holdings only — IRA/Roth dividends aren't taxed
                  yearly). Auto-filled from the market feed; edit to override. */}
              {isTaxable && dividendKind(h.type) !== "none" && (
                <div className="mt-2 border-t border-border/40 pt-2">
                  <div className="mb-1 flex items-center justify-between">
                    <span className="text-[10px] text-foreground/65">
                      Dividend · {h.dividendManual ? "your override" : "from market feed"}
                    </span>
                    {h.dividendManual && (
                      <button onClick={() => update(i, { dividendManual: false })} className="press text-[10px] font-medium text-primary">
                        ↺ use market
                      </button>
                    )}
                  </div>
                  <div className="flex items-end gap-2">
                    <label className="flex-1">
                      <span className="mb-1 block text-[10px] text-foreground/65">Div / share / yr</span>
                      <input
                        className={`${INPUT} py-1.5 text-sm`}
                        inputMode="decimal"
                        value={h.dividendPerShare ?? ""}
                        placeholder={holdingDps(h).toFixed(2)}
                        onChange={(e) => update(i, { dividendPerShare: numFrom(e.target.value), dividendManual: true })}
                      />
                    </label>
                    <label className="flex-1">
                      <span className="mb-1 block text-[10px] text-foreground/65">Growth / yr %</span>
                      <input
                        className={`${INPUT} py-1.5 text-sm`}
                        inputMode="decimal"
                        value={h.dividendGrowthRate != null ? (h.dividendGrowthRate * 100).toFixed(1) : ""}
                        placeholder={(holdingDivGrowth(h) * 100).toFixed(1)}
                        onChange={(e) => update(i, { dividendGrowthRate: numFrom(e.target.value) / 100, dividendManual: true })}
                      />
                    </label>
                    <div className="flex-1 text-right">
                      <span className="mb-1 block text-[10px] text-foreground/65">Income / yr</span>
                      <span className="tabular text-sm font-semibold">{h.shares > 0 ? money(h.shares * holdingDps(h)) : "—"}</span>
                    </div>
                  </div>
                  {/* Qualified vs ordinary (non-qualified) — drives the tax rate.
                      Defaulted by type; flag REITs / non-qualified funds as ordinary. */}
                  <div className="mt-2 flex items-center gap-2">
                    <span className="text-[10px] text-foreground/65">Taxed as</span>
                    {(["qualified", "ordinary"] as const).map((k) => {
                      const active = holdingDividendKind(h) === k;
                      return (
                        <button
                          key={k}
                          onClick={() => update(i, { dividendOrdinary: k === "ordinary", dividendManual: true })}
                          className={`press rounded-full border px-2.5 py-0.5 text-[11px] ${active ? "border-primary bg-primary/10 font-semibold text-primary" : "border-border text-foreground/65"}`}
                        >
                          {k === "qualified" ? "Qualified" : "Ordinary"}
                        </button>
                      );
                    })}
                    <span className="text-[10px] text-foreground/65">
                      {holdingDividendKind(h) === "qualified" ? "preferential rate" : "ordinary-income rate"}
                    </span>
                  </div>
                  {/* Capital-gains DISTRIBUTIONS — a fund passes realized gains through
                      each year (taxable even when reinvested). Broken out separately
                      from the dividend, and split long-term vs short-term, because
                      each is taxed differently and most of a fund's big year-end payout
                      is usually the LONG-TERM distribution, NOT a dividend. Shown when
                      the fund distributes cap gains (auto) or the user has entered any. */}
                  {(holdingLtCapGainDistPerShare(h) > 0 || holdingStCapGainDistPerShare(h) > 0 || h.type === "mutual_fund") && (
                    <div className="mt-2 border-t border-border/40 pt-2">
                      <div className="mb-1 text-[10px] font-medium text-foreground/65">
                        Capital-gains distributions {h.dividendManual ? "· your override" : "· from market feed (multi-yr avg)"}
                      </div>
                      <p className="mb-1.5 text-[10px] leading-snug text-foreground/65">
                        Realized gains the fund hands out yearly — <strong>not dividends</strong>, but taxable even when
                        reinvested. They swing a lot year to year, so these are smoothed averages and aren&apos;t grown.
                      </p>
                      <div className="flex items-end gap-2">
                        <label className="flex-1">
                          <span className="mb-1 block text-[10px] text-foreground/65">Long-term / share</span>
                          <input
                            className={`${INPUT} py-1.5 text-sm`}
                            inputMode="decimal"
                            value={h.ltCapGainDistPerShare ?? ""}
                            onChange={(e) => update(i, { ltCapGainDistPerShare: numFrom(e.target.value), dividendManual: true })}
                          />
                        </label>
                        <label className="flex-1">
                          <span className="mb-1 block text-[10px] text-foreground/65">Short-term / share</span>
                          <input
                            className={`${INPUT} py-1.5 text-sm`}
                            inputMode="decimal"
                            value={h.stCapGainDistPerShare ?? ""}
                            onChange={(e) => update(i, { stCapGainDistPerShare: numFrom(e.target.value), dividendManual: true })}
                          />
                        </label>
                      </div>
                      <div className="mt-1.5 flex items-center justify-between gap-2 text-[10px] text-foreground/65">
                        <span>
                          Long-term / yr:{" "}
                          <span className="tabular font-semibold text-foreground/75">
                            {h.shares > 0 && holdingLtCapGainDistPerShare(h) > 0 ? money(h.shares * holdingLtCapGainDistPerShare(h)) : "—"}
                          </span>{" "}
                          <span className="text-foreground/65">preferential rate</span>
                        </span>
                        <span>
                          Short-term / yr:{" "}
                          <span className="tabular font-semibold text-foreground/75">
                            {h.shares > 0 && holdingStCapGainDistPerShare(h) > 0 ? money(h.shares * holdingStCapGainDistPerShare(h)) : "—"}
                          </span>{" "}
                          <span className="text-foreground/65">ordinary rate</span>
                        </span>
                      </div>
                      <p className="mt-1 text-[10px] leading-snug text-foreground/65">
                        The market feed can&apos;t tell short-term from long-term, so the auto estimate goes to{" "}
                        <strong>long-term</strong>{" "}(preferential rate) — the usual case. If your fund&apos;s distribution
                        page lists a short-term amount, put its per-share figure in the short-term box (taxed as ordinary
                        income).
                      </p>
                    </div>
                  )}
                </div>
              )}
            </div>
          ))}
          {/* Account-type tax note: dividends inside tax-advantaged accounts aren't
              taxed yearly, so we only model the taxable ones. */}
          {!isTaxable && (
            <p className="rounded-xl bg-ss/[0.06] px-3 py-2 text-[11px] leading-relaxed text-foreground/65">
              💡 This is a {bucket === "roth" ? "Roth" : "tax-deferred"} account, so its dividends{" "}
              {bucket === "roth" ? "are never taxed" : "aren't taxed each year — they compound tax-deferred"}.
              We only model annual dividend tax on your <strong>taxable</strong> accounts.
            </p>
          )}
        </div>
      )}

      <button
        onClick={openSearch}
        className="press w-full rounded-xl border-2 border-dashed border-border py-2.5 text-sm font-semibold text-primary"
      >
        + Add holding
      </button>
    </div>
  );
}

const INPUT =
  "w-full rounded-xl border border-border bg-background/60 px-3 py-2 text-base text-foreground outline-none transition-[box-shadow,border-color] duration-200 focus:border-primary focus:shadow-[0_0_0_4px_rgba(13,79,74,0.10)]";

function Field({ label, children, className = "" }: { label: string; children: React.ReactNode; className?: string }) {
  return (
    <label className={`block ${className}`}>
      <span className="mb-1 block text-[12px] font-medium text-foreground/65">{label}</span>
      {children}
    </label>
  );
}

function MoneyInput({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  const [text, setText] = useState<string | null>(null);
  const display = text ?? (value ? value.toLocaleString("en-US") : "");
  return (
    <div className="relative">
      <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-foreground/65">$</span>
      <input
        className={`${INPUT} pl-6 tabular`}
        inputMode="numeric"
        value={display}
        onChange={(e) => {
          const raw = e.target.value.replace(/[^0-9]/g, "");
          setText(raw ? Number(raw).toLocaleString("en-US") : "");
          onChange(Number(raw) || 0);
        }}
        onBlur={() => setText(null)}
      />
    </div>
  );
}

function bucketTone(kind: AccountKind): "deferred" | "roth" | "taxable" {
  const b = bucketOf(kind);
  return b === "pretax" ? "deferred" : b === "roth" ? "roth" : "taxable";
}
