import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { userEvent, within } from 'storybook/test';
import { Button, Combobox, MultiCombobox, type MultiComboboxProps } from '@ap/ui';
import {
  CommandPalette,
  commandPaletteSharedMeanings,
  commandPaletteStates,
  SEARCH_POPUP_MULTI_COPY,
  SEARCH_POPUP_SAMPLE_OPTIONS,
  searchPopupSharedMeanings,
  searchPopupStates,
  type CommandPaletteSample,
  type SearchPopupSample,
} from 'virtual:state-designs';
import { platformDecorator } from '../platform';
import { StateCard, StateCollectionShell } from './StateCollection';

function SearchPopupSamplePreview({ stateId, sample }: { stateId: string; sample: SearchPopupSample }) {
  const [singleValue, setSingleValue] = useState<string | null>(sample.combobox?.value ?? null);
  const [multiValues, setMultiValues] = useState<readonly string[]>(sample.multi?.values ?? []);
  const [loadCount, setLoadCount] = useState(0);

  if (sample.surface === 'multi-combobox') {
    const multiProps = {
      ...SEARCH_POPUP_MULTI_COPY,
      options: SEARCH_POPUP_SAMPLE_OPTIONS,
      ...sample.multi,
      values: multiValues,
      onValuesChange: setMultiValues,
      onLoadMore: sample.multi?.hasMore ? () => setLoadCount(count => count + 1) : undefined,
      onRetry: sample.multi?.error ? () => setLoadCount(count => count + 1) : undefined,
      clearAction: stateId === 'closed-selected' ? { label: '초기화', onClear: () => setMultiValues([]) } : undefined,
    } as MultiComboboxProps;
    return (
      <div className="w-80 max-w-full space-y-1.5">
        <MultiCombobox {...multiProps} />
        {loadCount > 0 && <p className="text-tiny text-text-secondary">추가 요청 {loadCount}회</p>}
      </div>
    );
  }

  return (
    <div className="w-72 max-w-full space-y-1.5">
      <Combobox
        options={[...SEARCH_POPUP_SAMPLE_OPTIONS]}
        placeholder="항목 선택…"
        searchPlaceholder="항목 검색…"
        listboxLabel="선택 가능 목록"
        emptyText="일치하는 항목이 없습니다"
        {...sample.combobox}
        value={singleValue}
        onChange={setSingleValue}
        onLoadMore={sample.combobox?.hasMore ? () => setLoadCount(count => count + 1) : undefined}
      />
      {loadCount > 0 && <p className="text-tiny text-text-secondary">추가 요청 {loadCount}회</p>}
    </div>
  );
}

function SharedSearchPopupCollection() {
  const entries = Object.entries(searchPopupStates);
  const renderedCount = entries.filter(([, design]) => !('reason' in design)).length;
  return (
    <StateCollectionShell
      title="search.popup (공용 Combobox · MultiCombobox)"
      sourcePath="packages/sdk/ui/src/components/shadcn/searchPopup.design.ts"
      meanings={searchPopupSharedMeanings}
      totalCount={entries.length}
      renderedCount={renderedCount}
    >
      {entries.map(([stateId, design]) => (
        <StateCard
          key={stateId}
          stateId={stateId}
          label={design.label}
          expected={design.expected}
          interaction={design.interaction}
          reason={'reason' in design ? design.reason : undefined}
          tokens={design.tokens}
        >
          {!('reason' in design) && <SearchPopupSamplePreview stateId={stateId} sample={design.sample} />}
        </StateCard>
      ))}
    </StateCollectionShell>
  );
}

function CommandPaletteLauncher({ sample }: { sample: CommandPaletteSample }) {
  const openShortcut = () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
  };
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-text-secondary">
      <Button type="button" size="sm" variant="secondary" onClick={openShortcut}>
        CommandPalette 열기 (Ctrl+K)
      </Button>
      {sample.query && (
        <span className="t-mono rounded bg-surface-sunken px-1.5 py-0.5 text-tiny text-text-primary">
          검색어 예시: {sample.query}
        </span>
      )}
      {sample.includePlanned && (
        <span className="rounded bg-surface-sunken px-1.5 py-0.5 text-tiny">@planned 예정 메뉴 포함</span>
      )}
      {sample.blockLeave && (
        <span className="rounded bg-surface-sunken px-1.5 py-0.5 text-tiny">이탈 확인(leaveRequest) 활성</span>
      )}
    </div>
  );
}

function CommandPaletteStateCollection() {
  const entries = Object.entries(commandPaletteStates);
  const renderedCount = entries.filter(([, design]) => !('reason' in design)).length;
  return (
    <>
      <CommandPalette />
      <StateCollectionShell
        title="search.popup · CommandPalette (셸 확장)"
        sourcePath="packages/sdk/shell/src/routing/commandPalette.design.ts"
        meanings={commandPaletteSharedMeanings}
        totalCount={entries.length}
        renderedCount={renderedCount}
      >
        {entries.map(([stateId, design]) => (
          <StateCard
            key={stateId}
            stateId={stateId}
            label={design.label}
            expected={design.expected}
            interaction={design.interaction}
            reason={'reason' in design ? design.reason : undefined}
            tokens={design.tokens}
          >
            {!('reason' in design) && <CommandPaletteLauncher sample={design.sample} />}
          </StateCard>
        ))}
      </StateCollectionShell>
    </>
  );
}

const meta = {
  title: '상태 모음/search.popup',
  component: SharedSearchPopupCollection,
  parameters: { layout: 'fullscreen' },
  decorators: [
    platformDecorator({
      others: [
        { id: 'eq-analysis', path: '/equipment', label: { ko: '설비 분석', en: 'Equipment' }, pageType: 'analysis', query: { mode: 'live' } },
        { id: 'planned-demo', path: '/planned-demo', label: { ko: '예정 기능', en: 'Planned feature' }, pageType: 'catalog', component: undefined },
      ],
    }),
  ],
} satisfies Meta<typeof SharedSearchPopupCollection>;

export default meta;
type Story = StoryObj<typeof meta>;

/** `searchPopup.design.ts` 원본에서 자동 생성된 공용 `search.popup` 상태 모음. */
export const SharedStates: Story = {};

/** 열린 팝업의 검색 입력 초점 + 후보 강조(`option-active`) 상호작용 시연. */
export const OpenActivePreview: Story = {
  render: () => {
    const design = searchPopupStates['option-active'];
    if (!design || 'reason' in design) return <div />;
    return (
      <div className="p-6">
        <div className="max-w-lg">
          <StateCard
            stateId="option-active"
            label={design.label}
            expected={design.expected}
            interaction={design.interaction}
            tokens={design.tokens}
          >
            <SearchPopupSamplePreview stateId="option-active" sample={design.sample} />
          </StateCard>
        </div>
      </div>
    );
  },
  play: async ({ canvasElement }) => {
    const trigger = within(canvasElement).getByRole('combobox');
    await userEvent.click(trigger);
    await userEvent.keyboard('{ArrowDown}');
  },
};

/** `commandPalette.design.ts` 원본에서 자동 생성된 셸 `CommandPalette` 상태 모음. */
export const CommandPaletteStates: Story = {
  render: () => <CommandPaletteStateCollection />,
};

/** 열린 `CommandPalette`의 오타 근접 추천·예정 메뉴 상호작용 시연. */
export const CommandPaletteOpenPreview: Story = {
  render: () => (
    <div className="p-6">
      <CommandPalette />
      <CommandPaletteLauncher sample={{ open: true, includePlanned: true }} />
    </div>
  ),
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: /CommandPalette 열기/ }));
  },
};
