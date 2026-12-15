import { analysisLayoutStates, appShellStates, uiShellStates } from 'virtual:state-designs';
import { AnalysisLayoutSample, AppShellSidebarSample, UiShellSample } from './ShellLayoutStateSample';
import { StateCard, StateCollectionShell } from './StateCollection';

const meanings = {
  selection: 'AppShell 레일은 현재 섹션을 표시한다.',
  focus: '사이드바를 접으면 레일로, 분석 구역을 접으면 복원 칩으로 초점이 이동한다.',
  valuePreservation: '사이드바를 접거나 펼쳐도 현재 메뉴와 본문은 유지된다.',
};

const entries = [
  ...Object.entries(appShellStates).map(([stateId, state]) => ({
    ...state, stateId, sample: () => <AppShellSidebarSample />,
  })),
  ...Object.entries(uiShellStates).map(([stateId, state]) => ({
    ...state, stateId, sample: () => <UiShellSample />,
  })),
  ...Object.entries(analysisLayoutStates).map(([stateId, { density, widths, ...state }]) => ({
    ...state, stateId, sample: (close: () => void) => <AnalysisLayoutSample label={state.label} density={density} widths={widths} close={close} />,
  })),
];

export function ShellLayoutStateCollection() {
  return <StateCollectionShell title="셸과 레이아웃" sourcePath="shellStates.design.ts · layoutStates.design.ts"
    meanings={meanings} totalCount={entries.length} renderedCount={entries.length}>
    {entries.map(state => <div key={state.stateId} className="min-w-0 xl:col-span-2">
      <StateCard {...state} />
    </div>)}
  </StateCollectionShell>;
}
