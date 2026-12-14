import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { rules } from 'virtual:design-sources';
import { cite } from '../../src/guidance';
import { collectDesignRules } from '../design-sources';
import originalQuotes from './design-rule-quotes.json';

vi.mock('@storybook/addon-docs/blocks', () => ({}));

const TABLE = 'packages/sdk/components/src/table/DESIGN.md';
const CHART = 'packages/sdk/components/src/chart/DESIGN.md';
const marker = '<a name="rule-example"></a><!-- cite: sample -->';

describe('stable design rules', () => {
  it.each([
    ['chart-missing-value', CHART, '결측값은 0·최저값·기타와 구분해 빗금으로 표시'],
    ['table-header-type', TABLE, '표 헤더와 PlatformDataTable의 정렬 버튼은 `t-table-header`를 사용하며 선언한 대소문자를 그대로 표시한다(Decided, #2541).'],
    ['status-text-and-shape', 'DESIGN.md', 'text+icon/shape로 의미를 함께 전달한다.'],
  ])('resolves %s to the exact previous quote and its live anchor', (id, file, text) => {
    expect(cite(['rule', id])).toEqual({ text, file, anchor: `rule-${id}` });
  });

  it('preserves all migrated quote text and links to explicit anchors in the source', () => {
    expect(Object.keys(rules).sort()).toEqual(Object.keys(originalQuotes).sort());
    for (const [id, original] of Object.entries(originalQuotes)) {
      const { text, file, anchor } = cite(['rule', id]);
      expect(text, id).toBe(original);
      expect(readFileSync(new URL(`../../../../${file}`, import.meta.url), 'utf8')).toContain(`<a name="${anchor}"></a>`);
    }
  });

  it('fails when two documents declare the same rule ID', () => {
    expect(() => collectDesignRules([
      { file: 'DESIGN.md', text: `sample ${marker}\n` },
      { file: TABLE, text: `sample ${marker}\n` },
    ])).toThrow(/Duplicate design rule rule-example/);
  });

  it('fails when a rule selector no longer matches its line', () => {
    expect(() => collectDesignRules([{ file: TABLE, text: `changed ${marker}\n` }]))
      .toThrow(/rule-example.*sample/);
  });

  it.each(['unknown-rule', 'constructor'])('reports missing ID %s with the design index as the fallback', id => {
    expect(cite(['rule', id])).toEqual({ text: null, file: 'DESIGN.md' });
  });

  it.each([
    ['docs/contract/cross-menu-links.md', 'Cross-menu Context Link', 'docs/contract/cross-menu-links.md'],
    ['docs/contract/chart.md', '종류별 상호작용', 'docs/contract/chart/16-05-interaction-by-chart-type.md'],
    ['docs/adr/0064-topn-bar-and-lane-timeline.md', 'React 렌더 없이 수십만 구간을 다룰 수 있기', 'docs/adr/0064-topn-bar-and-lane-timeline.md'],
  ] as const)('continues to resolve a phrase from %s', (doc, phrase, file) => {
    expect(cite([doc, phrase])).toEqual({ text: expect.stringContaining(phrase), file });
  });
});
