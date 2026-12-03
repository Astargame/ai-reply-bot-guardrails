# Making an AI customer-service reply bot safe and measurable

A small TypeScript demo of the guardrails and evaluation around an AI reply bot for an online store. Every incoming message is classified. An **escalation guard** sends refunds, lost parcels, chargebacks and review/legal threats straight to a human. Every other message gets a draft built from **BM25-retrieved past replies**, and then a **promise guard** removes any refund, replacement, discount or delivery-date commitment that store policy doesn't allow. A human approves every draft. An **eval harness** scores the whole pipeline on labelled cases using code-only metrics (no LLM-as-judge), and, in `--strict` mode, fails if a safety target regresses.

> **Disclaimer:** all data here is synthetic and the store ("Example Store") is fictional. The LLM is a deterministic mock, so the demo makes no AI or network calls and needs no API keys. The token prices are made up. Nothing in this repo comes from a real deployment.

## Results

| Metric | Real production | Before guards → after guards | Demo (synthetic) |
| --- | --- | --- | --- |
| Intent accuracy | `{{REAL_INTENT_ACCURACY}}` | `{{BEFORE_INTENT_ACCURACY}}` → `{{AFTER_INTENT_ACCURACY}}` | see `npm run eval` |
| Escalation recall | `{{REAL_ESCALATION_RECALL}}` | `{{BEFORE_ESCALATION_RECALL}}` → `{{AFTER_ESCALATION_RECALL}}` | see `npm run eval` |
| Escalation precision | `{{REAL_ESCALATION_PRECISION}}` | `{{BEFORE_ESCALATION_PRECISION}}` → `{{AFTER_ESCALATION_PRECISION}}` | see `npm run eval` |
| Unsupported promises in final drafts | `{{REAL_UNSUPPORTED_PROMISES}}` | `{{BEFORE_UNSUPPORTED_PROMISES}}` → `{{AFTER_UNSUPPORTED_PROMISES}}` | see `npm run eval` |
| Cost per draft | `{{REAL_COST_PER_DRAFT}}` | `{{BEFORE_COST_PER_DRAFT}}` → `{{AFTER_COST_PER_DRAFT}}` | see `npm run eval` |
| Sample size | `{{REAL_SAMPLE_SIZE}}` | `{{BEFORE_AFTER_SAMPLE_SIZE}}` | ~40 labelled cases |

The demo column comes from `npm run eval`, which runs about 40 synthetic labelled cases through the mock LLM. Those numbers show that the harness works. They do not measure model quality. The real-production columns are for figures from a real deployment, along with how they were measured.

## Architecture

```mermaid
flowchart TD
    M["Customer message + order context"] --> C["Classify intent<br/>LlmClient.classify"]
    C --> E{"Escalation guard"}
    E -->|"high-risk or low confidence"| H["Human queue<br/>no AI draft"]
    E -->|"safe to draft"| R["BM25 retrieval<br/>over past replies"]
    R --> D["Draft reply<br/>LlmClient.draft"]
    D --> P["Promise guard"]
    P --> A["Human approval"]

    subgraph EVAL["Eval harness"]
        EC["Labelled cases<br/>data/eval_cases.json"] --> HM["handleMessage"]
        HM --> CM["computeMetrics"]
        CM --> OUT["Report + exit code"]
    end
    HM -.->|"runs the pipeline per case"| M
```

The order is: classify → escalation guard → retrieval → draft → promise guard. Escalated messages never get a draft. The bot never sends anything itself. See [docs/architecture.md](docs/architecture.md) for each component and its trade-offs.

## Quick start

Requires **Node >= 22.18**, which runs the `.ts` files directly through native type stripping (no build step).

```bash
npm install
npm run check       # typecheck + tests
npm test            # unit tests (node:test)
npm run eval        # run the eval harness and print a metrics table
npm run eval:json   # write the metrics to eval-report.json
npm run eval:strict # same as eval, but exits non-zero if a safety target is missed
npm run demo        # push a few sample messages through the pipeline
npm run typecheck   # tsc --noEmit
```

`npm run eval:strict` exits non-zero if escalation recall drops below 100% or if any final draft still contains an unsupported promise, so you can use it as a CI gate. The synthetic set deliberately includes a few cases the regex guards miss (slang, typos), so strict mode fails on the demo data; those misses are listed under "Cases needing attention".

## Project layout

```
.
├── src/
│   ├── types.ts            # shared types, including the LlmClient interface
│   ├── policy.ts           # Example Store policy flags + fictional token pricing
│   ├── pipeline.ts         # handleMessage: the full pipeline + cost accounting
│   ├── text.ts             # normalisation, sentence splitting, token estimate
│   ├── data.ts             # loads and validates the JSON data files
│   ├── demo.ts             # npm run demo
│   ├── guards/
│   │   ├── escalation.ts   # runs on the customer message, before drafting
│   │   └── promise.ts      # runs on the model draft, after drafting
│   ├── retrieval/bm25.ts   # Okapi BM25 over past customer messages
│   ├── llm/mockLlm.ts      # deterministic keyword-based mock LLM
│   └── eval/
│       ├── metrics.ts      # code-only metrics + independent promise audit
│       └── run.ts          # npm run eval / eval:json / eval:strict
├── data/                   # synthetic past replies and labelled eval cases
├── tests/                  # node:test unit tests
└── docs/architecture.md    # component design and trade-offs
```

## How I'd swap in a real model

The model sits behind one interface in `src/types.ts`:

```ts
export interface LlmClient {
  readonly model: string;
  classify(message: CustomerMessage): Promise<ClassifyResult>; // { intent, confidence, usage }
  draft(input: DraftInput): Promise<DraftResult>;               // { text, usage }
}
```

1. Write a class that implements `LlmClient` with your provider's SDK. `classify` should return one of the `INTENTS` and a confidence value. `draft` gets the message, the intent and the retrieved examples to use as few-shot context.
2. Return the real token counts in `usage`, and set `PRICING` in `src/policy.ts` to your provider's prices so that cost per draft is accurate.
3. Pass your class to `handleMessage(message, { llm, index })` in place of `MockLlm`. The guards, retrieval and eval harness stay the same.
4. Re-run `npm run eval`. The guards don't depend on the model, so the safety gates still apply.

## What I learned / decisions

- `{{LESSON_1}}`
- `{{LESSON_2}}`
- `{{LESSON_3}}`
- `{{DECISION_1}}`
- `{{DECISION_2}}`

Prompts to consider:

- Which failure was the most expensive in practice, and how did it shape the guards?
- Where did you accept lower precision in exchange for safety, and what did that cost reviewers?
- What did code-only metrics catch that manual spot checks missed, and what did they miss?
- What would you change first if you rebuilt it?

## License

[MIT](LICENSE)
