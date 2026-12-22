"use client";

/**
 * Client-side store for plans (household + planner settings), persisted
 * per-device in localStorage. There's no backend: everything you type stays in
 * your browser.
 *
 * You can keep any number of your own plans, each with its own accounts, people,
 * settings, choices and freshness dates, next to the built-in example. Exactly
 * one is on screen at a time, and every page reads that one. Nothing is shared
 * between plans (the example has its own settings too), so trying something in
 * one never changes another.
 */

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Account, Household, syncAccountFromHoldings } from "@/lib/accounts";
import { demoHousehold } from "@/lib/demo";
import { syncHouseholdDividends } from "@/lib/dividends";
import { emptyHousehold, DEFAULT_SETTINGS, PlannerSettings, withWindow } from "@/lib/defaults";
import { NO_YEAR_EDITS } from "@/lib/yearEdits";
import { returnModel } from "@/lib/returns";
import { matchReturnChoice, resolveReturnRate } from "@/lib/returnOptions";

type Mode = "demo" | "own";

/** One of your own plans. */
export interface SavedPlan {
  id: string;
  name: string;
  household: Household;
  settings: PlannerSettings;
  /** When the plan was last touched / its balances last edited (epoch ms). */
  touchedAt: number | null;
  balancesAt: number | null;
}

/** One of your plans as the app would show it: dividends from its holdings, and
 *  the settings its people's ages imply. */
export function planOnScreen(p: SavedPlan): { household: Household; settings: PlannerSettings } {
  return { household: syncHouseholdDividends(p.household), settings: withWindow(p.settings, p.household) };
}

interface Store {
  ready: boolean;
  /** "demo" = the example is on screen; "own" = one of your plans is. */
  mode: Mode;
  household: Household;
  settings: PlannerSettings;
  /** Your own plans, in the order they were made (the example isn't one). */
  plans: SavedPlan[];
  /** The plan on screen: "demo" for the example, else the plan's id. Use it to
   *  key anything stored per plan. */
  planKey: string;
  planName: string;
  /** Goes up each time a different plan is picked (components/PlanSwitcher). */
  switches: number;
  /** Put a plan (or "demo") on screen. */
  selectPlan: (key: string) => void;
  /** Make a new plan and put it on screen: blank, or a copy of the one on screen. */
  createPlan: (from: "blank" | "copy", name?: string) => void;
  renamePlan: (id: string, name: string) => void;
  deletePlan: (id: string) => void;
  setMode: (m: Mode) => void;
  /** Re-roll the example to a fresh randomized household (different size, account
   *  mix, Social Security claim ages, spending). Switches into demo mode if needed.
   *  Deterministic per seed; the example then stays put until you re-roll again. */
  newExample: () => void;
  updateHousehold: (patch: Partial<Household>) => void;
  setAccounts: (accounts: Account[]) => void;
  upsertAccount: (a: Account) => void;
  removeAccount: (id: string) => void;
  /** `quiet` saves without marking the plan as touched (for automatic bookkeeping). */
  updateSettings: (patch: Partial<PlannerSettings>, opts?: { quiet?: boolean }) => void;
  /** Clear the plan on screen (its people, accounts and hand-set years). */
  resetOwn: () => void;
  /** When the user last touched the plan / last edited account balances (own
   *  mode; epoch ms; null until first known). Drives the "plan ages" nudges. */
  meta: { touchedAt: number | null; balancesAt: number | null };
  /** "I've re-checked the plan" — clears the new-tax-year nudge. */
  markReviewed: () => void;
  /** "My balances are current" — clears the stale-balances nudge. */
  markBalancesCurrent: () => void;
  applyLivePrices: (priceBySymbol: Record<string, number>) => void;
  /** Apply fresh per-symbol dividend data (DPS + growth) to your own holdings,
   *  skipping any the user has hand-edited. Feeds the dividend-income model. */
  applyLiveDividends: (divBySymbol: Record<string, { dps: number; growth: number | null }>) => void;
  /** Load a backup file. Fills the current plan if it has no accounts yet, else
   *  becomes a new plan, so loading never overwrites anything. */
  loadOwn: (household: Household, settings?: Partial<PlannerSettings>, name?: string) => void;
}

// Household fields that are "explore the example" levers: editing them in demo mode
// layers onto the example in place rather than forking into "your own numbers".
// (Entering real account balances goes through setAccounts/upsertAccount, which DO
// fork — that's the signal you're entering your actual money.)
const EXPLORATORY_KEYS = new Set<string>(["self", "spouse", "annualSpending", "retirementYear"]);

const KEY_MODE = "rto-mode";
const KEY_PLANS = "rto-plans"; // { active, list: [{ id, name }] }
const keyPlan = (id: string) => `rto-plan:${id}`; // { household, settings, touchedAt, balancesAt }
const KEY_DEMO_SETTINGS = "rto-demo-settings";
const KEY_DEMO_SEED = "rto-demo-seed";
// From when there was one own plan and one settings object. Read once to make the
// first plan, then left alone (removed only if that plan is cleared or deleted).
const OLD_OWN = "rto-own-household";
const OLD_SETTINGS = "rto-settings";
const OLD_META = "rto-meta";
/** The id given to the plan made from the old single-plan save. It matches the
 *  old per-mode keys ("rto-reviews-own"), so its history carries on. */
const FIRST_ID = "own";
const FIRST_NAME = "My plan";

interface State {
  ready: boolean;
  mode: Mode;
  plans: SavedPlan[];
  activeId: string;
  demoSettings: PlannerSettings;
  /** Some fields are *exploratory* levers on the example — birth years, the planned
   *  retirement year, Social Security, and spending. Tweaking them changes the
   *  example in place, NOT silently into "your own numbers" (only entering real
   *  account balances does that). A patch layered over the example (null = as
   *  generated); not saved, so a reload shows it pristine. */
  demoOverrides: Partial<Household> | null;
  /** Which example: null = the classic fixed $5M example; a number = a randomized
   *  example deterministic in that seed. */
  demoSeed: number | null;
  /** Times a different plan was picked this visit (not saved). */
  switches: number;
}

const blankPlan = (id: string, name: string): SavedPlan => ({
  id,
  name,
  household: emptyHousehold(),
  settings: DEFAULT_SETTINGS,
  touchedAt: null,
  balancesAt: null,
});

const INITIAL: State = {
  ready: false,
  mode: "demo",
  plans: [blankPlan(FIRST_ID, FIRST_NAME)],
  activeId: FIRST_ID,
  demoSettings: DEFAULT_SETTINGS,
  demoOverrides: null,
  demoSeed: null,
  switches: 0,
};

const readJson = <T,>(key: string): T | null => {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
};
const write = (key: string, value: string | null) => {
  try {
    if (value == null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* storage unavailable: this visit still works */
  }
};

/** Save only what changed between two states. */
function persist(prev: State, next: State) {
  if (prev.mode !== next.mode) write(KEY_MODE, next.mode);
  if (prev.demoSeed !== next.demoSeed && next.demoSeed != null) write(KEY_DEMO_SEED, String(next.demoSeed));
  if (prev.demoSettings !== next.demoSettings) write(KEY_DEMO_SETTINGS, JSON.stringify(next.demoSettings));
  if (prev.plans !== next.plans || prev.activeId !== next.activeId) {
    for (const p of next.plans) {
      if (prev.plans.find((x) => x.id === p.id) === p) continue;
      const { id: _id, name: _name, ...doc } = p;
      write(keyPlan(p.id), JSON.stringify(doc));
    }
    write(KEY_PLANS, JSON.stringify({ active: next.activeId, list: next.plans.map((p) => ({ id: p.id, name: p.name })) }));
    for (const p of prev.plans) if (!next.plans.some((x) => x.id === p.id)) forget(p.id);
  }
}

/** Remove everything stored for a plan. */
function forget(id: string) {
  write(keyPlan(id), null);
  write(`rto-reviews-${id}`, null);
  write(`rto-last-visit-${id}`, null);
  if (id === FIRST_ID) for (const k of [OLD_OWN, OLD_SETTINGS, OLD_META]) write(k, null);
}

/** What's saved on this device (or the single-plan save from before). */
function loadState(): State {
  const next: State = { ...INITIAL, ready: true };
  const m = typeof localStorage !== "undefined" ? localStorage.getItem(KEY_MODE) : null;
  if (m === "own" || m === "demo") next.mode = m;
  const seed = Number(localStorage.getItem(KEY_DEMO_SEED));
  if (Number.isFinite(seed) && seed !== 0) next.demoSeed = seed;

  const index = readJson<{ active: string; list: { id: string; name: string }[] }>(KEY_PLANS);
  const plans = (Array.isArray(index?.list) ? index!.list : []).flatMap(({ id, name }) => {
    const doc = readJson<Partial<SavedPlan>>(keyPlan(id));
    if (!doc?.household) return [];
    return [{ ...blankPlan(id, name || FIRST_NAME), ...doc, id, name: name || FIRST_NAME, settings: { ...DEFAULT_SETTINGS, ...doc.settings } }];
  });
  const demo = readJson<Partial<PlannerSettings>>(KEY_DEMO_SETTINGS);
  if (demo) next.demoSettings = { ...DEFAULT_SETTINGS, ...demo };
  if (plans.length) {
    next.plans = plans;
    next.activeId = plans.some((p) => p.id === index!.active) ? index!.active : plans[0].id;
    return next;
  }

  const own = readJson<Household>(OLD_OWN);
  const old = readJson<Partial<PlannerSettings> & { decidedDemo?: Record<string, number> }>(OLD_SETTINGS);
  if (!own && !old) return next;
  const { decidedDemo, ...oldSettings } = { ...DEFAULT_SETTINGS, ...old } as PlannerSettings & { decidedDemo?: Record<string, number> };
  // Saves from before walkthroughDone existed: someone with their own accounts
  // already set up has been through the walkthrough — open them on their plan,
  // not on "How do you want to start?".
  if (!oldSettings.walkthroughDone && own?.accounts?.length) oldSettings.walkthroughDone = { own: Date.now() };
  const oldMeta = readJson<{ touchedAt?: number; balancesAt?: number }>(OLD_META);
  // Existing data with no freshness record: baseline it as "current now" so the
  // nudges measure from today instead of nagging immediately.
  const now = own ? Date.now() : null;
  next.plans = [
    {
      ...blankPlan(FIRST_ID, FIRST_NAME),
      ...(own ? { household: own } : {}),
      settings: oldSettings,
      touchedAt: oldMeta ? (oldMeta.touchedAt ?? null) : now,
      balancesAt: oldMeta ? (oldMeta.balancesAt ?? null) : now,
    },
  ];
  if (!demo) next.demoSettings = { ...oldSettings, ...NO_YEAR_EDITS, conversionTaxPlans: undefined, decided: decidedDemo };
  return next;
}

const Ctx = createContext<Store | null>(null);

export function HouseholdProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<State>(INITIAL);
  // The latest state, so callbacks can stay stable and several edits in one tick
  // each build on the one before.
  const latest = useRef(state);
  const commit = useCallback((fn: (s: State) => State) => {
    const prev = latest.current;
    const next = fn(prev);
    if (next === prev) return;
    latest.current = next;
    setState(next);
    persist(prev, next);
  }, []);

  // Hydrate from localStorage after mount (avoids SSR mismatch).
  useEffect(() => {
    let loaded: State;
    try {
      loaded = loadState();
      // A single-plan save from before is written out in the new form once.
      if (loaded.plans !== INITIAL.plans && localStorage.getItem(KEY_PLANS) == null) persist({ ...INITIAL, mode: loaded.mode, demoSeed: loaded.demoSeed }, loaded);
    } catch {
      loaded = { ...INITIAL, ready: true };
    }
    latest.current = loaded;
    setState(loaded);
    // Another tab changed the plans: take its version, so two open tabs never
    // write an old list over a new one. What this tab shows stays put.
    const onStorage = (e: StorageEvent) => {
      if (e.key != null && !e.key.startsWith(KEY_PLANS) && !e.key.startsWith("rto-plan:")) return;
      try {
        const other = loadState();
        const cur = latest.current;
        const activeId = other.plans.some((p) => p.id === cur.activeId) ? cur.activeId : other.activeId;
        latest.current = { ...cur, plans: other.plans, activeId };
        setState(latest.current);
      } catch {
        /* unreadable: keep what's on screen */
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  const { ready, mode, plans, activeId, demoSettings, demoOverrides, demoSeed, switches } = state;
  const active = plans.find((p) => p.id === activeId) ?? plans[0];
  const settings = useMemo(
    () => (mode === "demo" ? withWindow(demoSettings, exampleOf({ demoSeed, demoOverrides })) : withWindow(active.settings, active.household)),
    [mode, demoSettings, demoSeed, demoOverrides, active.settings, active.household],
  );

  /** Change the active own plan (never the example). */
  const patchPlan = useCallback(
    (fn: (p: SavedPlan) => SavedPlan) =>
      commit((s) => {
        const cur = s.plans.find((p) => p.id === s.activeId) ?? s.plans[0];
        const next = fn(cur);
        return next === cur ? s : { ...s, plans: s.plans.map((p) => (p === cur ? next : p)) };
      }),
    [commit],
  );
  /** Automatic price/dividend updates: your own plan only, never the example. */
  const patchOwn = useCallback(
    (fn: (h: Household) => Household) => {
      if (latest.current.mode !== "own") return;
      patchPlan((p) => {
        const household = fn(p.household);
        return household === p.household ? p : { ...p, household };
      });
    },
    [patchPlan],
  );

  const showPlan = useCallback(
    (key: string) =>
      commit((s) => {
        if (key === "demo") return { ...s, mode: "demo", demoOverrides: null }; // the example comes back pristine
        return s.plans.some((p) => p.id === key) ? { ...s, mode: "own", activeId: key } : s;
      }),
    [commit],
  );
  const setMode = useCallback((m: Mode) => showPlan(m === "demo" ? "demo" : latest.current.activeId), [showPlan]);
  /** A pick from the plan list: the page starts fresh on it. */
  const selectPlan = useCallback(
    (key: string) => {
      showPlan(key);
      commit(bump);
    },
    [showPlan, commit],
  );

  const createPlan = useCallback(
    (from: "blank" | "copy", name?: string) =>
      commit((s) => {
        const cur = s.plans.find((p) => p.id === s.activeId) ?? s.plans[0];
        const now = Date.now();
        const copy = from === "copy";
        const example = s.mode === "demo";
        const plan: SavedPlan = !copy
          ? blankPlan(newId(), uniqueName(s.plans, name?.trim() || "New plan"))
          : {
              id: newId(),
              name: uniqueName(s.plans, name?.trim() || `Copy of ${example ? "the example" : cur.name}`),
              household: structuredClone(example ? exampleOf(s) : cur.household),
              settings: structuredClone(example ? fromExample(s.demoSettings) : cur.settings),
              touchedAt: now,
              balancesAt: example ? now : cur.balancesAt,
            };
        return bump(addPlan(s, plan));
      }),
    [commit],
  );

  const renamePlan = useCallback(
    (id: string, name: string) =>
      commit((s) => {
        const clean = name.trim().slice(0, 60);
        const p = s.plans.find((x) => x.id === id);
        if (!p || !clean || p.name === clean) return s;
        return { ...s, plans: s.plans.map((x) => (x === p ? { ...x, name: uniqueName(s.plans.filter((y) => y !== p), clean) } : x)) };
      }),
    [commit],
  );

  const deletePlan = useCallback(
    (id: string) =>
      commit((s) => {
        if (!s.plans.some((p) => p.id === id)) return s;
        const left = s.plans.filter((p) => p.id !== id);
        const plansNext = left.length ? left : [blankPlan(newId(), FIRST_NAME)];
        const next = { ...s, plans: plansNext, activeId: s.activeId === id ? plansNext[0].id : s.activeId };
        return s.mode === "own" && s.activeId === id ? bump(next) : next;
      }),
    [commit],
  );

  // Re-roll the example. A fresh nonzero seed → a new randomized household; the
  // generator is deterministic in the seed, so the new example is reproducible and
  // stays put until the next re-roll. Math.random is fine here (browser UI event).
  // Amounts set by hand for the last example's years don't fit a new one.
  const newExample = useCallback(
    () =>
      commit((s) => ({
        ...s,
        mode: "demo",
        demoSeed: (Math.floor(Math.random() * 0x7fffffff) || 1) + 1,
        demoOverrides: null,
        demoSettings: { ...s.demoSettings, ...NO_YEAR_EDITS },
      })),
    [commit],
  );

  // Memoized so it keeps a STABLE reference across renders (demoHousehold()
  // deep-copies on each call) — otherwise every settings change would hand
  // consumers a brand-new household object and needlessly rerun the heavy
  // engines (Monte Carlo, projections).
  const ownHousehold = active.household;
  const household = useMemo(() => {
    // Derive taxable dividend totals from per-holding data (when present) so the
    // tax engine and every view agree on the same per-share-based numbers.
    return syncHouseholdDividends(mode === "demo" ? exampleOf({ demoSeed, demoOverrides }) : ownHousehold);
  }, [mode, ownHousehold, demoOverrides, demoSeed]);

  /** Edit the household on screen. Entering real numbers on the example starts a
   *  plan of your own from it (your existing plans are never touched). */
  const edit = useCallback(
    (fn: (h: Household) => Household, balances: boolean) =>
      commit((s) => {
        const now = Date.now();
        const cur = s.plans.find((p) => p.id === s.activeId) ?? s.plans[0];
        const stamp = { touchedAt: now, ...(balances ? { balancesAt: now } : {}) };
        if (s.mode === "own") {
          const next = { ...cur, household: fn(cur.household), ...stamp };
          return { ...s, plans: s.plans.map((p) => (p === cur ? next : p)) };
        }
        const made = { household: fn(exampleOf(s)), settings: fromExample(s.demoSettings), touchedAt: now, balancesAt: now };
        // The first plan, still empty, takes it; otherwise it's a new plan.
        if (isEmpty(cur)) {
          return { ...s, mode: "own", demoOverrides: null, plans: s.plans.map((p) => (p === cur ? { ...cur, ...made } : p)) };
        }
        return addPlan(s, { id: newId(), name: uniqueName(s.plans, "Copy of the example"), ...made });
      }),
    [commit],
  );

  const updateHousehold = useCallback(
    (patch: Partial<Household>) => {
      // Adjusting only the exploratory levers (who you are, when you retire, Social
      // Security, spending) while exploring the example stays ON the example (no
      // fork) — these are "what if?" dials, not data entry. Entering real account
      // balances is what forks you into "your own numbers".
      const keys = Object.keys(patch);
      if (latest.current.mode === "demo" && keys.length > 0 && keys.every((k) => EXPLORATORY_KEYS.has(k))) {
        commit((s) => ({ ...s, demoOverrides: { ...(s.demoOverrides ?? {}), ...patch } }));
        return;
      }
      edit((h) => ({ ...h, ...patch }), false);
    },
    [commit, edit],
  );

  const setAccounts = useCallback((accounts: Account[]) => edit((h) => ({ ...h, accounts }), true), [edit]);

  const upsertAccount = useCallback(
    (a: Account) =>
      edit((h) => {
        const exists = h.accounts.some((x) => x.id === a.id);
        return { ...h, accounts: exists ? h.accounts.map((x) => (x.id === a.id ? a : x)) : [...h.accounts, a] };
      }, true),
    [edit],
  );

  const removeAccount = useCallback(
    (id: string) => edit((h) => ({ ...h, accounts: h.accounts.filter((x) => x.id !== id) }), true),
    [edit],
  );

  // The example has its own settings, so choices made while exploring it never
  // count as (or change) the user's own.
  const updateSettings = useCallback(
    (patch: Partial<PlannerSettings>, opts?: { quiet?: boolean }) => {
      if (latest.current.mode === "demo") {
        commit((s) => ({ ...s, demoSettings: { ...withWindow(s.demoSettings, exampleOf(s)), ...patch } }));
        return;
      }
      patchPlan((p) => ({ ...p, settings: { ...withWindow(p.settings, p.household), ...patch }, ...(opts?.quiet ? {} : { touchedAt: Date.now() }) }));
    },
    [commit, patchPlan],
  );

  const resetOwn = useCallback(() => {
    if (latest.current.activeId === FIRST_ID) for (const k of [OLD_OWN, OLD_SETTINGS, OLD_META]) write(k, null);
    patchPlan((p) => ({ ...p, household: emptyHousehold(), settings: { ...p.settings, ...NO_YEAR_EDITS } }));
  }, [patchPlan]);

  // ── Return-assumption reconciler — the ONE place the rate follows the mix. ──
  // A chosen card (settings.returnChoice) is a standing choice like "Expected for
  // MY mix", so when holdings/prices change the numeric rate is re-derived here
  // and nowhere else. Saves that predate returnChoice adopt the card their rate
  // already matches; the untouched 5% factory default is ASSUMED to be the
  // Expected card (an assumption only: the markets step labels it "not chosen"
  // until the user picks a card, tracked in settings.decided.returns). Any other unmatched rate is a deliberate custom number and is
  // NEVER moved (it renders as a "Custom" chip on the markets step).
  useEffect(() => {
    if (!ready) return;
    const rm = returnModel(household.accounts);
    const choice =
      settings.returnChoice ??
      matchReturnChoice(rm, settings.returnRate) ??
      (settings.returnRate === DEFAULT_SETTINGS.returnRate ? "expected" : null);
    if (!choice) return;
    const rate = resolveReturnRate(rm, choice);
    if (settings.returnChoice !== choice || Math.abs(rate - settings.returnRate) > 0.0005) {
      // Automatic bookkeeping, not an edit: it doesn't mark the plan as touched.
      updateSettings({ returnChoice: choice, returnRate: rate }, { quiet: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, household.accounts, settings.returnChoice, settings.returnRate, updateSettings]);

  const applyLivePrices = useCallback(
    (prices: Record<string, number>) => {
      patchOwn((prev) => {
        let changed = false;
        const accounts = prev.accounts.map((a) => {
          if (!a.holdings || a.holdings.length === 0) return a;
          let accChanged = false;
          const holdings = a.holdings.map((h) => {
            // Cash/fixed-dollar lines (imported money markets, bonds, CDs) are
            // pegged at $1 — never let a same-named real fund re-price them.
            if (h.type === "cash" || !h.ticker) return h;
            const p = prices[h.ticker?.toUpperCase()];
            if (p != null && p > 0 && Math.abs((h.price ?? 0) - p) > 1e-6) {
              accChanged = true;
              changed = true;
              return { ...h, price: p };
            }
            return h;
          });
          return accChanged ? syncAccountFromHoldings({ ...a, holdings }) : a;
        });
        if (!changed) return prev;
        return { ...prev, accounts };
      });
    },
    [patchOwn],
  );

  // Apply fresh per-symbol dividend data (DPS + growth) to your own holdings,
  // leaving any holding the user has hand-edited (dividendManual) untouched. Feeds
  // the per-holding dividend-income model in the engine.
  const applyLiveDividends = useCallback(
    (divBySymbol: Record<string, { dps: number; growth: number | null; capGainDps?: number }>) => {
      patchOwn((prev) => {
        let changed = false;
        const accounts = prev.accounts.map((a) => {
          if (!a.holdings || a.holdings.length === 0) return a;
          let accChanged = false;
          const holdings = a.holdings.map((h) => {
            if (h.dividendManual) return h; // user override wins
            const d = divBySymbol[h.ticker?.toUpperCase()];
            if (!d) return h;
            const nextGrowth = d.growth ?? h.dividendGrowthRate;
            // The feed can't split ST from LT, so the whole auto cap-gain estimate
            // seeds the LONG-TERM line (the typical case); the user can shift a
            // short-term portion over from their fund's distribution page.
            const nextLtCapGain = d.capGainDps ?? 0;
            if (
              Math.abs((h.dividendPerShare ?? -1) - d.dps) > 1e-6 ||
              h.dividendGrowthRate !== nextGrowth ||
              Math.abs((h.ltCapGainDistPerShare ?? 0) - nextLtCapGain) > 1e-6
            ) {
              accChanged = true;
              changed = true;
              return { ...h, dividendPerShare: d.dps, dividendGrowthRate: nextGrowth, ltCapGainDistPerShare: nextLtCapGain };
            }
            return h;
          });
          return accChanged ? { ...a, holdings } : a;
        });
        if (!changed) return prev;
        return { ...prev, accounts };
      });
    },
    [patchOwn],
  );

  const loadOwn = useCallback(
    (h: Household, s?: Partial<PlannerSettings>, name?: string) =>
      commit((st) => {
        const cur = st.plans.find((p) => p.id === st.activeId) ?? st.plans[0];
        const now = Date.now();
        // A restored backup brings its own settings and nothing else: no choice
        // from another plan carries into it. Anything it predates reads "not chosen".
        const { decidedDemo: _old, ...saved } = (s ?? {}) as Partial<PlannerSettings> & { decidedDemo?: unknown };
        const made = { household: h, settings: { ...DEFAULT_SETTINGS, ...saved }, touchedAt: now, balancesAt: now };
        if (isEmpty(cur)) {
          const plan = { ...cur, ...made, name: name ? uniqueName(st.plans.filter((p) => p !== cur), name) : cur.name };
          return { ...st, mode: "own", plans: st.plans.map((p) => (p === cur ? plan : p)) };
        }
        return addPlan(st, { id: newId(), name: uniqueName(st.plans, name || "From backup file"), ...made });
      }),
    [commit],
  );

  const planKey = mode === "demo" ? "demo" : active.id;
  const planName = mode === "demo" ? "Example" : active.name;
  const meta = useMemo(() => ({ touchedAt: active.touchedAt, balancesAt: active.balancesAt }), [active.touchedAt, active.balancesAt]);

  const value = useMemo<Store>(
    () => ({
      ready,
      mode,
      household,
      settings,
      plans,
      planKey,
      planName,
      switches,
      selectPlan,
      createPlan,
      renamePlan,
      deletePlan,
      setMode,
      newExample,
      updateHousehold,
      setAccounts,
      upsertAccount,
      removeAccount,
      updateSettings,
      resetOwn,
      meta,
      markReviewed: () => patchPlan((p) => ({ ...p, touchedAt: Date.now() })),
      markBalancesCurrent: () => patchPlan((p) => ({ ...p, balancesAt: Date.now() })),
      applyLivePrices,
      applyLiveDividends,
      loadOwn,
    }),
    [ready, mode, household, settings, plans, planKey, planName, switches, selectPlan, createPlan, renamePlan, deletePlan, setMode, newExample, updateHousehold, setAccounts, upsertAccount, removeAccount, updateSettings, resetOwn, meta, patchPlan, applyLivePrices, applyLiveDividends, loadOwn],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** The example household as it stands on screen. */
function exampleOf(s: Pick<State, "demoSeed" | "demoOverrides">): Household {
  const h = demoHousehold(s.demoSeed);
  return s.demoOverrides ? { ...h, ...s.demoOverrides } : h;
}

/** Settings for a plan started from the example: its numbers, but none of its
 *  decisions (those were made for the example, not for the user's money). */
function fromExample(s: PlannerSettings): PlannerSettings {
  return { ...s, decided: undefined, walkthroughDone: undefined, planCustomized: false, doneActions: undefined };
}

const isEmpty = (p: SavedPlan) => p.household.accounts.length === 0;
const addPlan = (s: State, plan: SavedPlan): State => ({ ...s, mode: "own", demoOverrides: null, plans: [...s.plans, plan], activeId: plan.id });
const bump = (s: State): State => ({ ...s, switches: s.switches + 1 });
const newId = () => `p${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;

/** `name`, or "name 2", "name 3"… when another plan already has it. */
function uniqueName(plans: SavedPlan[], name: string): string {
  const taken = new Set(plans.map((p) => p.name.toLowerCase()));
  if (!taken.has(name.toLowerCase())) return name;
  for (let n = 2; ; n++) if (!taken.has(`${name} ${n}`.toLowerCase())) return `${name} ${n}`;
}

export function useStore(): Store {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useStore must be used within HouseholdProvider");
  return ctx;
}
