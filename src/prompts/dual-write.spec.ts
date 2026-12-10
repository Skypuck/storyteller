import { describe, expect, it } from 'vitest';
import { buildDualWriteUserPrompt, DUAL_WRITE_SYSTEM_PROMPT } from './dual-write';

describe('dual-write 提示词', () => {
  it('系统说明要求严格 JSON、只记事实', () => {
    expect(DUAL_WRITE_SYSTEM_PROMPT).toContain('JSON');
    expect(DUAL_WRITE_SYSTEM_PROMPT).toContain('只记');
  });
  it('用户消息含三段输入与轮次', () => {
    const p = buildDualWriteUserPrompt(3, '撬门', '门开了', '撬门成功');
    expect(p).toContain('第3轮');
    expect(p).toContain('撬门');
    expect(p).toContain('门开了');
    expect(p).toContain('请输出 JSON');
  });
  it('超长截断（每段 800 字封顶）', () => {
    const p = buildDualWriteUserPrompt(1, 'a'.repeat(900), 'b', 'c');
    expect(p.length).toBeLessThan(900 + 100);
  });
});
