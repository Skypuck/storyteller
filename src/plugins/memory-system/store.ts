/**
 * 双写组装（M2 三合一第一批）— src/plugins/memory-system/store.ts
 * 纯函数：无 Dexie / 无网络 / 无 window。Dexie 落盘在 bridge/memory-store.ts 做，
 * 这里只定“按轮整体覆盖”的组装与合并语义，供单测与后续 bridge 复用。
 * 规则：同 id 行按新覆盖旧；回滚用 supersededRound 指向上轮。
 */
import { RoundWrite, RoundWriteSchema, WriteResult } from './types';
import type { MemoryTableRow } from './types';
import type { WikiEntry } from './types';

/** 组装一轮双写载荷（Zod 校验，不合法即抛，调用方按 R2 跳过本轮双写） */
export function assembleRoundWrite(
  round: number,
  rows: MemoryTableRow[],
  wikis: WikiEntry[],
  supersededRound?: number,
): RoundWrite {
  return RoundWriteSchema.parse({ round, rows, wikis, supersededRound });
}

/** 合并表格行：next 同 id 覆盖 prev（按 id 去重，保持 next 优先） */
export function mergeRows(prev: MemoryTableRow[], next: MemoryTableRow[]): MemoryTableRow[] {
  const byId = new Map<string, MemoryTableRow>();
  for (const r of prev) {
    const id = (r as { id: string }).id;
    if (!byId.has(id)) byId.set(id, r);
  }
  for (const r of next) {
    byId.set((r as { id: string }).id, r);
  }
  return [...byId.values()];
}

/** 合并 Wiki：同 heading 覆盖 */
export function mergeWikis(prev: WikiEntry[], next: WikiEntry[]): WikiEntry[] {
  const byH = new Map<string, WikiEntry>();
  for (const w of prev) {
    if (!byH.has(w.heading)) byH.set(w.heading, w);
  }
  for (const w of next) {
    byH.set(w.heading, w);
  }
  return [...byH.values()];
}

/** 由载荷汇总写结果（供自检区“双写 N 表 + M Wiki”行） */
export function summarizeWrite(write: RoundWrite): WriteResult {
  return {
    round: write.round,
    tableCount: write.rows.length,
    wikiCount: write.wikis.length,
    ...(write.supersededRound !== undefined ? { supersededRound: write.supersededRound } : {}),
  };
}
