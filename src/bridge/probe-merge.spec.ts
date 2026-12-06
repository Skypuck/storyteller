import { describe, expect, it } from 'vitest';
import { mergeProbeValues } from './probe-merge';
describe('mergeProbeValues - probe non-empty guard (fix 1)', () => {
  it('probe empty keeps orchestrator values', () => {
    const curr = { input: 'real', source: 'orch', writeBack: 'hit #3' };
    const probe = { input: '', source: '', writeBack: '' };
    expect(mergeProbeValues(curr, probe)).toEqual(curr);
  });
  it('probe non-empty wins', () => {
    const curr = { input: 'real', source: 'orch', writeBack: 'hit #3' };
    const probe = { input: 'probe-text', source: 'probe-src', writeBack: 'probe-wb' };
    expect(mergeProbeValues(curr, probe)).toEqual({ input: 'probe-text', source: 'probe-src', writeBack: 'probe-wb' });
  });
  it('whitespace probe counts as empty', () => {
    const curr = { input: 'real', source: 'orch', writeBack: 'wb' };
    const probe = { input: '   ', source: 'x', writeBack: '  ' };
    expect(mergeProbeValues(curr, probe)).toEqual(curr);
  });
});
