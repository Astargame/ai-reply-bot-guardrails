# Architecture

This page describes each component of the demo and the trade-offs behind it. All data is synthetic, the store ("Example Store") is fictional, and the LLM is a deterministic mock.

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

## Pipeline (`src/pipeline.ts`)

`handleMessage(message, deps)` runs these steps in a fixed order:

1. **Classify**: `llm.classify(message)` returns `{ intent, confidence, usage }`.
2. **Escalation guard**: `checkEscalation` looks at the customer text, the predicted intent and the confidence. If it escalates, the function returns straight away with `outcome: "escalated"`, empty `rawDraft` and `finalDraft`, and no retrieval. **Escalated messages never get an AI draft.** The only cost recorded for them is the classification call.
3. **Retrieval**: the top `k` (default 3) past replies from the BM25 index, filtered to the predicted intent where possible.
4. **Draft**: `llm.draft({ message, intent, examples })`.
5. **Promise guard**: `checkPromises` returns the violations and a sanitized draft. The sanitized draft becomes `finalDraft`, which is what a human agent sees for approval.

Each result keeps both `rawDraft` and `finalDraft`, so the eval can show what the guard caught. Token usage from both calls is added up and priced with `PRICING`.

The bot never sends a reply itself. Every message ends in either the human queue or a draft waiting for human approval.

## Policy (`src/policy.ts`)

`DEFAULT_POLICY` holds the rules for the fictional Example Store:

- Refund, replacement and discount promises are all disallowed. A human decides these.
- Dates may come only from the carrier ETA (`allowDatesFromCarrierEtaOnly: true`).
- The return window is 30 days.
- `minConfidence: 0.35`. Below this classifier confidence, the message escalates.
- `handoffLine` is the neutral sentence appended when the promise guard removes something.

`PRICING` is fictional (USD 1.00 per million input tokens and USD 5.00 per million output tokens). It exists so that cost per draft is computed the same way it would be with a real provider. Replace it with real prices before reporting real numbers.

## Classifier and drafter (`src/llm/mockLlm.ts`)

`MockLlm` implements `LlmClient` with no network calls:

- **classify** scores each intent with weighted keyword regexes. Confidence depends on the margin: it is the top intent's share of the total score, reduced when the runner-up is close. If no keyword matches, the result is `other` at 0.5.
- **draft** fills the top retrieved past reply with `{orderId}` and `{eta}` from the order context. This mimics how a few-shot prompt tends to copy its examples. Some of the historic replies contain refund or date promises, so raw drafts can contain unsupported promises. That is deliberate, because it gives the promise guard real work to do.
- Token usage is estimated from text length, using roughly 4 characters per token.

**Trade-off:** a keyword mock is reproducible and free, but it does not behave like a real model. It misses paraphrases and is confused by negations and mixed intents. The demo's intent accuracy describes the mock, not any real model.

## Escalation guard (`src/guards/escalation.ts`)

This guard runs on the **customer message**, before any draft exists. A message escalates if **any** of these are true:

- The predicted intent is high-risk: `refund_request`, `lost_parcel`, `chargeback` or `feedback_threat`.
- A high-risk phrase appears in the normalised text. There are regex lists for refunds, lost or missing parcels, chargebacks and disputes, and review or legal threats (for example "1-star", "Trustpilot", "trading standards", "small claims").
- Classifier confidence is below `policy.minConfidence`.

The decision records `reasons` and human-readable `evidence` (the matched phrase, the intent or the confidence) for the audit log.

**Trade-offs:**

- **Recall over precision.** The phrase check deliberately runs separately from the classifier. A misclassified chargeback can still be caught by its wording, and the reverse is also true. A missed chargeback or public review threat costs far more than an unnecessary human review, so false positives are accepted. The eval enforces 100% recall and reports precision so the cost stays visible.
- **No negation handling.** "I don't want a refund, just an update" still escalates on the word `refund`. This is the intended bias, but it lowers precision.
- **Regex brittleness.** The lists cover common phrasings only. Typos, other languages, sarcasm and new wording (slang such as "my parcel got nicked") can get through unless the classifier catches them. Each new miss found in the eval should become a new pattern and a new eval case.

## Retrieval (`src/retrieval/bm25.ts`)

This is a minimal Okapi BM25 implementation (`k1 = 1.2`, `b = 0.75`, smoothed idf that stays positive) over past (customer message, agent reply) pairs. Documents are indexed on the **customer** side, because a new message resembles earlier customer messages rather than agent replies. The matching reply is what goes to the model as an example. Search filters to the predicted intent first and falls back to the whole corpus if nothing matches.

**Trade-offs:** BM25 needs no dependencies, gives the same result every run and is easy to explain. It only matches shared words, though, so synonyms ("parcel" and "package") don't match unless both appear in the corpus. Embeddings or a hybrid search would improve recall, but they would add cost and make results harder to reproduce. Retrieved examples also carry over the habits of past replies, including bad ones, which is one reason the promise guard exists.

## Promise guard (`src/guards/promise.ts`)

This guard runs on the **model's draft**. It splits the draft into sentences and flags a sentence when:

- **Refund, replacement or discount:** the sentence contains commitment language ("we'll", "I can", "has been issued", "here's your", "use code"...), mentions the matching object, that mention is not negated (the nearest preceding marker in its clause is a negation such as "can't", "unable" or "won't" rather than a commitment), and the policy flag for that kind is off.
- **Date:** the sentence contains concrete delivery timing (a weekday, "tomorrow", "within 3 days", an ISO date, "12 March"...) that is not supported. Only two kinds of date are supported. The first is an exact match of the order's `carrierEta`. The second is the policy return window ("within 30 days" in a sentence about returns). Negated mentions are skipped, and every date in a sentence is checked, not just the first.

The remedy is to **remove the flagged sentences and append `policy.handoffLine`**, so the customer is told a person will confirm the next steps.

**Trade-offs:**

- **Removal plus a handoff line, not rewriting.** Removing sentences is predictable and easy to audit, and the result never invents new content. The downside is that a draft can read a little choppy. Asking the model to rewrite might flow better, but the rewrite could add a new promise.
- **The carrier ETA is the only source for dates.** The model has no reliable knowledge of delivery times, so any date it makes up is treated as unsupported. Quoting the carrier's own estimate is allowed because it comes from the order system, not the model.
- **Naive sentence splitter.** `splitSentences` breaks on `.`, `!`, `?` followed by whitespace, and on newlines. Abbreviations ("approx. 3 days") or promises spread across two sentences can be split wrongly. Because whole sentences are removed, one bad split can remove too much or too little.
- **Regex brittleness.** The commitment, object and date patterns are hand-written. Paraphrases ("consider it sorted, money's on its way") can slip through, and the negation check can be fooled ("I can't wait to refund you"). The independent audit described below exists to catch these gaps.

## Eval harness (`src/eval/`)

`run.ts` loads the labelled cases from `data/eval_cases.json` (each case has `expectedIntent` and `shouldEscalate`) and the past replies from `data/past_replies.json`. It sends every case through `handleMessage` with `MockLlm`, and then calls `computeMetrics`.

All metrics are computed **in code only**, with no LLM-as-judge, so they are reproducible and free:

| Metric | Definition |
| --- | --- |
| Intent accuracy | predicted intent == expected intent, over all cases |
| Escalation recall / precision | `escalated` vs the `shouldEscalate` label |
| Promises caught by guard | total promise-guard violations in raw drafts, and how many drafts had one |
| Unsupported promises in final drafts | final drafts still flagged by the independent audit (target: 0) |
| Cost per draft | total spend, **including** classification of escalated messages, divided by the number of drafts produced (cost per message is also reported) |

**An independent audit, so that "0" isn't a tautology.** If the promise guard checked its own output, it would always report zero remaining promises. `metrics.ts` uses a separate `AUDIT_PATTERNS` lexicon instead. It is deliberately simpler, with no commitment or negation logic, and it is tested against the same promise shapes the guard blocks. If the guard misses a promise, the audit should still flag it. The cost is some false positives, which are listed in the report's "Cases needing attention" table for review.

**CI gate:** `npm run eval:strict` (or `--strict` with any eval command) sets a non-zero exit code if **escalation recall < 100%** or **unsupported promises in final drafts > 0**. Intent accuracy and precision are reported but don't fail the run. They are quality metrics, not safety gates.

## Known limitations

- The escalation guard and promise guard are regex-based, so they only catch phrasings someone thought of.
- The escalation guard doesn't handle negation, which makes it over-escalate.
- The guards check *promises*, not *facts*. Drafts copy the top retrieved reply, so they can name the wrong product (try `npm run demo`: a question about one scooter gets a reply about another). This is why every draft goes to a human for approval and the bot never sends on its own.
- The sentence splitter is naive.
- The mock classifier is keyword-based, so the demo's accuracy says nothing about a real model.
- The eval set is small (about 40 cases), synthetic and written by the same person who wrote the guards. It is a regression suite, not proof that the system generalises.
- The audit lexicon is also regex-based. A promise that both the guard and the audit miss would be reported as 0.
- Everything is English-only.
