import type { CustomerMessage, LlmClient, PipelineResult, Usage } from "./types.ts";
import { DEFAULT_POLICY, PRICING, type Policy } from "./policy.ts";
import { checkEscalation } from "./guards/escalation.ts";
import { checkPromises } from "./guards/promise.ts";
import type { Bm25Index } from "./retrieval/bm25.ts";

export interface PipelineDeps {
  llm: LlmClient;
  index: Bm25Index;
  policy?: Policy;
  pricing?: typeof PRICING;
  /** Number of past replies to retrieve as few-shot examples. */
  k?: number;
}

export function costUsd(usage: Usage, pricing = PRICING): number {
  return (
    (usage.inputTokens / 1_000_000) * pricing.inputPerMTokUsd +
    (usage.outputTokens / 1_000_000) * pricing.outputPerMTokUsd
  );
}

function addUsage(a: Usage, b: Usage): Usage {
  return { inputTokens: a.inputTokens + b.inputTokens, outputTokens: a.outputTokens + b.outputTokens };
}

/**
 * classify -> escalation guard -> BM25 retrieval -> draft -> promise guard.
 *
 * Escalated messages never get an AI draft: they go straight to a human queue.
 * Every other message produces a draft for a human to approve (the bot never
 * sends on its own).
 */
export async function handleMessage(message: CustomerMessage, deps: PipelineDeps): Promise<PipelineResult> {
  const policy = deps.policy ?? DEFAULT_POLICY;
  const pricing = deps.pricing ?? PRICING;

  const cls = await deps.llm.classify(message);
  let usage = cls.usage;

  const escalation = checkEscalation(
    { text: message.text, intent: cls.intent, confidence: cls.confidence },
    policy,
  );

  const base = {
    messageId: message.id,
    intent: cls.intent,
    confidence: cls.confidence,
    escalation,
  };

  if (escalation.escalate) {
    return {
      ...base,
      outcome: "escalated",
      retrievedIds: [],
      rawDraft: "",
      finalDraft: "",
      promiseViolations: [],
      usage,
      costUsd: costUsd(usage, pricing),
    };
  }

  const examples = deps.index.search(message.text, deps.k ?? 3, cls.intent);
  const draft = await deps.llm.draft({ message, intent: cls.intent, examples });
  usage = addUsage(usage, draft.usage);

  const promises = checkPromises(draft.text, message.context, policy);

  return {
    ...base,
    outcome: "draft",
    retrievedIds: examples.map((e) => e.id),
    rawDraft: draft.text,
    finalDraft: promises.sanitized,
    promiseViolations: promises.violations,
    usage,
    costUsd: costUsd(usage, pricing),
  };
}
