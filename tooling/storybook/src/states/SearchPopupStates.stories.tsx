import type { Meta, StoryObj } from '@storybook/react-vite';
import { lazy, useRef, useState } from 'react';
import { userEvent, within } from 'storybook/test';
import { Button, Combobox, MultiCombobox, type MultiComboboxProps } from '@ap/ui';
import {
  commandPaletteSharedMeanings,
  commandPaletteStates,
  SEARCH_POPUP_MULTI_COPY,
  SEARCH_POPUP_SAMPLE_OPTIONS,
  searchPopupSharedMeanings,
  searchPopupStates,
  type CommandPaletteStateDesign,
  type SearchPopupSample,
} from 'virtual:state-designs';
import { platformDecorator } from '../platform';
import { StateCard, StateCollectionShell } from './StateCollection';
import { CommandPaletteHostPreview } from './CommandPaletteHostPreview';

function SearchPopupSamplePreview({ sample }: { sample: SearchPopupSample }) {
  const [singleValue, setSingleValue] = useState<string | null>(sample.combobox?.value ?? null);
  const [multiValues, setMultiValues] = useState<readonly string[]>(sample.multi?.values ?? []);
  const [loadCount, setLoadCount] = useState(0);
  const container = useRef<HTMLDivElement>(null);
  const multi = sample.surface === 'multi-combobox';
  const openSample = async () => {
    if (!container.current) return;
    const local = within(container.current);
    const body = within(container.current.ownerDocument.body);
    if (sample.openSelectedView) {
      await userEvent.click(local.getByRole('button', { name: SEARCH_POPUP_MULTI_COPY.selectedSummaryLabel(multiValues.length) }));
      return;
    }

    const trigger = multi ? local.getByRole('button', { name: SEARCH_POPUP_MULTI_COPY.label }) : local.getByRole('combobox');
    if (sample.focusTrigger) {
      trigger.focus();
      return;
    }
    await userEvent.click(trigger);
    const input = await body.findByPlaceholderText(SEARCH_POPUP_MULTI_COPY.searchPlaceholder);
    if (sample.query) await userEvent.type(input, sample.query);
    if (sample.highlightFirst || sample.composeEnter) await userEvent.keyboard('{ArrowDown}');
    if (sample.composeEnter) {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing: true }));
    }
  };
  const launch = (sample.openByDefault || sample.focusTrigger) && (
    <Button type="button" size="sm" variant="secondary" onClick={openSample}>예시 열기</Button>
  );

  if (multi) {
    const multiProps = {
      ...SEARCH_POPUP_MULTI_COPY,
      options: SEARCH_POPUP_SAMPLE_OPTIONS,
      ...sample.multi,
      values: multiValues,
      onValuesChange: setMultiValues,
      onLoadMore: sample.multi?.hasMore ? () => setLoadCount(count => count + 1) : undefined,
      onRetry: sample.multi?.error ? () => setLoadCount(count => count + 1) : undefined,
      clearAction: sample.clearable ? { label: '초기화', onClear: () => setMultiValues([]) } : undefined,
    } as MultiComboboxProps;
    return (
      <div ref={container} className="w-80 max-w-full space-y-1.5">
        <MultiCombobox {...multiProps} />
        {launch}
        {loadCount > 0 && <p className="text-tiny text-text-secondary">추가 요청 {loadCount}회</p>}
      </div>
    );
  }

  return (
    <div ref={container} className="w-72 max-w-full space-y-1.5">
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
      {launch}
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
          {!('reason' in design) && <SearchPopupSamplePreview sample={design.sample} />}
        </StateCard>
      ))}
    </StateCollectionShell>
  );
}

function CommandPaletteStateCollection() {
  const coveredStates = commandPaletteStates satisfies Record<keyof typeof searchPopupStates, CommandPaletteStateDesign>;
  const entries = Object.entries(coveredStates);
  const renderedCount = entries.filter(([, design]) => !('reason' in design)).length;
  return (
    <CommandPaletteHostPreview>{run => (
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
            {!('reason' in design) && (
              <Button type="button" size="sm" variant="secondary" onClick={() => run(design.sample)}>
                {design.sample.open ? '예시 열기' : '닫힌 상태 확인'}
              </Button>
            )}
          </StateCard>
        ))}
      </StateCollectionShell>
    )}</CommandPaletteHostPreview>
  );
}

const previewPage = lazy(async () => ({ default: () => null }));
function palettePlatform({ includePlanned = false }: { includePlanned?: boolean }) {
  return platformDecorator({
    menu: { component: previewPage },
    others: [
      { id: 'eq-analysis', path: '/equipment', label: { ko: '설비 분석', en: 'Equipment' }, pageType: 'analysis', query: { mode: 'live' }, component: previewPage },
      ...(includePlanned ? [{
        id: 'planned-demo', path: '/planned-demo', label: { ko: '예정 기능', en: 'Planned feature' }, pageType: 'catalog' as const,
      }] : []),
    ],
  });
}

const meta = {
  title: '상태 모음/search.popup',
  component: SharedSearchPopupCollection,
  parameters: { layout: 'fullscreen' },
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
            <SearchPopupSamplePreview sample={design.sample} />
          </StateCard>
        </div>
      </div>
    );
  },
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: '예시 열기' }));
  },
};

/** `commandPalette.design.ts` 원본에서 자동 생성된 셸 `CommandPalette` 상태 모음. */
export const CommandPaletteStates: Story = {
  render: () => <CommandPaletteStateCollection />,
  decorators: [palettePlatform(commandPaletteStates['option-planned'].sample)],
};

const suggested = commandPaletteStates['open-suggested'].sample;

/** 열린 CommandPalette의 오타 근접 추천 시연. */
export const CommandPaletteOpenPreview: Story = {
  decorators: [palettePlatform(suggested)],
  render: () => (
    <CommandPaletteHostPreview>{run => (
      <div className="p-6">
        <Button type="button" size="sm" variant="secondary" onClick={() => run(suggested)}>예시 열기</Button>
      </div>
    )}</CommandPaletteHostPreview>
  ),
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: '예시 열기' }));
  },
};
