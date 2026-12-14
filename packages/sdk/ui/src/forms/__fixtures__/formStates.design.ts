// Internal evidence consumed by the Storybook workspace-source loader.
type Behavior = { file: string; name: string };
type FormState = {
  label: string;
  expected: string;
  tests: readonly Behavior[];
};

const ui = 'packages/sdk/ui/src';
const components = 'packages/sdk/components/src';
const form = (file: string, name: string): Behavior => ({ file: `${ui}/forms/__tests__/${file}.test.tsx`, name });
const primitive = (file: string, name: string): Behavior => ({ file: `${ui}/components/shadcn/__tests__/${file}.test.tsx`, name });
const rich = (file: string, name: string): Behavior => ({ file: `${ui}/rich-content/__tests__/${file}.test.tsx`, name });
const component = (folder: string, file: string, name: string): Behavior => ({
  file: `${components}/${folder}__tests__/${file}.test.tsx`, name,
});

const nativeSize = primitive('input', 'still forwards the native numeric size attribute');
const selectTypeahead = primitive('select-keyboard', 'uses keyboard typeahead to select a matching option');
const fieldLinks = form('FormField', 'links the label, then hint, error and extra ids to the one input, and marks invalid and required');
const invalidFocus = form('useValidatedSubmit', 'shows errors only after submit and focuses the first invalid control in DOM order');
const checkboxIndicators = primitive('checkbox', 'updates controlled indicators as the value changes');
const choiceKeyboard = form('GroupedSelectionList', 'uses checkbox keyboard interaction');
const toggleArrows = primitive('toggle-group', 'skips a disabled item, loops, and moves to the ends on Home and End');
const searchClear = form('SearchInput.clear-focus', 'returns focus to the box after clearing, also with a caller input ref');
const entitySearch = component('people/', 'EntityPicker', 'searches by name and uses the same single line after keyboard selection');
const personSearch = component('people/', 'PersonPicker', 'searches and selects with arrows and Enter, and Escape dismisses the choices');
const blocked = form('FormSurface', 'validates and focuses an invalid field when the described submit is pressed');
const rowError = component('table/', 'PastedRowsInput', 'shows a row error before submit and keeps invalid rows out of the valid result');

function state(label: string, expected: string, ...tests: Behavior[]): FormState {
  return { label, expected, tests };
}

export const formStates = {
  'input-keyboard-focus': state('Input', 'Tab focus and default/toolbar height.', nativeSize),
  'input-invalid-focused': state('Input', 'The invalid border remains visible with focus.', fieldLinks),
  'input-long-value': state('Input', 'A narrow field keeps its width and full value.', nativeSize),
  'select-keyboard-focus': state('Select', 'Tab focuses the closed trigger.', selectTypeahead),
  'select-invalid': state('Select', 'The trigger draws the invalid border.', fieldLinks),
  'select-disabled': state('Select', 'The disabled trigger is dimmed and skipped by Tab.', selectTypeahead),
  'select-disabled-option': state('Select', 'The open list distinguishes a disabled option.', selectTypeahead),
  'select-long-value': state('Select', 'The selected value stays on one line.', selectTypeahead,
    primitive('select-empty-replay', 'does not forward "" when the new value item mounts after the change')),
  'select-trigger-heights': state('Select', 'Measure default, compact, field and canvas independently.', selectTypeahead),
  'form-field-long-error': state('FormField', 'The error wraps below the hint.', fieldLinks,
    form('LineErrors', 'renders the first errors and a remaining-count summary')),
  'field-label-help-focus': state('FieldLabel', 'Tab reaches the help button in the field label.',
    form('FieldLabel', 'opens help from keyboard focus and closes it with Escape without affecting the field'),
    form('FieldLabel', 'renders the opt-in text required mark and allows the Kernel message to be supplied')),
  'textarea-keyboard-focus': state('Textarea', 'Tab focuses the field at its default minimum height.', invalidFocus),
  'textarea-invalid-focused': state('Textarea', 'The invalid border remains visible with focus.', invalidFocus),
  'textarea-read-only': state('Textarea', 'The populated field stays focusable and cannot be edited.', invalidFocus),
  'textarea-long-value': state('Textarea', 'Long text wraps and scrolls within the field.', invalidFocus),
  'checkbox-keyboard-focus': state('Checkbox', 'Tab focus is visible on unchecked and checked boxes.', checkboxIndicators, choiceKeyboard),
  'checkbox-indeterminate-focused': state('Checkbox', 'The mixed indicator and keyboard focus are visible together.', checkboxIndicators),
  'radio-keyboard-focus': state('RadioGroup', 'Tab focuses the selected radio item.', choiceKeyboard),
  'segmented-radio-keyboard-focus': state('SegmentedRadio', 'Tab focuses the selected segment.',
    component('', 'a11y', 'moves selection and DOM focus with arrows, Home, and End')),
  'toggle-keyboard-focus': state('ToggleGroup', 'Tab focus is visible in the outline variant.', toggleArrows),
  'toggle-disabled': state('ToggleGroup', 'The disabled item is dimmed and skipped by keyboard navigation.', toggleArrows),
  'toggle-size-heights': state('ToggleGroup', 'Measure small, default and large items.', toggleArrows),
  'search-input-keyboard-focus': state('SearchInput', 'Tab focuses the editable search field.', searchClear,
    form('SearchInput', 'Escape on a non-empty value clears it and prevents default')),
  'search-input-disabled-reason': state('SearchInput', 'Tab focuses the unavailable search wrapper and shows its reason.',
    form('SearchInput', 'wrapper span has tabIndex=0 (tooltip focusable wrapper)')),
  'search-input-long-value-with-clear': state('SearchInput', 'The clear button fits beside a long search value.', searchClear),
  'combobox-long-selected-value': state('Combobox', 'The one-line selection keeps its full label at both densities.',
    primitive('combobox', 'closes and clears the search when disabled while open, blocking further selection')),
  'multi-combobox-long-selected-chip': state('MultiCombobox', 'A long chip leaves room for its remove and clear actions.',
    primitive('multi-combobox', 'moves and scrolls active options, toggles with Enter/Space, removes with Backspace and returns focus on Escape')),
  'date-picker-keyboard-focus': state('DatePicker', 'Focusing the date input highlights its wrapper.',
    form('DatePicker', 'moves by day and month, selects with Enter, and restores focus after Escape')),
  'date-picker-external-error-focused': state('DatePicker', 'Form validation draws a different wrapper border.',
    form('DatePicker', 'shows the error when a native form submit is attempted without a blur')),
  'rich-editor-keyboard-focus': state('RichEditor', 'Tab reaches the editor and its toolbar.',
    rich('RichEditor.a11y', 'names the editable textbox from ariaLabel and marks it multiline')),
  'rich-editor-long-document': state('RichEditor', 'Long paragraphs and tokens stay inside the editor.',
    rich('long-token-wrap', 'ships the code block and editor rules through the SDK stylesheet recipe, the editor one outside every layer')),
  'attach-button-keyboard-focus': state('AttachButton', 'Tab focuses the attachment button.',
    rich('AttachButton', 'renders with the attach icon and aria-label "첨부 파일 추가"')),
  'comment-composer-saving': state('RichCommentComposer', 'Saving retains the draft and locks editing.',
    component('activity/', 'RichCommentComposer', 'submits the rich doc once, locks editing while pending and clears on success')),
  'comment-composer-disabled-reason': state('RichCommentComposer', 'The disabled editor exposes the caller’s reason.',
    component('activity/', 'RichCommentComposer', 'disables the editor and submit button with the caller’s reason')),
  'grouped-selection-keyboard-focus': state('GroupedSelectionList', 'Tab reaches a checkbox with a visible cue.', choiceKeyboard),
  'grouped-selection-long-label': state('GroupedSelectionList', 'A long label fits the list and selection summary.',
    form('GroupedSelectionList', 'uses mixed state and toggles only enabled filtered group members')),
  'grouped-selection-density': state('GroupedSelectionList', 'Compare row height at both densities.',
    form('GroupedSelectionList', 'clear all preserves disabled selections and disables when only those remain (#2028 SHE-27)')),
  'form-layout-standard-long-error': state('FormLayout', 'The standard card contains the error and trailing actions.',
    form('FormLayout', 'centers the standard card and separates the trailing, right-aligned actions')),
  'form-layout-summary-long-value': state('FormLayout', 'Long content stays in the sticky summary column.',
    form('FormLayout', 'puts the summary and its actions after the main column in the sticky 2:1 layout')),
  'form-submit-blocked-reason': state('FormSurfaceSubmit', 'A blocked button remains focusable and describes the reason.', blocked),
  'form-submit-saving': state('FormSurfaceSubmit', 'The shortcut gives way to progress at the same height.',
    form('FormSurface', 'locks two submits in one turn and releases the lock when the request settles'),
    form('FormSurface', 'consumes composition Enter, including the Safari event after compositionend'),
    form('FormSurface', 'guards document exit once for two dirty standalone forms in Strict Mode'),
    form('FormSurface', 'replaces the shortcut chip visually with a spinner while pending without changing accessible name or aria state')),
  'person-picker-keyboard-focus': state('PersonPicker', 'Tab focuses the closed trigger.', personSearch),
  'person-picker-invalid': state('PersonPicker', 'The trigger associates the field error.',
    component('people/', 'PersonPicker', 'connects its label, required state and validation error')),
  'person-picker-disabled': state('PersonPicker', 'The disabled trigger is dimmed.', personSearch,
    component('people/', 'PersonPicker', 'keeps one live region from open through loading, empty, error and retry')),
  'entity-picker-keyboard-focus': state('EntityPicker', 'Tab focuses the closed trigger.', entitySearch),
  'entity-picker-invalid': state('EntityPicker', 'The trigger associates the field error.',
    component('people/', 'EntityPicker', 'associates the field error and required state with the named control')),
  'entity-picker-disabled': state('EntityPicker', 'The disabled trigger is dimmed.', entitySearch),
  'entity-picker-long-selection': state('EntityPicker', 'The long selection stays on one line beside its clear action.', entitySearch),
  'status-change-inline-error': state('StatusChangeControl', 'The inline reason field displays its associated error.',
    component('status-change/', 'StatusChangeControl', 'refuses a whitespace-only required reason and focuses the linked field'),
    component('status-change/', 'StatusChangeControl', 'keeps the draft and links server errors to their respective fields')),
  'status-change-saving': state('StatusChangeControl', 'Saving locks the reason and status controls.',
    component('status-change/', 'StatusChangeControl', 'locks the controls during submission and returns focus on success')),
  'pasted-rows-cell-error': state('PastedRowsInput', 'The rejected cell carries its error boundary and description.', rowError),
  'pasted-rows-long-value': state('PastedRowsInput', 'A long cell value stays within its single-line input.',
    component('table/', 'PastedRowsInput', 'uses single-line input cells')),
} as const satisfies Record<string, FormState>;

export type FormStateId = keyof typeof formStates;

export const formStateExceptions = {
  'select-compact-field': '사용처 없음',
  'select-choice-readonly': 'Select and choice controls expose disabled, with no native read-only selection mode.',
  'choice-invalid-border': 'Checkbox, radio and toggle have no dedicated invalid border. Validation text belongs to the field.',
  'date-picker-readonly-compact': 'DatePicker has no compact size or picker-wide read-only mode. The inherited input attribute only applies to the text box.',
  'rich-editor-invalid': 'Caller validation belongs to the surrounding form.',
  'person-picker-long-selection': 'Defer long selection and people/chip label and wrapping expectations until #4198 PR 3 merges.',
} as const;
