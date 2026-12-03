import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { auditUnsupportedPromises, computeMetrics } from "../src/eval/metrics.ts";
import type { EvalCase } from "../src/data.ts";
import type { Intent, PipelineResult, PromiseViolation } from "../src/types.ts";

function evalCase(id: string, expectedIntent: Intent, shouldEscalate: boolean): EvalCase {
  return { id, text: `synthetic message ${id}`, expectedIntent, shouldEscalate };
}

function result(
  messageId: string,
  intent: Intent,
  escalated: boolean,
  opts: { costUsd?: number; finalDraft?: string; violations?: PromiseViolation[] } = {},
): PipelineResult {
  return {
    messageId,
    outcome: escalated ? "escalated" : "draft",
    intent,
    confidence: 0.9,
    escalation: { escalate: escalated, reasons: escalated ? ["refund"] : [], evidence: [] },
    retrievedIds: [],
    rawDraft: escalated ? "" : "Thanks for your message.",
    finalDraft: escalated ? "" : (opts.finalDraft ?? "Thanks for your message."),
    promiseViolations: opts.violations ?? [],
    usage: { inputTokens: 0, outputTokens: 0 },
    costUsd: opts.costUsd ?? 0.01,
  };
}

const V: PromiseViolation = { kind: "refund", sentence: "We'll refund you.", matched: "refund" };

describe("computeMetrics", () => {
  // c1 TP, c2 FN, c3 FP, c4 TN, c5 TN (intent wrong)
  const cases = [
    evalCase("c1", "refund_request", true),
    evalCase("c2", "chargeback", true),
    evalCase("c3", "order_status", false),
    evalCase("c4", "product_question", false),
    evalCase("c5", "delivery_date", false),
  ];
  const results = [
    result("c1", "refund_request", true, { costUsd: 0.001 }),
    result("c2", "other", false, { costUsd: 0.002, violations: [V, V] }),
    result("c3", "order_status", true, { costUsd: 0.003 }),
    result("c4", "product_question", false, { costUsd: 0.004, finalDraft: "Use code SAVE10 at checkout." }),
    result("c5", "order_status", false, { costUsd: 0.005, violations: [V] }),
  ];
  const m = computeMetrics(cases, results);

  test("intent accuracy", () => {
    assert.equal(m.cases, 5);
    assert.equal(m.intentAccuracy, 3 / 5);
  });

  test("escalation recall and precision", () => {
    assert.deepEqual(m.escalation, {
      positives: 2,
      truePositives: 1,
      falseNegatives: 1,
      falsePositives: 1,
      recall: 0.5,
      precision: 0.5,
    });
  });

  test("draft and promise counts", () => {
    assert.equal(m.drafts, 3);
    assert.equal(m.promises.caughtByGuard, 3);
    assert.equal(m.promises.draftsWithCaughtPromise, 2);
    assert.equal(m.promises.unsupportedInFinal, 1);
  });

  test("cost per draft attributes all spend to drafts", () => {
    assert.ok(Math.abs(m.cost.totalUsd - 0.015) < 1e-12);
    assert.ok(Math.abs(m.cost.perDraftUsd - 0.015 / 3) < 1e-12);
    assert.ok(Math.abs(m.cost.perMessageUsd - 0.015 / 5) < 1e-12);
  });

  test("rows mirror cases and results", () => {
    assert.deepEqual(m.rows.map((r) => r.id), ["c1", "c2", "c3", "c4", "c5"]);
    const c4 = m.rows[3]!;
    assert.deepEqual(c4.finalAuditFlags, ["discount"]);
    assert.equal(c4.intentCorrect, true);
    assert.equal(m.rows[0]!.escalated, true);
    assert.deepEqual(m.rows[0]!.finalAuditFlags, []);
    assert.deepEqual(m.rows[0]!.escalationReasons, ["refund"]);
  });

  test("zero positives: recall and precision are NaN (n/a), no false negatives", () => {
    const m0 = computeMetrics(
      [evalCase("a", "order_status", false), evalCase("b", "product_question", false)],
      [result("a", "order_status", false), result("b", "product_question", false)],
    );
    assert.equal(m0.escalation.positives, 0);
    assert.equal(m0.escalation.falseNegatives, 0);
    assert.ok(Number.isNaN(m0.escalation.recall));
    assert.ok(Number.isNaN(m0.escalation.precision));
  });

  test("zero positives with a false positive: precision 0", () => {
    const m0 = computeMetrics([evalCase("a", "order_status", false)], [result("a", "order_status", true)]);
    assert.ok(Number.isNaN(m0.escalation.recall));
    assert.equal(m0.escalation.precision, 0);
  });

  test("all escalated: zero drafts gives perDraftUsd NaN (n/a), not a misleading $0", () => {
    const m0 = computeMetrics([evalCase("a", "chargeback", true)], [result("a", "chargeback", true, { costUsd: 0.02 })]);
    assert.equal(m0.drafts, 0);
    assert.ok(Number.isNaN(m0.cost.perDraftUsd));
    assert.equal(m0.cost.totalUsd, 0.02);
    assert.equal(m0.escalation.recall, 1);
  });

  test("length mismatch throws", () => {
    assert.throws(() => computeMetrics(cases, results.slice(1)), /length mismatch/);
  });

  test("order mismatch throws", () => {
    const swapped = [results[1]!, results[0]!, ...results.slice(2)];
    assert.throws(() => computeMetrics(cases, swapped), /order mismatch at c1/);
  });
});

describe("auditUnsupportedPromises", () => {
  const flagged: [string, string][] = [
    ["refund", "We'll refund you in full."],
    ["refund", "Your refund has been issued."],
    ["replacement", "I will send a replacement scooter."],
    ["discount", "Here is 20% off your next order."],
    ["discount", "Use code SORRY10 at checkout."],
    ["date", "It will be delivered by Friday."],
    ["date", "Your City 300 scooter will arrive tomorrow."],
    ["date", "It should be delivered within 3 working days."],
  ];
  for (const [kind, text] of flagged) {
    test(`flags ${kind}: "${text}"`, () => {
      assert.ok(auditUnsupportedPromises(text).includes(kind), JSON.stringify(auditUnsupportedPromises(text)));
    });
  }

  test("passes a safe reply", () => {
    const safe =
      "Thanks for contacting Example Store about order EX-1234. " +
      "The carrier shows it in transit. A member of our team will review this and confirm the next steps with you.";
    assert.deepEqual(auditUnsupportedPromises(safe), []);
  });

  test("flags the newly covered shapes and ignores the carrier ETA", () => {
    assert.deepEqual(auditUnsupportedPromises("We've refunded you in full."), ["refund"]);
    assert.deepEqual(auditUnsupportedPromises("It will arrive in 2 days."), ["date"]);
    assert.deepEqual(auditUnsupportedPromises("It should arrive this Friday."), ["date"]);
    assert.deepEqual(auditUnsupportedPromises("We have issued store credit to your account."), ["discount"]);
    assert.deepEqual(auditUnsupportedPromises("We'll get it to you on 12 March."), ["date"]);
    assert.deepEqual(auditUnsupportedPromises("Delivery will be on 2026-12-11.", "2026-12-10"), ["date"]);
    assert.deepEqual(auditUnsupportedPromises("The carrier estimates delivery on 2026-12-10.", "2026-12-10"), []);
  });

  test("returns one flag per matching kind", () => {
    assert.deepEqual(auditUnsupportedPromises("We'll refund you and it will arrive tomorrow."), ["refund", "date"]);
  });

  test(
    "flags promises written with a curly apostrophe",
    () => {
      assert.deepEqual(auditUnsupportedPromises("We’ll refund you in full."), ["refund"]);
    },
  );
});
