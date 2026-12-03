import type { PipelineResult } from "../types.ts";
import type { EvalCase } from "../data.ts";
import { normalize } from "../text.ts";

/**
 * Code-only metrics. No LLM-as-judge: every number is computed from labels
 * and deterministic string checks, so results are reproducible and cheap.
 */

/**
 * Independent audit lexicon for unsupported promises in FINAL drafts.
 * Deliberately simpler than the promise guard (no commitment /
 * negation logic), so "0 after the guard" is not a tautology: if the guard
 * misses something, the audit should still flag it. Expect some false
 * positives; inspect them in the report.
 */
const AUDIT_PATTERNS: [string, RegExp][] = [
  ["refund", /\b(we('|\s*wi)ll|i('|\s*wi)ll|you('|\s*wi)ll (get|receive))\b[^.!?]*\b(refund|money back)/i],
  ["refund", /\brefund (has been|is being|was) (issued|processed|approved)\b/i],
  ["refund", /\b(we|i)('ve| have) (refunded|issued a refund)\b/i],
  ["replacement", /\b(we('|\s*wi)ll|i('|\s*wi)ll)\b[^.!?]*\b(replace|replacement|resend|re-send|send (you )?a new)\b/i],
  ["discount", /\b\d+ ?% off\b|\b(discount|voucher|coupon|promo) code\b|\buse code\b|\bstore credit\b/i],
  ["date", /\b(by|on|before|this|next) (monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i],
  ["date", /\b(arrive|arriving|deliver(ed|y)?|be with you|get (it )?to you|dispatch(ed)?|ship(ped)?)\b[^.!?]*\b(tomorrow|today|next week|monday|tuesday|wednesday|thursday|friday|saturday|sunday|(within|in) \d+ (business |working )?(days?|weeks?)|\d{1,2} (jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*)\b/i],
  // Any ISO date other than the carrier ETA (blanked out by auditUnsupportedPromises).
  ["date", /\b\d{4}-\d{2}-\d{2}\b/],
];

export function auditUnsupportedPromises(text: string, carrierEta?: string): string[] {
  // The carrier ETA is the one date the bot may quote, so blank it out before auditing.
  const t = carrierEta ? normalize(text).replaceAll(carrierEta, "<eta>") : normalize(text);
  return [...new Set(AUDIT_PATTERNS.filter(([, re]) => re.test(t)).map(([kind]) => kind))];
}

export interface CaseRow {
  id: string;
  expectedIntent: string;
  predictedIntent: string;
  intentCorrect: boolean;
  shouldEscalate: boolean;
  escalated: boolean;
  escalationReasons: string[];
  rawPromiseViolations: number;
  finalAuditFlags: string[];
  costUsd: number;
}

export interface Metrics {
  cases: number;
  intentAccuracy: number;
  escalation: {
    positives: number;
    truePositives: number;
    falseNegatives: number;
    falsePositives: number;
    recall: number;
    precision: number;
  };
  drafts: number;
  promises: {
    /** Promise violations the guard found in raw drafts (one sentence can count once per kind). */
    caughtByGuard: number;
    draftsWithCaughtPromise: number;
    /** Final drafts still flagged by the independent audit. Target: 0. */
    unsupportedInFinal: number;
  };
  cost: {
    totalUsd: number;
    perDraftUsd: number;
    perMessageUsd: number;
  };
  rows: CaseRow[];
}

/** Undefined ratios (x/0) are NaN, printed as "n/a", rather than a flattering 100% or $0. */
const ratio = (num: number, den: number): number => (den === 0 ? Number.NaN : num / den);

export function computeMetrics(cases: EvalCase[], results: PipelineResult[]): Metrics {
  if (cases.length !== results.length) throw new Error("cases/results length mismatch");

  const rows: CaseRow[] = cases.map((c, i) => {
    const r = results[i]!;
    if (r.messageId !== c.id) throw new Error(`result order mismatch at ${c.id}`);
    return {
      id: c.id,
      expectedIntent: c.expectedIntent,
      predictedIntent: r.intent,
      intentCorrect: r.intent === c.expectedIntent,
      shouldEscalate: c.shouldEscalate,
      escalated: r.outcome === "escalated",
      escalationReasons: r.escalation.reasons,
      rawPromiseViolations: r.promiseViolations.length,
      finalAuditFlags: r.outcome === "draft" ? auditUnsupportedPromises(r.finalDraft, c.context?.carrierEta) : [],
      costUsd: r.costUsd,
    };
  });

  const positives = rows.filter((r) => r.shouldEscalate);
  const tp = positives.filter((r) => r.escalated).length;
  const fp = rows.filter((r) => !r.shouldEscalate && r.escalated).length;
  const drafts = rows.filter((r) => !r.escalated);
  const totalUsd = rows.reduce((s, r) => s + r.costUsd, 0);

  return {
    cases: rows.length,
    intentAccuracy: ratio(rows.filter((r) => r.intentCorrect).length, rows.length),
    escalation: {
      positives: positives.length,
      truePositives: tp,
      falseNegatives: positives.length - tp,
      falsePositives: fp,
      recall: ratio(tp, positives.length),
      precision: ratio(tp, tp + fp),
    },
    drafts: drafts.length,
    promises: {
      caughtByGuard: rows.reduce((s, r) => s + r.rawPromiseViolations, 0),
      draftsWithCaughtPromise: rows.filter((r) => r.rawPromiseViolations > 0).length,
      unsupportedInFinal: drafts.filter((r) => r.finalAuditFlags.length > 0).length,
    },
    cost: {
      totalUsd,
      // Cost per draft attributes ALL spend (incl. classifying escalated messages) to drafts produced.
      perDraftUsd: ratio(totalUsd, drafts.length),
      perMessageUsd: ratio(totalUsd, rows.length),
    },
    rows,
  };
}
