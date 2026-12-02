import { beforeEach, describe, expect, it } from 'vitest';
import { initStorytellerExtension } from './extension-entry';
import {
  STORYTELLER_BRIDGE_STARTED_KEY,
  STORYTELLER_RUNTIME_KEY,
  STORYTELLER_VERSION,
  getStorytellerRuntime,
} from './main';

/**
 * 扩展自启动入口单元测试 — 幂等启动 / 运行时句柄 / 设置回调。
 * Node 环境无 window，模块加载不会自启动；每个用例前清理全局标记。
 */

function clearGlobals(): void {
  const g = globalThis as Record<string, unknown>;
  delete g[STORYTELLER_BRIDGE_STARTED_KEY];
  delete g[STORYTELLER_RUNTIME_KEY];
}

describe('initStorytellerExtension — 幂等启动', () => {
  beforeEach(clearGlobals);

  it('首次调用返回 true 并注册运行时句柄', () => {
    expect(initStorytellerExtension()).toBe(true);
    const runtime = getStorytellerRuntime();
    expect(runtime).not.toBeNull();
    expect(runtime?.version).toBe(STORYTELLER_VERSION);
  });

  it('重复调用返回 false，不重复挂载', () => {
    expect(initStorytellerExtension()).toBe(true);
    expect(initStorytellerExtension()).toBe(false);
    expect(initStorytellerExtension()).toBe(false);
  });
});

describe('StorytellerRuntime — 难度设置', () => {
  beforeEach(clearGlobals);

  it('默认难度为标准/DC=12；setDifficulty 后 getDifficulty 返回新值', () => {
    initStorytellerExtension();
    const runtime = getStorytellerRuntime();
    expect(runtime?.getDifficulty()).toEqual({ difficulty: 1, targetDC: 12 });
    runtime?.setDifficulty(2, 15);
    expect(runtime?.getDifficulty()).toEqual({ difficulty: 2, targetDC: 15 });
  });

  it('非法 DC 被钳制到 1-20（如下次清洗取用不会越界）', () => {
    initStorytellerExtension();
    const runtime = getStorytellerRuntime();
    runtime?.setDifficulty(0, 99);
    expect(runtime?.getDifficulty().targetDC).toBeLessThanOrEqual(20);
    runtime?.setDifficulty(0, -5);
    expect(runtime?.getDifficulty().targetDC).toBeGreaterThanOrEqual(1);
  });
});
