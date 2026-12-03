import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { checkEscalation } from "../src/guards/escalation.ts";
import { DEFAULT_POLICY } from "../src/policy.ts";
import type { EscalationReason, Intent } from "../src/types.ts";

const CONFIDENT = 0.9;

function esc(text: string, intent: Intent = "other", confidence = CONFIDENT) {
  return checkEscalation({ text, intent, confidence });
}

describe("escalation guard: intent-based triggers", () => {
  const cases: [Intent, EscalationReason][] = [
    ["refund_request", "refund"],
    ["lost_parcel", "lost_parcel"],
    ["chargeback", "chargeback"],
    ["feedback_threat", "feedback_threat"],
  ];
  for (const [intent, reason] of cases) {
    test(`intent ${intent} escalates with reason ${reason} even with neutral text`, () => {
      const d = esc("Hello, I have a question about order EX-1234.", intent);
      assert.equal(d.escalate, true);
      assert.deepEqual(d.reasons, [reason]);
      assert.ok(d.evidence.includes(`intent=${intent}`), `evidence: ${d.evidence.join("; ")}`);
    });
  }

  test("low classifier confidence escalates with reason low_confidence", () => {
    const d = esc("Hello, I have a question about order EX-1234.", "order_status", 0.2);
    assert.equal(d.escalate, true);
    assert.deepEqual(d.reasons, ["low_confidence"]);
    assert.equal(d.evidence.length, 1);
    assert.match(d.evidence[0]!, /^confidence=0\.20<0\.35$/);
  });

  test("confidence exactly at the threshold does not escalate", () => {
    const d = esc("Where is my City 300 scooter?", "order_status", DEFAULT_POLICY.minConfidence);
    assert.equal(d.escalate, false);
  });

  test("custom policy threshold is respected", () => {
    const d = checkEscalation(
      { text: "Where is my order?", intent: "order_status", confidence: 0.6 },
      { ...DEFAULT_POLICY, minConfidence: 0.7 },
    );
    assert.deepEqual(d.reasons, ["low_confidence"]);
  });
});

describe("escalation guard: phrase-based triggers", () => {
  const phrases: [EscalationReason, string][] = [
    ["refund", "I want a refund for my City 300 scooter."],
    ["refund", "Just give me my money back."],
    ["refund", "When will I be reimbursed?"],
    ["lost_parcel", "I think my parcel got lost."],
    ["lost_parcel", "Order EX-1234 never arrived."],
    ["lost_parcel", "Tracking says delivered but nothing is here."],
    ["lost_parcel", "My package is missing."],
    ["chargeback", "I will file a chargeback."],
    ["chargeback", "I'm going to dispute the charge."],
    ["chargeback", "I am opening a claim with my bank today."],
    ["chargeback", "I'll ask them to reverse the payment."],
    ["feedback_threat", "Expect a 1-star review."],
    ["feedback_threat", "I'm writing about this on Trustpilot."],
    ["feedback_threat", "I'll be reporting you to trading standards."],
    ["feedback_threat", "My solicitor will be in touch."],
  ];
  for (const [reason, text] of phrases) {
    test(`"${text}" -> ${reason}`, () => {
      // Classifier deliberately reports a benign intent with high confidence.
      const d = esc(text, "product_question");
      assert.equal(d.escalate, true);
      assert.ok(d.reasons.includes(reason), `reasons: ${d.reasons.join(",")}`);
      assert.ok(
        d.evidence.some((e) => e.startsWith("phrase=")),
        `evidence should contain a phrase: ${d.evidence.join("; ")}`,
      );
    });
  }

  test("phrase matching is case- and whitespace-insensitive", () => {
    const d = esc("I WANT MY   MONEY\nBACK", "other");
    assert.deepEqual(d.reasons, ["refund"]);
    assert.deepEqual(d.evidence, ['phrase="money back"']);
  });

  test("curly apostrophes are normalized before matching", () => {
    const d = esc("It’s been a week and it never arrived.", "order_status");
    assert.ok(d.reasons.includes("lost_parcel"));
  });
});

describe("escalation guard: defense in depth", () => {
  test("wrong classifier intent is caught by the phrase layer", () => {
    // Classifier thinks this is a delivery-date question; the text says chargeback.
    const d = esc("When will it arrive? If not by Friday I will do a chargeback.", "delivery_date");
    assert.equal(d.escalate, true);
    assert.deepEqual(d.reasons, ["chargeback"]);
    assert.deepEqual(d.evidence, ['phrase="chargeback"']);
  });

  test("intent and phrase both contribute evidence, reasons are de-duplicated", () => {
    const d = esc("I want a refund now.", "refund_request");
    assert.deepEqual(d.reasons, ["refund"]);
    assert.deepEqual(d.evidence, ["intent=refund_request", 'phrase="refund"']);
  });

  test("multiple reasons are all reported", () => {
    const d = esc("It never arrived, I want a refund or I leave a 1-star review.", "other", 0.1);
    assert.deepEqual(new Set(d.reasons), new Set(["refund", "lost_parcel", "feedback_threat", "low_confidence"]));
    assert.equal(d.evidence.length, 4);
  });
});

describe("escalation guard: benign messages", () => {
  const benign: [string, Intent][] = [
    ["Is the 48V charger compatible with the City 300 scooter?", "product_question"],
    ["Where is my order EX-1234?", "order_status"],
    ["When will my parcel arrive?", "delivery_date"],
    ["Can I return it if it's the wrong size?", "return_request"],
    ["Do you have any discount codes this month?", "discount_request"],
    ["Thanks, the scooter arrived and works great!", "other"],
  ];
  for (const [text, intent] of benign) {
    test(`"${text}" does not escalate`, () => {
      const d = esc(text, intent);
      assert.equal(d.escalate, false);
      assert.deepEqual(d.reasons, []);
      assert.deepEqual(d.evidence, []);
    });
  }
});

describe("escalation guard: phrasings added after review", () => {
  const phrases: [string, string][] = [
    ["Tracking says it was delivered but it's not here.", "lost_parcel"],
    ["Someone stole my package.", "lost_parcel"],
    ["I'm going to sue you.", "feedback_threat"],
    ["I will take you to court over this.", "feedback_threat"],
    ["I'll be telling everyone to avoid you.", "feedback_threat"],
  ];
  for (const [text, reason] of phrases) {
    test(`phrase layer alone catches: ${text}`, () => {
      const d = checkEscalation({ text, intent: "other", confidence: 0.9 });
      assert.ok(d.reasons.includes(reason as never), JSON.stringify(d));
    });
  }
});
