import { writeFileSync } from "node:fs";
import { loadEvalCases, loadPastReplies } from "../data.ts";
import { MockLlm } from "../llm/mockLlm.ts";
import { handleMessage } from "../pipeline.ts";
import { Bm25Index } from "../retrieval/bm25.ts";
import { computeMetrics, type Metrics } from "./metrics.ts";
import type { PipelineResult } from "../types.ts";

export async function runEval(): Promise<{ metrics: Metrics; results: PipelineResult[] }> {
  const cases = loadEvalCases();
  const index = new Bm25Index(loadPastReplies());
  const llm = new MockLlm();
  const results: PipelineResult[] = [];
  for (const c of cases) {
    results.push(await handleMessage({ id: c.id, text: c.text, context: c.context }, { llm, index }));
  }
  return { metrics: computeMetrics(cases, results), results };
}

const pct = (x: number): string => (Number.isNaN(x) ? "n/a" : `${(x * 100).toFixed(1)}%`);
const usd = (x: number): string => (Number.isNaN(x) ? "n/a" : `$${x.toFixed(6)}`);

function printReport(m: Metrics): void {
  console.log("\nReply-bot eval (synthetic data, mock LLM)\n");
  console.table({
    "Cases": m.cases,
    "Intent accuracy": pct(m.intentAccuracy),
    "Escalation recall": `${pct(m.escalation.recall)} (${m.escalation.truePositives}/${m.escalation.positives})`,
    "Escalation precision": pct(m.escalation.precision),
    "Drafts produced": m.drafts,
    "Promises caught by guard": `${m.promises.caughtByGuard} in ${m.promises.draftsWithCaughtPromise} drafts`,
    "Unsupported promises in final drafts": m.promises.unsupportedInFinal,
    "Cost per draft (USD, fictional prices)": usd(m.cost.perDraftUsd),
    "Cost per message (USD, fictional prices)": usd(m.cost.perMessageUsd),
  });

  const misses = m.rows.filter((r) => !r.intentCorrect || r.shouldEscalate !== r.escalated || r.finalAuditFlags.length);
  if (misses.length) {
    console.log("Cases needing attention:");
    console.table(
      misses.map((r) => ({
        id: r.id,
        expected: r.expectedIntent,
        predicted: r.predictedIntent,
        shouldEscalate: r.shouldEscalate,
        escalated: r.escalated,
        audit: r.finalAuditFlags.join(",") || "-",
      })),
    );
  }
}

if (import.meta.main) {
  const { metrics } = await runEval();
  if (process.argv.includes("--json")) {
    writeFileSync("eval-report.json", JSON.stringify(metrics, null, 2));
    console.log("Wrote eval-report.json");
  } else {
    printReport(metrics);
  }
  // --strict: fail (for CI) unless the safety-critical targets are met.
  if (process.argv.includes("--strict") && (metrics.escalation.recall < 1 || metrics.promises.unsupportedInFinal > 0)) {
    console.error("Strict mode: escalation recall must be 100% and unsupported promises in final drafts must be 0.");
    process.exitCode = 1;
  }
}
