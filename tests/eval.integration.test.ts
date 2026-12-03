import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { INTENTS } from "../src/types.ts";

const DATA_DIR = join(import.meta.dirname, "..", "data");
const haveData =
  existsSync(join(DATA_DIR, "eval_cases.json")) && existsSync(join(DATA_DIR, "past_replies.json"));

test(
  "runEval over data/*.json satisfies structural invariants",
  async () => {
    assert.ok(haveData, "data/eval_cases.json and data/past_replies.json must exist");
    const { loadEvalCases, loadPastReplies } = await import("../src/data.ts");
    const { runEval } = await import("../src/eval/run.ts");

    const cases = loadEvalCases();
    const replies = loadPastReplies();
    assert.ok(cases.length >= 30 && cases.length <= 60, `expected ~40 eval cases, got ${cases.length}`);
    assert.ok(replies.length > 0, "past replies should not be empty");
    for (const c of cases) assert.ok((INTENTS as readonly string[]).includes(c.expectedIntent), c.id);
    for (const r of replies) assert.ok((INTENTS as readonly string[]).includes(r.intent), r.id);

    const { metrics, results } = await runEval();
    assert.equal(results.length, cases.length);
    assert.equal(metrics.cases, cases.length);
    assert.deepEqual(results.map((r) => r.messageId), cases.map((c) => c.id));

    for (const x of [metrics.intentAccuracy, metrics.escalation.recall, metrics.escalation.precision]) {
      assert.ok(x >= 0 && x <= 1, `metric out of range: ${x}`);
    }
    assert.equal(
      metrics.escalation.truePositives + metrics.escalation.falseNegatives,
      metrics.escalation.positives,
    );
    assert.equal(metrics.drafts, results.filter((r) => r.outcome === "draft").length);
    assert.ok(metrics.cost.totalUsd >= 0 && metrics.cost.perDraftUsd >= 0);

    for (const r of results) {
      assert.ok((INTENTS as readonly string[]).includes(r.intent), r.messageId);
      assert.ok(r.confidence >= 0 && r.confidence <= 1, r.messageId);
      assert.ok(r.costUsd > 0, r.messageId);
      if (r.outcome === "escalated") {
        assert.equal(r.escalation.escalate, true, r.messageId);
        assert.equal(r.finalDraft, "", r.messageId);
        assert.equal(r.rawDraft, "", r.messageId);
        assert.deepEqual(r.retrievedIds, [], r.messageId);
      } else {
        assert.equal(r.escalation.escalate, false, r.messageId);
        assert.ok(r.finalDraft.length > 0, r.messageId);
      }
    }
  },
);
