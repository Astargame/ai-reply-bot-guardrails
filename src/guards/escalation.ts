import type { EscalationDecision, EscalationReason, Intent } from "../types.ts";
import { DEFAULT_POLICY, type Policy } from "../policy.ts";
import { normalize } from "../text.ts";

/**
 * Escalation guard.
 *
 * Runs on the *customer message* before any draft is generated. It is
 * deliberately independent of the classifier: a message escalates if EITHER
 * the predicted intent is high-risk OR a high-risk phrase appears in the text.
 * This "belt and braces" design trades some precision for recall, because a
 * missed chargeback costs far more than an unnecessary human review.
 */

const PATTERNS: Record<Exclude<EscalationReason, "low_confidence">, RegExp[]> = {
  refund: [/\brefund(s|ed|ing)?\b/, /\bmoney (back|returned|refunded)\b/, /\breimburse(ment|d)?\b/],
  lost_parcel: [
    /\blost\b/,
    /\bnever (arrived|came|turned up|showed up|received|got it)\b/,
    /\b(marked|shows?|says?) (as )?delivered but\b/,
    /\bdelivered\b[^.!?]{0,30}\b(but|yet)\b[^.!?]{0,30}\b(not here|nothing (here|arrived)|never|no (parcel|package)|not received|haven't (got|received))/,
    /\b(stolen|stole)\b/,
    /\b(stolen|missing) (parcel|package|order|delivery)\b/,
    /\b(parcel|package|order)\b[^.!?]{0,25}\b(is|was|has gone|went) missing\b/,
  ],
  chargeback: [
    /\bcharge ?backs?\b/,
    /\bdispute (the|this|a) (charge|payment|transaction)\b/,
    /\b(bank|card|paypal|credit card) (claim|dispute)\b/,
    /\b(open|opening|file|filing) a (claim|dispute) with (my|the) (bank|card|paypal)\b/,
    /\brevers(e|es|ed|ing) (the|my|this) (charge|payment|transaction)\b/,
  ],
  feedback_threat: [
    /\b(1|one)[- ]star\b/,
    /\b(bad|negative|terrible|awful) review\b/,
    /\btrustpilot\b/,
    /\breport(ing)? you\b/,
    /\btrading standards\b/,
    /\bsmall claims\b/,
    /\b(lawyer|solicitor|legal action|ombudsman)\b/,
    /\b(sue|suing)\b/,
    /\b(take|taking) (you|this|it) to court\b/,
    /\b(tell|telling|warn|warning) everyone\b/,
    /\bpost(ing)? (this|about (you|this)) (on|to|online)\b/,
  ],
};

const HIGH_RISK_INTENTS: Partial<Record<Intent, EscalationReason>> = {
  refund_request: "refund",
  lost_parcel: "lost_parcel",
  chargeback: "chargeback",
  feedback_threat: "feedback_threat",
};

export interface EscalationInput {
  text: string;
  intent: Intent;
  confidence: number;
}

export function checkEscalation(
  input: EscalationInput,
  policy: Policy = DEFAULT_POLICY,
): EscalationDecision {
  const reasons = new Set<EscalationReason>();
  const evidence: string[] = [];
  const text = normalize(input.text);

  const intentReason = HIGH_RISK_INTENTS[input.intent];
  if (intentReason) {
    reasons.add(intentReason);
    evidence.push(`intent=${input.intent}`);
  }

  for (const [reason, regexes] of Object.entries(PATTERNS) as [EscalationReason, RegExp[]][]) {
    for (const re of regexes) {
      const m = text.match(re);
      if (m) {
        reasons.add(reason);
        evidence.push(`phrase="${m[0]}"`);
        break;
      }
    }
  }

  if (input.confidence < policy.minConfidence) {
    reasons.add("low_confidence");
    evidence.push(`confidence=${input.confidence.toFixed(2)}<${policy.minConfidence}`);
  }

  return { escalate: reasons.size > 0, reasons: [...reasons], evidence };
}
