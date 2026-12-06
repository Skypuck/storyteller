/**
 * Deterministic recall (M2-T2) - src/plugins/memory-system/retriever.ts
 * Pure function, no Dexie / no vector / no window. Keyword + char-overlap
 * scoring keeps M2 usable before an embedding model is chosen; the embedding
 * config entry (memory.recall.embeddingModel) only swaps the sorter later.
 * Failure contract (R2): empty query or no match returns [] (caller passes through).
 */
import { RecallHit, RecallHitSchema, RecallQuery, RecallQuerySchema } from './types';
/** Minimal candidate view (caller maps table rows / wiki entries into this). */
export interface RecallCandidate {
  table: RecallHit['table'];
  rowId: string;
  wikiRef: string;
  text: string;
}
function norm(s: string): string {
  return s.toLowerCase();
}
/** Char-overlap score: distinct query chars (len>=1, skip whitespace) found in text. */
export function scoreCandidate(rawInput: string, text: string): number {
  const q = norm(rawInput).replace(/\s+/g, '');
  const t = norm(text);
  if (q.length === 0 || t.length === 0) return 0;
  const uniq = new Set(q);
  let hit = 0;
  for (const ch of uniq) {
    if (ch.trim().length === 0) continue;
    if (t.includes(ch)) hit += 1;
  }
  return hit;
}
/**
 * Recall TopN with total-char budget. Steps:
 * 1) Zod-validate query (throws on bad input - caller treats as no-recall);
 * 2) score + sort desc (stable: rowId asc);
 * 3) drop score<=0, take topN;
 * 4) enforce maxChars from lowest relevance upward (truncate snippet, keep order).
 */
export function retrieveRecall(candidates: RecallCandidate[], query: RecallQuery): RecallHit[] {
  const q = RecallQuerySchema.parse(query);
  const scored = candidates
    .filter((c) => typeof c.text === 'string' && c.text.trim().length > 0)
    .map((c) => ({ c, score: scoreCandidate(q.rawInput, c.text) }))
    .filter((s) => s.score > 0)
    .sort((a, b) => (b.score - a.score) || (a.c.rowId < b.c.rowId ? -1 : 1))
    .slice(0, q.topN);
  // per-snippet cap 500 (RecallHitSchema limit), then budget from lowest relevance upward
  const cap = (t: string): string => (t.length > 500 ? t.slice(0, 499).trimEnd() + '\u2026' : t);
  const snippets = scored.map((s) => cap(s.c.text.trim()));
  let total = snippets.reduce((n, t) => n + t.length, 0);
  for (let i = snippets.length - 1; i >= 0 && total > q.maxChars; i--) {
    const over = total - q.maxChars;
    const cur = snippets[i];
    if (cur.length <= over) {
      // drop whole lowest hit
      total -= cur.length;
      snippets.splice(i, 1);
      scored.splice(i, 1);
    } else {
      snippets[i] = cur.slice(0, cur.length - over - 1).trimEnd() + '\u2026';
      total = q.maxChars;
    }
  }
  const hits = scored.map((s, i) =>
    RecallHitSchema.parse({
      table: s.c.table,
      rowId: s.c.rowId,
      wikiRef: s.c.wikiRef,
      snippet: snippets[i],
      score: s.score,
    }),
  );
  return hits;
}
