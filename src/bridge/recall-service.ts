/**
 * 召回编排（M2 三合一）— src/bridge/recall-service.ts
 * 顺序（owner 定）：先双轨召回（表格 Top + Wiki Top + 总量预算），再向量重排；
 * 向量缺配置/失败一律回退确定性（R2），绝不抛错、绝不阻塞清洗。
 * 本文件在 bridge 层；排序原语复用 plugins（retrieveDualTrack / rankByVector）。
 */
import {
  formatRecallContext,
  retrieveDualTrack,
  type DualRecallQuery,
  type RecallCandidate,
} from '../plugins/memory-system/retriever';
import type { RecallHit } from '../plugins/memory-system/types';
import { rankByVector } from '../plugins/memory-system/vector';
import type { VectorEndpoint } from '../plugins/memory-system/types';
import { fetchEmbeddings } from './vector-client';

export interface RecallServiceConfig {
  enabled: boolean;
  tableTopN: number;
  wikiTopN: number;
  maxChars: number;
  vector: VectorEndpoint;
}

export interface RecallServiceDeps {
  loadStructured: () => Promise<RecallCandidate[]>;
  loadRecentRounds: (n: number) => Promise<Array<{ round: number; userText: string; aiText: string; summaryText: string }>>;
  embed?: (endpoint: VectorEndpoint, input: string[]) => Promise<number[][] | null>;
}

const TABLE_OF_ROUND = 'story_tracker' as const;

function roundsToWikiCandidates(
  rounds: Array<{ round: number; userText: string; aiText: string; summaryText: string }>,
): RecallCandidate[] {
  return rounds.map((r) => ({
    table: TABLE_OF_ROUND,
    rowId: `round-${r.round}`,
    wikiRef: `回合_${r.round}`,
    text: `第${r.round}轮：${r.userText} / ${r.aiText} / ${r.summaryText}`.slice(0, 500),
  }));
}

function reorderByVector(
  tables: RecallHit[],
  wikis: RecallHit[],
  queryVec: number[],
  docVecs: number[][],
): { tables: RecallHit[]; wikis: RecallHit[] } {
  const all = [...tables, ...wikis];
  if (docVecs.length !== all.length) return { tables, wikis };
  const order = rankByVector(
    queryVec,
    docVecs.map((vec, i) => ({ id: String(i), vec })),
  );
  const reordered = order.map((s) => all[Number(s)]).filter((h) => h !== undefined);
  const tableSet = new Set(tables);
  return {
    tables: reordered.filter((h) => tableSet.has(h)),
    wikis: reordered.filter((h) => !tableSet.has(h)),
  };
}

/** 组装召回上下文（供清洗提示词增补块；失败/关闭返回 []，调用方直通）。 */
export async function buildRecallContext(
  rawInput: string,
  cfg: RecallServiceConfig,
  deps: RecallServiceDeps,
): Promise<string[]> {
  if (!cfg.enabled || rawInput.trim().length === 0) return [];
  try {
    const [structured, rounds] = await Promise.all([
      deps.loadStructured().catch(() => [] as RecallCandidate[]),
      deps.loadRecentRounds(5).catch(() => [] as Array<{ round: number; userText: string; aiText: string; summaryText: string }>),
    ]);
    const query: DualRecallQuery = {
      rawInput,
      tableTopN: cfg.tableTopN,
      wikiTopN: cfg.wikiTopN,
      maxChars: cfg.maxChars,
    };
    const dual = retrieveDualTrack(structured, roundsToWikiCandidates(rounds), query);
    // 向量重排（可选；无配置/失败 → 确定性顺序）
    try {
      const v = cfg.vector;
      if (v.enabled && v.url.trim().length > 0 && v.model.trim().length > 0) {
        const all = [...dual.tables, ...dual.wikis];
        if (all.length > 0) {
          const embed = deps.embed ?? fetchEmbeddings;
          const vecs = await embed(v, [rawInput, ...all.map((h) => h.snippet)]);
          if (vecs && vecs.length === all.length + 1 && vecs[0]) {
            const re = reorderByVector(dual.tables, dual.wikis, vecs[0] as number[], vecs.slice(1) as number[][]);
            return formatRecallContext(re);
          }
        }
      }
    } catch {
      /* 回退确定性 */
    }
    return formatRecallContext(dual);
  } catch {
    return [];
  }
}
