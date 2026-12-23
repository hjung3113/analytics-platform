import { useMemo, type ReactNode } from 'react';
import { formatText, type Lang } from '@ap/kernel';
import { COMPONENTS_MESSAGES } from '../messages';
import { boundaryPrecision, referenceText, textWriter, valueWriter } from './chartNumbers';
import { HeatmapRamp } from './HeatmapRamp';
import type { HeatmapRampScale } from './heatmapScale';

/** Runs its content where it is mounted, so the texts of a closed popover or an absent legend are not written. */
export function WhenShown({ children }: { children: () => ReactNode }) {
  return <>{children()}</>;
}

/** The colour ramp with its cut and pivot texts, which are written only while the ramp is on screen. */
export function HeatmapRampLegend({ ramp, unit, lang, menuFormat, pivot, inline }: {
  ramp: HeatmapRampScale;
  unit: string;
  lang: Lang;
  menuFormat: ((value: number) => string) | undefined;
  pivot: { value: number; label?: string } | undefined;
  inline?: boolean;
}) {
  // The cuts and ends take their own digits, so two different ones never read alike and each label names its cut exactly.
  const ownCutFormat = useMemo(() => {
    const values = ramp.ticks.map(tick => tick.value);
    return valueWriter(undefined, boundaryPrecision(values, values.slice(1, -1)), lang);
  }, [ramp, lang]);
  // The menu's cut texts are read at each render; the ramp measures its labels again only when one changed.
  const writeCut = textWriter(menuFormat, ownCutFormat);
  const cutTextKey = menuFormat ? JSON.stringify(ramp.ticks.map(({ value }) => [value, writeCut(value)])) : '';
  const cutFormat = useMemo(() => {
    if (!cutTextKey) return ownCutFormat;
    const texts = new Map(JSON.parse(cutTextKey) as [number, string][]);
    return (value: number) => texts.get(value) ?? '';
  }, [cutTextKey, ownCutFormat]);
  const writePivot = useMemo(() => textWriter(menuFormat, value => referenceText(value, lang)), [menuFormat, lang]);
  const pivotLabel = pivot && ramp.steps.length > 1
    ? pivot.label ?? formatText(COMPONENTS_MESSAGES.chartTarget, lang, { pivot: writePivot(pivot.value) })
    : undefined;
  return <HeatmapRamp scale={ramp} unit={unit} format={cutFormat} pivot={pivotLabel} inline={inline} />;
}
