/** Shared types for the reply-bot pipeline. All data in this repo is synthetic. */

export const INTENTS = [
  "order_status",
  "delivery_date",
  "lost_parcel",
  "refund_request",
  "return_request",
  "chargeback",
  "feedback_threat",
  "discount_request",
  "product_question",
  "other",
] as const;

export type Intent = (typeof INTENTS)[number];

/** Order facts the bot is allowed to rely on (would come from the order system). */
export interface OrderContext {
  orderId?: string;
  /** Carrier-provided estimated delivery date (ISO yyyy-mm-dd). Only source of truth for dates. */
  carrierEta?: string;
  /** Days since the parcel was marked delivered, if delivered. */
  daysSinceDelivery?: number;
  /** Whether the order is inside the return window per policy. */
  withinReturnWindow?: boolean;
}

export interface CustomerMessage {
  id: string;
  text: string;
  context?: OrderContext;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
}

export interface ClassifyResult {
  intent: Intent;
  confidence: number;
  usage: Usage;
}

export interface DraftResult {
  text: string;
  usage: Usage;
}

/** Abstraction over the model. The demo ships a deterministic mock; a real client would implement the same shape. */
export interface LlmClient {
  readonly model: string;
  classify(message: CustomerMessage): Promise<ClassifyResult>;
  draft(input: DraftInput): Promise<DraftResult>;
}

export interface DraftInput {
  message: CustomerMessage;
  intent: Intent;
  examples: RetrievedReply[];
}

export interface PastReply {
  id: string;
  intent: Intent;
  customer: string;
  reply: string;
}

export interface RetrievedReply extends PastReply {
  score: number;
}

export type EscalationReason =
  | "refund"
  | "lost_parcel"
  | "chargeback"
  | "feedback_threat"
  | "low_confidence";

export interface EscalationDecision {
  escalate: boolean;
  reasons: EscalationReason[];
  /** Human-readable evidence (matched phrases / intent) for the audit log. */
  evidence: string[];
}

export type PromiseKind = "refund" | "replacement" | "discount" | "date";

export interface PromiseViolation {
  kind: PromiseKind;
  sentence: string;
  matched: string;
}

export interface PromiseCheck {
  violations: PromiseViolation[];
  /** Draft with offending sentences removed and a safe hand-off line appended (if needed). */
  sanitized: string;
}

export type Outcome = "draft" | "escalated";

export interface PipelineResult {
  messageId: string;
  outcome: Outcome;
  intent: Intent;
  confidence: number;
  escalation: EscalationDecision;
  retrievedIds: string[];
  /** Draft straight from the model, before the promise guard. Empty when escalated pre-draft. */
  rawDraft: string;
  /** What a human agent would see for approval. */
  finalDraft: string;
  promiseViolations: PromiseViolation[];
  usage: Usage;
  costUsd: number;
}
