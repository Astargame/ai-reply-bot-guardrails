# Making an AI customer-service reply bot safe and measurable

A small TypeScript demo of the guardrails and evaluation around an AI reply bot for an online store. Every incoming message is classified. An **escalation guard** sends refunds, lost parcels, chargebacks and review/legal threats straight to a human. Every other message gets a draft built from **BM25-retrieved past replies**, and then a **promise guard** removes any refund, replacement, discount or delivery-date commitment that store policy doesn't allow. A human approves every draft. An **eval harness** scores the whole pipeline on labelled cases using code-only metrics (no LLM-as-judge), and, in `--strict` mode, fails if a safety target regresses.

> **Disclaimer:** all the code and data in this repo are synthetic, and the store ("Example Store") is fictional. The LLM is a deterministic mock, so the demo makes no AI or network calls and needs no API keys. The token prices are made up. The only real figures are in [Real production results](#real-production-results). They come from a private production project whose code and data are not included here.

## Results

There are two separate sets of numbers below. Don't compare them directly.

### Real production results

These figures come from the **real production project** (an eBay store's reply bot). Its code and data are private and not part of this repo.

**Data**

- 2,368 real eBay messages exported
- 119 real + 25 synthetic labelled test cases, with a held-out test set
- 247 past replies used for retrieval, plus learning from approved replies

**Offline evaluation on 63 real past messages: original vs upgraded bot**

The upgraded bot was not yet live when these were measured.

| Metric | Original bot | Upgraded bot |
| --- | --- | --- |
| Unsupported promises in drafts | 8 (13%) | 0 |
| Escalations caught | 0 / 3 | 2 / 3 |
| Replies containing markdown | 3 | 0 |
| Average reply length | 94 words | 50 words |
| Intent classified correctly | 62% | 59%¹ |
| Cost per draft | ~1.8p | ~1.8p |

¹ A 2-case difference, within run-to-run variation; not an improvement claim.

**Escalation guard on its own:** caught 23 of 24 policy cases, with 0 false alarms.

### Demo results (synthetic)

`npm run eval` runs about 40 synthetic labelled cases from `data/eval_cases.json` through the mock LLM and prints intent accuracy, escalation recall and precision, unsupported promises and cost per draft. These numbers show that the harness works. They do **not** measure model quality, and they are separate from the production results above.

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

## Bugs found and fixed in production

- **Double-send race:** the same reply could be sent twice.
- **Multi-date promise loophole:** if the courier gave any delivery estimate, the guard accepted every date in the same sentence, so "Evri expects Friday, and if it slips we'll get it to you by Monday" got through. Now every date must match the courier's estimate, and dates the store commits to itself are always held.
- **Content Security Policy blocked the dev server:** the CSP was too strict for local development.

## What I learned

- Measure before changing anything.
- Deterministic guards beat prompting for safety rules.
- Check every claim in a sentence, not just the first.
- Make sure the feature you're measuring is actually switched on.

## How I built this

- I wrote the specs, success criteria and store policy.
- I designed the escalation and promise guards and the evaluation approach.
- I ran and analysed every evaluation, both in production and in this demo.

## License

[MIT](LICENSE)
