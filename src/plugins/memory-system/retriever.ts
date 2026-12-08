/**
 * Deterministic recall (M2-T2) - src/plugins/memory-system/retriever.ts
 * Pure function, no Dexie / no vector / no window. Keyword + char-overlap
 * scoring keeps M2 usable before an embedding model is chosen; the embedding
 * config entry (memory.recall.embeddingModel) only swaps the sorter later.
 * Failure contract (R2): empty query or no match returns [] (caller passes through).
 */
import { z } from 'zod';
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
/* Vector-model selector (M2 rework-3, owner-approved enum).
   `memory.recall.embeddingModel`: '' = deterministic keyword recall (default);
   'host-default' = follow official vector source / Data Bank (TEMPORARILY falls
   back to deterministic until real-device inventories the official vector-storage
   extension — do NOT claim Data Bank is connected); 'custom' = passthrough
   `memory.recall.customEmbeddingModel` name to the future sorter (ignored unless
   custom is selected). No local vector lib is introduced; all options currently
   use the deterministic sorter below. */
export const EMBEDDING_MODEL_OPTIONS = ['', 'host-default', 'custom'] as const;
export type EmbeddingModelOption = (typeof EMBEDDING_MODEL_OPTIONS)[number];
/** Unknown/legacy free-text values fall back to '' (deterministic). */
export function normalizeEmbeddingModel(v: unknown): EmbeddingModelOption {
  return v === 'host-default' || v === 'custom' ? v : '';
}
/** Custom name passthrough: non-null only when custom is selected with a non-empty name. */
export function effectiveCustomModel(option: unknown, customName: unknown): string | null {
  if (normalizeEmbeddingModel(option) !== 'custom') return null;
  const t = typeof customName === 'string' ? customName.trim() : '';
  return t.length > 0 ? t : null;
}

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

// Dual-track recall (rework-2): tables Top3-5 (hard state) + wikis Top2-3 (facts).
// Shared maxChars budget; over-budget trims lowest-score WIKI snippets first (owner-approved priority).
export const DualRecallQuerySchema = z.object({
  rawInput: z.string().min(1).max(2000),
  tableTopN: z.number().int().min(1).max(10).default(4),
  wikiTopN: z.number().int().min(1).max(5).default(2),
  maxChars: z.number().int().min(100).max(2000).default(800),
});
export type DualRecallQuery = z.infer<typeof DualRecallQuerySchema>;

export const DualRecallResultSchema = z.object({
  tables: z.array(RecallHitSchema),
  wikis: z.array(RecallHitSchema),
});
export type DualRecallResult = z.infer<typeof DualRecallResultSchema>;
function pickTop(cands: RecallCandidate[], raw: string, topN: number): { c: RecallCandidate; score: number; snippet: string }[] {
  const cap = (t: string): string => (t.length > 500 ? t.slice(0, 499).trimEnd() + '\u2026' : t);
  return cands
    .filter((c) => typeof c.text === 'string' && c.text.trim().length > 0)
    .map((c) => ({ c, score: scoreCandidate(raw, c.text) }))
    .filter((s) => s.score > 0)
    .sort((a, b) => (b.score - a.score) || (a.c.rowId < b.c.rowId ? -1 : 1))
    .slice(0, topN)
    .map((s) => ({ c: s.c, score: s.score, snippet: cap(s.c.text.trim()) }));
}
export function retrieveDualTrack(tables: RecallCandidate[], wikis: RecallCandidate[], query: DualRecallQuery): DualRecallResult {
  const q = DualRecallQuerySchema.parse(query);
  const tp = pickTop(tables, q.rawInput, q.tableTopN);
  const wp = pickTop(wikis, q.rawInput, q.wikiTopN);
  const totalOf = (): number => tp.reduce((n, s) => n + s.snippet.length, 0) + wp.reduce((n, s) => n + s.snippet.length, 0);
  let guard = 0;
  while (totalOf() > q.maxChars && guard++ < 50) {
    const over = totalOf() - q.maxChars;
    const victim = wp.length > 0 ? wp[wp.length - 1] : tp[tp.length - 1];
    if (!victim) break;
    if (victim.snippet.length <= over) {
      const arr = wp.length > 0 ? wp : tp;
      arr.pop();
    } else {
      victim.snippet = victim.snippet.slice(0, victim.snippet.length - over - 1).trimEnd() + '\u2026';
    }
  }
  const toHit = (s: { c: RecallCandidate; score: number; snippet: string }): RecallHit =>
    RecallHitSchema.parse({ table: s.c.table, rowId: s.c.rowId, wikiRef: s.c.wikiRef, snippet: s.snippet, score: s.score });
  return DualRecallResultSchema.parse({ tables: tp.map(toHit), wikis: wp.map(toHit) });
}
export function formatRecallContext(res: DualRecallResult): string[] {
  const t = res.tables.map((h) => '[' + h.table + '/' + h.rowId + '] ' + h.snippet);
  const w = res.wikis.map((h) => '[' + h.wikiRef + '] ' + h.snippet);
  return [...t, ...w];
}
