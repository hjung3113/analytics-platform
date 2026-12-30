import path from 'node:path';
import { compile } from '@tailwindcss/node';
import { render } from '@testing-library/react';
import postcss from 'postcss';
import { createElement } from 'react';
import { expect, it } from 'vitest';
import { StatusBadgeFrame } from '../../badges/StatusBadgeFrame';

const base = path.resolve(__dirname, '../../..');
const tailwind = "@import 'tailwindcss' source(none);";
const recipes = {
  combined: [tailwind, "@import './src/styles/index.css';"],
  separate: [
    tailwind,
    "@import './src/styles/tokens.css' layer(base);",
    "@import './src/styles/semantic.css' layer(base);",
    "@import './src/styles/theme.css';",
    "@import './src/styles/compat.css';",
  ],
};

it.each(Object.entries(recipes))('limits the selected badge label to its nearest list row in the %s recipe', async (_recipe, imports) => {
  const badge = (label: string) =>
    createElement(StatusBadgeFrame, { appearance: 'link', tone: 'success', children: label });
  const { getByText } = render(createElement('div', null,
    createElement('div', { 'data-list-row': '', 'data-selected': '' },
      badge('Selected'),
      createElement('div', { 'data-list-row': '' }, badge('Nested unselected')),
    ),
    createElement('div', { 'data-list-row': '' }, badge('Unselected')),
    createElement('div', { 'data-selected': 'false' }, badge('Unselected pane')),
    createElement('div', { 'data-selected': 'true' }, badge('Selected pane')),
  ));
  const compiler = await compile(imports.join('\n'), { base, onDependency: () => {} });
  const css = postcss.parse(compiler.build([...getByText('Selected').classList]));
  const rowColors = new Map<string, string>();
  css.walkDecls('--row-tinted-label-color', (declaration) => {
    if (declaration.parent?.type === 'rule') rowColors.set(declaration.parent.selector, declaration.value);
  });
  let override: string | undefined;
  css.walkRules('.row-tinted-label', (rule) => {
    expect(rule.parent?.type).toBe('root');
    rule.walkDecls('color', (declaration) => { override = declaration.value; });
  });
  expect(override).toBe('var(--row-tinted-label-color, revert-layer)');
  for (const [label, color] of [
    ['Selected', 'var(--color-text-primary)'],
    ['Unselected', 'initial'],
    ['Nested unselected', 'initial'],
    ['Unselected pane', undefined],
    ['Selected pane', undefined],
  ] as const) {
    const element = getByText(label);
    expect(element).toHaveClass('row-tinted-label', 'text-text-success-label');
    let inherited: string | undefined;
    for (let ancestor = element.parentElement; ancestor; ancestor = ancestor.parentElement) {
      const node = ancestor;
      inherited = [...rowColors].filter(([selector]) => node.matches(selector)).at(-1)?.[1];
      if (inherited !== undefined) break;
    }
    expect(inherited, label).toBe(color);
  }
});
