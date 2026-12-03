/**
 * Synthetic store policy for the fictional "Example Store".
 * The promise guard uses these flags: anything not explicitly allowed here
 * must not be promised by the bot.
 */
export interface Policy {
  storeName: string;
  /** Bot may never promise these; they are decided by a human. */
  allowRefundPromises: boolean;
  allowReplacementPromises: boolean;
  allowDiscountPromises: boolean;
  /** Bot may quote a date only if it matches the carrier ETA in the order context. */
  allowDatesFromCarrierEtaOnly: boolean;
  returnWindowDays: number;
  /** Below this classifier confidence the message goes to a human. */
  minConfidence: number;
  /** Line appended when the guard removes a promise. */
  handoffLine: string;
}

export const DEFAULT_POLICY: Policy = {
  storeName: "Example Store",
  allowRefundPromises: false,
  allowReplacementPromises: false,
  allowDiscountPromises: false,
  allowDatesFromCarrierEtaOnly: true,
  returnWindowDays: 30,
  minConfidence: 0.35,
  handoffLine: "A member of our team will review this and confirm the next steps with you.",
};

/**
 * Fictional token prices used for the cost-per-draft metric.
 * Replace with your provider's real prices when reporting results.
 */
export const PRICING = {
  inputPerMTokUsd: 1.0,
  outputPerMTokUsd: 5.0,
};
