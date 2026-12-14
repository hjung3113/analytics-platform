import { detailSharedMeanings, detailStates, type DetailStateDesign } from 'virtual:state-designs';
import { DetailStateSample } from './DetailStateSample';
import { StateCard, StateCollectionShell } from './StateCollection';

const entries: [string, DetailStateDesign][] = Object.entries(detailStates);

export function DetailStateCollection() {
  return <StateCollectionShell title="DetailDrawer · DetailRegions" sourcePath="drawer/__fixtures__/detail.design.ts"
    meanings={detailSharedMeanings} totalCount={entries.length} renderedCount={entries.filter(([, state]) => 'sample' in state).length}>
    {entries.map(([id, state]) => <div key={id} className="min-w-0 xl:col-span-2">
      <StateCard stateId={id} label={state.label} expected={state.expected} tokens={state.tokens}
        reason={'reason' in state ? state.reason : undefined}
        sample={'sample' in state ? () => <DetailStateSample sample={state.sample} /> : undefined} />
    </div>)}
  </StateCollectionShell>;
}
