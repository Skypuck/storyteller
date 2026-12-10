import { describe, expect, it } from 'vitest';
import { composeCleansedUserInput } from './cleanse';

const base = {
  cleansedText: '撬开木门',
  actionDescription: '撬门',
  difficultyLabel: '标准',
  targetDC: 12,
  finalRoll: 15,
  success: true,
  delta: 3,
  critType: 'none' as const,
};

describe('composeCleansedUserInput — 总结并入同一组装链（item 3）', () => {
  it('无总结时不出现总结块', () => {
    const t = composeCleansedUserInput(base);
    expect(t).not.toContain('历史总结');
    expect(t).toContain('撬开木门');
  });
  it('有总结时按序号追加，且不改裁定行', () => {
    const t = composeCleansedUserInput({ ...base, summaryContext: ['上轮：击退山贼', '上上轮：进入破庙'] });
    expect(t).toContain('【历史总结');
    expect(t).toContain('- [1] 上轮：击退山贼');
    expect(t).toContain('- [2] 上上轮：进入破庙');
    expect(t).toContain('DC 12');
  });
});
