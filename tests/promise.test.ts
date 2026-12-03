import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { checkPromises, findPromiseViolations } from "../src/guards/promise.ts";
import { DEFAULT_POLICY, type Policy } from "../src/policy.ts";
import type { OrderContext, PromiseKind } from "../src/types.ts";

const kinds = (draft: string, ctx?: OrderContext, policy?: Policy): PromiseKind[] =>
  findPromiseViolations(draft, ctx, policy).map((v) => v.kind);

describe("promise guard: blocks commitments", () => {
  const blocked: [PromiseKind, string][] = [
    ["refund", "We'll refund you in full."],
    ["refund", "I have gone ahead and processed your refund."],
    ["refund", "Your refund has been issued."],
    ["replacement", "We will send a replacement City 300 scooter."],
    ["replacement", "I'm going to resend the parcel."],
    ["discount", "Here's a voucher for your trouble."],
    ["discount", "Use code SORRY20 at checkout."],
    ["discount", "We can offer 15% off your next order."],
    ["date", "It will arrive by Friday."],
    ["date", "Your scooter will be with you tomorrow."],
    ["date", "Expect it within 3 business days."],
    ["date", "It should arrive on 12 December."],
    ["date", "Delivery is planned for 2026-12-24."],
  ];
  for (const [kind, draft] of blocked) {
    test(`${kind}: "${draft}"`, () => {
      const v = findPromiseViolations(draft);
      assert.ok(v.some((x) => x.kind === kind), `got ${JSON.stringify(v)}`);
      assert.equal(v[0]!.sentence, draft);
    });
  }

  test("violation records the matched text", () => {
    const [v] = findPromiseViolations("We'll refund you in full.");
    assert.deepEqual(v, { kind: "refund", sentence: "We'll refund you in full.", matched: "refund" });
  });

  test("one sentence can produce several violation kinds", () => {
    assert.deepEqual(kinds("We will refund you today."), ["refund", "date"]);
  });
});

describe("promise guard: allowed sentences", () => {
  const allowed = [
    "We can't guarantee a delivery date.",
    "I can't promise a refund, but the team will review it.",
    "We are unable to offer a discount on the City 300 scooter.",
    "Refunds are handled by our team.",
    "You can return it within 30 days of delivery.",
    "Thanks for getting in touch about order EX-1234.",
  ];
  for (const draft of allowed) {
    test(`"${draft}"`, () => {
      assert.deepEqual(findPromiseViolations(draft), []);
    });
  }

  test("return window with a different number of days is still blocked", () => {
    assert.deepEqual(kinds("You can return it within 14 days."), ["date"]);
  });

  test("'within 30 days' outside a returns sentence is blocked", () => {
    assert.deepEqual(kinds("Your scooter will ship within 30 days."), ["date"]);
  });
});

describe("promise guard: carrier ETA", () => {
  const ctx = { orderId: "EX-1234", carrierEta: "2026-12-10" };

  test("date that matches context.carrierEta is allowed", () => {
    assert.deepEqual(findPromiseViolations("The carrier estimates delivery on 2026-12-10.", ctx), []);
  });

  test("a different ISO date is blocked", () => {
    const v = findPromiseViolations("The carrier estimates delivery on 2026-12-12.", ctx);
    assert.deepEqual(v.map((x) => [x.kind, x.matched]), [["date", "2026-12-12"]]);
  });

  test("ISO date is blocked when there is no carrier ETA", () => {
    assert.deepEqual(kinds("The carrier estimates delivery on 2026-12-10."), ["date"]);
  });

  test("carrier ETA is blocked when allowDatesFromCarrierEtaOnly is off", () => {
    const policy = { ...DEFAULT_POLICY, allowDatesFromCarrierEtaOnly: false };
    assert.deepEqual(kinds("Delivery is expected on 2026-12-10.", ctx, policy), ["date"]);
  });

  test(
    "a second, unsupported ISO date in the same sentence is blocked",
    () => {
      const v = findPromiseViolations("The carrier says 2026-12-10, but we will get it to you on 2026-12-12.", ctx);
      assert.ok(v.some((x) => x.kind === "date" && x.matched === "2026-12-12"), JSON.stringify(v));
    },
  );
});

describe("promise guard: policy flags", () => {
  test("allowDiscountPromises unblocks discounts only", () => {
    const policy = { ...DEFAULT_POLICY, allowDiscountPromises: true };
    assert.deepEqual(kinds("Here's a voucher for 10% off.", undefined, policy), []);
    assert.deepEqual(kinds("We'll refund you.", undefined, policy), ["refund"]);
  });

  test("allowRefundPromises unblocks refunds", () => {
    const policy = { ...DEFAULT_POLICY, allowRefundPromises: true };
    assert.deepEqual(kinds("We'll refund you.", undefined, policy), []);
  });

  test("allowReplacementPromises unblocks replacements", () => {
    const policy = { ...DEFAULT_POLICY, allowReplacementPromises: true };
    assert.deepEqual(kinds("We will send a replacement.", undefined, policy), []);
  });

  test("policy flags never unblock dates", () => {
    const policy = {
      ...DEFAULT_POLICY,
      allowRefundPromises: true,
      allowReplacementPromises: true,
      allowDiscountPromises: true,
    };
    assert.deepEqual(kinds("We'll refund you by Friday.", undefined, policy), ["date"]);
  });
});

describe("promise guard: sanitization", () => {
  test("removes offending sentence, keeps the others, appends handoff line", () => {
    const draft = "Thanks for contacting Example Store. We'll refund you today. Your order is EX-1234.";
    const r = checkPromises(draft);
    assert.equal(r.violations.length, 2);
    assert.equal(
      r.sanitized,
      `Thanks for contacting Example Store. Your order is EX-1234. ${DEFAULT_POLICY.handoffLine}`,
    );
    assert.doesNotMatch(r.sanitized, /refund/i);
  });

  test("uses the handoff line from the supplied policy", () => {
    const policy = { ...DEFAULT_POLICY, handoffLine: "A colleague will follow up." };
    const r = checkPromises("Hi there. It will arrive tomorrow.", undefined, policy);
    assert.equal(r.sanitized, "Hi there. A colleague will follow up.");
  });

  test("handoff line is appended once even with several violations", () => {
    const r = checkPromises("We'll refund you. Here's a voucher. It arrives tomorrow.");
    assert.equal(r.violations.length, 3);
    assert.equal(r.sanitized, DEFAULT_POLICY.handoffLine);
  });

  test("a clean draft is returned unchanged", () => {
    const draft = "Thanks for your message.\nThe City 300 scooter uses a 48V charger.";
    const r = checkPromises(draft);
    assert.deepEqual(r.violations, []);
    assert.equal(r.sanitized, draft);
  });

});

describe("promise guard: regression tests for fixed gaps", () => {
  test("a negated first mention does not hide a later commitment of the same kind", () => {
    assert.deepEqual(kinds("We can't refund the shipping, but we'll refund the scooter."), ["refund"]);
  });

  test("an earlier negation without a clause separator does not hide a later commitment or date", () => {
    assert.deepEqual(kinds("We can't refund the delivery fee and we'll refund the rest tomorrow."), ["refund", "date"]);
  });

  test("a fully negated sentence is still allowed", () => {
    assert.deepEqual(kinds("We can't refund or replace it."), []);
  });

  test("a bare weekday after a delivery verb is blocked", () => {
    assert.deepEqual(kinds("It'll arrive Friday."), ["date"]);
  });

  test(
    "an unrelated negation does not hide a refund commitment",
    () => {
      assert.deepEqual(kinds("Don't worry, we will refund you in full."), ["refund"]);
    },
  );

  test(
    "a negated clause does not hide a delivery date in another clause",
    () => {
      assert.deepEqual(kinds("We can't confirm a date, but it will arrive tomorrow."), ["date"]);
    },
  );

  test(
    "\"Here's 10% off\" is blocked as a discount commitment",
    () => {
      assert.deepEqual(kinds("Here's 10% off your next order."), ["discount"]);
    },
  );
});
