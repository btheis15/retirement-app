/**
 * "What if the law changes?" Nobody knows future law, so the plan uses today's
 * unless the user turns one of these on to see how the plan would hold up.
 */
export interface LawChange {
  /** Federal income tax rates this much higher (0.1 = a 22% rate becomes 24.2%). */
  taxUp?: number;
  taxFrom?: number;
  /** Social Security checks this much lower (0.22 = 22% less). */
  ssCut?: number;
  ssFrom?: number;
}
export interface LawYear {
  rateFactor: number;
  ssFactor: number;
}
/** What Social Security's trustees project if Congress does nothing: the fund
 *  runs short late in 2032, and incoming payroll tax covers 78% of benefits. */
export const SS_SHORTFALL = { year: 2033, cut: 0.22 };

export function lawIn(l: LawChange | null | undefined, year: number): LawYear | undefined {
  if (!l) return undefined;
  const rateFactor = l.taxUp && year >= (l.taxFrom ?? 0) ? 1 + l.taxUp : 1;
  const ssFactor = l.ssCut && year >= (l.ssFrom ?? 0) ? Math.max(0, 1 - l.ssCut) : 1;
  return rateFactor === 1 && ssFactor === 1 ? undefined : { rateFactor, ssFactor };
}

/** "Social Security pays 22% less from 2033; federal tax rates are 15% higher from 2030" */
export function lawText(l: LawChange): string {
  const pct = (x: number) => `${Math.round(x * 100)}%`;
  return [
    l.ssCut ? `Social Security pays ${pct(l.ssCut)} less from ${l.ssFrom ?? "now"}` : "",
    l.taxUp ? `Federal tax rates are ${pct(l.taxUp)} higher from ${l.taxFrom ?? "now"}` : "",
  ].filter(Boolean).join("; ").replace("; Federal", "; federal");
}
