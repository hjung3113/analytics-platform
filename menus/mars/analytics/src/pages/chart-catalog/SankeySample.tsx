import { useMemo, useState } from 'react';
import { useMessages } from '@ap/kernel';
import { AnalysisChart, SegmentedRadio, type SankeySpec } from '@ap/components';
import { ANALYTICS_SANKEY } from './sankeyMessages';
import { SANKEY_SAMPLE_IDS, SANKEY_SAMPLES, type SankeySampleId } from './sankeySampleData';

/** Height of the sample's own controls, which the catalog's plot height does not know about. */
const CONTROLS_HEIGHT = 44;
const LOOKS = ['quiet', 'source'] as const;

export default function SankeySample({ height }: { height: number }) {
  const m = useMessages(ANALYTICS_SANKEY);
  const [sample, setSample] = useState<SankeySampleId>('visit');
  const [look, setLook] = useState<typeof LOOKS[number]>('quiet');
  const { title, unit, items, input, parts } = SANKEY_SAMPLES[sample];
  const spec = useMemo<SankeySpec>(() => ({
    kind: 'sankey', ...input, ribbonColor: look,
    items: items.map(({ id, color }) => ({ id, label: m(id), color })),
    ...(parts && { parts: { label: m('slot') } }),
  }), [m, input, items, parts, look]);
  return <div className="flex flex-col gap-2">
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <SegmentedRadio label={m('sample')} value={sample} options={SANKEY_SAMPLE_IDS.map(value => ({ value, label: m(value) }))} onChange={setSample} />
      <SegmentedRadio label={m('look')} value={look} options={LOOKS.map(value => ({ value, label: m(value) }))} onChange={setLook} />
    </div>
    <AnalysisChart key={sample} chartId={`chart-catalog-sankey-${sample}`} title={m(title)} description={m('description')} chrome="full" unit={m(unit)}
      spec={spec} height={Math.max(200, height - CONTROLS_HEIGHT)} imageCopy imagePrint />
  </div>;
}
