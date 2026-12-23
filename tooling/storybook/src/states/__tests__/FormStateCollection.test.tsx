// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { composeStories } from '@storybook/react-vite';
import { cleanup, fireEvent, render, within } from '@testing-library/react';
import ts from 'typescript';
import { afterEach, expect, it } from 'vitest';
import { formStates, formStateExceptions, searchPopupStates, type FormStateId } from 'virtual:state-designs';
import { withPlatform } from '../../platform';
import * as stories from '../FormStates.stories';
import { formSamples } from '../FormStateSamples';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../..');
const { AllStates } = composeStories(stories, { decorators: [withPlatform] });

afterEach(cleanup);

it('defines the long person selection as a runnable form state', () => {
  const id = 'person-picker-long-selection';
  const { container } = render(<AllStates />);
  const card = container.querySelector<HTMLElement>(`[data-state-card="${id}"]`);
  if (!card) throw new Error(`${id}: missing form state card`);
  const launch = within(card).queryByRole('button', { name: '예시 열기' });
  if (!launch) throw new Error(`${id}: missing runnable form example`);
  fireEvent.click(launch);
  expect(card.querySelector('[data-form-example]'), `${id}: form example did not mount`).not.toBeNull();
});

it('restores the full initial person label when the active example is launched again', () => {
  const { container } = render(<AllStates />);
  const card = container.querySelector<HTMLElement>('[data-state-card="person-picker-long-selection"]')!;
  const example = within(card);
  const launch = example.getByRole('button', { name: '예시 열기' });
  const picker = () => example.getByRole('combobox', { name: '점검 담당자' });
  const initial = '김민준 · minjun.kim.production-inspection-shift-coordination';
  fireEvent.click(launch);
  expect(picker().textContent).toBe(initial);
  fireEvent.click(example.getByRole('button', { name: `${initial} 선택 해제` }));
  expect(picker().textContent).toBe('사람 선택');
  fireEvent.click(launch);
  expect(picker().textContent).toBe(initial);
});

it('mounts a named example for each form state', () => {
  const { container } = render(<AllStates />);
  for (const id of Object.keys(formStates)) {
    const card = container.querySelector<HTMLElement>(`[data-state-card="${id}"]`);
    if (!card) throw new Error(`${id}: missing form state card`);
    const launch = within(card).queryByRole('button', { name: '예시 열기' });
    if (!launch) throw new Error(`${id}: missing runnable form example`);
    fireEvent.click(launch);
    expect(card.querySelector('[data-form-example]'), `${id}: form example did not mount`).not.toBeNull();
  }
  expect(Object.keys(formSamples).sort(), 'registered form sample IDs').toEqual(Object.keys(formStates).sort());
});

function runnableTitles(path: string): ReadonlySet<string> {
  const file = resolve(repoRoot, path);
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const names = new Set<string>();

  // All linked cases use literal titles in unconditional tests or plain describe blocks.
  const register = (node: ts.Node): void => {
    if (ts.isSourceFile(node) || ts.isBlock(node)) {
      node.statements.forEach(register);
    } else if (ts.isExpressionStatement(node) && ts.isCallExpression(node.expression)) {
      const { expression, arguments: [title, body] } = node.expression;
      if (!ts.isIdentifier(expression) || !title || !ts.isStringLiteralLike(title) || !body) return;
      if (!ts.isArrowFunction(body) && !ts.isFunctionExpression(body)) return;
      if (expression.text === 'it' || expression.text === 'test') names.add(title.text);
      if (expression.text === 'describe' || expression.text === 'suite') register(body.body);
    }
  };
  register(source);
  return names;
}

// Unit expectations are independent of the evidence rows. Removing a link leaves the same browser sample in place.
const requiredBehavior = {
  'input-keyboard-focus': ['keeps the 40px field by default', 'inputSize="toolbar" is 32px, sunken and 13px (text-sm)'],
  'field-label-help-focus': ['opens help from keyboard focus and closes it with Escape without affecting the field'],
  'toggle-disabled': ['skips a disabled item, loops, and moves to the ends on Home and End'],
  'search-input-disabled-reason': ['wrapper span has tabIndex=0 (tooltip focusable wrapper)'],
  'search-input-long-value-with-clear': ['returns focus to the box after clearing, also with a caller input ref'],
  'combobox-long-selected-value': ['shows a selected label outside the current page and owns loading/more controls (#2028 SHE-17)'],
  'multi-combobox-long-selected-chip': [
    'shrinks the selected chips and the +N button in compact density so a one-line selection stays 32px (#1939)',
    'keeps in-field clearing opt-in and returns focus to the trigger (#1995)',
  ],
  'comment-composer-saving': ['submits the rich doc once, locks editing while pending and clears on success'],
  'comment-composer-disabled-reason': ['disables the editor and submit button with the caller’s reason'],
  'form-layout-standard-long-error': ['centers the standard card and separates the trailing, right-aligned actions'],
  'form-layout-summary-long-value': ['puts the summary and its actions after the main column in the sticky 2:1 layout'],
  'form-submit-blocked-reason': ['validates and focuses an invalid field when the described submit is pressed'],
  'form-submit-saving': ['replaces the shortcut chip visually with a spinner while pending without changing accessible name or aria state'],
  'person-picker-invalid': ['connects its label, required state and validation error'],
  'person-picker-long-selection': [
    'forwards the inset clear placement for a selected person',
    'clears the selection by Backspace and with its clear button',
    'searches and selects with arrows and Enter, and Escape dismisses the choices',
  ],
  'entity-picker-invalid': ['associates the field error and required state with the named control'],
  'entity-picker-long-selection': ['searches by name and uses the same single line after keyboard selection'],
  'status-change-inline-error': ['refuses a whitespace-only required reason and focuses the linked field'],
  'status-change-saving': ['locks the controls during submission and returns focus on success'],
  'pasted-rows-cell-error': [
    'shows a row error before submit and keeps invalid rows out of the valid result',
    'focuses the first cell on request and reports the first invalid cell and distinct row count',
  ],
  'pasted-rows-long-value': ['uses single-line input cells'],
} satisfies Partial<Record<FormStateId, readonly string[]>>;

it('retains the required behavior links for each named form state', () => {
  const missing = Object.entries(requiredBehavior).flatMap(([id, names]) => {
    const links = formStates[id as keyof typeof requiredBehavior].tests;
    return names.filter(name => !links.some(link => link.name === name)).map(name => `${id}: ${name}`);
  });
  expect(missing, 'missing required form behavior links').toEqual([]);
});

it('resolves linked behavior and related cases by exact runnable name', () => {
  const files = new Map<string, ReadonlySet<string>>();
  const missing: string[] = [];
  for (const [id, { tests, related, verification }] of Object.entries(formStates)) {
    expect(verification, `${id}: verification source`).toBe(tests.length ? 'browser-and-unit' : 'browser');
    for (const link of related) expect(link.purpose.trim(), `${id}: related case purpose`).toBeTruthy();
    for (const { file, name } of [...tests, ...related]) {
      try {
        if (!files.has(file)) files.set(file, runnableTitles(file));
        if (!files.get(file)?.has(name)) missing.push(`${id}: ${name} (${file})`);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        missing.push(`${id}: missing behavior test file ${file}`);
      }
    }
  }
  expect(missing, 'missing linked form test declarations').toEqual([]);
});

it('resolves reused popup examples and explains unsupported and deferred states by name', () => {
  for (const id of ['density-default', 'density-compact', 'closed-invalid', 'closed-disabled', 'trigger-focus', 'open-idle', 'option-disabled'] as const) {
    expect(searchPopupStates[id]?.sample, `${id}: missing search.popup example`).toBeDefined();
  }
  for (const id of [
    'select-compact-field', 'select-choice-readonly', 'choice-invalid-border',
    'date-picker-readonly-compact', 'rich-editor-invalid',
  ] as const) {
    expect(formStateExceptions[id]?.trim(), `${id}: missing scope reason`).toBeTruthy();
  }
});
