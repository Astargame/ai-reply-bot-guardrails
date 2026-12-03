/** Small text helpers shared by guards and retrieval. */

export function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

/** Naive sentence splitter; good enough for short support replies. */
export function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/** Rough token estimate (~4 chars per token) used by the mock LLM for cost accounting. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}
