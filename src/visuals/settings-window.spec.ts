import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS_STATE, resolveSettingsState } from './settings-window';

/** 独立设置浮窗：纯逻辑（resolveSettingsState）单元测试，无 DOM。 */

describe('resolveSettingsState — 存储合并', () => {
  it('空/非法存储回退默认值', () => {
    expect(resolveSettingsState(null)).toEqual(DEFAULT_SETTINGS_STATE);
    expect(resolveSettingsState(undefined)).toEqual(DEFAULT_SETTINGS_STATE);
    expect(resolveSettingsState('nope')).toEqual(DEFAULT_SETTINGS_STATE);
    expect(resolveSettingsState({})).toEqual(DEFAULT_SETTINGS_STATE);
  });

  it('合法存储原样采用', () => {
    expect(resolveSettingsState({ difficulty: 2, targetDC: 15 })).toEqual({
      difficulty: 2,
      targetDC: 15,
    });
  });

  it('非法字段逐个回退（难度越界/DC 越界）', () => {
    expect(resolveSettingsState({ difficulty: 9, targetDC: 15 }).difficulty).toBe(
      DEFAULT_SETTINGS_STATE.difficulty,
    );
    expect(resolveSettingsState({ difficulty: 0, targetDC: 99 }).targetDC).toBe(20);
    expect(resolveSettingsState({ difficulty: 0, targetDC: -3 }).targetDC).toBe(1);
  });
});
