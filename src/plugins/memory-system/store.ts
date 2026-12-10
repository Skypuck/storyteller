/**
 * 双写组装（M2 三合一第一批）— src/plugins/memory-system/store.ts
 * 纯函数：无 Dexie / 无网络 / 无 window。Dexie 落盘在 bridge/memory-store.ts 做，
 * 这里只定“按轮整体覆盖”的组装与合并语义，供单测与后续 bridge 复用。
 * 规则：同 id 行按新覆盖旧；回滚用 supersededRound 指向上轮。
 */
import { MemoryTableRowSchema, RoundWrite, RoundWriteSchema, WikiEntrySchema, WriteResult } from './types';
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

/**
 * 解析双写提取会话的原始输出（dual-write 提示词真正消费点）。
 * 容错代码块/前后噪声；按四表 + Wiki 映射，缺字段用安全默认；非法行丢弃。
 * 无可写内容或解析失败返回 null（调用方跳过本轮结构化写，不阻塞主链）。
 */
export function parseDualWrite(raw: string, round: number, supersededRound?: number): RoundWrite | null {
  try {
    const text = String(raw ?? '').replace(/```(?:json)?/gi, '').trim();
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start < 0 || end <= start) return null;
    const o = JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
    const obj = (v: unknown): Record<string, unknown> => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
    const str = (v: unknown, fb = ''): string => (typeof v === 'string' && v.trim().length > 0 ? v.trim() : fb);
    const arr = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map((x) => x.trim()) : []);
    const num = (v: unknown, fb = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : fb);

    const wikiObj = obj(o['wiki']);
    const heading = str(wikiObj['heading'], `回合_${round}`).slice(0, 120);
    const facts = str(wikiObj['facts']).slice(0, 500);
    const trackerObj = obj(o['tracker']);
    const entities = arr(trackerObj['entities']);

    const rows: MemoryTableRow[] = [];
    const wikis: WikiEntry[] = [];
    const tryRow = (v: unknown): void => {
      const p = MemoryTableRowSchema.safeParse(v);
      if (p.success) rows.push(p.data);
    };

    const w = obj(o['world']);
    if (Object.keys(w).length > 0) {
      tryRow({
        id: `world-${round}`,
        round,
        date: str(w['date'], '未记录').slice(0, 64),
        period: str(w['period'], '未记录').slice(0, 32),
        dayNight: str(w['dayNight'], '未记录').slice(0, 32),
        region: str(w['region'], '未记录').slice(0, 64),
        scene: str(w['scene'], '未记录').slice(0, 64),
        areas: arr(w['areas']).slice(0, 20),
        alertState: str(w['alertState'], '未记录').slice(0, 128),
        sceneLock: false,
        wikiRef: heading,
        updatedRound: round,
      });
    }

    for (const item of Array.isArray(o['characters']) ? o['characters'] : []) {
      const c = obj(item);
      const name = str(c['name']).slice(0, 64);
      if (!name) continue;
      const statusTags = arr(c['statusTags']).slice(0, 10);
      tryRow({
        id: `char-${name}`.slice(0, 80),
        name,
        roleTags: ['在场'],
        appearance: '未记录',
        statusTags: statusTags.length > 0 ? statusTags : ['在场'],
        location: str(c['location'], '未记录').slice(0, 64),
        attitude: '未记录',
        trustTags: [],
        keyExperience: str(c['keyExperience'], '本轮出场').slice(0, 200),
        wikiRef: heading,
        updatedRound: round,
      });
    }

    const KINDS = ['equipment', 'consumable', 'key_item', 'currency', 'ability'] as const;
    const OWNERS = ['protagonist', 'companion', 'stronghold', 'container', 'other'] as const;
    for (const item of Array.isArray(o['resources']) ? o['resources'] : []) {
      const r = obj(item);
      const name = str(r['name']).slice(0, 64);
      if (!name) continue;
      const kind = KINDS.find((k) => k === r['kind']) ?? 'consumable';
      const owner = OWNERS.find((k) => k === r['owner']) ?? 'protagonist';
      tryRow({
        id: `res-${name}`.slice(0, 80),
        name,
        quantity: Math.max(0, Math.floor(num(r['quantity'], 1))),
        kind,
        condition: '',
        owner,
        cooldownRounds: 0,
        wikiRef: heading,
        updatedRound: round,
      });
    }

    const roundSummary = str(trackerObj['roundSummary']);
    if (roundSummary) {
      tryRow({
        id: `tracker-${round}`.slice(0, 80),
        questName: str(trackerObj['questName'], '主线').slice(0, 64),
        questType: 'main',
        stage: 'active',
        goals: '继续推进',
        roundSummary: roundSummary.slice(0, 300),
        entities: entities.length > 0 ? entities.slice(0, 20) : ['主角'],
        milestone: '',
        wikiRef: heading,
        updatedRound: round,
      });
    }

    if (facts) {
      const p = WikiEntrySchema.safeParse({
        heading,
        time: str(wikiObj['time'], '本轮').slice(0, 64),
        place: str(wikiObj['place'], '未记录').slice(0, 64),
        actors: arr(wikiObj['actors']).length > 0 ? arr(wikiObj['actors']).slice(0, 20) : ['主角'],
        facts,
        entities: entities.slice(0, 20),
      });
      if (p.success) wikis.push(p.data);
    }

    if (rows.length === 0 && wikis.length === 0) return null;
    return assembleRoundWrite(round, rows, wikis, supersededRound);
  } catch {
    return null;
  }
}
