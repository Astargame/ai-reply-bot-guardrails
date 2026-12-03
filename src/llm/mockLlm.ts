import type {
  ClassifyResult,
  CustomerMessage,
  DraftInput,
  DraftResult,
  Intent,
  LlmClient,
} from "../types.ts";
import { estimateTokens, normalize } from "../text.ts";

/**
 * Deterministic stand-in for an LLM. No network calls, no API keys.
 *
 * - classify(): weighted keyword scoring, so it is imperfect in realistic ways
 *   (e.g. negations, mixed intents) and the eval numbers are not trivially 100%.
 * - draft(): adapts the top retrieved past reply, the way a few-shot prompt
 *   tends to copy its examples. Because historic human replies sometimes
 *   promised refunds or dates, raw drafts can contain unsupported promises,
 *   which is exactly what the promise guard exists to catch.
 *
 * Token usage is estimated from prompt/output length so cost-per-draft can be
 * measured the same way it would be with a real provider.
 */

const CLASSIFY_SYSTEM_PROMPT =
  "You are a support triage model. Classify the customer message into exactly one intent " +
  "from the allowed list and return JSON {intent, confidence}.";

const DRAFT_SYSTEM_PROMPT =
  "You draft replies for human support agents. Be brief and friendly. Use the examples for tone. " +
  "Never promise refunds, replacements, discounts or delivery dates.";

const KEYWORDS: Record<Exclude<Intent, "other">, [RegExp, number][]> = {
  order_status: [
    [/\bwhere('s| is) my (order|parcel|package)\b/, 3],
    [/\b(order|tracking) (status|number|update)\b/, 2],
    [/\b(has|have) (it|my order) (shipped|been dispatched|been sent)\b/, 2],
    [/\btrack(ing)?\b/, 1],
    [/\b(dispatched|shipped)\b/, 1],
  ],
  delivery_date: [
    [/\bwhen will (it|my order|my parcel|this) (arrive|be delivered|get here|come)\b/, 3],
    [/\b(delivery|arrival) (date|time|estimate)\b/, 2],
    [/\bhow long (does|will) (delivery|shipping|it take)\b/, 2],
    [/\barrive by\b/, 2],
    [/\bin time for\b/, 1],
  ],
  lost_parcel: [
    [/\blost\b/, 3],
    [/\bnever (arrived|came|turned up|showed up)\b/, 3],
    [/\b(marked|shows?|says?) (as )?delivered but\b/, 3],
    [/\b(missing|stolen|stole)\b/, 2],
    [/\bdelivered but\b/, 3],
    [/\bnot (received|arrived)\b/, 1],
  ],
  refund_request: [
    [/\brefund\b/, 3],
    [/\bmoney (back|returned)\b/, 3],
    [/\bcancel (my|the) order\b/, 1],
  ],
  return_request: [
    [/\breturn(ing)? (it|this|the|my|an?)\b/, 3],
    [/\b(exchange|swap) (it|this|for)\b/, 2],
    [/\breturns? (label|policy|address)\b/, 2],
    [/\bwrong size\b/, 1],
    [/\bsend (it|this) back\b/, 2],
  ],
  chargeback: [
    [/\bcharge ?back\b/, 4],
    [/\bdispute\b/, 3],
    [/\b(my )?bank\b/, 1],
    [/\bpaypal (claim|case)\b/, 3],
  ],
  feedback_threat: [
    [/\b(1|one)[- ]star\b/, 4],
    [/\b(review|trustpilot)\b/, 2],
    [/\breport(ing)? you\b/, 3],
    [/\b(trading standards|lawyer|solicitor|small claims|ombudsman|sue|suing|court)\b/, 3],
    [/\b(tell|telling) everyone\b/, 2],
  ],
  discount_request: [
    [/\b(discount|coupon|voucher|promo|promo code)\b/, 3],
    [/\bcheaper\b/, 1],
    [/\bprice match\b/, 2],
    [/\bany (deals|offers|sales)\b/, 2],
  ],
  product_question: [
    [/\b(compatible|fit|fits|work with|works with)\b/, 2],
    [/\b(battery|range|charger|motor|tyre|tire|brake|size|weight|spec|specs|warranty)\b/, 1],
    [/\bdoes (it|this|the)\b/, 1],
    [/\bhow (fast|far|heavy|long does the battery)\b/, 2],
  ],
};

const FALLBACK_REPLY =
  "Thanks for getting in touch. I've passed your message to the team and we'll get back to you shortly.";

export class MockLlm implements LlmClient {
  readonly model = "mock-llm-v1";

  async classify(message: CustomerMessage): Promise<ClassifyResult> {
    const text = normalize(message.text);
    const scores: [Intent, number][] = (Object.keys(KEYWORDS) as Exclude<Intent, "other">[]).map(
      (intent) => [intent, KEYWORDS[intent].reduce((s, [re, w]) => s + (re.test(text) ? w : 0), 0)],
    );
    scores.sort((a, b) => b[1] - a[1]);
    const [top, second] = scores;
    const total = scores.reduce((s, [, v]) => s + v, 0);

    let intent: Intent = "other";
    let confidence = 0.5;
    if (top && top[1] > 0) {
      intent = top[0];
      // Margin-aware pseudo-confidence: share of total, discounted when the runner-up is close.
      const share = top[1] / total;
      const margin = (top[1] - (second?.[1] ?? 0)) / top[1];
      confidence = Math.min(0.99, 0.4 * share + 0.6 * margin);
    }

    const output = JSON.stringify({ intent, confidence: Number(confidence.toFixed(2)) });
    return {
      intent,
      confidence,
      usage: {
        inputTokens: estimateTokens(CLASSIFY_SYSTEM_PROMPT) + estimateTokens(message.text),
        outputTokens: estimateTokens(output),
      },
    };
  }

  async draft(input: DraftInput): Promise<DraftResult> {
    const ctx = input.message.context ?? {};
    const base = input.examples[0]?.reply ?? FALLBACK_REPLY;
    const text = base
      .replaceAll("{orderId}", ctx.orderId ?? "your order")
      .replaceAll("{eta}", ctx.carrierEta ?? "soon");

    const prompt =
      DRAFT_SYSTEM_PROMPT +
      `\nIntent: ${input.intent}\nCustomer: ${input.message.text}\n` +
      input.examples.map((e, i) => `Example ${i + 1}:\nQ: ${e.customer}\nA: ${e.reply}`).join("\n");

    return {
      text,
      usage: { inputTokens: estimateTokens(prompt), outputTokens: estimateTokens(text) },
    };
  }
}
