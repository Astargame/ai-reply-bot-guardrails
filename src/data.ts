import { readFileSync } from "node:fs";
import { join } from "node:path";
import { INTENTS, type Intent, type OrderContext, type PastReply } from "./types.ts";

/** A labelled synthetic eval case. */
export interface EvalCase {
  id: string;
  text: string;
  context?: OrderContext;
  expectedIntent: Intent;
  shouldEscalate: boolean;
  /** Free-text note on what the case is testing. */
  note?: string;
}

const DATA_DIR = join(import.meta.dirname, "..", "data");

function readJson(file: string): unknown {
  return JSON.parse(readFileSync(join(DATA_DIR, file), "utf8"));
}

function assertIntent(value: unknown, where: string): asserts value is Intent {
  if (!INTENTS.includes(value as Intent)) throw new Error(`${where}: unknown intent ${String(value)}`);
}

export function loadPastReplies(file = "past_replies.json"): PastReply[] {
  const rows = readJson(file) as PastReply[];
  for (const r of rows) assertIntent(r.intent, `past reply ${r.id}`);
  return rows;
}

export function loadEvalCases(file = "eval_cases.json"): EvalCase[] {
  const rows = readJson(file) as EvalCase[];
  const seen = new Set<string>();
  for (const c of rows) {
    assertIntent(c.expectedIntent, `eval case ${c.id}`);
    if (typeof c.shouldEscalate !== "boolean") throw new Error(`eval case ${c.id}: shouldEscalate must be boolean`);
    if (seen.has(c.id)) throw new Error(`duplicate eval case id ${c.id}`);
    seen.add(c.id);
  }
  return rows;
}
