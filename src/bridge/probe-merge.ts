/**
 * probe merge guard (batch fix 1) - src/bridge/probe-merge.ts
 * Pure function: orchestrator path emits real readInput via onState, then the
 * built-in interceptor probe (idle when orchestrator is wired) would overwrite
 * it with ''. Non-empty guard keeps the real value.
 * No DOM / window / Tavern API (redline-safe), fully unit-testable.
 */
export interface ProbeValues {
  input: string;
  source: string;
  writeBack: string;
}
export function isNonEmpty(v: string | null | undefined): boolean {
  return typeof v === 'string' && v.trim().length > 0;
}
export function mergeProbeValues(curr: ProbeValues, probe: ProbeValues): ProbeValues {
  const takeProbe = isNonEmpty(probe.input);
  return {
    input: takeProbe ? probe.input : curr.input,
    source: takeProbe ? (isNonEmpty(probe.source) ? probe.source : curr.source) : curr.source,
    writeBack: isNonEmpty(probe.writeBack) ? probe.writeBack : curr.writeBack,
  };
}
