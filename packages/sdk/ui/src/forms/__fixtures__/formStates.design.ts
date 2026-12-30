// Internal evidence consumed by the Storybook workspace-source loader.
type Behavior = { file: string; name: string };
type RelatedBehavior = Behavior & { purpose: string };
type FormState = {
  label: string;
  expected: string;
  verification: 'browser' | 'browser-and-unit';
  tests: readonly Behavior[];
  related: readonly RelatedBehavior[];
};

const ui = 'packages/sdk/ui/src';
const components = 'packages/sdk/components/src';
const form = (file: string, name: string): Behavior => ({ file: `${ui}/forms/__tests__/${file}.test.tsx`, name });
const primitive = (file: string, name: string): Behavior => ({ file: `${ui}/components/shadcn/__tests__/${file}.test.tsx`, name });
const rich = (file: string, name: string): Behavior => ({ file: `${ui}/rich-content/__tests__/${file}.test.tsx`, name });
const component = (folder: string, file: string, name: string): Behavior => ({
  file: `${components}/${folder}__tests__/${file}.test.tsx`, name,
});

const selectTypeahead = primitive('select-keyboard', 'uses keyboard typeahead to select a matching option');
const fieldLinks = form('FormField', 'links the label, then hint, error and extra ids to the one input, and marks invalid and required');
const checkboxIndicators = primitive('checkbox', 'updates controlled indicators as the value changes');
const choiceKeyboard = form('GroupedSelectionList', 'uses checkbox keyboard interaction');
const toggleArrows = primitive('toggle-group', 'skips a disabled item, loops, and moves to the ends on Home and End');
const searchClear = form('SearchInput.clear-focus', 'returns focus to the box after clearing, also with a caller input ref');
const entitySearch = component('people/', 'EntityPicker', 'searches by name and uses the same single line after keyboard selection');
const personSearch = component('people/', 'PersonPicker', 'searches and selects with arrows and Enter, and Escape dismisses the choices');
const blocked = form('FormSurface', 'validates and focuses an invalid field when the described submit is pressed');
const rowError = component('table/', 'PastedRowsInput', 'shows a row error before submit and keeps invalid rows out of the valid result');

const related = (test: Behavior, purpose: string): RelatedBehavior => ({ ...test, purpose });

function state(label: string, expected: string, ...references: (Behavior | RelatedBehavior)[]): FormState {
  const tests = references.filter(reference => !('purpose' in reference));
  return { label, expected, verification: tests.length ? 'browser-and-unit' : 'browser', tests,
    related: references.filter(reference => 'purpose' in reference) };
}

export const formStates = {
  'input-keyboard-focus': state('Input', 'Tab focus and default/toolbar height.',
    primitive('input', 'keeps the 40px field by default'),
    primitive('input', 'inputSize="toolbar" is 32px, sunken and 13px (text-sm)')),
  'input-invalid-focused': state('Input', 'The invalid border remains visible with focus.',
    related(fieldLinks, 'FormField wires invalid and descriptive attributes to its input.')),
  'input-long-value': state('Input', 'A narrow field keeps its width and full value.'),
  'select-keyboard-focus': state('Select', 'Tab focuses the closed trigger.',
    related(selectTypeahead, 'Typeahead selects a matching option.')),
  'select-invalid': state('Select', 'The trigger draws the invalid border.'),
  'select-disabled': state('Select', 'The disabled trigger is dimmed and skipped by Tab.'),
  'select-disabled-option': state('Select', 'The open list distinguishes a disabled option.'),
  'select-long-value': state('Select', 'The selected value stays on one line.',
    related(primitive('select-empty-replay', 'does not forward "" when the new value item mounts after the change'),
      'Select suppresses empty-value replay when the selected item mounts late.')),
  'select-trigger-heights': state('Select', 'Measure default, compact, field and canvas independently.'),
  'form-field-long-error': state('FormField', 'The error wraps below the hint.',
    related(fieldLinks, 'The input’s description includes the hint followed by the error.')),
  'field-label-help-focus': state('FieldLabel', 'Tab reaches the help button in the field label.',
    form('FieldLabel', 'opens help from keyboard focus and closes it with Escape without affecting the field')),
  'textarea-keyboard-focus': state('Textarea', 'Tab focuses the field at its default minimum height.'),
  'textarea-invalid-focused': state('Textarea', 'The invalid border remains visible with focus.'),
  'textarea-read-only': state('Textarea', 'The populated field stays focusable and cannot be edited.'),
  'textarea-long-value': state('Textarea', 'Long text wraps and scrolls within the field.'),
  'checkbox-keyboard-focus': state('Checkbox', 'Tab focus is visible on unchecked and checked boxes.',
    related(choiceKeyboard, 'GroupedSelectionList checkboxes toggle from the keyboard.')),
  'checkbox-indeterminate-focused': state('Checkbox', 'The mixed indicator and keyboard focus are visible together.',
    related(checkboxIndicators, 'The controlled indicator updates when the value changes.')),
  'radio-keyboard-focus': state('RadioGroup', 'Tab focuses the selected radio item.'),
  'segmented-radio-keyboard-focus': state('SegmentedRadio', 'Tab focuses the selected segment.',
    related(component('', 'a11y', 'moves selection and DOM focus with arrows, Home, and End'),
      'Arrow, Home and End keys move selection and DOM focus between segments.')),
  'toggle-keyboard-focus': state('ToggleGroup', 'Tab focus is visible in the outline variant.',
    related(toggleArrows, 'Arrow, Home and End keys navigate enabled items.')),
  'toggle-disabled': state('ToggleGroup', 'The disabled item is dimmed and skipped by keyboard navigation.', toggleArrows),
  'toggle-size-heights': state('ToggleGroup', 'Measure small, default and large items.'),
  'search-input-keyboard-focus': state('SearchInput', 'Tab focuses the editable search field.'),
  'search-input-disabled-reason': state('SearchInput', 'Tab focuses the unavailable search wrapper and shows its reason.',
    form('SearchInput', 'wrapper span has tabIndex=0 (tooltip focusable wrapper)')),
  'search-input-long-value-with-clear': state('SearchInput', 'The clear button fits beside a long search value and returns focus after clearing.', searchClear),
  'combobox-long-selected-value': state('Combobox', 'The one-line selection keeps its full label at both densities.',
    primitive('combobox', 'shows a selected label outside the current page and owns loading/more controls (#2028 SHE-17)')),
  'multi-combobox-long-selected-chip': state('MultiCombobox', 'A long chip leaves room for its remove and clear actions.',
    primitive('multi-combobox', 'shrinks the selected chips and the +N button in compact density so a one-line selection stays 32px (#1939)'),
    primitive('multi-combobox', 'keeps in-field clearing opt-in and returns focus to the trigger (#1995)')),
  'date-picker-keyboard-focus': state('DatePicker', 'Focusing the date input highlights its wrapper.',
    related(form('DatePicker', 'moves by day and month, selects with Enter, and restores focus after Escape'),
      'Calendar keyboard navigation selects a date and restores focus after Escape.')),
  'date-picker-external-error-focused': state('DatePicker', 'Form validation draws a different wrapper border.'),
  'rich-editor-keyboard-focus': state('RichEditor', 'Tab reaches the editor and its toolbar.',
    related(rich('RichEditor.a11y', 'names the editable textbox from ariaLabel and marks it multiline'),
      'The editable textbox exposes its accessible name and multiline semantics.')),
  'rich-editor-long-document': state('RichEditor', 'Long paragraphs and tokens stay inside the editor.',
    related(rich('long-token-wrap.isolated', 'ships the code block and editor rules through the SDK stylesheet recipe, the editor one outside every layer'),
      'The stylesheet recipe includes the editor and code block wrapping rules.')),
  'attach-button-keyboard-focus': state('AttachButton', 'Tab focuses the attachment button.',
    related(rich('AttachButton', 'renders with the attach icon and aria-label "첨부 파일 추가"'),
      'The button has an accessible name and renders a hidden file input.')),
  'comment-composer-saving': state('RichCommentComposer', 'Saving retains the draft and locks editing.',
    component('activity/', 'RichCommentComposer', 'submits the rich doc once, locks editing while pending and clears on success')),
  'comment-composer-disabled-reason': state('RichCommentComposer', 'The disabled editor exposes the caller’s reason.',
    component('activity/', 'RichCommentComposer', 'disables the editor and submit button with the caller’s reason')),
  'grouped-selection-keyboard-focus': state('GroupedSelectionList', 'Tab reaches a checkbox with a visible cue.',
    related(choiceKeyboard, 'A focused checkbox toggles from the keyboard.')),
  'grouped-selection-long-label': state('GroupedSelectionList', 'A long label fits the list and selection summary.'),
  'grouped-selection-density': state('GroupedSelectionList', 'Compare row height at both densities.'),
  'form-layout-standard-long-error': state('FormLayout', 'The standard card contains the error and trailing actions.',
    form('FormLayout', 'centers the standard card and separates the trailing, right-aligned actions')),
  'form-layout-summary-long-value': state('FormLayout', 'Long content stays in the sticky summary column.',
    form('FormLayout', 'puts the summary and its actions after the main column in the sticky 2:1 layout')),
  'form-submit-blocked-reason': state('FormSurfaceSubmit', 'A blocked button remains focusable and describes the reason.', blocked),
  'form-submit-saving': state('FormSurfaceSubmit', 'The shortcut gives way to progress at the same height.',
    form('FormSurface', 'replaces the shortcut chip visually with a spinner while pending without changing accessible name or aria state')),
  'person-picker-keyboard-focus': state('PersonPicker', 'Tab focuses the closed trigger.',
    related(personSearch, 'Arrow keys and Enter select a person and Escape dismisses the choices.')),
  'person-picker-invalid': state('PersonPicker', 'The trigger associates the field error.',
    component('people/', 'PersonPicker', 'connects its label, required state and validation error')),
  'person-picker-disabled': state('PersonPicker', 'The disabled trigger is dimmed.'),
  'person-picker-long-selection': state('PersonPicker',
    'The long Name · login ID selection stays on one line beside its inset clear button. Search distinguishes namesakes and each launch restores the initial selection.',
    component('people/', 'PersonPicker', 'forwards the inset clear placement for a selected person'),
    component('people/', 'PersonPicker', 'clears the selection by Backspace and with its clear button'),
    personSearch),
  'entity-picker-keyboard-focus': state('EntityPicker', 'Tab focuses the closed trigger.',
    related(entitySearch, 'Keyboard selection returns focus to the closed trigger.')),
  'entity-picker-invalid': state('EntityPicker', 'The trigger associates the field error.',
    component('people/', 'EntityPicker', 'associates the field error and required state with the named control')),
  'entity-picker-disabled': state('EntityPicker', 'The disabled trigger is dimmed.'),
  'entity-picker-long-selection': state('EntityPicker', 'The long selection stays on one line beside its clear action.', entitySearch),
  'status-change-inline-error': state('StatusChangeControl', 'The inline reason field displays its associated error.',
    component('status-change/', 'StatusChangeControl', 'refuses a whitespace-only required reason and focuses the linked field'),
    related(component('status-change/', 'StatusChangeControl', 'keeps the draft and links server errors to their respective fields'),
      'Server rejection preserves the draft and links errors to the corresponding controls.')),
  'status-change-saving': state('StatusChangeControl', 'Saving locks the reason and status controls.',
    component('status-change/', 'StatusChangeControl', 'locks the controls during submission and returns focus on success')),
  'pasted-rows-cell-error': state('PastedRowsInput', 'The rejected cell carries its error boundary and description.',
    rowError,
    component('table/', 'PastedRowsInput', 'focuses the first cell on request and reports the first invalid cell and distinct row count')),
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
} as const;
