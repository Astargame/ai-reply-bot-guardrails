import type { Intent, PastReply, RetrievedReply } from "../types.ts";
import { normalize } from "../text.ts";

/**
 * Minimal Okapi BM25 over past (customer message, agent reply) pairs.
 * Documents are indexed on the customer side, because that is what the new
 * incoming message resembles; the reply is what we hand to the model as a
 * style/content example.
 */

const STOPWORDS = new Set(
  ("a an and are as at be but by for from has have hi hello i if in into is it its me my " +
    "of on or our please so that the their them there this to was we were what when where " +
    "which will with you your thanks thank just can could would").split(" "),
);

export function tokenize(text: string): string[] {
  return normalize(text)
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length > 1 && !STOPWORDS.has(t));
}

export interface Bm25Options {
  k1?: number;
  b?: number;
}

export class Bm25Index {
  private readonly docs: PastReply[];
  private readonly docTokens: string[][];
  private readonly df = new Map<string, number>();
  private readonly avgdl: number;
  private readonly k1: number;
  private readonly b: number;

  constructor(docs: PastReply[], opts: Bm25Options = {}) {
    this.docs = docs;
    this.k1 = opts.k1 ?? 1.2;
    this.b = opts.b ?? 0.75;
    this.docTokens = docs.map((d) => tokenize(d.customer));
    for (const toks of this.docTokens) {
      for (const t of new Set(toks)) this.df.set(t, (this.df.get(t) ?? 0) + 1);
    }
    const total = this.docTokens.reduce((n, t) => n + t.length, 0);
    this.avgdl = docs.length ? total / docs.length : 0;
  }

  get size(): number {
    return this.docs.length;
  }

  idf(term: string): number {
    const n = this.docs.length;
    const df = this.df.get(term) ?? 0;
    // Lucene-style idf, log(1 + ...), stays positive even for very common terms.
    return Math.log(1 + (n - df + 0.5) / (df + 0.5));
  }

  scoreDoc(queryTokens: string[], i: number): number {
    const toks = this.docTokens[i] ?? [];
    const dl = toks.length;
    const tf = new Map<string, number>();
    for (const t of toks) tf.set(t, (tf.get(t) ?? 0) + 1);
    let score = 0;
    for (const q of new Set(queryTokens)) {
      const f = tf.get(q) ?? 0;
      if (f === 0) continue;
      const norm = f + this.k1 * (1 - this.b + (this.b * dl) / (this.avgdl || 1));
      score += this.idf(q) * ((f * (this.k1 + 1)) / norm);
    }
    return score;
  }

  /**
   * Top-k past replies for a query. If `intent` is given, results are filtered
   * to that intent first; if nothing matches, it falls back to the whole corpus.
   */
  search(query: string, k = 3, intent?: Intent): RetrievedReply[] {
    const q = tokenize(query);
    if (q.length === 0) return [];
    const rank = (filter?: Intent): RetrievedReply[] =>
      this.docs
        .map((d, i) => ({ ...d, score: this.scoreDoc(q, i) }))
        .filter((d) => d.score > 0 && (!filter || d.intent === filter))
        .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
        .slice(0, k);
    const filtered = intent ? rank(intent) : [];
    return filtered.length > 0 ? filtered : rank();
  }
}
