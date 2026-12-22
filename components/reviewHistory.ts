/**
 * On-device history of quarterly reviews (one snapshot per quarter, per
 * plan), so each new report can say what changed "since your last review".
 * localStorage only — like everything else in the app, nothing leaves the
 * device. Every access is guarded: private windows and blocked storage just
 * mean no history, never a broken report.
 */

import { ReviewSnapshot } from "@/lib/quarterly";

const KEY = (plan: string) => `rto-reviews-${plan}`;
const KEEP = 12; // three years of quarters

export function loadReviews(plan: string): ReviewSnapshot[] {
  try {
    const raw = localStorage.getItem(KEY(plan));
    const list = raw ? (JSON.parse(raw) as ReviewSnapshot[]) : [];
    return Array.isArray(list) ? list.sort((a, b) => a.at - b.at) : [];
  } catch {
    return [];
  }
}

/** Upsert this quarter's snapshot (a later view in the same quarter replaces
 *  it) and return the updated, oldest-first list. */
export function saveReview(plan: string, snap: ReviewSnapshot): ReviewSnapshot[] {
  const list = loadReviews(plan).filter((s) => s.quarter !== snap.quarter);
  list.push(snap);
  list.sort((a, b) => a.at - b.at);
  const trimmed = list.slice(-KEEP);
  try {
    localStorage.setItem(KEY(plan), JSON.stringify(trimmed));
  } catch {
    /* storage unavailable — the report still renders */
  }
  return trimmed;
}

/** The most recent review from an EARLIER quarter than `quarterKey`. */
export function previousReview(list: ReviewSnapshot[], quarterKey: string): ReviewSnapshot | null {
  const earlier = list.filter((s) => s.quarter < quarterKey);
  return earlier.length ? earlier[earlier.length - 1] : null;
}
