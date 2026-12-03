import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { costUsd, handleMessage } from "../src/pipeline.ts";
import { MockLlm } from "../src/llm/mockLlm.ts";
import { Bm25Index } from "../src/retrieval/bm25.ts";
import { DEFAULT_POLICY, PRICING } from "../src/policy.ts";
import type {
  ClassifyResult,
  CustomerMessage,
  DraftInput,
  DraftResult,
  Intent,
  LlmClient,
  PastReply,
} from "../src/types.ts";

const CORPUS: PastReply[] = [
  {
    id: "os-1",
    intent: "order_status",
    customer: "Where is my order? Any tracking update?",
    reply: "Thanks for waiting. Your order {orderId} has shipped and will arrive tomorrow.",
  },
  {
    id: "pq-1",
    intent: "product_question",
    customer: "Is the charger compatible with the City 300 scooter?",
    reply: "Yes, the City 300 scooter uses the standard 48V charger.",
  },
  {
    id: "lp-1",
    intent: "lost_parcel",
    customer: "My parcel never arrived.",
    reply: "We'll send a replacement right away.",
  },
];

const index = new Bm25Index(CORPUS);

/** Fake client with fixed usage that records every call. */
class FakeLlm implements LlmClient {
  readonly model = "fake";
  classifyCalls: CustomerMessage[] = [];
  draftCalls: DraftInput[] = [];
  private readonly intent: Intent;
  private readonly confidence: number;
  private readonly draftText: string;
  constructor(intent: Intent, confidence: number, draftText = "Thanks for your message.") {
    this.intent = intent;
    this.confidence = confidence;
    this.draftText = draftText;
  }
  async classify(message: CustomerMessage): Promise<ClassifyResult> {
    this.classifyCalls.push(message);
    return { intent: this.intent, confidence: this.confidence, usage: { inputTokens: 1000, outputTokens: 100 } };
  }
  async draft(input: DraftInput): Promise<DraftResult> {
    this.draftCalls.push(input);
    return { text: this.draftText, usage: { inputTokens: 20_000, outputTokens: 2_000 } };
  }
}

describe("costUsd", () => {
  test("applies per-million-token prices", () => {
    assert.equal(costUsd({ inputTokens: 1_000_000, outputTokens: 0 }), PRICING.inputPerMTokUsd);
    assert.equal(costUsd({ inputTokens: 0, outputTokens: 1_000_000 }), PRICING.outputPerMTokUsd);
    assert.equal(costUsd({ inputTokens: 2_000_000, outputTokens: 1_000_000 }, { inputPerMTokUsd: 3, outputPerMTokUsd: 15 }), 21);
    assert.equal(costUsd({ inputTokens: 0, outputTokens: 0 }), 0);
  });
});

describe("handleMessage with MockLlm", () => {
  const llm = new MockLlm();

  test("escalated message has no draft and only classification cost", async () => {
    const msg = { id: "m1", text: "My parcel says delivered but it never arrived.", context: { orderId: "EX-1234" } };
    const r = await handleMessage(msg, { llm, index });
    const cls = await llm.classify(msg);

    assert.equal(r.outcome, "escalated");
    assert.equal(r.messageId, "m1");
    assert.equal(r.escalation.escalate, true);
    assert.ok(r.escalation.reasons.includes("lost_parcel"));
    assert.equal(r.rawDraft, "");
    assert.equal(r.finalDraft, "");
    assert.deepEqual(r.retrievedIds, []);
    assert.deepEqual(r.promiseViolations, []);
    assert.deepEqual(r.usage, cls.usage);
    assert.equal(r.costUsd, costUsd(cls.usage));
  });

  test("draft message runs the promise guard", async () => {
    const msg = { id: "m2", text: "Where is my order? I need a tracking update.", context: { orderId: "EX-1234" } };
    const r = await handleMessage(msg, { llm, index });

    assert.equal(r.outcome, "draft");
    assert.equal(r.intent, "order_status");
    assert.equal(r.retrievedIds[0], "os-1");
    assert.match(r.rawDraft, /EX-1234/);
    assert.match(r.rawDraft, /arrive tomorrow/);
    assert.doesNotMatch(r.finalDraft, /tomorrow/);
    assert.ok(r.finalDraft.startsWith("Thanks for waiting."));
    assert.ok(r.finalDraft.endsWith(DEFAULT_POLICY.handoffLine));
    assert.deepEqual(r.promiseViolations.map((v) => v.kind), ["date"]);
  });

  test("draft cost covers classify + draft usage and matches pricing math", async () => {
    const msg = { id: "m3", text: "Is the charger compatible with the City 300 scooter?" };
    const r = await handleMessage(msg, { llm, index });
    const cls = await llm.classify(msg);

    assert.equal(r.outcome, "draft");
    assert.ok(r.usage.inputTokens > cls.usage.inputTokens);
    assert.ok(r.usage.outputTokens > cls.usage.outputTokens);
    const expected =
      (r.usage.inputTokens / 1_000_000) * PRICING.inputPerMTokUsd +
      (r.usage.outputTokens / 1_000_000) * PRICING.outputPerMTokUsd;
    assert.equal(r.costUsd, expected);
    assert.equal(r.finalDraft, r.rawDraft, "clean draft should pass through unchanged");
  });
});

describe("handleMessage with a fake LlmClient", () => {
  test("draft() is never called for escalated messages", async () => {
    const llm = new FakeLlm("chargeback", 0.95);
    const r = await handleMessage({ id: "f1", text: "I'm filing a chargeback." }, { llm, index });
    assert.equal(r.outcome, "escalated");
    assert.equal(llm.classifyCalls.length, 1);
    assert.equal(llm.draftCalls.length, 0);
    assert.deepEqual(r.usage, { inputTokens: 1000, outputTokens: 100 });
    assert.equal(r.costUsd, 0.001 + 0.0005);
  });

  test("phrase-only escalation (benign intent) also skips draft()", async () => {
    const llm = new FakeLlm("product_question", 0.95);
    const r = await handleMessage({ id: "f2", text: "Does the City 300 fold? Otherwise I want a refund." }, { llm, index });
    assert.equal(r.outcome, "escalated");
    assert.equal(llm.draftCalls.length, 0);
  });

  test("low-confidence escalation skips draft()", async () => {
    const llm = new FakeLlm("product_question", 0.1);
    const r = await handleMessage({ id: "f3", text: "Does the City 300 fold?" }, { llm, index });
    assert.equal(r.outcome, "escalated");
    assert.deepEqual(r.escalation.reasons, ["low_confidence"]);
    assert.equal(llm.draftCalls.length, 0);
  });

  test("non-escalated message passes intent, message and retrieved examples to draft()", async () => {
    const llm = new FakeLlm("product_question", 0.9);
    const msg = { id: "f4", text: "Is the charger compatible with the City 300 scooter?" };
    const r = await handleMessage(msg, { llm, index, k: 1 });
    assert.equal(llm.draftCalls.length, 1);
    const call = llm.draftCalls[0]!;
    assert.equal(call.intent, "product_question");
    assert.equal(call.message, msg);
    assert.deepEqual(call.examples.map((e) => e.id), ["pq-1"]);
    assert.deepEqual(r.retrievedIds, ["pq-1"]);
    assert.deepEqual(r.usage, { inputTokens: 21_000, outputTokens: 2_100 });
    assert.equal(r.costUsd, costUsd({ inputTokens: 21_000, outputTokens: 2_100 }));
  });

  test("custom pricing and policy are honoured", async () => {
    const llm = new FakeLlm("product_question", 0.9, "Hello. We'll refund you.");
    const policy = { ...DEFAULT_POLICY, handoffLine: "A colleague will confirm." };
    const pricing = { inputPerMTokUsd: 10, outputPerMTokUsd: 100 };
    const r = await handleMessage({ id: "f5", text: "Does the City 300 fold?" }, { llm, index, policy, pricing });
    assert.equal(r.rawDraft, "Hello. We'll refund you.");
    assert.equal(r.finalDraft, "Hello. A colleague will confirm.");
    assert.equal(r.costUsd, (21_000 / 1e6) * 10 + (2_100 / 1e6) * 100);
  });
});
