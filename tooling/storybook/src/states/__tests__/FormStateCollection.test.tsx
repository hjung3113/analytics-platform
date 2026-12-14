// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { composeStories } from '@storybook/react-vite';
import { cleanup, fireEvent, render, within } from '@testing-library/react';
import ts from 'typescript';
import { afterEach, expect, it } from 'vitest';
import { formStates, formStateExceptions, searchPopupStates } from 'virtual:state-designs';
import { withPlatform } from '../../platform';
import * as stories from '../FormStates.stories';
import { formSamples } from '../FormStateSamples';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../..');
const { AllStates } = composeStories(stories, { decorators: [withPlatform] });

afterEach(cleanup);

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
  const register: ts.Visitor = node => {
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

it('links every form state to existing runnable behavior by exact name', () => {
  const files = new Map<string, ReadonlySet<string>>();
  const missing: string[] = [];
  for (const [id, { tests }] of Object.entries(formStates)) {
    if (!tests.length) missing.push(`${id}: missing behavior test reference`);
    for (const { file, name } of tests) {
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
    'date-picker-readonly-compact', 'rich-editor-invalid', 'person-picker-long-selection',
  ] as const) {
    expect(formStateExceptions[id]?.trim(), `${id}: missing scope reason`).toBeTruthy();
  }
});
