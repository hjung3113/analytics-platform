import { BASE_ROW_HEIGHT, TABLE_SIZE_STEPS, platformDataTableStates, tableSharedMeanings, type TableStateDesign } from 'virtual:state-designs';
import { StateCard, StateCollectionShell } from './StateCollection';
import { PlatformDataTableStateSample } from './PlatformDataTableStateSample';

const constants = {
  BASE_ROW_HEIGHT,
  TABLE_SIZE_STEPS: Object.entries(TABLE_SIZE_STEPS).map(([size, step]) => `${size} ${step.rowDelta}`).join(' / '),
};
const entries: [string, TableStateDesign][] = Object.entries(platformDataTableStates);

export function PlatformDataTableStateCollection() {
  return <StateCollectionShell title="PlatformDataTable" sourcePath="table/platformDataTable.design.ts"
    meanings={tableSharedMeanings} totalCount={entries.length} renderedCount={entries.filter(([, state]) => 'sample' in state).length}>
    {entries.map(([id, state]) => <StateCard key={id} stateId={id}
      label={state.label} expected={state.expected} interaction={state.interaction} tokens={state.tokens}
      marks={state.constants?.map(name => ({ name, value: constants[name] }))}
      reason={'reason' in state ? state.reason : undefined}
      sample={'sample' in state ? () => <PlatformDataTableStateSample sample={state.sample} /> : undefined} />)}
  </StateCollectionShell>;
}
