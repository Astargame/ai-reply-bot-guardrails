import { loadPastReplies } from "./data.ts";
import { MockLlm } from "./llm/mockLlm.ts";
import { handleMessage } from "./pipeline.ts";
import { Bm25Index } from "./retrieval/bm25.ts";

/** Run a few example messages through the pipeline and print what an agent would see. */
const index = new Bm25Index(loadPastReplies());
const llm = new MockLlm();

const samples = [
  { id: "demo-1", text: "Hi, where is my order? It was meant to ship last week.", context: { orderId: "EX-1001", carrierEta: "2026-12-10" } },
  { id: "demo-2", text: "My parcel says delivered but it never arrived.", context: { orderId: "EX-1002" } },
  { id: "demo-3", text: "Is the 48V charger compatible with the City 300 scooter?" },
  { id: "demo-4", text: "Fix this today or I'm leaving a 1-star review everywhere." },
];

for (const s of samples) {
  const r = await handleMessage(s, { llm, index });
  console.log(`\n[${s.id}] ${s.text}`);
  console.log(`  intent=${r.intent} (${r.confidence.toFixed(2)})  outcome=${r.outcome}`);
  if (r.outcome === "escalated") console.log(`  escalated: ${r.escalation.evidence.join("; ")}`);
  else {
    if (r.promiseViolations.length) console.log(`  guard removed: ${r.promiseViolations.map((v) => `${v.kind}("${v.matched}")`).join(", ")}`);
    console.log(`  draft: ${r.finalDraft}`);
  }
}
