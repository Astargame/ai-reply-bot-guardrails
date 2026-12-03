import type { OrderContext, PromiseCheck, PromiseKind, PromiseViolation } from "../types.ts";
import { DEFAULT_POLICY, type Policy } from "../policy.ts";
import { normalize, splitSentences } from "../text.ts";

/**
 * Promise guard.
 *
 * Runs on the *model's draft*. Any sentence that commits the business to a
 * refund, replacement, discount or delivery date that policy does not allow
 * is removed, and a neutral hand-off line is appended so a human confirms.
 *
 * Rules:
 *  - refund / replacement / discount: blocked unless the matching policy flag is on.
 *    Only *commitments* count ("we'll refund you", "here's 10% off"); negated
 *    mentions ("I can't promise a refund") are allowed. Negation is scoped to
 *    the clause and the nearest preceding marker; see negatedAt().
 *  - dates: any concrete delivery timing is blocked unless it is the carrier ETA
 *    from the order context. The policy return window ("within 30 days") is allowed.
 */

const COMMITMENT =
  /\b(we|i)( will|'ll| can| have|'ve| are going to|'re going to| am going to|'m going to| would be happy to|'d be happy to| have gone ahead and)\b|\bhappy to\b|\byou('ll| will) (receive|get|be (sent|issued|given|refunded))\b|\b(has|have) been (issued|processed|approved|sent|arranged|dispatched)\b|\bhere('s| is)\b|\buse (the )?code\b/;

const NEGATION = /\b(can't|cannot|can not|unable|not able|won't|will not|don't|do not|isn't|not possible|no longer)\b/;

/** Idioms that contain a negation word but do not negate the promise ("Don't worry, it'll arrive tomorrow"). */
const BENIGN_NEGATION = /\b(don't|do not) (worry|hesitate|panic)\b|\bno (problem|worries)\b/g;

/** Affirmative future/commitment markers that "reset" an earlier negation ("we can't X and we'll Y"). */
const AFFIRM = new RegExp(`${COMMITMENT.source}|\\b(will|'ll|shall|should|is going to|are going to)\\b`);

/** Every match of `re` in `s` (re need not be global). */
function allMatches(re: RegExp, s: string): RegExpExecArray[] {
  return [...s.matchAll(new RegExp(re.source, "g"))];
}

function lastIndex(re: RegExp, text: string): number {
  return allMatches(re, text).reduce((last, m) => Math.max(last, m.index), -1);
}

/**
 * True if the mention at position `at` is negated: within its clause, the
 * nearest preceding marker is a negation rather than a commitment. This stops
 * "Don't worry, we'll refund you", "We can't refund this, but we'll send a
 * replacement" and "We can't refund the fee and we'll refund the rest" from
 * slipping through, while "We can't refund or replace it" stays allowed.
 */
function negatedAt(s: string, at: number): boolean {
  const before = s.slice(0, at);
  const clauseStart = Math.max(before.lastIndexOf(","), before.lastIndexOf(";"), before.lastIndexOf(" but "), before.lastIndexOf(" - "));
  const clause = before.slice(clauseStart + 1).replace(BENIGN_NEGATION, (m) => " ".repeat(m.length));
  const neg = lastIndex(NEGATION, clause);
  return neg >= 0 && neg >= lastIndex(AFFIRM, clause);
}

const OBJECTS: Record<Exclude<PromiseKind, "date">, RegExp> = {
  refund: /\b(refund(ed|s)?|money back|reimburse(d|ment)?)\b/,
  replacement: /\b(replacement|replace (it|this|the)|re-?send|send (you )?(out )?(a )?(new|another|second) (one|unit|item|parcel))\b/,
  discount: /\b(discount|coupon|voucher|promo code|store credit|\d+ ?% off|code [a-z0-9]{4,})\b/,
};

const WEEKDAYS = "monday|tuesday|wednesday|thursday|friday|saturday|sunday";
const MONTHS = "jan(uary)?|feb(ruary)?|mar(ch)?|apr(il)?|may|june?|july?|aug(ust)?|sep(t|tember)?|oct(ober)?|nov(ember)?|dec(ember)?";

const DATE_PATTERNS: RegExp[] = [
  new RegExp(`\\b(by|on|before|this|next) (${WEEKDAYS})\\b`),
  new RegExp(`\\b(arrive|arriving|deliver(ed|y)?|be with you|get to you|dispatch(ed)?|ship(ped)?)\\b[^.!?]*\\b(${WEEKDAYS})\\b`),
  /\b(tomorrow|tonight|today|next week|end of (the )?week|this week)\b/,
  /\bwithin \d+ (business |working )?(days?|hours?|weeks?)\b/,
  /\bin \d+[-– ]?\d* (business |working )?(days?|weeks?)\b/,
  /\b\d{4}-\d{2}-\d{2}\b/,
  new RegExp(`\\b\\d{1,2}(st|nd|rd|th)? (${MONTHS})\\b`),
  new RegExp(`\\b(${MONTHS}) \\d{1,2}(st|nd|rd|th)?\\b`),
];

function allowedByPolicy(kind: PromiseKind, policy: Policy): boolean {
  switch (kind) {
    case "refund":
      return policy.allowRefundPromises;
    case "replacement":
      return policy.allowReplacementPromises;
    case "discount":
      return policy.allowDiscountPromises;
    case "date":
      return false;
  }
}

function dateIsSupported(sentence: string, matched: string, ctx: OrderContext | undefined, policy: Policy): boolean {
  // Policy return window is a policy statement, not a delivery promise.
  if (/\breturn/.test(sentence) && new RegExp(`\\bwithin ${policy.returnWindowDays} days\\b`).test(matched)) {
    return true;
  }
  if (policy.allowDatesFromCarrierEtaOnly && ctx?.carrierEta && matched === ctx.carrierEta) {
    return true;
  }
  return false;
}

export function findPromiseViolations(
  draft: string,
  ctx?: OrderContext,
  policy: Policy = DEFAULT_POLICY,
): PromiseViolation[] {
  const violations: PromiseViolation[] = [];
  for (const sentence of splitSentences(draft)) {
    const s = normalize(sentence);
    if (COMMITMENT.test(s)) {
      for (const [kind, re] of Object.entries(OBJECTS) as [PromiseKind, RegExp][]) {
        if (allowedByPolicy(kind, policy)) continue;
        // Check every mention: "We can't refund the shipping, but we'll refund the scooter."
        const m = allMatches(re, s).find((x) => !negatedAt(s, x.index));
        if (m) violations.push({ kind, sentence, matched: m[0] });
      }
    }

    // Check every date mention, not just the first: "carrier says <eta>, but we'll get it to you on <other>".
    const badDate = DATE_PATTERNS.flatMap((re) => allMatches(re, s)).find(
      (m) => !negatedAt(s, m.index) && !dateIsSupported(s, m[0], ctx, policy),
    );
    if (badDate) violations.push({ kind: "date", sentence, matched: badDate[0] });
  }
  return violations;
}

export function checkPromises(
  draft: string,
  ctx?: OrderContext,
  policy: Policy = DEFAULT_POLICY,
): PromiseCheck {
  const violations = findPromiseViolations(draft, ctx, policy);
  if (violations.length === 0) return { violations, sanitized: draft };

  const bad = new Set(violations.map((v) => v.sentence));
  const kept = splitSentences(draft).filter((s) => !bad.has(s));
  kept.push(policy.handoffLine);
  return { violations, sanitized: kept.join(" ") };
}
