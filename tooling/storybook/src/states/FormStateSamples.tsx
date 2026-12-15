import { useState, type ComponentProps, type ReactNode } from 'react';
import {
  AttachButton, Checkbox, Combobox, DatePicker, FormField, FormLayout, FormSurfaceSubmit, GroupedSelectionList,
  Input, MultiCombobox, RadioGroup, RadioGroupItem, RichEditor, SearchInput, Select, SelectContent, SelectItem,
  SelectTrigger, SelectValue, Textarea, ToggleGroup, ToggleGroupItem, useFormSurface, type TipTapDoc,
} from '@ap/ui';
import {
  EntityPicker, KernelFormSurfaceHost, PastedRowsInput, PersonPicker, RichCommentComposer, SegmentedRadio,
  StatusChangeControl,
} from '@ap/components';
import { SEARCH_POPUP_MULTI_COPY, type FormStateId } from 'virtual:state-designs';
import { Toolbar as InputToolbar } from '../forms/Input.stories';
import { Toolbar as SearchToolbar } from '../forms/SearchInput.stories';

const LONG_LABEL = '정기 점검 장비의 교대별 운영 기록과 후속 조치 내역을 확인합니다';
const LONG_TOKEN = 'InspectionReference'.repeat(12);
const LONG_ERROR = '점검 대상과 사유를 다시 확인하고 다음 교대에서 확인할 내용을 적어 주세요.';
const BLOCKED_REASON = '점검 기간이 종료되어 제출할 수 없습니다.';
const DATE = '2026-11-14';
const CHOICES = [{ value: 'etch', label: '식각' }, { value: 'clean', label: '세정' }] as const;
const DENSITIES = ['default', 'compact'] as const;
const TOGGLE_SIZES = ['sm', 'default', 'lg'] as const;

function Narrow({ children }: { children: ReactNode }) {
  return <div className="w-60 max-w-full space-y-2">{children}</div>;
}

function SelectExample({ trigger, disabled, long }: {
  trigger?: ComponentProps<typeof SelectTrigger>;
  disabled?: boolean;
  long?: boolean;
}) {
  return <Select defaultValue="etch" disabled={disabled}>
    <SelectTrigger aria-label="공정" {...trigger}><SelectValue /></SelectTrigger>
    <SelectContent>
      <SelectItem value="etch">{long ? LONG_LABEL : '식각'}</SelectItem>
      <SelectItem value="clean" disabled>세정</SelectItem>
    </SelectContent>
  </Select>;
}

function LongErrorField() {
  return <Narrow><FormField label="점검 사유" hint="예: 교대 점검" error={LONG_ERROR} required requiredMark="text">
    {control => <Input {...control} defaultValue="교대 점검" />}
  </FormField></Narrow>;
}

function FieldHelp() {
  return <FormField label="점검 사유" tip="교대 점검에 필요한 정보" required requiredMark="text">
    {control => <Input {...control} />}
  </FormField>;
}

function DateExample({ invalid }: { invalid?: boolean }) {
  const [value, setValue] = useState<string | null>(DATE);
  return <FormField label="점검일" error={invalid ? '점검 기간에 해당하는 날짜를 선택하세요.' : undefined}>
    {control => <DatePicker {...control} showValidation={invalid} value={value} onChange={setValue} />}
  </FormField>;
}

function ToggleExample({ size, disabled }: { size?: typeof TOGGLE_SIZES[number]; disabled?: boolean }) {
  return <ToggleGroup type="single" aria-label="공정" defaultValue="etch" variant="outline" size={size}>
    <ToggleGroupItem value="etch">식각</ToggleGroupItem>
    <ToggleGroupItem value="clean" disabled={disabled}>세정</ToggleGroupItem>
  </ToggleGroup>;
}

function SearchExample({ size, long }: { size?: ComponentProps<typeof SearchInput>['size']; long?: boolean }) {
  const [value, setValue] = useState(long ? LONG_LABEL : '');
  return <SearchInput aria-label="설비 검색" clearLabel="검색 지우기" size={size} value={value} onValueChange={setValue} />;
}

const LONG_OPTION = { value: 'inspection', label: LONG_LABEL };

function ComboExample({ density }: { density: typeof DENSITIES[number] }) {
  const [value, setValue] = useState<string | null>(LONG_OPTION.value);
  return <Combobox value={value} onChange={setValue} onClear={() => setValue(null)}
    options={[LONG_OPTION]} density={density} placeholder="설비 선택" listboxLabel="설비 목록" />;
}

function MultiExample({ density, clear }: { density: typeof DENSITIES[number]; clear?: boolean }) {
  const [values, setValues] = useState<readonly string[]>([LONG_OPTION.value]);
  return <MultiCombobox {...SEARCH_POPUP_MULTI_COPY} placeholder="설비" options={[LONG_OPTION]}
    values={values} onValuesChange={setValues} density={density}
    clearAction={clear ? { label: '선택 지우기', onClear: () => setValues([]) } : undefined} />;
}

const DRAFT: TipTapDoc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '점검 기록' }] }] };
const LONG_DOC: TipTapDoc = { type: 'doc', content: [
  { type: 'paragraph', content: [{ type: 'text', text: LONG_LABEL }] },
  { type: 'paragraph', content: [{ type: 'text', text: LONG_TOKEN }] },
  { type: 'paragraph', content: [{ type: 'text', text: LONG_LABEL }] },
] };

function ComposerExample({ disabled }: { disabled?: boolean }) {
  return <RichCommentComposer surface="comment" label="점검 의견" limit={500} submitLabel="의견 보내기"
    initialDraft={DRAFT} disabled={disabled} disabledReason={disabled ? BLOCKED_REASON : undefined}
    onSubmit={() => new Promise(() => {})} />;
}

function GroupedExample({ density, long }: { density?: 'compact' | 'comfortable'; long?: boolean }) {
  const [value, setValue] = useState<string[]>(['inspection']);
  return <GroupedSelectionList mode="multiple" aria-label="점검 대상" value={value} onChange={setValue}
    density={density} selectionSummary={long ? 'chips' : undefined}
    groups={[{ id: 'equipment', label: '설비', items: [
      { id: 'inspection', label: long ? LONG_LABEL : '점검 설비' },
      { id: 'maintenance', label: '보전 설비', disabledReason: '보전 중' },
    ] }]} />;
}

function SubmitExample({ blocked }: { blocked?: boolean }) {
  const values = { name: '교대 점검' };
  const surface = useFormSurface({
    values, defaults: values, disabledReason: blocked ? BLOCKED_REASON : undefined,
    onSubmit: () => new Promise<void>(() => {}),
  });
  return <form {...surface.formProps}>
    <FormField label="점검 이름">{control => <Input {...control} defaultValue={values.name} readOnly={surface.pending} />}</FormField>
    <FormSurfaceSubmit {...surface.submitProps}>저장</FormSurfaceSubmit>
    {surface.confirmation}
  </form>;
}

function PersonExample({ invalid, disabled }: { invalid?: boolean; disabled?: boolean }) {
  const [value, setValue] = useState<ComponentProps<typeof PersonPicker>['value']>(null);
  return <PersonPicker label="점검 담당자" value={value} onChange={setValue} search={async () => []}
    disabled={disabled} error={invalid ? '점검 담당자를 선택하세요.' : undefined} />;
}

const NAMESAKE_NAME = '김민준';
const NAMESAKES = [
  { userId: 'opaque-user-1', displayName: `${NAMESAKE_NAME} · minjun.kim.production-inspection-shift-coordination`, affiliation: '' },
  { userId: 'opaque-user-2', displayName: `${NAMESAKE_NAME} · mjkim.qa`, affiliation: '' },
] as const;
const searchNamesakes: ComponentProps<typeof PersonPicker>['search'] = async query =>
  NAMESAKE_NAME.includes(query) ? NAMESAKES : [];

function LongPersonExample() {
  const [value, setValue] = useState<ComponentProps<typeof PersonPicker>['value']>(NAMESAKES[0]);
  return <PersonPicker label="점검 담당자" value={value} onChange={setValue} search={searchNamesakes} clearPlacement="inside" />;
}

function EntityExample({ invalid, disabled, long }: { invalid?: boolean; disabled?: boolean; long?: boolean }) {
  const [value, setValue] = useState<ComponentProps<typeof EntityPicker>['value']>(
    long ? { id: 'inspection', label: LONG_LABEL } : null,
  );
  return <EntityPicker label="점검 대상" clearPlacement="inside" value={value} onChange={setValue} search={async () => []}
    disabled={disabled} error={invalid ? '점검 대상을 선택하세요.' : undefined} />;
}

const STATUS_TARGETS = [{ id: 'done', label: '점검 완료', tone: 'success', reason: 'required' }] as const;

function StatusExample() {
  return <StatusChangeControl current={{ label: '점검 중', tone: 'neutral' }} targets={STATUS_TARGETS}
    onSubmit={() => new Promise(() => {})} />;
}

function PastedRowsExample({ invalid }: { invalid?: boolean }) {
  return <PastedRowsInput label="점검 목록" maxRows={5} onChange={() => {}}
    columns={[{ label: '설비 이름' }, { label: '수량', validate: cell => /^\d+$/.test(cell) ? null : '수량은 숫자로 입력하세요.' }]}
    initialRows={[[LONG_LABEL, invalid ? '둘' : '2']]} />;
}

export const formSamples = {
  'input-keyboard-focus': () => <Narrow><Input aria-label="기본" /><Input {...InputToolbar.args} aria-label="도구 모음" /></Narrow>,
  'input-invalid-focused': () => <Narrow><Input aria-label="설비 ID" aria-invalid defaultValue="EQ14" /></Narrow>,
  'input-long-value': () => <Narrow><Input aria-label="점검 이름" defaultValue={LONG_TOKEN} /></Narrow>,
  'select-keyboard-focus': () => <Narrow><SelectExample /></Narrow>,
  'select-invalid': () => <Narrow><SelectExample trigger={{ 'aria-invalid': true }} /></Narrow>,
  'select-disabled': () => <Narrow><SelectExample disabled /></Narrow>,
  'select-disabled-option': () => <Narrow><SelectExample /></Narrow>,
  'select-long-value': () => <Narrow><SelectExample long /></Narrow>,
  'select-trigger-heights': () => <Narrow>
    <SelectExample trigger={{ 'aria-label': '기본' }} />
    <SelectExample trigger={{ 'aria-label': '간결', density: 'compact' }} />
    <SelectExample trigger={{ 'aria-label': '필드', appearance: 'field' }} />
    <SelectExample trigger={{ 'aria-label': '캔버스', appearance: 'canvas' }} />
  </Narrow>,
  'form-field-long-error': () => <LongErrorField />,
  'field-label-help-focus': () => <Narrow><FieldHelp /></Narrow>,
  'textarea-keyboard-focus': () => <Narrow><Textarea aria-label="조치 내용" /></Narrow>,
  'textarea-invalid-focused': () => <Narrow><Textarea aria-label="조치 내용" aria-invalid /></Narrow>,
  'textarea-read-only': () => <Narrow><Textarea aria-label="조치 내용" readOnly defaultValue="교대 점검을 완료했습니다." /></Narrow>,
  'textarea-long-value': () => <Narrow><Textarea aria-label="조치 내용" rows={5} defaultValue={`${LONG_LABEL}\n${LONG_TOKEN}\n${LONG_LABEL}`} /></Narrow>,
  'checkbox-keyboard-focus': () => <div className="flex gap-4"><Checkbox aria-label="음소거" /><Checkbox aria-label="알림" defaultChecked /></div>,
  'checkbox-indeterminate-focused': () => <Checkbox aria-label="설비 전체" checked="indeterminate" />,
  'radio-keyboard-focus': () => <RadioGroup aria-label="공정" defaultValue="etch">
    {CHOICES.map(({ value, label }) => <RadioGroupItem key={value} value={value} aria-label={label} />)}
  </RadioGroup>,
  'segmented-radio-keyboard-focus': () => <SegmentedRadio label="공정" value="etch" options={CHOICES} onChange={() => {}} />,
  'toggle-keyboard-focus': () => <ToggleExample />,
  'toggle-disabled': () => <ToggleExample disabled />,
  'toggle-size-heights': () => <div className="space-y-2">
    {TOGGLE_SIZES.map(size => <div key={size} data-density={size}><ToggleExample size={size} /></div>)}
  </div>,
  'search-input-keyboard-focus': () => <Narrow><SearchExample /><SearchExample size={SearchToolbar.args?.size} /></Narrow>,
  'search-input-disabled-reason': () => <Narrow><SearchInput aria-label="설비 검색" /></Narrow>,
  'search-input-long-value-with-clear': () => <Narrow><SearchExample size="toolbar" long /></Narrow>,
  'combobox-long-selected-value': () => <Narrow>{DENSITIES.map(density => <div key={density} data-density={density}><ComboExample density={density} /></div>)}</Narrow>,
  'multi-combobox-long-selected-chip': () => <Narrow>{DENSITIES.map(density =>
    <div key={density} data-density={density}><MultiExample density={density} /></div>)}
    <div data-with-clear><MultiExample density="compact" clear /></div>
  </Narrow>,
  'date-picker-keyboard-focus': () => <Narrow><DateExample /></Narrow>,
  'date-picker-external-error-focused': () => <Narrow><DateExample invalid /></Narrow>,
  'rich-editor-keyboard-focus': () => <RichEditor surface="voc-description" defaultValue={DRAFT} ariaLabel="점검 기록" />,
  'rich-editor-long-document': () => <Narrow><RichEditor surface="internal-comment" defaultValue={LONG_DOC} ariaLabel="점검 기록" /></Narrow>,
  'attach-button-keyboard-focus': () => <AttachButton onPick={() => {}} showTooltip />,
  'comment-composer-saving': () => <ComposerExample />,
  'comment-composer-disabled-reason': () => <ComposerExample disabled />,
  'grouped-selection-keyboard-focus': () => <Narrow><GroupedExample /></Narrow>,
  'grouped-selection-long-label': () => <Narrow><GroupedExample long /></Narrow>,
  'grouped-selection-density': () => <Narrow>
    <div data-density="comfortable"><GroupedExample density="comfortable" /></div>
    <div data-density="compact"><GroupedExample density="compact" /></div>
  </Narrow>,
  'form-layout-standard-long-error': () => <FormLayout actions={<FormSurfaceSubmit pending={false}>저장</FormSurfaceSubmit>}><LongErrorField /></FormLayout>,
  'form-layout-summary-long-value': () => <FormLayout summary={<p className="user-text">{LONG_LABEL} {LONG_TOKEN}</p>}
    actions={<FormSurfaceSubmit pending={false}>저장</FormSurfaceSubmit>}><GroupedExample /></FormLayout>,
  'form-submit-blocked-reason': () => <Narrow><SubmitExample blocked /></Narrow>,
  'form-submit-saving': () => <KernelFormSurfaceHost><Narrow><SubmitExample /></Narrow></KernelFormSurfaceHost>,
  'person-picker-keyboard-focus': () => <Narrow><PersonExample /></Narrow>,
  'person-picker-invalid': () => <Narrow><PersonExample invalid /></Narrow>,
  'person-picker-disabled': () => <Narrow><PersonExample disabled /></Narrow>,
  'person-picker-long-selection': () => <Narrow><LongPersonExample /></Narrow>,
  'entity-picker-keyboard-focus': () => <Narrow><EntityExample /></Narrow>,
  'entity-picker-invalid': () => <Narrow><EntityExample invalid /></Narrow>,
  'entity-picker-disabled': () => <Narrow><EntityExample disabled /></Narrow>,
  'entity-picker-long-selection': () => <Narrow><EntityExample long /></Narrow>,
  'status-change-inline-error': () => <StatusExample />,
  'status-change-saving': () => <StatusExample />,
  'pasted-rows-cell-error': () => <Narrow><PastedRowsExample invalid /></Narrow>,
  'pasted-rows-long-value': () => <Narrow><PastedRowsExample /></Narrow>,
} satisfies Record<FormStateId, () => ReactNode>;

export function getFormSample(id: FormStateId) {
  const samples: Partial<Record<FormStateId, () => ReactNode>> = formSamples;
  return samples[id];
}

export function FormStateSamples({ Sample }: { Sample: () => ReactNode }) {
  return <div data-form-example><Sample /></div>;
}
