import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { Bm25Index, tokenize } from "../src/retrieval/bm25.ts";
import type { PastReply } from "../src/types.ts";

const CORPUS: PastReply[] = [
  { id: "r1", intent: "order_status", customer: "Where is my order EX-1001? No tracking update yet.", reply: "Your order {orderId} is on its way." },
  { id: "r2", intent: "product_question", customer: "Is the City 300 scooter charger compatible with the City 500?", reply: "Yes, both use the same 48V charger." },
  { id: "r3", intent: "product_question", customer: "What is the battery range of the City 300 scooter?", reply: "Around 30 km in eco mode." },
  { id: "r4", intent: "return_request", customer: "How do I return a scooter helmet that is the wrong size?", reply: "You can return it within 30 days." },
  { id: "r5", intent: "discount_request", customer: "Do you have a discount code for the helmet?", reply: "We do not have codes right now." },
];

describe("tokenize", () => {
  test("lowercases, strips punctuation and stopwords", () => {
    assert.deepEqual(tokenize("Hi! Where is MY order, please?"), ["order"]);
  });

  test("splits on hyphens and keeps numbers", () => {
    assert.deepEqual(tokenize("Order EX-1234 (City 300)"), ["order", "ex", "1234", "city", "300"]);
  });

  test("drops single-character tokens", () => {
    assert.deepEqual(tokenize("a b c scooter x"), ["scooter"]);
  });

  test("normalizes curly apostrophes before stripping", () => {
    assert.deepEqual(tokenize("It’s broken"), ["broken"]);
    assert.deepEqual(tokenize("It’s broken"), tokenize("It's broken"));
  });

  test("empty and stopword-only input give no tokens", () => {
    assert.deepEqual(tokenize(""), []);
    assert.deepEqual(tokenize("Hello, thank you so much for this!"), ["much"]);
    assert.deepEqual(tokenize("   ...   "), []);
  });
});

describe("Bm25Index.search", () => {
  const index = new Bm25Index(CORPUS);

  test("size reflects corpus", () => {
    assert.equal(index.size, CORPUS.length);
  });

  test("most relevant document ranks first", () => {
    const res = index.search("battery range on my City 300 scooter", 3);
    assert.equal(res[0]?.id, "r3");
    assert.ok(res.length >= 2);
    for (let i = 1; i < res.length; i++) assert.ok(res[i - 1]!.score >= res[i]!.score);
  });

  test("results carry the full past reply plus a positive score", () => {
    const [top] = index.search("tracking update for order EX-1001", 1);
    assert.equal(top?.id, "r1");
    assert.equal(top?.reply, CORPUS[0]!.reply);
    assert.equal(top?.intent, "order_status");
    assert.ok(top!.score > 0);
  });

  test("documents with zero score are excluded", () => {
    const res = index.search("helmet", 10);
    assert.deepEqual(res.map((r) => r.id).sort(), ["r4", "r5"]);
  });

  test("intent filter restricts results to that intent", () => {
    const res = index.search("City 300 scooter helmet", 10, "return_request");
    assert.deepEqual(res.map((r) => r.id), ["r4"]);
  });

  test("intent filter falls back to the full corpus when nothing matches", () => {
    const unfiltered = index.search("City 300 scooter charger", 3);
    const res = index.search("City 300 scooter charger", 3, "chargeback");
    assert.ok(res.length > 0);
    assert.deepEqual(res, unfiltered);
  });

  test("intent filter falls back when the intent exists but has no overlapping terms", () => {
    const res = index.search("battery range", 3, "order_status");
    assert.equal(res[0]?.id, "r3");
  });

  test("empty or stopword-only query returns nothing", () => {
    assert.deepEqual(index.search("", 3), []);
    assert.deepEqual(index.search("hi, where is it?", 3), []);
  });

  test("query with no overlapping terms returns nothing", () => {
    assert.deepEqual(index.search("zebra unicorn", 3), []);
  });

  test("k limits the number of results", () => {
    assert.equal(index.search("City 300 scooter", 1).length, 1);
    assert.equal(index.search("City 300 scooter", 2).length, 2);
    assert.equal(index.search("City 300 scooter", 0).length, 0);
    // Only r2, r3 and r4 share any term with the query.
    assert.equal(index.search("City 300 scooter", 100).length, 3);
  });

  test("default k is 3", () => {
    assert.equal(index.search("City 300 scooter").length, 3);
  });

  test("ties are broken by id, deterministically", () => {
    const docs: PastReply[] = ["d3", "d1", "d2"].map((id) => ({
      id,
      intent: "other",
      customer: "scooter question",
      reply: "ok",
    }));
    const idx = new Bm25Index(docs);
    const a = idx.search("scooter", 3);
    assert.deepEqual(a.map((r) => r.id), ["d1", "d2", "d3"]);
    assert.equal(new Set(a.map((r) => r.score)).size, 1);
    assert.deepEqual(idx.search("scooter", 3), a);
  });

  test("rarer terms weigh more (idf)", () => {
    assert.ok(index.idf("battery") > index.idf("scooter"));
    assert.ok(index.idf("scooter") > 0);
  });

  test("empty corpus is safe", () => {
    const empty = new Bm25Index([]);
    assert.equal(empty.size, 0);
    assert.deepEqual(empty.search("scooter", 3), []);
  });
});
