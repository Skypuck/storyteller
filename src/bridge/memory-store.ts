/**
 * 双轨本地库（M2 三合一）— src/bridge/memory-store.ts
 * Dexie 持久化（表：rounds 回合日志 / wikis Wiki 条目 / rows 结构化行缓存 / vecs 向量缓存）；
 * 无 indexedDB（单测 Node）或 Dexie 失败时回退内存 Map，保证 check 全绿、真机才走 IDB。
 * 回滚语义：rounds 自增 round；structured 写带 supersededRound 指向上轮。
 * 本文件在 bridge 层（允许酒馆/浏览器 API 与 Dexie）。
 */
import Dexie, { type Table } from 'dexie';
import {
  MemoryTableRowSchema,
  RoundWriteSchema,
  WikiEntrySchema,
  type MemoryTableRow,
  type RoundWrite,
  type WikiEntry,
  type WriteResult,
} from '../plugins/memory-system/types';
import { summarizeWrite } from '../plugins/memory-system/store';
import type { RecallCandidate } from '../plugins/memory-system/retriever';

export interface RoundLog {
  round: number;
  userText: string;
  aiText: string;
  summaryText: string;
  at: number;
}

interface RoundsRow extends RoundLog {
  id?: number;
}
interface WiksRow {
  heading: string;
  entry: WikiEntry;
  round: number;
}
interface RowsRow {
  id: string;
  row: MemoryTableRow;
  round: number;
}
interface VecsRow {
  key: string;
  vec: number[];
  at: number;
}

/** 旧库（v1）记录没有 round 字段时统一记为 0：回滚只针对 round>=1，旧记录永不被误删。 */
export const LEGACY_ROUND = 0;

export class StorytellerMemoryDb extends Dexie {
  rounds!: Table<RoundsRow, number>;
  wikis!: Table<WiksRow, string>;
  rows!: Table<RowsRow, string>;
  vecs!: Table<VecsRow, string>;
  constructor(name = 'storyteller-memory') {
    super(name);
    // v1：初始发布结构，已发布版本的 schema 不可原地修改。
    this.version(1).stores({
      rounds: '++id, round',
      wikis: 'heading',
      rows: 'id',
    });
    // v2：Wiki/行补 round 索引、新增向量缓存表；旧记录补 round=LEGACY_ROUND（不参与回滚）。
    this.version(2)
      .stores({
        rounds: '++id, round',
        wikis: 'heading, round',
        rows: 'id, round',
        vecs: 'key',
      })
      .upgrade(async (tx) => {
        for (const name of ['wikis', 'rows'] as const) {
          await tx.table(name).toCollection().modify((rec: { round?: number }) => {
            if (typeof rec.round !== 'number') rec.round = LEGACY_ROUND;
          });
        }
      });
  }
}

function hasIndexedDb(): boolean {
  try {
    return typeof indexedDB !== 'undefined' && indexedDB !== null;
  } catch {
    return false;
  }
}

/** 由结构化行拼召回候选文本（按表取关键字段，避免整行 JSON 噪声）。 */
export function rowToCandidateText(row: MemoryTableRow): string {
  const r = row as unknown as Record<string, unknown>;
  const str = (v: unknown): string => (typeof v === 'string' ? v : '');
  const arr = (v: unknown): string => (Array.isArray(v) ? v.filter((x) => typeof x === 'string').join('、') : '');
  if (typeof r['roundSummary'] === 'string') {
    return `${str(r['questName'])}：${str(r['roundSummary'])} ${arr(r['entities'])}`.trim();
  }
  if (typeof r['keyExperience'] === 'string') {
    return `${str(r['name'])} ${arr(r['roleTags'])} ${arr(r['statusTags'])} ${str(r['location'])} ${str(r['keyExperience'])}`.trim();
  }
  if (typeof r['quantity'] === 'number') {
    return `${str(r['name'])}×${String(r['quantity'])} ${str(r['kind'])} ${str(r['condition'])}`.trim();
  }
  return `${str(r['region'])}${str(r['scene'])} ${arr(r['areas'])} ${str(r['alertState'])}`.trim();
}

export interface MemoryStore {
  logRound(userText: string, aiText: string, summaryText: string): Promise<number | null>;
  getRecentRounds(n: number): Promise<RoundLog[]>;
  saveStructured(write: RoundWrite): Promise<WriteResult | null>;
  loadStructuredCandidates(): Promise<RecallCandidate[]>;
  /** 库内真实条数（回滚删除后随之变小；面板双写行用，禁止拼常量）。 */
  countStructured(): Promise<{ rows: number; wikis: number }>;
  /** 向量缓存（清洗前先读，命中即免网络；与 Dexie vecs 表对齐）。 */
  getVectorCache(key: string): Promise<number[] | null>;
  putVectorCache(key: string, vec: number[]): Promise<void>;
}

export function createMemoryStore(options: { dbName?: string } = {}): MemoryStore {
  const dbName = options.dbName ?? 'storyteller-memory';
  // 内存回退（单测 Node / Dexie 异常时）
  const memRounds: RoundLog[] = [];
  const memWikis = new Map<string, WikiEntry>();
  const memRows = new Map<string, MemoryTableRow>();
  const memRowRound = new Map<string, number>();
  const memWikiRound = new Map<string, number>();
  const memVecs = new Map<string, number[]>();
  let memRoundSeq = 0;
  let db: StorytellerMemoryDb | null = null;
  let dbFailed = false;
  const getDb = (): StorytellerMemoryDb | null => {
    if (dbFailed || !hasIndexedDb()) return null;
    try {
      if (!db) db = new StorytellerMemoryDb(dbName);
      return db;
    } catch {
      dbFailed = true;
      return null;
    }
  };

  const nextRound = async (): Promise<number> => {
    const d = getDb();
    if (d) {
      try {
        const last = await d.rounds.orderBy('round').last();
        return (last?.round ?? 0) + 1;
      } catch {
        dbFailed = true;
      }
    }
    memRoundSeq += 1;
    return memRoundSeq;
  };

  return {
    async logRound(userText, aiText, summaryText): Promise<number | null> {
      try {
        const round = await nextRound();
        const at = Date.now();
        const time = new Date(at).toLocaleString('zh-CN');
        // 双写：回合日志 + Wiki 条目（facts 取总结，500 字封顶）
        const wiki: WikiEntry = WikiEntrySchema.parse({
          heading: `回合_${round}`,
          time,
          place: '主会话',
          actors: ['主角'],
          facts: summaryText.slice(0, 500),
          entities: [],
        });
        const d = getDb();
        if (d) {
          await d.transaction('rw', d.rounds, d.wikis, async () => {
            await d.rounds.add({ round, userText, aiText, summaryText, at });
            await d.wikis.put({ heading: wiki.heading, entry: wiki, round });
          });
        } else {
          memRounds.push({ round, userText, aiText, summaryText, at });
          memWikis.set(wiki.heading, wiki);
          memRoundSeq = Math.max(memRoundSeq, round);
        }
        return round;
      } catch {
        return null;
      }
    },

    async getRecentRounds(n: number): Promise<RoundLog[]> {
      const count = Math.max(1, Math.min(20, Math.floor(n) || 5));
      try {
        const d = getDb();
        if (d) {
          const rows = await d.rounds.orderBy('round').reverse().limit(count).toArray();
          return rows
            .slice()
            .reverse()
            .map((r) => ({ round: r.round, userText: r.userText, aiText: r.aiText, summaryText: r.summaryText, at: r.at }));
        }
      } catch {
        dbFailed = true;
      }
      return memRounds.slice(-count);
    },

    async saveStructured(write: RoundWrite): Promise<WriteResult | null> {
      try {
        const parsed = RoundWriteSchema.parse(write);
        const d = getDb();
        if (d) {
          await d.transaction('rw', d.rows, d.wikis, async () => {
            // 真回滚：先删掉被替代那轮写入、且之后未被覆盖的条目。
            if (parsed.supersededRound !== undefined) {
              await d.rows.where('round').equals(parsed.supersededRound).delete();
              await d.wikis.where('round').equals(parsed.supersededRound).delete();
            }
            for (const row of parsed.rows) {
              const id = (row as { id: string }).id;
              await d.rows.put({ id, row, round: parsed.round });
            }
            for (const w of parsed.wikis) {
              await d.wikis.put({ heading: w.heading, entry: w, round: parsed.round });
            }
          });
        } else {
          if (parsed.supersededRound !== undefined) {
            for (const [id, r] of memRowRound) {
              if (r === parsed.supersededRound) {
                memRowRound.delete(id);
                memRows.delete(id);
              }
            }
            for (const [h, r] of memWikiRound) {
              if (r === parsed.supersededRound) {
                memWikiRound.delete(h);
                memWikis.delete(h);
              }
            }
          }
          for (const row of parsed.rows) {
            const id = (row as { id: string }).id;
            memRows.set(id, row);
            memRowRound.set(id, parsed.round);
          }
          for (const w of parsed.wikis) {
            memWikis.set(w.heading, w);
            memWikiRound.set(w.heading, parsed.round);
          }
        }
        return summarizeWrite(parsed);
      } catch {
        return null;
      }
    },

    async loadStructuredCandidates(): Promise<RecallCandidate[]> {
      try {
        const d = getDb();
        const rows: MemoryTableRow[] = [];
        const wikis: WikiEntry[] = [];
        if (d) {
          const [rRows, wRows] = await Promise.all([d.rows.toArray(), d.wikis.toArray()]);
          for (const r of rRows) {
            const p = MemoryTableRowSchema.safeParse(r.row);
            if (p.success) rows.push(p.data);
          }
          for (const w of wRows) {
            const p = WikiEntrySchema.safeParse(w.entry);
            if (p.success) wikis.push(p.data);
          }
        } else {
          rows.push(...memRows.values());
          wikis.push(...memWikis.values());
        }
        const out: RecallCandidate[] = [];
        for (const row of rows) {
          const r = row as unknown as Record<string, unknown>;
          const table =
            typeof r['roundSummary'] === 'string'
              ? 'story_tracker'
              : typeof r['keyExperience'] === 'string'
                ? 'character_profiles'
                : typeof r['quantity'] === 'number'
                  ? 'resource_inventory'
                  : 'world_info';
          out.push({
            table,
            rowId: String(r['id'] ?? ''),
            wikiRef: String(r['wikiRef'] ?? ''),
            text: rowToCandidateText(row),
          });
        }
        for (const w of wikis) {
          out.push({ table: 'world_info', rowId: w.heading, wikiRef: w.heading, text: w.facts });
        }
        return out.filter((c) => c.rowId.length > 0 && c.text.trim().length > 0);
      } catch {
        return [];
      }
    },

    async countStructured(): Promise<{ rows: number; wikis: number }> {
      try {
        const d = getDb();
        if (d) {
          const [rows, wikis] = await Promise.all([d.rows.count(), d.wikis.count()]);
          return { rows, wikis };
        }
      } catch {
        dbFailed = true;
      }
      return { rows: memRows.size, wikis: memWikis.size };
    },

    async getVectorCache(key: string): Promise<number[] | null> {
      try {
        const d = getDb();
        if (d) {
          const hit = await d.vecs.get(key);
          return hit && Array.isArray(hit.vec) && hit.vec.length > 0 ? hit.vec : null;
        }
      } catch {
        dbFailed = true;
      }
      return memVecs.get(key) ?? null;
    },

    async putVectorCache(key: string, vec: number[]): Promise<void> {
      try {
        if (!Array.isArray(vec) || vec.length === 0) return;
        const d = getDb();
        if (d) {
          await d.vecs.put({ key, vec, at: Date.now() });
          return;
        }
      } catch {
        dbFailed = true;
      }
      memVecs.set(key, vec);
    },
  };
}

/** 单例（bridge 内复用同一 Dexie 连接）。 */
let singleton: MemoryStore | null = null;
export function getMemoryStore(): MemoryStore {
  if (!singleton) singleton = createMemoryStore();
  return singleton;
}
