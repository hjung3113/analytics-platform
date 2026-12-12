import { useMemo } from 'react';
import type { AnalysisChartFrameProps } from '@ap/components';
import { ANALYSIS_SELECTION_MAX_VALUES, formatText, useI18n, usePlatformOptional } from '@ap/kernel';
import { HW_TIME_NEW_PANEL_MESSAGES } from '../messages';
import { FRAME_MARK_KEY } from './chartMarkKeys';
import { useStableCallback } from './useStableCallback';

const MAX_MARK_LENGTH = 512;
type FrameMark = [target: string, kind: 'point', pointKey: string]
  | [target: string, kind: 'range', from: string, to: string];
type Binding = NonNullable<AnalysisChartFrameProps['markSelection']>;

export const frameTarget = (...parts: string[]) => JSON.stringify(parts);
const TREND_FRAME_KINDS = { overlay: 'trend', verdicts: 'trendVerdicts' } as const;
export const trendFrameTargets = (slot: string, target: string) => ({
  overlay: frameTarget(TREND_FRAME_KINDS.overlay, slot, target),
  verdicts: frameTarget(TREND_FRAME_KINDS.verdicts, slot, target),
});

export function isTrendFrameForSlot(target: string, slot: string): boolean {
  try {
    const parts: unknown = JSON.parse(target);
    return Array.isArray(parts) && parts.length === 3 && parts[1] === slot && typeof parts[2] === 'string'
      && (parts[0] === TREND_FRAME_KINDS.overlay || parts[0] === TREND_FRAME_KINDS.verdicts);
  } catch {
    // A malformed target has no trend slot.
    return false;
  }
}

export function frameMarksOverLimit(values: readonly string[]) {
  return values.length > ANALYSIS_SELECTION_MAX_VALUES || values.some(value => value.length > MAX_MARK_LENGTH);
}

function decodeMark(raw: string): FrameMark | undefined {
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value) || !value.every(item => typeof item === 'string' && item !== '')) return;
    if ((value.length === 3 && value[1] === 'point') || (value.length === 4 && value[1] === 'range')) return value as FrameMark;
  } catch {
    // A malformed display mark has no chart selection to restore.
  }
}

function readMarks(values: readonly string[]) {
  return frameMarksOverLimit(values) ? [] : [...new Set(values)].map(decodeMark).filter(mark => mark !== undefined);
}

export function hasFrameMarks(values: readonly string[], target: string) {
  return readMarks(values).some(mark => mark[0] === target);
}

export function withoutFrameMarks(values: readonly string[], ownsTarget: (target: string) => boolean) {
  if (frameMarksOverLimit(values)) return;
  const retained = values.filter(raw => {
    const mark = decodeMark(raw);
    return !mark || !ownsTarget(mark[0]);
  });
  if (retained.length < values.length) return retained;
}

export function useFrameMarks(target: string | undefined, onWritten?: () => void): Binding | undefined {
  const platform = usePlatformOptional();
  const { lang } = useI18n();
  const marks = readMarks(platform?.pageParams(FRAME_MARK_KEY) ?? []);
  // Unrelated page keys and marks in other charts leave this chart's render inputs stable.
  const own = JSON.stringify(marks.filter(mark => mark[0] === target));
  const onChange = useStableCallback<Parameters<Binding['onChange']>, void>((patch, options) => {
    if (!platform || target === undefined) return;
    const isPatched = ([id, kind]: FrameMark) => id === target && (kind === 'point' ? patch.pointKeys !== undefined : patch.range !== undefined);
    const additions: FrameMark[] = [];
    for (const key of patch.pointKeys ?? []) additions.push([target, 'point', key]);
    if (patch.range) additions.push([target, 'range', patch.range.from, patch.range.to]);
    const current = new Set(marks.filter(isPatched).map(mark => JSON.stringify(mark)));
    const proposed = new Set(additions.map(mark => JSON.stringify(mark)));
    if (proposed.size === current.size && [...proposed].every(value => current.has(value))) return;
    const next = [...marks.filter(mark => !isPatched(mark)), ...additions];
    const values = next.map(mark => JSON.stringify(mark));
    if (frameMarksOverLimit(values)) {
      platform.toast(formatText(HW_TIME_NEW_PANEL_MESSAGES.markLimit, lang, { limit: ANALYSIS_SELECTION_MAX_VALUES }), { tone: 'warning' });
      return;
    }
    const retainPanel = onWritten && !next.some(mark => mark[0] === target) ? onWritten : undefined;
    platform.setPage({ [FRAME_MARK_KEY]: values }, { replace: options?.replace, preserveSelectionUndo: options?.replace, onWritten: retainPanel });
  });
  return useMemo(() => {
    if (target === undefined) return;
    const entries = JSON.parse(own) as FrameMark[];
    const points = entries.filter(mark => mark[1] === 'point');
    const ranges = entries.filter(mark => mark[1] === 'range');
    const range = ranges.length === 1 ? ranges[0] : undefined;
    return {
      pointKeys: points.length ? points.map(([, , key]) => key) : undefined,
      range: range ? { from: range[2], to: range[3] } : null,
      onChange,
    };
  }, [own, target, onChange]);
}
