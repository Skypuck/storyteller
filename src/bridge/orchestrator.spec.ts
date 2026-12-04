import { describe, expect, it, vi } from 'vitest';
import { createOrchestrator, type OrchestratorDeps } from './orchestrator';
import type { StorytellerState } from './ports';

/** Orchestrator 单测（docs/11 §十 §十一）：R1 连发不串 / R2 失败直推 / 永不 reject / 时序乙。 */

function makeDeps(over: Partial<OrchestratorDeps> = {}): OrchestratorDeps {
  return {
    capture: () => ({ text: '我尝试撬门', source: 'anchor', messageId: 7 }),
    cleanse: async () => ({ rawText: '{"ok":1}', generateRawSource: 'tavernHelper' }),
    adjudicate: () => ({ writeBackText: '清洗后文本', rollLabel: '掷 12/DC 12 · 成功', judgment: {}, diceResult: {} }),
    writeBack: () => ({ written: true, hitIndex: 2 }),
    config: (k: string) => (k === 'idempotency.cacheMax' ? 20 : undefined),
    log: () => undefined,
    ...over,
  };
}

const payload = (chat: unknown[] = [{ role: 'user', content: '我尝试撬门' }]) => ({ chat, dryRun: false });

describe('handlePromptReady — 主链路', () => {
  it('完整走通：take input -> cleanse -> adjudicate -> writeBack -> done', async () => {
    const states: string[] = [];
    const orch = createOrchestrator(makeDeps({ onState: (s) => s.phase && states.push(s.phase) }));
    orch.setAnchor(7);
    await orch.handlePromptReady(payload() as never);
    expect(states).toEqual(['idle', 'capturing', 'cleansing', 'writing-back', 'done']);
    expect(orch.lastResult()?.readInput).toBe('我尝试撬门');
    expect(orch.lastResult()?.writeBack).toContain('命中');
  });

  it('返回 promise（时序乙前提）：宿主可 await 到写回完成', async () => {
    let done = false;
    const orch = createOrchestrator(
      makeDeps({
        writeBack: () => {
          done = true;
          return { written: true, hitIndex: 0 };
        },
      }),
    );
    const p = orch.handlePromptReady(payload() as never);
    expect(p).toBeInstanceOf(Promise);
    await p;
    expect(done).toBe(true);
  });

  it('dryRun 不改写（直接返回）', async () => {
    const capture = vi.fn(() => ({ text: 'x', source: 'anchor', messageId: 1 }));
    const orch = createOrchestrator(makeDeps({ capture }));
    await orch.handlePromptReady({ chat: [], dryRun: true } as never);
    expect(capture).not.toHaveBeenCalled();
  });
});

describe('R1 — 连发不串', () => {
  it('取不到输入 → 直通，不调清洗', async () => {
    const cleanse = vi.fn();
    const orch = createOrchestrator(
      makeDeps({ capture: () => ({ text: '', source: 'none', messageId: null }), cleanse }),
    );
    await orch.handlePromptReady(payload() as never);
    expect(cleanse).not.toHaveBeenCalled();
  });

  it('同一原话本回合洗过一次 → 第二次跳过（幂等，不重复调 LLM）', async () => {
    const cleanse = vi.fn(async () => ({ rawText: '{}', generateRawSource: 'tavernHelper' as const }));
    const orch = createOrchestrator(makeDeps({ cleanse }));
    orch.setAnchor(7);
    await orch.handlePromptReady(payload() as never);
    await orch.handlePromptReady(payload() as never);
    expect(cleanse).toHaveBeenCalledTimes(1);
  });

  it('setAnchor（新回合）清空幂等集合 → 同一原话可再次清洗', async () => {
    const cleanse = vi.fn(async () => ({ rawText: '{}', generateRawSource: 'tavernHelper' as const }));
    const orch = createOrchestrator(makeDeps({ cleanse }));
    orch.setAnchor(7);
    await orch.handlePromptReady(payload() as never);
    orch.setAnchor(9); // 新一回合
    await orch.handlePromptReady(payload() as never);
    expect(cleanse).toHaveBeenCalledTimes(2);
  });

  it('并发：inFlight 期间第二次直接跳过（不串）', async () => {
    let release: (() => void) | null = null;
    const cleanse = vi.fn(
      () =>
        new Promise<{ rawText: string; generateRawSource: 'tavernHelper' }>((res) => {
          release = () => res({ rawText: '{}', generateRawSource: 'tavernHelper' });
        }),
    );
    const orch = createOrchestrator(makeDeps({ cleanse }));
    const p1 = orch.handlePromptReady(payload() as never);
    expect(orch.isBusy()).toBe(true);
    await orch.handlePromptReady(payload() as never); // 第二次：inFlight → 立即返回
    expect(cleanse).toHaveBeenCalledTimes(1);
    release!();
    await p1;
    expect(orch.isBusy()).toBe(false);
  });
});

describe('R2 — 失败直推原输入，永不 reject', () => {
  it('清洗抛错 → 正常 resolve（不 reject）+ failReason + 直通标注', async () => {
    const states: Array<Partial<StorytellerState>> = [];
    const orch = createOrchestrator(
      makeDeps({
        cleanse: async () => {
          throw new Error('超时（15000ms）');
        },
        onState: (s) => states.push(s),
      }),
    );
    await expect(orch.handlePromptReady(payload() as never)).resolves.toBeUndefined();
    const failed = states.find((s) => s.phase === 'failed');
    expect(failed?.failReason).toContain('超时');
    expect(states.some((s) => s.writeBack === '失败，已直通原输入')).toBe(true);
  });

  it('解析抛错 → 同样直通，不 reject', async () => {
    const orch = createOrchestrator(
      makeDeps({
        adjudicate: () => {
          throw new Error('非 JSON');
        },
      }),
    );
    await expect(orch.handlePromptReady(payload() as never)).resolves.toBeUndefined();
    expect(orch.lastResult()?.writeBack).toContain('直通');
  });

  it('写回未命中 → 标注「未定位」，不算失败', async () => {
    const orch = createOrchestrator(makeDeps({ writeBack: () => ({ written: false, hitIndex: -1 }) }));
    await orch.handlePromptReady(payload() as never);
    expect(orch.lastResult()?.writeBack).toContain('未定位');
  });

  it('失败后 inFlight 复位（不会永久卡住）', async () => {
    const orch = createOrchestrator(
      makeDeps({
        cleanse: async () => {
          throw new Error('炸了');
        },
      }),
    );
    await orch.handlePromptReady(payload() as never);
    expect(orch.isBusy()).toBe(false);
  });
});
