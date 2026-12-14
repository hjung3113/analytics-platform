import { useRef, useState } from 'react';
import { fireEvent, within } from '@testing-library/dom';
import { Combobox, MultiCombobox, type MultiComboboxProps } from '@ap/ui';
import {
  commandPaletteSharedMeanings,
  commandPaletteStates,
  SEARCH_POPUP_MULTI_COPY,
  SEARCH_POPUP_SAMPLE_OPTIONS,
  searchPopupSharedMeanings,
  searchPopupStates,
  type CommandPaletteStateDesign,
  type SearchPopupSample,
  type SearchPopupStateDesign,
} from 'virtual:state-designs';
import { CommandPaletteHostPreview } from './CommandPaletteHostPreview';
import { StateCard, StateCollectionShell, useSampleReach } from './StateCollection';

function assertNever(step: never): never {
  throw new Error(`Unhandled search popup reach step: ${JSON.stringify(step)}`);
}

function SearchPopupSamplePreview({ sample }: { sample: SearchPopupSample }) {
  const [singleValue, setSingleValue] = useState<string | null>(sample.combobox?.value ?? null);
  const [multiValues, setMultiValues] = useState<readonly string[]>(sample.multi?.values ?? []);
  const [loadCount, setLoadCount] = useState(0);
  const container = useRef<HTMLDivElement>(null);
  const multi = sample.surface === 'multi-combobox';
  const reach = useSampleReach(async signal => {
    const root = container.current;
    if (!root) return;
    const local = within(root);
    const body = within(root.ownerDocument.body);
    const trigger = multi ? local.getByRole('button', { name: SEARCH_POPUP_MULTI_COPY.label }) : local.getByRole('combobox');
    const getInput = () => body.findByPlaceholderText(SEARCH_POPUP_MULTI_COPY.searchPlaceholder);
    for (const step of sample.steps ?? []) {
      if (signal.aborted) break;
      switch (step.kind) {
        case 'focus-trigger':
          trigger.focus();
          break;
        case 'open':
          fireEvent.click(trigger);
          break;
        case 'open-selected':
          fireEvent.click(local.getByRole('button', { name: SEARCH_POPUP_MULTI_COPY.selectedSummaryLabel(multiValues.length) }));
          break;
        case 'query': {
          const input = await getInput();
          if (!signal.aborted) fireEvent.change(input, { target: { value: step.value } });
          break;
        }
        case 'arrow-down': {
          const input = await getInput();
          if (!signal.aborted) fireEvent.keyDown(input, { key: 'ArrowDown' });
          break;
        }
        case 'composing-enter': {
          const input = await getInput();
          if (signal.aborted) break;
          const { variant } = step;
          switch (variant) {
            case 'native':
              fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
              break;
            case 'legacy':
              fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 });
              break;
            case 'after-composition':
              fireEvent.compositionStart(input);
              fireEvent.compositionEnd(input);
              fireEvent.keyDown(input, { key: 'Enter' });
              break;
            default:
              assertNever(variant);
          }
          break;
        }
        default:
          assertNever(step);
      }
    }
  });
  const requestMore = () => setLoadCount(count => count + 1);

  const multiProps = {
    ...SEARCH_POPUP_MULTI_COPY,
    options: SEARCH_POPUP_SAMPLE_OPTIONS,
    ...sample.multi,
    values: multiValues,
    onValuesChange: setMultiValues,
    onLoadMore: sample.multi?.hasMore ? requestMore : undefined,
    onRetry: sample.multi?.error ? requestMore : undefined,
    clearAction: sample.clearLabel ? { label: sample.clearLabel, onClear: () => setMultiValues([]) } : undefined,
  } as MultiComboboxProps;
  return (
    <div ref={container} data-sample-reach={reach.status} className={multi ? 'w-80 max-w-full space-y-1.5' : 'w-72 max-w-full space-y-1.5'}>
      {multi ? (
        <MultiCombobox {...multiProps} />
      ) : (
        <Combobox
          options={[...SEARCH_POPUP_SAMPLE_OPTIONS]}
          placeholder="항목 선택…"
          searchPlaceholder={SEARCH_POPUP_MULTI_COPY.searchPlaceholder}
          listboxLabel="선택 가능 목록"
          emptyText="일치하는 항목이 없습니다"
          {...sample.combobox}
          value={singleValue}
          onChange={setSingleValue}
          onLoadMore={sample.combobox?.hasMore ? requestMore : undefined}
        />
      )}
      {loadCount > 0 && <p className="text-tiny text-text-secondary">추가 요청 {loadCount}회</p>}
      {reach.status === 'failed' && <p role="alert">{reach.error}</p>}
    </div>
  );
}

export function SearchPopupCard({ stateId, design }: { stateId: string; design: SearchPopupStateDesign }) {
  return <StateCard stateId={stateId} {...design} sample={'sample' in design ? () => <SearchPopupSamplePreview sample={design.sample} /> : undefined} />;
}

export function CommandPaletteCard({ stateId, design }: { stateId: string; design: CommandPaletteStateDesign }) {
  return (
    <StateCard stateId={stateId} {...design}
      launchLabel={'sample' in design && design.sample.steps.length === 0 ? '닫힌 상태 확인' : undefined}
      sample={'sample' in design ? close => <CommandPaletteHostPreview sample={design.sample} close={close} /> : undefined}
    />
  );
}

export function SharedSearchPopupCollection() {
  const entries = Object.entries(searchPopupStates);
  return (
    <StateCollectionShell
      title="search.popup (공용 Combobox · MultiCombobox)"
      sourcePath="packages/sdk/ui/src/components/shadcn/searchPopup.design.ts"
      meanings={searchPopupSharedMeanings}
      totalCount={entries.length}
      renderedCount={entries.filter(([, design]) => 'sample' in design).length}
    >
      {entries.map(([stateId, design]) => <SearchPopupCard key={stateId} stateId={stateId} design={design} />)}
    </StateCollectionShell>
  );
}

export function CommandPaletteStateCollection() {
  const coveredStates = commandPaletteStates satisfies Record<keyof typeof searchPopupStates, CommandPaletteStateDesign>;
  const entries = Object.entries(coveredStates);
  return (
    <StateCollectionShell
      title="search.popup · CommandPalette (셸 확장)"
      sourcePath="packages/sdk/shell/src/routing/commandPalette.design.ts"
      meanings={commandPaletteSharedMeanings}
      totalCount={entries.length}
      renderedCount={entries.filter(([, design]) => 'sample' in design).length}
    >
      {entries.map(([stateId, design]) => <CommandPaletteCard key={stateId} stateId={stateId} design={design} />)}
    </StateCollectionShell>
  );
}
